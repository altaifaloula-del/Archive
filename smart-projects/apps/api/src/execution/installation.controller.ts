import {
  BadRequestException, Body, ConflictException, Controller, Delete, Get, Header, HttpCode, NotFoundException, Param, ParseUUIDPipe,
  Patch, Post, Query, Req, Res,
} from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { Ctx, RequestContext, RequireAnyScope } from '../auth/context';
import { jsonSchema, parse } from '../common/http';
import { Db } from '../db/db.service';
import { requireProject } from '../projects/access';
import { advanceStage, checkImage, decodeSignature, executionSettings, safeFilename } from './execution.util';

const JobBody = z.object({
  teamId: z.uuid(), startsAt: z.iso.datetime({ offset: true }), endsAt: z.iso.datetime({ offset: true }),
  address: z.string().trim().max(500).optional().nullable(), notes: z.string().max(4000).optional().nullable(), workOrderId: z.uuid().optional().nullable(),
});
const JobPatch = JobBody.omit({ workOrderId: true }).partial();
const CheckBody = z.object({ done: z.boolean().optional(), note: z.string().trim().max(1000).optional().nullable() });
const Reason = z.object({ note: z.string().trim().min(3).max(1000) });
const NoteBody = z.object({ note: z.string().trim().max(1000).optional() });
const CalendarQuery = z.object({ from: z.iso.date(), to: z.iso.date(), teamId: z.uuid().optional() })
  .refine((q) => q.to >= q.from && (Date.parse(q.to) - Date.parse(q.from)) / 86400_000 <= 62, 'at most two months');
const HandoverBody = z.object({ jobId: z.uuid().optional().nullable() });
const HandoverPatch = z.object({ remarks: z.string().max(2000).optional().nullable(), clientName: z.string().trim().max(200).optional().nullable(),
  clientMobile: z.string().trim().max(30).optional().nullable() });
const SignBody = z.object({ clientName: z.string().trim().min(2).max(200), clientMobile: z.string().trim().max(30).optional().nullable(),
  remarks: z.string().max(2000).optional().nullable(), signature: z.string().max(450_000) });

/** The database refuses double bookings; report which visit is in the way. */
async function booking<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e: any) {
    const m = /team is already booked at that time \((.+)\)/.exec(e?.message ?? '');
    if (m) throw new ConflictException({ error: 'team_already_booked', job: m[1] });
    throw e;
  }
}

const ENTITY_TABLE: Record<string, string> = { installation_job: 'installation_jobs', work_order: 'work_orders', handover: 'handovers' };

@ApiTags('execution')
@Controller()
export class InstallationController {
  constructor(private readonly db: Db) {}

  private async loadJob(c: PoolClient, id: string, perm = 'execution.view') {
    const j = (await c.query('SELECT * FROM sp.installation_jobs WHERE id = $1', [id])).rows[0];
    if (!j) throw new NotFoundException({ error: 'job_not_found' });
    await requireProject(c, j.project_id, perm);
    return j;
  }

