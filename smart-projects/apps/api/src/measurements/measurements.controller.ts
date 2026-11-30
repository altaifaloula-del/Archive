import {
  BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe,
  Patch, Post, UnprocessableEntityException,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  calculate, CalcResult, carpetEstimate, CurtainSettings, GeometryError, measureShape, OpeningInput, Vertex,
} from '@smart-projects/measure';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { Ctx, RequestContext, RequireAnyScope } from '../auth/context';
import { jsonSchema, parse } from '../common/http';
import { Db } from '../db/db.service';
import { requireProject } from '../projects/access';

const mm = (min: number, max: number) => z.number().int('whole millimetres').min(min).max(max);
const name = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));

const Params = z.object({
  fullness: z.number().min(1).max(3.5).optional(),
  panels: z.union([z.literal(1), z.literal(2)]).optional(),
  fabricWidthMm: mm(900, 6000).optional(),
  patternRepeatMm: mm(0, 3000).optional(),
  method: z.enum(['drop', 'railroad']).optional(),
  lining: z.enum(['none', 'standard', 'blackout', 'thermal']).optional(),
}).strict();
const OpeningBody = z.object({
  label: name(100),
  kind: z.enum(['window', 'door', 'wall', 'other']).default('window'),
  product: z.enum(['curtain', 'roller_blind']),
  widthMm: mm(100, 30000),
  heightMm: mm(100, 15000),
  mount: z.enum(['ceiling', 'wall', 'recess']),
  lengthType: z.enum(['floor', 'sill', 'below_sill']).optional().nullable(),
  trackHeightMm: mm(100, 20000).optional().nullable(),
  sillHeightMm: mm(0, 10000).optional().nullable(),
  quantity: z.number().int().min(1).max(500).default(1),
  params: Params.default({}),
  source: z.enum(['manual', 'laser', 'camera', 'ar', 'lidar']).default('manual'),
  notes: optText(2000),
  fabricItemId: z.uuid().optional().nullable(),
  liningItemId: z.uuid().optional().nullable(),
  trackItemId: z.uuid().optional().nullable(),
});
const SiteBody = z.object({ name: name(150), address: optText(300), notes: optText(2000) });
const FloorBody = z.object({ name: name(100), level: z.number().int().min(-10).max(200).default(0) });
const VertexSchema = z.object({ x: z.number().finite(), y: z.number().finite(), bulge: z.number().finite().optional() });
const RoomBody = z.object({
  name: name(100), roomType: optText(50), notes: optText(2000),
  ceilingHeightMm: mm(1500, 20000).optional().nullable(),
  outline: z.array(VertexSchema).min(2).max(200).optional().nullable(),
});
const NoteBody = z.object({ note: z.string().trim().max(1000).optional() });

const OPENING_COLS: Record<string, string> = {
  label: 'label', kind: 'kind', product: 'product', widthMm: 'width_mm', heightMm: 'height_mm', mount: 'mount', lengthType: 'length_type',
  trackHeightMm: 'track_height_mm', sillHeightMm: 'sill_height_mm', quantity: 'quantity', params: 'params', source: 'source', notes: 'notes',
  fabricItemId: 'fabric_item_id', liningItemId: 'lining_item_id', trackItemId: 'track_item_id',
};

/** Catalogue data used by measurements (never cost prices). */
interface ItemRef {
  id: string; sku: string; name_ar: string; name_en: string | null; kind: string; unit: string; fabric_width_mm: number | null;
  pattern_repeat_mm: number | null; lining_type: 'standard' | 'blackout' | 'thermal' | null; color_name: string | null; color_hex: string | null;
  sale_price: string; is_active: boolean;
}
const ITEM_REF_COLS = 'id, sku, name_ar, name_en, kind, unit, fabric_width_mm, pattern_repeat_mm, lining_type, color_name, color_hex, sale_price, is_active';

interface OpeningRow {
  id: string; room_id: string; label: string; kind: string; product: 'curtain' | 'roller_blind'; width_mm: number; height_mm: number;
  mount: 'ceiling' | 'wall' | 'recess'; length_type: 'floor' | 'sill' | 'below_sill' | null; track_height_mm: number | null;
  sill_height_mm: number | null; quantity: number; params: Record<string, any>; source: string; notes: string | null; sort: number;
  updated_at: string; updated_by_name?: string | null;
  fabric_item_id: string | null; lining_item_id: string | null; track_item_id: string | null;
  fabric_item?: ItemRef | null; lining_item?: ItemRef | null; track_item?: ItemRef | null;
}

