import {
  BadRequestException, Body, Controller, Delete, Get, Header, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { Ctx, RequestContext, RequireAnyScope } from '../auth/context';
import { hasAnyScope } from '../auth/perm';
import { csvToObjects, CsvError, toCsv } from '../common/csv';
import { jsonSchema, parse } from '../common/http';
import { Db } from '../db/db.service';

export const ITEM_KINDS = ['fabric', 'lining', 'track', 'motor', 'blind_fabric', 'accessory', 'service', 'other'] as const;
const UNITS = ['m', 'm2', 'each', 'set', 'roll'] as const;
const optText = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const money = z.number().nonnegative().max(1e9).multipleOf(0.01);
const mmOpt = (min: number, max: number) => z.number().int().min(min).max(max).optional().nullable();

const ItemBody = z.object({
  categoryId: z.uuid(),
  sku: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$/, 'letters, digits, . _ / - (max 40)'),
  nameAr: z.string().trim().min(1).max(200),
  nameEn: optText(200),
  description: optText(2000),
  unit: z.enum(UNITS),
  salePrice: money,
  costPrice: money.optional().nullable(),
  vatRate: z.number().min(0).max(100).default(15),
  fabricWidthMm: mmOpt(900, 6000),
  patternRepeatMm: mmOpt(0, 3000),
  liningType: z.enum(['standard', 'blackout', 'thermal']).optional().nullable(),
  colorName: optText(80),
  colorHex: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional().nullable().or(z.literal('')).transform((v) => v || null),
  composition: optText(200),
  weightGsm: z.number().int().min(1).max(5000).optional().nullable(),
  blackout: z.boolean().default(false),
  fireRetardant: z.boolean().default(false),
  barcode: z.string().trim().regex(/^[0-9A-Za-z-]{4,64}$/).optional().nullable().or(z.literal('')).transform((v) => v || null),
  supplierContactId: z.uuid().optional().nullable(),
  supplierSku: optText(80),
  leadTimeDays: z.number().int().min(0).max(365).optional().nullable(),
  minOrderQty: z.number().positive().max(1e6).optional().nullable(),
  isActive: z.boolean().default(true),
});
const COLS: Record<string, string> = {
  categoryId: 'category_id', sku: 'sku', nameAr: 'name_ar', nameEn: 'name_en', description: 'description', unit: 'unit',
  salePrice: 'sale_price', costPrice: 'cost_price', vatRate: 'vat_rate', fabricWidthMm: 'fabric_width_mm', patternRepeatMm: 'pattern_repeat_mm',
  liningType: 'lining_type', colorName: 'color_name', colorHex: 'color_hex', composition: 'composition', weightGsm: 'weight_gsm',
  blackout: 'blackout', fireRetardant: 'fire_retardant', barcode: 'barcode', supplierContactId: 'supplier_contact_id',
  supplierSku: 'supplier_sku', leadTimeDays: 'lead_time_days', minOrderQty: 'min_order_qty', isActive: 'is_active',
};
const CategoryBody = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/), nameAr: z.string().trim().min(1).max(100), nameEn: z.string().trim().min(1).max(100),
  kind: z.enum(ITEM_KINDS), sort: z.number().int().min(0).max(1000).default(0),
});
const ListQuery = z.object({
  q: z.string().trim().max(100).optional(), categoryId: z.uuid().optional(), kind: z.enum(ITEM_KINDS).optional(),
  active: z.enum(['true', 'false', 'all']).default('true'),
  limit: z.coerce.number().int().min(1).max(500).default(100), offset: z.coerce.number().int().min(0).default(0),
});
const ImportBody = z.object({ csv: z.string().min(1).max(5_000_000), dryRun: z.boolean().default(true) });

/** CSV column → item field. An update writes ONLY the columns present in the file, so a partial price list
 *  (e.g. sku + sale_price) never erases names, colours or supplier codes it does not mention. */