  // ---------- calendar and jobs ----------
  @Get('installation-jobs')
  @RequireAnyScope('execution.view')
  @ApiOperation({ summary: 'Calendar: jobs between two dates (Riyadh days, at most two months), on projects the user can see.' })
  calendar(@Ctx() ctx: RequestContext, @Query() raw: unknown) {
    const q = parse(CalendarQuery, raw ?? {});
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT j.id, j.number, j.status, j.starts_at, j.ends_at, j.team_id, t.name AS team_name, t.color AS team_color,
              p.id AS project_id, p.code AS project_code, p.name AS project_name, coalesce(j.address, p.site_address, p.site_city) AS site
       FROM sp.installation_jobs j JOIN sp.teams t ON t.id = j.team_id JOIN sp.projects p ON p.id = j.project_id
       WHERE j.status <> 'cancelled'
         AND j.starts_at < ($2::date + 1)::timestamp AT TIME ZONE 'Asia/Riyadh' AND j.ends_at > $1::date::timestamp AT TIME ZONE 'Asia/Riyadh'
         AND ($3::uuid IS NULL OR j.team_id = $3) AND j.project_id IN (SELECT sp.visible_projects('execution.view'))
       ORDER BY j.starts_at`, [q.from, q.to, q.teamId ?? null])).rows);
  }

  @Post('projects/:id/installation-jobs')
  @RequireAnyScope('execution.create')
  @ApiOperation({ summary: 'Book a team for an installation visit. Refused when the team is already booked; the checklist comes from the settings template.' })
  @ApiBody({ schema: jsonSchema(JobBody) })
  create(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() raw: unknown) {
    const b = parse(JobBody, raw);
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, projectId, 'execution.create');
      const team = (await c.query('SELECT is_active FROM sp.teams WHERE id = $1', [b.teamId])).rows[0];
      if (!team?.is_active) throw new BadRequestException({ error: 'team_not_found' });
      if (b.workOrderId && !(await c.query('SELECT 1 FROM sp.work_orders WHERE id = $1 AND project_id = $2', [b.workOrderId, projectId])).rowCount) {
        throw new BadRequestException({ error: 'work_order_not_found' });
      }
      const number = (await c.query("SELECT sp.next_number('installation_job', 'INS') n")).rows[0].n;
      const j = await booking(async () => (await c.query(
        `INSERT INTO sp.installation_jobs (number, project_id, team_id, work_order_id, starts_at, ends_at, address, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, number`,
        [number, projectId, b.teamId, b.workOrderId ?? null, b.startsAt, b.endsAt, b.address ?? null, b.notes ?? null])).rows[0]);
      const s = await executionSettings(c);
      let n = 0;
      for (const item of s.checklist) await c.query('INSERT INTO sp.installation_checklist (job_id, sort, label, required) VALUES ($1,$2,$3,$4)', [j.id, n++, item.label, item.required]);
      return j;
    });
  }

  @Get('installation-jobs/:id')
  @RequireAnyScope('execution.view')
  get(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const j = await this.loadJob(c, id);
      const project = (await c.query(
        `SELECT p.id, p.code, p.name, p.site_city, p.site_address, ct.name AS client_name, ct.phone AS client_phone
         FROM sp.projects p LEFT JOIN sp.contacts ct ON ct.id = p.client_contact_id WHERE p.id = $1`, [j.project_id])).rows[0];
      const team = (await c.query(
        `SELECT t.id, t.name, t.color, coalesce((SELECT json_agg(u.full_name ORDER BY u.full_name) FROM sp.team_members tm
           JOIN sp.memberships m ON m.id = tm.membership_id JOIN sp.users u ON u.id = m.user_id WHERE tm.team_id = t.id), '[]') AS members
         FROM sp.teams t WHERE t.id = $1`, [j.team_id])).rows[0];
      const checklist = (await c.query(
        'SELECT k.id, k.sort, k.label, k.required, k.done, k.note, k.done_at, u.full_name AS done_by_name FROM sp.installation_checklist k LEFT JOIN sp.users u ON u.id = k.done_by WHERE k.job_id = $1 ORDER BY k.sort', [id])).rows;
      const photos = (await c.query(
        "SELECT a.id, a.filename, a.content_type, a.size_bytes, a.caption, a.checklist_id, a.created_at, u.full_name AS created_by_name FROM sp.attachments a LEFT JOIN sp.users u ON u.id = a.created_by WHERE a.entity = 'installation_job' AND a.entity_id = $1 ORDER BY a.created_at", [id])).rows;
      const handovers = (await c.query('SELECT id, number, status, signed_at FROM sp.handovers WHERE job_id = $1 ORDER BY created_at', [id])).rows;
      const workOrder = j.work_order_id ? (await c.query('SELECT id, number, status FROM sp.work_orders WHERE id = $1', [j.work_order_id])).rows[0] : null;
      const names = (await c.query('SELECT id, full_name FROM sp.users WHERE id = ANY($1)', [[j.started_by, j.completed_by].filter(Boolean)])).rows;
      const can = async (k: string) => (await c.query('SELECT sp.can_project($1, $2) ok', [k, j.project_id])).rows[0].ok as boolean;
      return {
        job: { ...j, started_by_name: names.find((n) => n.id === j.started_by)?.full_name ?? null, completed_by_name: names.find((n) => n.id === j.completed_by)?.full_name ?? null },
        project, team, checklist, photos, handovers, workOrder,
        rights: { edit: await can('execution.edit'), create: await can('execution.create') },
      };
    });
  }

  @Patch('installation-jobs/:id')
  @RequireAnyScope('execution.edit')
  @ApiOperation({ summary: 'Reschedule (scheduled jobs only), change team, address or notes.' })
  @ApiBody({ schema: jsonSchema(JobPatch) })
  update(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const body = (raw ?? {}) as Record<string, unknown>;
    const b = parse(JobPatch, raw);
    const map: Record<string, string> = { teamId: 'team_id', startsAt: 'starts_at', endsAt: 'ends_at', address: 'address', notes: 'notes' };
    return this.db.tx(ctx, async (c) => {
      await this.loadJob(c, id, 'execution.edit');
      const keys = Object.keys(map).filter((k) => k in body);
      if (keys.length) await booking(() => c.query(`UPDATE sp.installation_jobs SET ${keys.map((k, i) => `${map[k]} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => (b as any)[k] ?? null)]));
      return (await c.query('SELECT id, number, status, team_id, starts_at, ends_at FROM sp.installation_jobs WHERE id = $1', [id])).rows[0];
    });
  }

  private async move(ctx: RequestContext, id: string, from: string[], to: string, note: string | undefined, after?: (c: PoolClient, j: any) => Promise<void>) {
    return this.db.tx(ctx, async (c) => {
      const j = await this.loadJob(c, id, 'execution.edit');
      if (!from.includes(j.status)) throw new ConflictException({ error: 'invalid_job_status', status: j.status, expected: from });
      await c.query('UPDATE sp.installation_jobs SET status = $2, status_note = coalesce($3, status_note) WHERE id = $1', [id, to, note ?? null]);
      if (after) await after(c, j);
      return (await c.query('SELECT id, number, status, started_at, completed_at FROM sp.installation_jobs WHERE id = $1', [id])).rows[0];
    });
  }

  @Post('installation-jobs/:id/start') @HttpCode(200) @RequireAnyScope('execution.edit') @ApiBody({ schema: jsonSchema(NoteBody) })
  @ApiOperation({ summary: 'The team arrived and started. The project moves to the installation stage if it is earlier.' })
  start(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    return this.move(ctx, id, ['scheduled'], 'in_progress', parse(NoteBody, raw ?? {}).note,
      (c, j) => advanceStage(c, j.project_id, 'installation', `بدء التركيب ${j.number}`).then(() => undefined));
  }

  @Post('installation-jobs/:id/complete') @HttpCode(200) @RequireAnyScope('execution.edit') @ApiBody({ schema: jsonSchema(NoteBody) })
  @ApiOperation({ summary: 'Finish the visit. Refused while required checklist items are open.' })
  complete(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    return this.db.tx(ctx, async (c) => {
      const open = (await c.query('SELECT label FROM sp.installation_checklist WHERE job_id = $1 AND required AND NOT done ORDER BY sort', [id])).rows;
      if (open.length) {
        await this.loadJob(c, id, 'execution.edit');
        throw new ConflictException({ error: 'checklist_incomplete', open: open.map((o) => o.label) });
      }
      return null;
    }).then(() => this.move(ctx, id, ['in_progress'], 'completed', parse(NoteBody, raw ?? {}).note));
  }

  @Post('installation-jobs/:id/cancel') @HttpCode(200) @RequireAnyScope('execution.edit') @ApiBody({ schema: jsonSchema(Reason) })
  cancel(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    return this.move(ctx, id, ['scheduled', 'in_progress'], 'cancelled', parse(Reason, raw).note);
  }

  @Patch('installation-checklist/:id')
  @RequireAnyScope('execution.edit')
  @ApiBody({ schema: jsonSchema(CheckBody) })
  check(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const body = (raw ?? {}) as Record<string, unknown>;
    const b = parse(CheckBody, raw);
    return this.db.tx(ctx, async (c) => {
      const k = (await c.query('SELECT job_id FROM sp.installation_checklist WHERE id = $1', [id])).rows[0];
      if (!k) throw new NotFoundException({ error: 'checklist_item_not_found' });
      const j = await this.loadJob(c, k.job_id, 'execution.edit');
      if ('done' in body && j.status !== 'in_progress') throw new ConflictException({ error: 'job_not_started', status: j.status });
      const sets: string[] = [], vals: unknown[] = [id];
      if ('done' in body) { vals.push(b.done); sets.push(`done = $${vals.length}`); }
      if ('note' in body) { vals.push(b.note ?? null); sets.push(`note = $${vals.length}`); }
      if (sets.length) await c.query(`UPDATE sp.installation_checklist SET ${sets.join(', ')} WHERE id = $1`, vals);
      return (await c.query('SELECT id, done, note, done_at FROM sp.installation_checklist WHERE id = $1', [id])).rows[0];
    });
  }

  // ---------- photos ----------
  private async entityProject(c: PoolClient, entity: string, entityId: string) {
    const table = ENTITY_TABLE[entity];
    const r = table ? (await c.query(`SELECT project_id FROM sp.${table} WHERE id = $1`, [entityId])).rows[0] : null;
    if (!r) throw new NotFoundException({ error: 'not_found' });
    return r.project_id as string;
  }

  @Post('installation-jobs/:id/photos')
  @RequireAnyScope('execution.edit')
  @ApiConsumes('image/jpeg', 'image/png', 'image/webp')
  @ApiOperation({ summary: 'Upload one photo as the raw request body (image/jpeg, png or webp; at most 5 MB). Query: filename, caption, checklistId.' })
  jobPhoto(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request,
    @Query('filename') filename?: string, @Query('caption') caption?: string, @Query('checklistId') checklistId?: string) {
    return this.upload(ctx, 'installation_job', id, req, filename, caption, checklistId);
  }

  @Post('work-orders/:id/photos')
  @RequireAnyScope('execution.edit')
  @ApiConsumes('image/jpeg', 'image/png', 'image/webp')
  @ApiOperation({ summary: 'Upload a workshop photo (raw image body, at most 5 MB).' })
  workOrderPhoto(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request,
    @Query('filename') filename?: string, @Query('caption') caption?: string) {
    return this.upload(ctx, 'work_order', id, req, filename, caption);
  }

  @Post('handovers/:id/photos')
  @RequireAnyScope('execution.edit')
  @ApiConsumes('image/jpeg', 'image/png', 'image/webp')
  @ApiOperation({ summary: 'Attach a photo to a handover before it is signed (raw image body, at most 5 MB).' })
  handoverPhoto(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request,
    @Query('filename') filename?: string, @Query('caption') caption?: string) {
    return this.upload(ctx, 'handover', id, req, filename, caption);
  }

  private async upload(ctx: RequestContext, entity: string, id: string, req: Request, filename?: string, caption?: string, checklistId?: string) {
    const img = checkImage(req.body, req.headers['content-type']);
    if (checklistId && !z.uuid().safeParse(checklistId).success) throw new BadRequestException({ error: 'invalid_checklist_id' });
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, await this.entityProject(c, entity, id), 'execution.edit');
      if (checklistId && (entity !== 'installation_job' || !(await c.query('SELECT 1 FROM sp.installation_checklist WHERE id = $1 AND job_id = $2', [checklistId, id])).rowCount)) {
        throw new BadRequestException({ error: 'checklist_item_not_found' });
      }
      const ext = img.type.split('/')[1].replace('jpeg', 'jpg');
      return (await c.query(
        `INSERT INTO sp.attachments (entity, entity_id, checklist_id, filename, content_type, size_bytes, sha256, data, caption)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, filename, content_type, size_bytes, caption, checklist_id, created_at`,
        [entity, id, checklistId ?? null, safeFilename(filename, `photo.${ext}`), img.type, img.data.length, img.sha256, img.data,
          caption ? caption.slice(0, 300) : null])).rows[0];
    });
  }

  @Get('attachments/:id')
  @RequireAnyScope('execution.view')
  @Header('Cache-Control', 'private, max-age=3600')
  @ApiOperation({ summary: 'The image itself, for people who can see the work it belongs to.' })
  async download(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const a = await this.db.tx(ctx, async (c) => {
      const row = (await c.query('SELECT entity, entity_id, filename, content_type, data FROM sp.attachments WHERE id = $1', [id])).rows[0];
      if (!row) throw new NotFoundException({ error: 'not_found' });
      await requireProject(c, await this.entityProject(c, row.entity, row.entity_id), 'execution.view');
      return row;
    });
    res.setHeader('Content-Type', a.content_type);
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(a.filename)}`);
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.end(a.data);
  }

  @Delete('attachments/:id')
  @HttpCode(200)
  @RequireAnyScope('execution.edit')
  @ApiOperation({ summary: 'Remove a photo while the work is still open (closed work keeps its photos).' })
  removePhoto(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const row = (await c.query('SELECT entity, entity_id FROM sp.attachments WHERE id = $1', [id])).rows[0];
      if (!row) throw new NotFoundException({ error: 'not_found' });
      await requireProject(c, await this.entityProject(c, row.entity, row.entity_id), 'execution.edit');
      await c.query('DELETE FROM sp.attachments WHERE id = $1', [id]);
      return { status: 'ok' };
    });
  }