/** Engine input. A chosen catalogue fabric supplies width and repeat, a lining item its type — unless the opening overrides them. */
const toInput = (o: OpeningRow): OpeningInput => ({
  product: o.product, widthMm: o.width_mm, heightMm: o.height_mm, mount: o.mount, lengthType: o.length_type ?? undefined,
  trackHeightMm: o.track_height_mm, sillHeightMm: o.sill_height_mm, quantity: o.quantity,
  ...(o.fabric_item?.fabric_width_mm ? { fabricWidthMm: o.fabric_item.fabric_width_mm } : {}),
  ...(o.product === 'curtain' && o.fabric_item?.pattern_repeat_mm != null ? { patternRepeatMm: o.fabric_item.pattern_repeat_mm } : {}),
  ...(o.product === 'curtain' && o.lining_item?.lining_type ? { lining: o.lining_item.lining_type } : {}),
  ...o.params,
});

/** Quantity of each catalogue item the measurements need, in the item's own unit. */
function byItem(rows: { o: OpeningRow; calc: CalcResult }[]) {
  const acc = new Map<string, { item: ItemRef; mm: number; mm2: number; count: number; openings: number }>();
  const add = (item: ItemRef | null | undefined, mm: number, mm2: number, count: number) => {
    if (!item) return;
    const e = acc.get(item.id) ?? { item, mm: 0, mm2: 0, count: 0, openings: 0 };
    e.mm += mm; e.mm2 += mm2; e.count += count; e.openings++;
    acc.set(item.id, e);
  };
  for (const { o, calc } of rows) {
    if (!calc.ok) continue;
    const r = calc.result;
    if (r.product === 'curtain') {
      add(o.fabric_item, r.fabricOrderMm, r.flatWidthMm * r.cutLengthMm * r.quantity, r.quantity);
      if (r.liningOrderMm) add(o.lining_item, r.liningOrderMm, 0, r.quantity);
      add(o.track_item, r.trackOrderMm * r.quantity, 0, r.quantity);
    } else {
      add(o.fabric_item, r.fabricOrderMm, r.areaMm2 * r.quantity, r.quantity);
    }
  }
  return [...acc.values()].map(({ item, mm, mm2, count, openings }) => ({
    itemId: item.id, sku: item.sku, nameAr: item.name_ar, nameEn: item.name_en, unit: item.unit, openings,
    quantity: item.unit === 'm' ? Math.round(mm / 10) / 100 : item.unit === 'm2' ? Math.round(mm2 / 1e4) / 100 : count,
  }));
}

/** Totals across all openings of a project (each opening already includes its quantity). */
function totals(rows: { o: OpeningRow; calc: CalcResult }[]) {
  const t = { curtains: { openings: 0, fabricTotalMm: 0, fabricOrderMm: 0, liningOrderMm: 0, trackOrderMm: 0, hooks: 0 },
    blinds: { openings: 0, areaMm2: 0, fabricOrderMm: 0 }, invalid: 0, warnings: 0, byItem: byItem(rows) };
  for (const { o, calc } of rows) {
    if (!calc.ok) { t.invalid++; continue; }
    t.warnings += calc.issues.length;
    const r = calc.result;
    if (r.product === 'curtain') {
      t.curtains.openings += r.quantity; t.curtains.fabricTotalMm += r.fabricTotalMm; t.curtains.fabricOrderMm += r.fabricOrderMm;
      t.curtains.liningOrderMm += r.liningOrderMm; t.curtains.trackOrderMm += r.trackOrderMm * r.quantity; t.curtains.hooks += r.hooksPerOpening * r.quantity;
    } else {
      t.blinds.openings += o.quantity; t.blinds.areaMm2 += r.areaMm2 * r.quantity; t.blinds.fabricOrderMm += r.fabricOrderMm;
    }
  }
  return t;
}

function roomGeometry(outline: Vertex[] | null) {
  if (!outline) return null;
  try {
    const s = measureShape(outline);
    return { areaMm2: Math.round(s.area), perimeterMm: Math.round(s.perimeter), carpet: carpetEstimate(outline) };
  } catch { return null; }
}

@ApiTags('measurements')
@Controller()
export class MeasurementsController {
  constructor(private readonly db: Db) {}