const CSV_TO_KEY: Record<string, string> = {
  sku: 'sku', category: 'categoryId', name_ar: 'nameAr', name_en: 'nameEn', unit: 'unit', sale_price: 'salePrice', cost_price: 'costPrice',
  vat_rate: 'vatRate', fabric_width_cm: 'fabricWidthMm', pattern_repeat_cm: 'patternRepeatMm', lining_type: 'liningType', color_name: 'colorName',
  color_hex: 'colorHex', composition: 'composition', barcode: 'barcode', supplier_sku: 'supplierSku', lead_time_days: 'leadTimeDays', active: 'isActive',
};

/** CSV columns (export and import use the same layout). Lengths are in centimetres for people. */
const CSV_COLUMNS = ['sku', 'category', 'name_ar', 'name_en', 'unit', 'sale_price', 'cost_price', 'vat_rate', 'fabric_width_cm',
  'pattern_repeat_cm', 'lining_type', 'color_name', 'color_hex', 'composition', 'barcode', 'supplier_sku', 'lead_time_days', 'active'] as const;

const ITEM_SELECT = `
  SELECT i.*, c.key AS category_key, c.name_ar AS category_name_ar, c.name_en AS category_name_en,
         s.name AS supplier_name,
         (SELECT count(*)::int FROM sp.samples x WHERE x.item_id = i.id AND x.status <> 'retired') AS samples
  FROM sp.items i JOIN sp.item_categories c ON c.id = i.category_id LEFT JOIN sp.contacts s ON s.id = i.supplier_contact_id`;

@ApiTags('catalogue')
@Controller()
export class CatalogController {
  constructor(private readonly db: Db) {}

  /** Cost prices and margins are only for people who buy or account (catalog.edit or finance.view). */
  private async canSeeCost(c: PoolClient, ctx: RequestContext) {
    return hasAnyScope(c, ctx.membershipId, ['catalog.edit', 'finance.view']);
  }
  private shape(row: any, seeCost: boolean) {
    if (!row) return row;
    const { cost_price, ...rest } = row;
    if (!seeCost) return rest;
    const sale = Number(row.sale_price), cost = cost_price == null ? null : Number(cost_price);
    return { ...row, margin_pct: cost != null && sale > 0 ? Math.round(((sale - cost) / sale) * 1000) / 10 : null };
  }