  // ---------- handovers ----------
  private async loadHandover(c: PoolClient, id: string, perm = 'execution.view') {
    const h = (await c.query('SELECT * FROM sp.handovers WHERE id = $1', [id])).rows[0];
    if (!h) throw new NotFoundException({ error: 'handover_not_found' });
    await requireProject(c, h.project_id, perm);
    return h;
  }

  @Post('projects/:id/handovers')
  @RequireAnyScope('execution.create', 'execution.edit')
  @ApiOperation({ summary: 'Prepare a handover certificate listing the delivered openings from the latest approved measurements.' })
  @ApiBody({ schema: jsonSchema(HandoverBody) })
  createHandover(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() raw: unknown) {
    const b = parse(HandoverBody, raw ?? {});
    return this.db.tx(ctx, async (c) => {
      // The installer who finished the job prepares the certificate on site (execution.edit is enough).
      await requireProject(c, projectId, 'execution.create', 'execution.edit');
      if (b.jobId && !(await c.query('SELECT 1 FROM sp.installation_jobs WHERE id = $1 AND project_id = $2', [b.jobId, projectId])).rowCount) {
        throw new BadRequestException({ error: 'job_not_found' });
      }
      const approval = (await c.query('SELECT snapshot FROM sp.measurement_approvals WHERE project_id = $1 ORDER BY version DESC LIMIT 1', [projectId])).rows[0];
      const summary = (approval?.snapshot.openings ?? []).filter((o: any) => o.result).map((o: any) => ({
        location: `${o.floor} — ${o.room}`, label: o.label, product: o.product, quantity: o.input.quantity ?? 1,
        fabric: o.items?.fabric ? `${o.items.fabric.name_ar} (${o.items.fabric.sku})` : null,
      }));
      const client = (await c.query('SELECT ct.name, ct.phone FROM sp.projects p LEFT JOIN sp.contacts ct ON ct.id = p.client_contact_id WHERE p.id = $1', [projectId])).rows[0];
      const number = (await c.query("SELECT sp.next_number('handover', 'HO') n")).rows[0].n;
      return (await c.query(
        'INSERT INTO sp.handovers (number, project_id, job_id, summary, client_name, client_mobile) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, number',
        [number, projectId, b.jobId ?? null, JSON.stringify(summary), client?.name ?? null, client?.phone ?? null])).rows[0];
    });
  }

