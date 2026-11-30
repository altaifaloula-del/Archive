import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { Ctx, RequestContext, RequireAnyScope } from '../auth/context';
import { jsonSchema, parse } from '../common/http';
import { Db } from '../db/db.service';

const SampleBody = z.object({
  itemId: z.uuid(),
  code: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,30}$/).optional(),
  location: z.string().trim().max(100).optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
});
const CheckoutBody = z.object({
  contactId: z.uuid().optional(),
  membershipId: z.uuid().optional(),
  projectId: z.uuid().optional().nullable(),
  dueBackAt: z.iso.date(),
  note: z.string().trim().max(500).optional(),
}).refine((b) => !!b.contactId !== !!b.membershipId, { message: 'exactly one of contactId or membershipId' });
const ReturnBody = z.object({ location: z.string().trim().max(100).optional(), note: z.string().trim().max(500).optional() });
const StatusBody = z.object({ status: z.enum(['lost', 'retired', 'available']), note: z.string().trim().max(500).optional() });
const ListQuery = z.object({
  status: z.enum(['available', 'checked_out', 'lost', 'retired']).optional(),
  overdue: z.enum(['true', 'false']).optional(),
  q: z.string().trim().max(100).optional(),
  itemId: z.uuid().optional(),
});

const SAMPLE_SELECT = `
  SELECT s.*, i.sku, i.name_ar AS item_name_ar, i.name_en AS item_name_en, i.color_name, i.color_hex,
         coalesce(ct.name, hu.full_name) AS holder_name, CASE WHEN s.holder_contact_id IS NOT NULL THEN 'contact' WHEN s.holder_membership_id IS NOT NULL THEN 'staff' END AS holder_kind,
         p.code AS project_code, (s.status = 'checked_out' AND s.due_back_at < sp.today()) AS overdue
  FROM sp.samples s JOIN sp.items i ON i.id = s.item_id
  LEFT JOIN sp.contacts ct ON ct.id = s.holder_contact_id
  LEFT JOIN sp.memberships hm ON hm.id = s.holder_membership_id LEFT JOIN sp.users hu ON hu.id = hm.user_id
  LEFT JOIN sp.projects p ON p.id = s.project_id`;

@ApiTags('samples')
@Controller('samples')
export class SamplesController {
  constructor(private readonly db: Db) {}

  private async load(c: PoolClient, id: string) {
    const s = (await c.query(`${SAMPLE_SELECT} WHERE s.id = $1`, [id])).rows[0];
    if (!s) throw new NotFoundException();
    return s;
  }
  private note(c: PoolClient, note?: string) {
    return c.query("SELECT set_config('app.change_note', $1, true)", [note ?? '']);
  }

  @Get()
  @RequireAnyScope('catalog.view')
  list(@Ctx() ctx: RequestContext, @Query() raw: unknown) {
    const q = parse(ListQuery, raw);
    return this.db.tx(ctx, async (c) => (await c.query(
      `${SAMPLE_SELECT}
       WHERE ($1::text IS NULL OR s.status = $1) AND ($2::uuid IS NULL OR s.item_id = $2)
         AND ($3::boolean IS NULL OR (s.status = 'checked_out' AND s.due_back_at < sp.today()) = $3)
         AND ($4::text IS NULL OR (s.code || ' ' || i.sku || ' ' || i.name_ar || ' ' || coalesce(ct.name, '') || ' ' || coalesce(hu.full_name, '')) ILIKE '%' || $4 || '%')
       ORDER BY (s.status = 'checked_out' AND s.due_back_at < sp.today()) DESC, s.code`,
      [q.status ?? null, q.itemId ?? null, q.overdue ? q.overdue === 'true' : null, q.q || null])).rows);
  }