  // ---- categories ----
  @Get('item-categories')
  @RequireAnyScope('catalog.view')
  categories(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT c.*, (SELECT count(*)::int FROM sp.items i WHERE i.category_id = c.id AND i.is_active) AS items
       FROM sp.item_categories c ORDER BY c.sort, c.name_en`)).rows);
  }

  @Post('item-categories')
  @RequireAnyScope('catalog.create')
  @ApiBody({ schema: jsonSchema(CategoryBody) })
  createCategory(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(CategoryBody, raw);
    return this.db.tx(ctx, async (c) => (await c.query(
      'INSERT INTO sp.item_categories (key, name_ar, name_en, kind, sort) VALUES ($1,$2,$3,$4,$5) RETURNING *', [b.key, b.nameAr, b.nameEn, b.kind, b.sort])).rows[0]);
  }

  @Patch('item-categories/:id')
  @RequireAnyScope('catalog.edit')
  @ApiOperation({ summary: 'Rename or reorder a category (its kind is fixed because items depend on it).' })
  async updateCategory(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(CategoryBody.pick({ nameAr: true, nameEn: true, sort: true }).partial(), raw);
    const row = await this.db.tx(ctx, async (c) => (await c.query(
      'UPDATE sp.item_categories SET name_ar = coalesce($2, name_ar), name_en = coalesce($3, name_en), sort = coalesce($4, sort) WHERE id = $1 RETURNING *',
      [id, b.nameAr ?? null, b.nameEn ?? null, b.sort ?? null])).rows[0]);
    if (!row) throw new NotFoundException();
    return row;
  }

  @Post('item-categories/seed-curtains')
  @HttpCode(200)
  @RequireAnyScope('catalog.create')
  @ApiOperation({ summary: 'Add the default curtains & furnishings categories (idempotent).' })
  seed(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => ({ created: (await c.query('SELECT sp.seed_curtain_categories() n')).rows[0].n }));
  }

  // ---- items ----
  @Get('items')
  @RequireAnyScope('catalog.view')
  @ApiOperation({ summary: 'Search the catalogue. Cost prices are included only for catalog.edit / finance.view.' })
  list(@Ctx() ctx: RequestContext, @Query() raw: unknown) {
    const q = parse(ListQuery, raw);
    return this.db.tx(ctx, async (c) => {
      const seeCost = await this.canSeeCost(c, ctx);
      const where = `($1::text IS NULL OR (i.sku || ' ' || i.name_ar || ' ' || coalesce(i.name_en,'') || ' ' || coalesce(i.color_name,'') || ' ' || coalesce(i.barcode,'')) ILIKE '%' || $1 || '%')
        AND ($2::uuid IS NULL OR i.category_id = $2) AND ($3::text IS NULL OR i.kind = $3)
        AND ($4 = 'all' OR i.is_active = ($4 = 'true'))`;
      const params = [q.q || null, q.categoryId ?? null, q.kind ?? null, q.active];
      const items = (await c.query(`${ITEM_SELECT} WHERE ${where} ORDER BY c.sort, i.name_ar LIMIT $5 OFFSET $6`, [...params, q.limit, q.offset])).rows;
      const total = (await c.query(`SELECT count(*)::int n FROM sp.items i WHERE ${where}`, params)).rows[0].n;
      return { items: items.map((r) => this.shape(r, seeCost)), total, costVisible: seeCost };
    });
  }

  @Get('items/export.csv')
  @RequireAnyScope('catalog.export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="catalogue.csv"')
  @ApiOperation({ summary: 'CSV export (UTF-8 with BOM for Excel). The same columns are accepted by the import.' })
  export(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => {
      const seeCost = await this.canSeeCost(c, ctx);
      const rows = (await c.query(`${ITEM_SELECT} ORDER BY c.sort, i.sku`)).rows;
      const cm = (mm: number | null) => (mm == null ? '' : String(mm / 10));
      return toCsv([[...CSV_COLUMNS], ...rows.map((r) => [
        r.sku, r.category_key, r.name_ar, r.name_en, r.unit, r.sale_price, seeCost ? r.cost_price : '', r.vat_rate,
        cm(r.fabric_width_mm), cm(r.pattern_repeat_mm), r.lining_type, r.color_name, r.color_hex, r.composition, r.barcode,
        r.supplier_sku, r.lead_time_days, r.is_active ? 'yes' : 'no',
      ])]);
    });
  }

  @Get('items/:id')
  @RequireAnyScope('catalog.view')
  async get(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tx(ctx, async (c) => {
      const seeCost = await this.canSeeCost(c, ctx);
      const item = (await c.query(`${ITEM_SELECT} WHERE i.id = $1`, [id])).rows[0];
      if (!item) throw new NotFoundException();
      const history = (await c.query(
        `SELECT h.sale_price, h.cost_price, h.changed_at, u.full_name AS changed_by_name FROM sp.item_price_history h
         LEFT JOIN sp.users u ON u.id = h.changed_by WHERE h.item_id = $1 ORDER BY h.id DESC LIMIT 50`, [id])).rows
        .map((h) => (seeCost ? h : { ...h, cost_price: undefined }));
      const samples = (await c.query('SELECT id, code, status, location, due_back_at FROM sp.samples WHERE item_id = $1 ORDER BY code', [id])).rows;
      return { ...this.shape(item, seeCost), priceHistory: history, sampleList: samples, costVisible: seeCost };
    });
  }

  private async write(c: PoolClient, b: Record<string, any>, keys: string[], id?: string) {
    if (id) {
      if (!keys.length) return;
      await c.query(`UPDATE sp.items SET ${keys.map((k, i) => `${COLS[k]} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => b[k] ?? null)]);
      return id;
    }
    const kind = (await c.query('SELECT kind FROM sp.item_categories WHERE id = $1', [b.categoryId])).rows[0]?.kind;
    if (!kind) throw new BadRequestException({ error: 'category_not_found' });
    return (await c.query(
      `INSERT INTO sp.items (kind, ${keys.map((k) => COLS[k]).join(', ')}) VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING id`,
      [kind, ...keys.map((k) => b[k] ?? null)])).rows[0].id;
  }

  @Post('items')
  @RequireAnyScope('catalog.create')
  @ApiBody({ schema: jsonSchema(ItemBody) })
  create(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(ItemBody, raw);
    return this.db.tx(ctx, async (c) => {
      const id = await this.write(c, b, Object.keys(COLS));
      return this.shape((await c.query(`${ITEM_SELECT} WHERE i.id = $1`, [id])).rows[0], await this.canSeeCost(c, ctx));
    });
  }

  @Patch('items/:id')
  @RequireAnyScope('catalog.edit')
  @ApiOperation({ summary: 'Edit an item. Changing the category may not change the item kind.' })
  @ApiBody({ schema: jsonSchema(ItemBody.partial()) })
  update(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const body = (raw ?? {}) as Record<string, unknown>;
    const b = parse(ItemBody.partial(), raw);
    return this.db.tx(ctx, async (c) => {
      if (!(await c.query('SELECT 1 FROM sp.items WHERE id = $1', [id])).rowCount) throw new NotFoundException();
      await this.write(c, b, Object.keys(COLS).filter((k) => k in body), id);
      return this.shape((await c.query(`${ITEM_SELECT} WHERE i.id = $1`, [id])).rows[0], true);
    });
  }

  @Delete('items/:id')
  @HttpCode(200)
  @RequireAnyScope('catalog.delete')
  @ApiOperation({ summary: 'Delete an unused item. Items used by measurements or samples answer 409; deactivate them instead.' })
  async remove(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const n = await this.db.tx(ctx, async (c) => (await c.query('DELETE FROM sp.items WHERE id = $1', [id])).rowCount);
    if (!n) throw new NotFoundException();
    return { status: 'ok' };
  }

  @Post('items/import')
  @HttpCode(200)
  @RequireAnyScope('catalog.create')
  @ApiOperation({ summary: 'Import a CSV price list (upsert by SKU). dryRun=true validates only. All-or-nothing: any row error imports nothing.' })
  @ApiBody({ schema: jsonSchema(ImportBody) })
  importCsv(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(ImportBody, raw);
    let records: ReturnType<typeof csvToObjects>;
    try { records = csvToObjects(b.csv); } catch (e) {
      if (e instanceof CsvError) throw new BadRequestException({ error: 'csv_invalid', line: e.line, message: e.message });
      throw e;
    }
    if (!records.length) throw new BadRequestException({ error: 'csv_empty' });
    const missing = ['sku', 'category', 'name_ar', 'unit', 'sale_price'].filter((h) => !(h in records[0].values));
    if (missing.length) throw new BadRequestException({ error: 'csv_missing_columns', columns: missing });

    return this.db.tx(ctx, async (c) => {
      // Creating needs catalog.create (checked by the guard); changing existing items also needs catalog.edit.
      const canEdit = await hasAnyScope(c, ctx.membershipId, ['catalog.edit']);
      const cats = new Map((await c.query('SELECT id, key, kind FROM sp.item_categories')).rows.map((r) => [r.key, r]));
      const existing = new Map((await c.query('SELECT id, sku FROM sp.items')).rows.map((r) => [r.sku.toLowerCase(), r.id]));
      const seen = new Set<string>();
      const results: { line: number; sku: string; action: 'create' | 'update' | 'error'; errors: string[] }[] = [];
      const num = (v: string) => (v === '' ? null : Number(v.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace('٫', '.').replace(',', '.')));

      for (const { line, values: v } of records) {
        const errors: string[] = [];
        const cat = cats.get(v.category);
        if (!cat) errors.push(`unknown category "${v.category}"`);
        const sku = v.sku ?? '';
        if (seen.has(sku.toLowerCase())) errors.push('duplicate SKU in file');
        seen.add(sku.toLowerCase());
        const cm = (x: string | undefined) => { const n = num(x ?? ''); return n == null ? null : Math.round(n * 10); };
        const candidate = {
          categoryId: cat?.id ?? '00000000-0000-4000-8000-000000000000', sku, nameAr: v.name_ar, nameEn: v.name_en || null, unit: v.unit,
          salePrice: num(v.sale_price ?? ''), costPrice: num(v.cost_price ?? ''), vatRate: num(v.vat_rate ?? '') ?? 15,
          fabricWidthMm: cm(v.fabric_width_cm), patternRepeatMm: cm(v.pattern_repeat_cm), liningType: v.lining_type || null,
          colorName: v.color_name || null, colorHex: v.color_hex || null, composition: v.composition || null, barcode: v.barcode || null,
          supplierSku: v.supplier_sku || null, leadTimeDays: num(v.lead_time_days ?? ''),
          isActive: !['no', 'false', '0', 'لا'].includes((v.active ?? '').toLowerCase()),
        };
        const parsed = ItemBody.safeParse(candidate);
        if (!parsed.success) errors.push(...parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
        if (cat && ['fabric', 'lining', 'blind_fabric'].includes(cat.kind) && candidate.fabricWidthMm == null) errors.push('fabric_width_cm is required for fabrics');
        if (cat?.kind === 'lining' && !candidate.liningType) errors.push('lining_type is required for linings');
        const exists = existing.get(sku.toLowerCase());
        if (exists && !canEdit) errors.push('updating existing items needs catalog.edit');
        results.push({ line, sku, action: errors.length ? 'error' : exists ? 'update' : 'create', errors });
        if (!errors.length && !b.dryRun) {
          // Savepoint per row: a database rule (e.g. duplicate barcode) is reported against its line.
          await c.query('SAVEPOINT row');
          try {
            const present = Object.keys(records[0].values).map((h) => CSV_TO_KEY[h]).filter(Boolean);
            await this.write(c, parsed.data!, exists ? present : Object.values(CSV_TO_KEY), exists);
            await c.query('RELEASE SAVEPOINT row');
          } catch (e: any) {
            await c.query('ROLLBACK TO SAVEPOINT row');
            results[results.length - 1] = { line, sku, action: 'error', errors: [e.code === '23505' ? 'duplicate barcode' : (e.message ?? 'database error')] };
          }
        }
      }
      const failed = results.filter((r) => r.action === 'error').length;
      if (failed && !b.dryRun) {
        // All-or-nothing: undo every row of this import.
        throw new BadRequestException({ error: 'import_failed', failed, results: results.filter((r) => r.action === 'error') });
      }
      return {
        dryRun: b.dryRun, created: results.filter((r) => r.action === 'create').length,
        updated: results.filter((r) => r.action === 'update').length, failed, results,
      };
    });
  }

  @Get('catalog/lookup')
  @RequireAnyScope('catalog.view')
  @ApiOperation({ summary: 'Find by barcode, SKU or sample code (for barcode scanners and QR labels).' })
  lookup(@Ctx() ctx: RequestContext, @Query('code') code: string) {
    const k = parse(z.string().trim().min(1).max(64), code);
    return this.db.tx(ctx, async (c) => {
      const seeCost = await this.canSeeCost(c, ctx);
      const sample = (await c.query('SELECT * FROM sp.samples WHERE lower(code) = lower($1)', [k])).rows[0];
      const item = (await c.query(`${ITEM_SELECT} WHERE lower(i.barcode) = lower($1) OR lower(i.sku) = lower($1) OR i.id = $2 LIMIT 1`,
        [k, sample?.item_id ?? '00000000-0000-0000-0000-000000000000'])).rows[0];
      if (!item) throw new NotFoundException({ error: 'not_found' });
      return { type: sample ? 'sample' : 'item', sample: sample ?? null, item: this.shape(item, seeCost) };
    });
  }
}