  @Get('handovers/:id')
  @RequireAnyScope('execution.view')
  getHandover(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const h = await this.loadHandover(c, id);
      const project = (await c.query(
        `SELECT p.id, p.code, p.name, p.site_city, p.site_address, co.name_ar AS company_name_ar, co.name_en AS company_name_en, co.vat_number AS company_vat
         FROM sp.projects p JOIN sp.branches b ON b.id = p.branch_id JOIN sp.companies co ON co.id = b.company_id WHERE p.id = $1`, [h.project_id])).rows[0];
      const witness = h.witnessed_by ? (await c.query('SELECT full_name FROM sp.users WHERE id = $1', [h.witnessed_by])).rows[0]?.full_name : null;
      const photos = (await c.query(
        `SELECT a.id, a.filename, a.caption FROM sp.attachments a WHERE (a.entity = 'handover' AND a.entity_id = $1)
            OR ($2::uuid IS NOT NULL AND a.entity = 'installation_job' AND a.entity_id = $2) ORDER BY a.created_at LIMIT 12`, [id, h.job_id])).rows;
      const { signature_png, ...rest } = h;
      const can = async (k: string) => (await c.query('SELECT sp.can_project($1, $2) ok', [k, h.project_id])).rows[0].ok as boolean;
      return {
        handover: { ...rest, witnessed_by_name: witness }, project, photos,
        signature: signature_png ? `data:image/png;base64,${Buffer.from(signature_png).toString('base64')}` : null,
        rights: { edit: await can('execution.edit'), delete: await can('execution.delete') },
      };
    });
  }

  @Patch('handovers/:id')
  @RequireAnyScope('execution.edit')
  @ApiBody({ schema: jsonSchema(HandoverPatch) })
  updateHandover(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const body = (raw ?? {}) as Record<string, unknown>;
    const b = parse(HandoverPatch, raw);
    const map: Record<string, string> = { remarks: 'remarks', clientName: 'client_name', clientMobile: 'client_mobile' };
    return this.db.tx(ctx, async (c) => {
      const h = await this.loadHandover(c, id, 'execution.edit');
      if (h.status !== 'draft') throw new ConflictException({ error: 'handover_signed' });
      const keys = Object.keys(map).filter((k) => k in body);
      if (keys.length) await c.query(`UPDATE sp.handovers SET ${keys.map((k, i) => `${map[k]} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => (b as any)[k] ?? null)]);
      return { status: 'ok' };
    });
  }

  @Post('handovers/:id/sign')
  @HttpCode(200)
  @RequireAnyScope('execution.edit')
  @ApiOperation({ summary: 'The client signs on the device. The certificate becomes final, and the project moves to the handover stage if it is earlier.' })
  @ApiBody({ schema: jsonSchema(SignBody) })
  sign(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(SignBody, raw);
    const png = decodeSignature(b.signature);
    return this.db.tx(ctx, async (c) => {
      const h = await this.loadHandover(c, id, 'execution.edit');
      if (h.status !== 'draft') throw new ConflictException({ error: 'handover_signed' });
      await c.query(
        `UPDATE sp.handovers SET status = 'signed', client_name = $2, client_mobile = coalesce($3, client_mobile), remarks = coalesce($4, remarks),
                signature_png = $5, signed_at = now() WHERE id = $1`, [id, b.clientName, b.clientMobile ?? null, b.remarks ?? null, png]);
      await advanceStage(c, h.project_id, 'handover', `توقيع محضر التسليم ${h.number} من العميل ${b.clientName}`);
      // The warranty starts with the first signed handover of the project.
      const s = await executionSettings(c);
      if (s.warrantyMonths > 0) {
        await c.query(`INSERT INTO sp.warranties (project_id, handover_id, starts_on, ends_on, terms)
                       VALUES ($1, $2, sp.today(), (sp.today() + make_interval(months => $3))::date, $4) ON CONFLICT (tenant_id, project_id) DO NOTHING`,
          [h.project_id, id, s.warrantyMonths, s.warrantyTerms]);
      }
      return { status: 'signed' };
    });
  }

  @Delete('handovers/:id')
  @HttpCode(200)
  @RequireAnyScope('execution.delete')
  removeHandover(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const h = await this.loadHandover(c, id, 'execution.delete');
      if (h.status !== 'draft') throw new ConflictException({ error: 'handover_signed' });
      await c.query("DELETE FROM sp.attachments WHERE entity = 'handover' AND entity_id = $1", [id]);
      await c.query('DELETE FROM sp.handovers WHERE id = $1', [id]);
      return { status: 'ok' };
    });
  }
}