  /** Engine settings for a project: defaults, with the sector's default fullness when the project sets one. */
  private async settings(c: PoolClient, projectId: string): Promise<Partial<CurtainSettings>> {
    const p = (await c.query('SELECT custom_fields FROM sp.projects WHERE id = $1', [projectId])).rows[0];
    const f = Number(p?.custom_fields?.default_fullness_ratio);
    return Number.isFinite(f) && f >= 1 && f <= 3.5 ? { fullness: f } : {};
  }

  /** Attaches the catalogue items referenced by the openings (one query for all of them). */
  private async attachItems<T extends OpeningRow>(c: PoolClient, rows: T[]): Promise<T[]> {
    const ids = [...new Set(rows.flatMap((o) => [o.fabric_item_id, o.lining_item_id, o.track_item_id]).filter(Boolean))];
    const map = new Map<string, ItemRef>(ids.length
      ? (await c.query(`SELECT ${ITEM_REF_COLS} FROM sp.items WHERE id = ANY($1)`, [ids])).rows.map((r) => [r.id, r]) : []);
    for (const o of rows) {
      o.fabric_item = o.fabric_item_id ? map.get(o.fabric_item_id) ?? null : null;
      o.lining_item = o.lining_item_id ? map.get(o.lining_item_id) ?? null : null;
      o.track_item = o.track_item_id ? map.get(o.track_item_id) ?? null : null;
    }
    return rows;
  }

  /** Newly chosen items must exist, be active and be of the right kind for the product. */
  private async checkItems(c: PoolClient, b: { product?: string; fabricItemId?: string | null; liningItemId?: string | null; trackItemId?: string | null }, product: string) {
    const want: [string | null | undefined, string][] = [
      [b.fabricItemId, product === 'roller_blind' ? 'blind_fabric' : 'fabric'], [b.liningItemId, 'lining'], [b.trackItemId, 'track'],
    ];
    for (const [id, kind] of want) {
      if (!id) continue;
      const it = (await c.query('SELECT kind, is_active FROM sp.items WHERE id = $1', [id])).rows[0];
      if (!it) throw new BadRequestException({ error: 'item_not_found' });
      if (it.kind !== kind) throw new BadRequestException({ error: 'item_kind_mismatch', expected: kind, actual: it.kind });
      if (!it.is_active) throw new BadRequestException({ error: 'item_inactive' });
    }
  }

  private async status(c: PoolClient, projectId: string): Promise<string> {
    await c.query('INSERT INTO sp.measurement_sets (project_id) VALUES ($1) ON CONFLICT DO NOTHING', [projectId]);
    return (await c.query('SELECT status FROM sp.measurement_sets WHERE project_id = $1', [projectId])).rows[0].status;
  }

  private async requireEditable(c: PoolClient, projectId: string, perm: string) {
    await requireProject(c, projectId, perm);
    const s = await this.status(c, projectId);
    if (s !== 'draft') throw new ConflictException({ error: 'measurements_locked', status: s });
  }

  private async parent(c: PoolClient, table: 'sites' | 'floors' | 'rooms' | 'openings', id: string) {
    const r = (await c.query(`SELECT project_id FROM sp.${table} WHERE id = $1`, [id])).rows[0];
    if (!r) throw new NotFoundException({ error: 'not_found' });
    return r.project_id as string;
  }

  /** Runs the engine; refuses impossible measurements with the engine's issue codes. */
  private check(input: OpeningInput, settings: Partial<CurtainSettings>) {
    const calc = calculate(input, settings);
    if (!calc.ok) throw new UnprocessableEntityException({ error: 'measurement_invalid', issues: calc.issues });
    return calc;
  }

  @Post('measurements/calculate')
  @HttpCode(200)
  @RequireAnyScope('measurements.view')
  @ApiOperation({ summary: 'Stateless calculation (e.g. for a mobile app preview). Nothing is stored.' })
  @ApiBody({ schema: jsonSchema(OpeningBody) })
  preview(@Body() raw: unknown) {
    const b = parse(OpeningBody, raw);
    return calculate({ product: b.product, widthMm: b.widthMm, heightMm: b.heightMm, mount: b.mount, lengthType: b.lengthType ?? undefined,
      trackHeightMm: b.trackHeightMm, sillHeightMm: b.sillHeightMm, quantity: b.quantity, ...b.params });
  }

