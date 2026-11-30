import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Ctx, RequestContext, RequireAnyScope } from '../auth/context';
import { jsonSchema, parse } from '../common/http';
import { Db } from '../db/db.service';

export const CONTACT_KINDS = ['customer', 'supplier', 'contractor', 'engineer', 'designer', 'consultant', 'employee', 'other'] as const;
const text = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));

const ContactBody = z.object({
  kind: z.enum(CONTACT_KINDS),
  name: z.string().trim().min(2).max(150),
  companyName: text(150),
  phone: z.string().trim().regex(/^\+?[0-9 ()-]{7,20}$/, 'phone number').optional().nullable().or(z.literal('')).transform((v) => v || null),
  email: z.email().max(254).optional().nullable().or(z.literal('')).transform((v) => v || null),
  vatNumber: z.string().regex(/^3\d{13}3$/, 'Saudi VAT number: 15 digits starting and ending with 3').optional().nullable().or(z.literal('')).transform((v) => v || null),
  crNumber: text(20),
  city: text(80),
  address: text(300),
  notes: text(2000),
});
const ListQuery = z.object({
  kind: z.enum(CONTACT_KINDS).optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
const InteractionBody = z.object({
  kind: z.enum(['call', 'visit', 'whatsapp', 'email', 'meeting', 'note']),
  summary: z.string().trim().min(1).max(4000),
  occurredAt: z.iso.datetime({ offset: true }).optional(),
  followUpAt: z.iso.datetime({ offset: true }).optional().nullable(),
  projectId: z.uuid().optional().nullable(),
});
const FollowUpPatch = z.object({ followUpDone: z.boolean() });
const FollowUpQuery = z.object({ scope: z.enum(['mine', 'all']).default('mine'), days: z.coerce.number().int().min(0).max(90).default(7) });

const COLS: Record<string, string> = {
  kind: 'kind', name: 'name', companyName: 'company_name', phone: 'phone', email: 'email', vatNumber: 'vat_number',
  crNumber: 'cr_number', city: 'city', address: 'address', notes: 'notes',
};

/** Contacts are organisation-wide records; a contacts.* grant in any scope gives access. */
@ApiTags('contacts (CRM)')
@Controller()
export class ContactsController {
  constructor(private readonly db: Db) {}

  @Get('contacts')
  @RequireAnyScope('contacts.view')
  @ApiOperation({ summary: 'Search contacts by name, company, phone or e-mail.' })
  list(@Ctx() ctx: RequestContext, @Query() raw: unknown) {
    const q = parse(ListQuery, raw);
    return this.db.tx(ctx, async (c) => {
      const where = `($1::text IS NULL OR kind = $1)
        AND ($2::text IS NULL OR (name || ' ' || coalesce(company_name,'') || ' ' || coalesce(phone,'') || ' ' || coalesce(email::text,'')) ILIKE '%' || $2 || '%')`;
      const items = (await c.query(
        `SELECT ct.id, ct.kind, ct.name, ct.company_name, ct.phone, ct.email, ct.city, ct.is_active, ct.created_at,
                (SELECT count(*)::int FROM sp.projects p WHERE p.client_contact_id = ct.id) AS projects,
                (SELECT min(i.follow_up_at) FROM sp.contact_interactions i WHERE i.contact_id = ct.id AND NOT i.follow_up_done) AS next_follow_up
         FROM sp.contacts ct WHERE ${where} ORDER BY ct.name LIMIT $3 OFFSET $4`,
        [q.kind ?? null, q.q || null, q.limit, q.offset])).rows;
      const total = (await c.query(`SELECT count(*)::int n FROM sp.contacts WHERE ${where}`, [q.kind ?? null, q.q || null])).rows[0].n;
      return { items, total };
    });
  }

  @Get('contacts/:id')
  @RequireAnyScope('contacts.view')
  async get(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const r = await this.db.tx(ctx, async (c) => {
      const contact = (await c.query('SELECT * FROM sp.contacts WHERE id = $1', [id])).rows[0];
      if (!contact) return null;
      const interactions = (await c.query(
        `SELECT i.*, u.full_name AS created_by_name, p.code AS project_code
         FROM sp.contact_interactions i LEFT JOIN sp.users u ON u.id = i.created_by LEFT JOIN sp.projects p ON p.id = i.project_id
         WHERE i.contact_id = $1 ORDER BY i.occurred_at DESC LIMIT 200`, [id])).rows;
      // Only the projects this user may see.
      const projects = (await c.query(
        `SELECT id, code, name, status, stage_key, due_date FROM sp.projects
         WHERE client_contact_id = $1 AND sp.can_project('projects.view', id) ORDER BY created_at DESC`, [id])).rows;
      return { ...contact, interactions, projects };
    });
    if (!r) throw new NotFoundException();
    return r;
  }

  @Post('contacts')
  @RequireAnyScope('contacts.create')
  @ApiBody({ schema: jsonSchema(ContactBody) })
  create(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(ContactBody, raw);
    const keys = Object.keys(COLS) as (keyof typeof b)[];
    return this.db.tx(ctx, async (c) => (await c.query(
      `INSERT INTO sp.contacts (${keys.map((k) => COLS[k]).join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`,
      keys.map((k) => b[k] ?? null))).rows[0]);
  }

  @Patch('contacts/:id')
  @RequireAnyScope('contacts.edit')
  @ApiBody({ schema: jsonSchema(ContactBody.partial().extend({ isActive: z.boolean().optional() })) })
  async update(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const body = (raw ?? {}) as Record<string, unknown>;
    const b = parse(ContactBody.partial().extend({ isActive: z.boolean().optional() }), raw);
    // Only fields actually sent are changed; sending null/"" clears an optional field.
    const sets: string[] = []; const vals: unknown[] = [id];
    for (const [k, col] of Object.entries({ ...COLS, isActive: 'is_active' })) {
      if (k in body) { vals.push((b as any)[k] ?? null); sets.push(`${col} = $${vals.length}`); }
    }
    if (!sets.length) return this.get(ctx, id);
    const row = await this.db.tx(ctx, async (c) => (await c.query(`UPDATE sp.contacts SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, vals)).rows[0]);
    if (!row) throw new NotFoundException();
    return row;
  }

  @Delete('contacts/:id')
  @HttpCode(200)
  @RequireAnyScope('contacts.delete')
  @ApiOperation({ summary: 'Delete a contact. Answers 409 while projects reference it; deactivate instead.' })
  async remove(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const n = await this.db.tx(ctx, async (c) => (await c.query('DELETE FROM sp.contacts WHERE id = $1', [id])).rowCount);
    if (!n) throw new NotFoundException();
    return { status: 'ok' };
  }

  @Post('contacts/:id/interactions')
  @RequireAnyScope('contacts.edit', 'contacts.create')
  @ApiOperation({ summary: 'Log a call, visit, WhatsApp, e-mail, meeting or note, optionally with a follow-up date.' })
  @ApiBody({ schema: jsonSchema(InteractionBody) })
  addInteraction(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(InteractionBody, raw);
    return this.db.tx(ctx, async (c) => {
      if (!(await c.query('SELECT 1 FROM sp.contacts WHERE id = $1', [id])).rowCount) throw new NotFoundException();
      if (b.projectId && !(await c.query("SELECT sp.can_project('projects.view', $1) ok", [b.projectId])).rows[0].ok) {
        throw new NotFoundException({ error: 'project_not_found' });
      }
      return (await c.query(
        `INSERT INTO sp.contact_interactions (contact_id, kind, summary, occurred_at, follow_up_at, project_id)
         VALUES ($1,$2,$3,coalesce($4::timestamptz, now()),$5,$6) RETURNING *`,
        [id, b.kind, b.summary, b.occurredAt ?? null, b.followUpAt ?? null, b.projectId ?? null])).rows[0];
    });
  }

  @Patch('interactions/:id')
  @RequireAnyScope('contacts.edit', 'contacts.create')
  @ApiBody({ schema: jsonSchema(FollowUpPatch) })
  async setFollowUp(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(FollowUpPatch, raw);
    const row = await this.db.tx(ctx, async (c) => (await c.query(
      'UPDATE sp.contact_interactions SET follow_up_done = $2 WHERE id = $1 RETURNING *', [id, b.followUpDone])).rows[0]);
    if (!row) throw new NotFoundException();
    return row;
  }

  @Get('follow-ups')
  @RequireAnyScope('contacts.view')
  @ApiOperation({ summary: 'Open follow-ups due within the next N days (overdue included).' })
  followUps(@Ctx() ctx: RequestContext, @Query() raw: unknown) {
    const q = parse(FollowUpQuery, raw);
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT i.id, i.kind, i.summary, i.follow_up_at, i.contact_id, ct.name AS contact_name, ct.phone,
              i.follow_up_at < now() AS overdue
       FROM sp.contact_interactions i JOIN sp.contacts ct ON ct.id = i.contact_id
       WHERE NOT i.follow_up_done AND i.follow_up_at IS NOT NULL AND i.follow_up_at <= now() + make_interval(days => $1)
         AND ($2 = 'all' OR i.created_by = sp.current_user_id())
       ORDER BY i.follow_up_at LIMIT 100`, [q.days, q.scope])).rows);
  }
}