  @Get(':id')
  @RequireAnyScope('catalog.view')
  get(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const s = await this.load(c, id);
      const movements = (await c.query(
        `SELECT m.id, m.action, m.at, m.note, m.due_back_at, ct.name AS contact_name, hu.full_name AS staff_name, p.code AS project_code, u.full_name AS by_name
         FROM sp.sample_movements m LEFT JOIN sp.contacts ct ON ct.id = m.contact_id
         LEFT JOIN sp.memberships hm ON hm.id = m.membership_id LEFT JOIN sp.users hu ON hu.id = hm.user_id
         LEFT JOIN sp.projects p ON p.id = m.project_id LEFT JOIN sp.users u ON u.id = m.by_user
         WHERE m.sample_id = $1 ORDER BY m.id DESC`, [id])).rows;
      return { ...s, movements };
    });
  }

  @Post()
  @RequireAnyScope('catalog.create')
  @ApiOperation({ summary: 'Register a physical sample of an item. The code (e.g. S-2026-0001) is generated when omitted.' })
  @ApiBody({ schema: jsonSchema(SampleBody) })
  create(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(SampleBody, raw);
    return this.db.tx(ctx, async (c) => {
      if (!(await c.query('SELECT 1 FROM sp.items WHERE id = $1 AND is_active', [b.itemId])).rowCount) throw new BadRequestException({ error: 'item_not_found' });
      const code = b.code ?? (await c.query("SELECT sp.next_number('sample', 'S') n")).rows[0].n;
      const id = (await c.query('INSERT INTO sp.samples (item_id, code, location, notes) VALUES ($1,$2,$3,$4) RETURNING id',
        [b.itemId, code, b.location ?? null, b.notes ?? null])).rows[0].id;
      return this.load(c, id);
    });
  }

  @Post(':id/checkout')
  @HttpCode(200)
  @RequireAnyScope('catalog.view')
  @ApiOperation({ summary: 'Hand a sample to a client (contact) or a staff member, optionally for a project, with a due-back date.' })
  @ApiBody({ schema: jsonSchema(CheckoutBody) })
  checkout(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(CheckoutBody, raw);
    return this.db.tx(ctx, async (c) => {
      const s = await this.load(c, id);
      if (s.status !== 'available') throw new ConflictException({ error: 'sample_not_available', status: s.status });
      if (b.membershipId && !(await c.query("SELECT 1 FROM sp.memberships WHERE id = $1 AND kind = 'staff' AND is_active", [b.membershipId])).rowCount) {
        throw new BadRequestException({ error: 'holder_not_found' });
      }
      if (b.contactId && !(await c.query('SELECT 1 FROM sp.contacts WHERE id = $1', [b.contactId])).rowCount) throw new BadRequestException({ error: 'holder_not_found' });
      if (b.projectId && !(await c.query("SELECT sp.can_project('projects.view', $1) ok", [b.projectId])).rows[0].ok) throw new NotFoundException({ error: 'project_not_found' });
      await this.note(c, b.note);
      await c.query(
        `UPDATE sp.samples SET status = 'checked_out', holder_contact_id = $2, holder_membership_id = $3, project_id = $4,
                checked_out_at = now(), due_back_at = $5 WHERE id = $1`,
        [id, b.contactId ?? null, b.membershipId ?? null, b.projectId ?? null, b.dueBackAt]);
      return this.load(c, id);
    });
  }

  @Post(':id/return')
  @HttpCode(200)
  @RequireAnyScope('catalog.view')
  @ApiBody({ schema: jsonSchema(ReturnBody) })
  giveBack(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(ReturnBody, raw ?? {});
    return this.db.tx(ctx, async (c) => {
      const s = await this.load(c, id);
      if (s.status !== 'checked_out') throw new ConflictException({ error: 'sample_not_checked_out', status: s.status });
      await this.note(c, b.note);
      await c.query(
        `UPDATE sp.samples SET status = 'available', holder_contact_id = NULL, holder_membership_id = NULL, project_id = NULL,
                checked_out_at = NULL, due_back_at = NULL, location = coalesce($2, location) WHERE id = $1`, [id, b.location ?? null]);
      return this.load(c, id);
    });
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequireAnyScope('catalog.edit')
  @ApiOperation({ summary: 'Mark lost, retire, or bring back a lost sample (catalog.edit).' })
  @ApiBody({ schema: jsonSchema(StatusBody) })
  setStatus(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(StatusBody, raw);
    return this.db.tx(ctx, async (c) => {
      const s = await this.load(c, id);
      if (s.status === 'retired') throw new ConflictException({ error: 'sample_retired' });
      if (b.status === 'available' && s.status !== 'lost') throw new ConflictException({ error: 'sample_not_lost' });
      await this.note(c, b.note);
      await c.query(
        `UPDATE sp.samples SET status = $2, holder_contact_id = NULL, holder_membership_id = NULL, project_id = NULL,
                checked_out_at = NULL, due_back_at = NULL WHERE id = $1`, [id, b.status]);
      return this.load(c, id);
    });
  }
}