  @Get('projects/:id/measurements')
  @RequireAnyScope('measurements.view')
  @ApiOperation({ summary: 'Sites → floors → rooms → openings with calculated quantities, totals, status and approval history.' })
  get(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string) {
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, projectId, 'measurements.view');
      await c.query('INSERT INTO sp.measurement_sets (project_id) VALUES ($1) ON CONFLICT DO NOTHING', [projectId]);
      const settings = await this.settings(c, projectId);
      const set = (await c.query(
        `SELECT m.status, m.version, m.note, m.submitted_at, m.approved_at, su.full_name AS submitted_by_name, au.full_name AS approved_by_name
         FROM sp.measurement_sets m LEFT JOIN sp.users su ON su.id = m.submitted_by LEFT JOIN sp.users au ON au.id = m.approved_by
         WHERE m.project_id = $1`, [projectId])).rows[0];
      const sites = (await c.query('SELECT id, name, address, notes FROM sp.sites WHERE project_id = $1 ORDER BY sort, created_at', [projectId])).rows;
      const floors = (await c.query('SELECT id, site_id, name, level FROM sp.floors WHERE project_id = $1 ORDER BY level, sort, name', [projectId])).rows;
      const rooms = (await c.query('SELECT id, floor_id, name, room_type, outline, ceiling_height_mm, notes FROM sp.rooms WHERE project_id = $1 ORDER BY sort, name', [projectId])).rows;
      const openings: OpeningRow[] = (await c.query(
        `SELECT o.*, u.full_name AS updated_by_name FROM sp.openings o LEFT JOIN sp.users u ON u.id = o.updated_by
         WHERE o.project_id = $1 ORDER BY o.sort, o.created_at`, [projectId])).rows;
      await this.attachItems(c, openings);
      const calcs = openings.map((o) => ({ o, calc: calculate(toInput(o), settings) }));
      const approvals = (await c.query(
        `SELECT a.version, a.approved_at, a.totals, u.full_name AS approved_by_name FROM sp.measurement_approvals a
         LEFT JOIN sp.users u ON u.id = a.approved_by WHERE a.project_id = $1 ORDER BY a.version DESC`, [projectId])).rows;
      const can = async (k: string) => (await c.query('SELECT sp.can_project($1, $2) ok', [k, projectId])).rows[0].ok as boolean;
      return {
        set, settings, approvals,
        rights: { create: await can('measurements.create'), edit: await can('measurements.edit'), delete: await can('measurements.delete'), approve: await can('measurements.approve') },
        totals: totals(calcs),
        sites: sites.map((s) => ({
          ...s,
          floors: floors.filter((f) => f.site_id === s.id).map((f) => ({
            ...f,
            rooms: rooms.filter((r) => r.floor_id === f.id).map((r) => ({
              ...r, geometry: roomGeometry(r.outline),
              openings: calcs.filter((x) => x.o.room_id === r.id).map((x) => ({ ...x.o, calc: x.calc })),
            })),
          })),
        })),
      };
    });
  }

  // ---- hierarchy ----
  @Post('projects/:id/sites')
  @RequireAnyScope('measurements.create')
  @ApiBody({ schema: jsonSchema(SiteBody) })
  createSite(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() raw: unknown) {
    const b = parse(SiteBody, raw);
    return this.db.tx(ctx, async (c) => {
      await this.requireEditable(c, projectId, 'measurements.create');
      return (await c.query('INSERT INTO sp.sites (project_id, name, address, notes) VALUES ($1,$2,$3,$4) RETURNING *', [projectId, b.name, b.address, b.notes])).rows[0];
    });
  }

  @Post('sites/:id/floors')
  @RequireAnyScope('measurements.create')
  @ApiBody({ schema: jsonSchema(FloorBody) })
  createFloor(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) siteId: string, @Body() raw: unknown) {
    const b = parse(FloorBody, raw);
    return this.db.tx(ctx, async (c) => {
      const projectId = await this.parent(c, 'sites', siteId);
      await this.requireEditable(c, projectId, 'measurements.create');
      return (await c.query('INSERT INTO sp.floors (project_id, site_id, name, level) VALUES ($1,$2,$3,$4) RETURNING *', [projectId, siteId, b.name, b.level])).rows[0];
    });
  }

  private validateOutline(outline: Vertex[] | null | undefined) {
    if (!outline) return;
    try { measureShape(outline); } catch (e) {
      if (e instanceof GeometryError) throw new BadRequestException({ error: 'invalid_outline', reason: e.code });
      throw e;
    }
  }

  @Post('floors/:id/rooms')
  @RequireAnyScope('measurements.create')
  @ApiBody({ schema: jsonSchema(RoomBody) })
  createRoom(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) floorId: string, @Body() raw: unknown) {
    const b = parse(RoomBody, raw);
    this.validateOutline(b.outline);
    return this.db.tx(ctx, async (c) => {
      const projectId = await this.parent(c, 'floors', floorId);
      await this.requireEditable(c, projectId, 'measurements.create');
      return (await c.query(
        'INSERT INTO sp.rooms (project_id, floor_id, name, room_type, notes, ceiling_height_mm, outline) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *',
        [projectId, floorId, b.name, b.roomType, b.notes, b.ceilingHeightMm ?? null, b.outline ? JSON.stringify(b.outline) : null])).rows[0];
    });
  }

  @Patch('sites/:id') @RequireAnyScope('measurements.edit') @ApiBody({ schema: jsonSchema(SiteBody.partial()) })
  updateSite(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) { return this.updateNode(ctx, 'sites', id, raw); }
  @Patch('floors/:id') @RequireAnyScope('measurements.edit') @ApiBody({ schema: jsonSchema(FloorBody.partial()) })
  updateFloor(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) { return this.updateNode(ctx, 'floors', id, raw); }
  @Patch('rooms/:id') @RequireAnyScope('measurements.edit') @ApiBody({ schema: jsonSchema(RoomBody.partial()) })
  updateRoom(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) { return this.updateNode(ctx, 'rooms', id, raw); }

  private async updateNode(ctx: RequestContext, table: 'sites' | 'floors' | 'rooms', id: string, raw: unknown) {
    const body = (raw ?? {}) as Record<string, unknown>;
    const schema = table === 'sites' ? SiteBody.partial() : table === 'floors' ? FloorBody.partial() : RoomBody.partial();
    const b = parse(schema, raw) as Record<string, any>;
    if (table === 'rooms') this.validateOutline(b.outline);
    const cols: Record<string, string> = { name: 'name', address: 'address', notes: 'notes', level: 'level', roomType: 'room_type', ceilingHeightMm: 'ceiling_height_mm', outline: 'outline' };
    return this.db.tx(ctx, async (c) => {
      const projectId = await this.parent(c, table, id);
      await this.requireEditable(c, projectId, 'measurements.edit');
      const keys = Object.keys(cols).filter((k) => k in body && k in schema.shape);
      if (keys.length) {
        await c.query(`UPDATE sp.${table} SET ${keys.map((k, i) => `${cols[k]} = $${i + 2}`).join(', ')} WHERE id = $1`,
          [id, ...keys.map((k) => (k === 'outline' && b[k] ? JSON.stringify(b[k]) : b[k] ?? null))]);
      }
      return (await c.query(`SELECT * FROM sp.${table} WHERE id = $1`, [id])).rows[0];
    });
  }

  @Delete('sites/:id') @HttpCode(200) @RequireAnyScope('measurements.delete')
  @ApiOperation({ summary: 'Delete a site with everything under it. Only while in draft (same for floors, rooms, openings).' })
  deleteSite(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) { return this.removeNode(ctx, 'sites', id); }
  @Delete('floors/:id') @HttpCode(200) @RequireAnyScope('measurements.delete')
  deleteFloor(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) { return this.removeNode(ctx, 'floors', id); }
  @Delete('rooms/:id') @HttpCode(200) @RequireAnyScope('measurements.delete')
  deleteRoom(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) { return this.removeNode(ctx, 'rooms', id); }
  @Delete('openings/:id') @HttpCode(200) @RequireAnyScope('measurements.delete')
  deleteOpening(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) { return this.removeNode(ctx, 'openings', id); }

  private removeNode(ctx: RequestContext, table: 'sites' | 'floors' | 'rooms' | 'openings', id: string) {
    return this.db.tx(ctx, async (c) => {
      const projectId = await this.parent(c, table, id);
      await this.requireEditable(c, projectId, 'measurements.delete');
      await c.query(`DELETE FROM sp.${table} WHERE id = $1`, [id]);
      return { status: 'ok' };
    });
  }

  // ---- openings ----
  @Post('rooms/:id/openings')
  @RequireAnyScope('measurements.create')
  @ApiOperation({ summary: 'Add a measured opening. Impossible measurements are refused (422) with the engine issue codes.' })
  @ApiBody({ schema: jsonSchema(OpeningBody) })
  createOpening(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) roomId: string, @Body() raw: unknown) {
    const b = parse(OpeningBody, raw);
    return this.db.tx(ctx, async (c) => {
      const projectId = await this.parent(c, 'rooms', roomId);
      await this.requireEditable(c, projectId, 'measurements.create');
      await this.checkItems(c, b, b.product);
      const keys = Object.keys(OPENING_COLS) as (keyof typeof b)[];
      const row: OpeningRow = (await c.query(
        `INSERT INTO sp.openings (project_id, room_id, ${keys.map((k) => OPENING_COLS[k]).join(', ')})
         VALUES ($1, $2, ${keys.map((_, i) => `$${i + 3}`).join(', ')}) RETURNING *`,
        [projectId, roomId, ...keys.map((k) => (b[k] ?? null))])).rows[0];
      await this.attachItems(c, [row]);
      return { ...row, calc: this.check(toInput(row), await this.settings(c, projectId)) };
    });
  }

  @Patch('openings/:id')
  @RequireAnyScope('measurements.edit')
  @ApiBody({ schema: jsonSchema(OpeningBody.partial()) })
  updateOpening(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const body = (raw ?? {}) as Record<string, unknown>;
    const b = parse(OpeningBody.partial(), raw) as Record<string, any>;
    return this.db.tx(ctx, async (c) => {
      const projectId = await this.parent(c, 'openings', id);
      await this.requireEditable(c, projectId, 'measurements.edit');
      const current = (await c.query('SELECT product FROM sp.openings WHERE id = $1', [id])).rows[0];
      await this.checkItems(c, b, b.product ?? current.product);
      const keys = Object.keys(OPENING_COLS).filter((k) => k in body);
      if (keys.length) {
        await c.query(`UPDATE sp.openings SET ${keys.map((k, i) => `${OPENING_COLS[k]} = $${i + 2}`).join(', ')} WHERE id = $1`,
          [id, ...keys.map((k) => b[k] ?? null)]);
      }
      const row: OpeningRow = (await c.query('SELECT * FROM sp.openings WHERE id = $1', [id])).rows[0];
      await this.attachItems(c, [row]);
      return { ...row, calc: this.check(toInput(row), await this.settings(c, projectId)) };  // refused → whole update rolls back
    });
  }

  @Get('openings/:id/history')
  @RequireAnyScope('measurements.view')
  @ApiOperation({ summary: 'Every recorded version of an opening (who changed what, when).' })
  history(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      // The opening may have been deleted, so its project comes from the audit trail itself.
      const projectId = (await c.query(
        `SELECT coalesce(after->>'project_id', before->>'project_id')::uuid AS p FROM sp.audit_log
         WHERE entity = 'openings' AND entity_id = $1 ORDER BY id LIMIT 1`, [id])).rows[0]?.p;
      if (!projectId) throw new NotFoundException();
      await requireProject(c, projectId, 'measurements.view');
      return (await c.query(
        `SELECT a.id, a.occurred_at, a.action, u.full_name AS actor_name, a.before, a.after
         FROM sp.audit_log a LEFT JOIN sp.users u ON u.id = a.actor_user_id
         WHERE a.entity = 'openings' AND a.entity_id = $1 ORDER BY a.id DESC`, [id])).rows;
    });
  }

  // ---- workflow ----
  private async transition(ctx: RequestContext, projectId: string, perm: string, from: string, to: string, note?: string, beforeUpdate?: (c: PoolClient) => Promise<void>) {
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, projectId, perm);
      const s = await this.status(c, projectId);
      if (s !== from) throw new ConflictException({ error: 'invalid_measurement_status', status: s, expected: from });
      if (beforeUpdate) await beforeUpdate(c);
      await c.query('UPDATE sp.measurement_sets SET status = $2, note = $3 WHERE project_id = $1', [projectId, to, note ?? null]);
      return (await c.query('SELECT status, version, submitted_at, approved_at FROM sp.measurement_sets WHERE project_id = $1', [projectId])).rows[0];
    });
  }

  private async computeAll(c: PoolClient, projectId: string) {
    const settings = await this.settings(c, projectId);
    const rows: (OpeningRow & { room: string; floor: string; site: string })[] = (await c.query(
      `SELECT o.*, r.name AS room, f.name AS floor, s.name AS site FROM sp.openings o
       JOIN sp.rooms r ON r.id = o.room_id JOIN sp.floors f ON f.id = r.floor_id JOIN sp.sites s ON s.id = f.site_id
       WHERE o.project_id = $1 ORDER BY s.sort, f.level, r.sort, r.name, o.sort, o.created_at`, [projectId])).rows;
    await this.attachItems(c, rows);
    const calcs = rows.map((o) => ({ o, calc: calculate(toInput(o), settings) }));
    return { settings, calcs };
  }

  @Post('projects/:id/measurements/submit')
  @HttpCode(200)
  @RequireAnyScope('measurements.edit')
  @ApiOperation({ summary: 'Submit for approval (locks editing). All openings must calculate without errors.' })
  @ApiBody({ schema: jsonSchema(NoteBody) })
  submit(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() raw: unknown) {
    return this.transition(ctx, projectId, 'measurements.edit', 'draft', 'submitted', parse(NoteBody, raw ?? {}).note, async (c) => {
      const { calcs } = await this.computeAll(c, projectId);
      if (!calcs.length) throw new UnprocessableEntityException({ error: 'nothing_to_submit' });
      const bad = calcs.filter((x) => !x.calc.ok).map((x) => ({ id: x.o.id, label: x.o.label, issues: x.calc.issues }));
      if (bad.length) throw new UnprocessableEntityException({ error: 'measurement_invalid', openings: bad });
    });
  }

  @Post('projects/:id/measurements/approve')
  @HttpCode(200)
  @RequireAnyScope('measurements.approve')
  @ApiOperation({ summary: 'Approve submitted measurements. Freezes a snapshot of every opening and its quantities.' })
  @ApiBody({ schema: jsonSchema(NoteBody) })
  approve(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() raw: unknown) {
    return this.transition(ctx, projectId, 'measurements.approve', 'submitted', 'approved', parse(NoteBody, raw ?? {}).note, async (c) => {
      const { settings, calcs } = await this.computeAll(c, projectId);
      const version = (await c.query('SELECT version FROM sp.measurement_sets WHERE project_id = $1', [projectId])).rows[0].version;
      const snapshot = calcs.map(({ o, calc }) => ({
        id: o.id, site: o.site, floor: o.floor, room: o.room, label: o.label, kind: o.kind, product: o.product, input: toInput(o),
        source: o.source, notes: o.notes, result: calc.ok ? calc.result : null, issues: calc.issues,
        items: { fabric: o.fabric_item ?? null, lining: o.lining_item ?? null, track: o.track_item ?? null },
      }));
      await c.query('INSERT INTO sp.measurement_approvals (project_id, version, snapshot, totals) VALUES ($1,$2,$3,$4)',
        [projectId, version, JSON.stringify({ settings, openings: snapshot }), JSON.stringify(totals(calcs))]);
    });
  }

  @Post('projects/:id/measurements/return')
  @HttpCode(200)
  @RequireAnyScope('measurements.approve')
  @ApiOperation({ summary: 'Return submitted measurements for correction (unlocks editing).' })
  @ApiBody({ schema: jsonSchema(NoteBody) })
  giveBack(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() raw: unknown) {
    return this.transition(ctx, projectId, 'measurements.approve', 'submitted', 'draft', parse(NoteBody, raw ?? {}).note);
  }

  @Post('projects/:id/measurements/reopen')
  @HttpCode(200)
  @RequireAnyScope('measurements.approve')
  @ApiOperation({ summary: 'Reopen approved measurements; the next approval becomes a new version. Earlier snapshots stay.' })
  @ApiBody({ schema: jsonSchema(NoteBody) })
  reopen(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string, @Body() raw: unknown) {
    return this.transition(ctx, projectId, 'measurements.approve', 'approved', 'draft', parse(NoteBody, raw ?? {}).note);
  }

  @Get('projects/:id/measurements/approvals/:version')
  @RequireAnyScope('measurements.view')
  async approval(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) projectId: string, @Param('version') version: string) {
    return this.db.tx(ctx, async (c) => {
      await requireProject(c, projectId, 'measurements.view');
      const r = (await c.query(
        `SELECT a.*, u.full_name AS approved_by_name FROM sp.measurement_approvals a LEFT JOIN sp.users u ON u.id = a.approved_by
         WHERE a.project_id = $1 AND a.version = $2`, [projectId, Number(version) || 0])).rows[0];
      if (!r) throw new NotFoundException();
      return r;
    });
  }
}
