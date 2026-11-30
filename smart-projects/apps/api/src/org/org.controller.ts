import { Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Ctx, RequestContext, RequirePermission } from '../auth/context';
import { jsonSchema, parse } from '../common/http';
import { Db } from '../db/db.service';

const name = z.string().trim().min(2).max(150);
const CompanyBody = z.object({
  nameAr: name, nameEn: name.optional().nullable(),
  vatNumber: z.string().regex(/^3\d{13}3$/, 'Saudi VAT number: 15 digits starting and ending with 3').optional().nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('SAR'),
});
const BranchBody = z.object({
  companyId: z.uuid(),
  code: z.string().trim().regex(/^[A-Za-z0-9-]{1,20}$/),
  nameAr: name, nameEn: name.optional().nullable(),
});

@ApiTags('organisation')
@Controller()
export class OrgController {
  constructor(private readonly db: Db) {}

  @Get('companies')
  @RequirePermission('settings.view', 'projects.view')
  companies(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT co.id, co.name_ar, co.name_en, co.vat_number, co.currency, co.created_at,
              (SELECT count(*)::int FROM sp.branches b WHERE b.company_id = co.id) AS branches
       FROM sp.companies co ORDER BY co.created_at`)).rows);
  }

  @Post('companies')
  @RequirePermission('settings.create')
  @ApiBody({ schema: jsonSchema(CompanyBody) })
  createCompany(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(CompanyBody, raw);
    return this.db.tx(ctx, async (c) => (await c.query(
      'INSERT INTO sp.companies (name_ar, name_en, vat_number, currency) VALUES ($1,$2,$3,$4) RETURNING *',
      [b.nameAr, b.nameEn ?? null, b.vatNumber ?? null, b.currency])).rows[0]);
  }

  @Patch('companies/:id')
  @RequirePermission('settings.edit')
  @ApiBody({ schema: jsonSchema(CompanyBody.partial()) })
  async updateCompany(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(CompanyBody.partial(), raw);
    const row = await this.db.tx(ctx, async (c) => (await c.query(
      `UPDATE sp.companies SET name_ar = coalesce($2, name_ar), name_en = coalesce($3, name_en),
              vat_number = coalesce($4, vat_number), currency = coalesce($5, currency)
       WHERE id = $1 RETURNING *`, [id, b.nameAr ?? null, b.nameEn ?? null, b.vatNumber ?? null, b.currency ?? null])).rows[0]);
    if (!row) throw new NotFoundException();
    return row;
  }

  @Get('branches')
  @RequirePermission('settings.view', 'projects.view')
  branches(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT b.id, b.company_id, b.code, b.name_ar, b.name_en, b.created_at, co.name_ar AS company_name_ar, co.name_en AS company_name_en
       FROM sp.branches b JOIN sp.companies co ON co.id = b.company_id ORDER BY co.created_at, b.code`)).rows);
  }

  @Post('branches')
  @RequirePermission('settings.create')
  @ApiBody({ schema: jsonSchema(BranchBody) })
  createBranch(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const b = parse(BranchBody, raw);
    return this.db.tx(ctx, async (c) => (await c.query(
      'INSERT INTO sp.branches (company_id, code, name_ar, name_en) VALUES ($1,$2,$3,$4) RETURNING *',
      [b.companyId, b.code.toUpperCase(), b.nameAr, b.nameEn ?? null])).rows[0]);
  }

  @Patch('branches/:id')
  @RequirePermission('settings.edit')
  @ApiBody({ schema: jsonSchema(BranchBody.omit({ companyId: true }).partial()) })
  async updateBranch(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = parse(BranchBody.omit({ companyId: true }).partial(), raw);
    const row = await this.db.tx(ctx, async (c) => (await c.query(
      `UPDATE sp.branches SET code = coalesce($2, code), name_ar = coalesce($3, name_ar), name_en = coalesce($4, name_en)
       WHERE id = $1 RETURNING *`, [id, b.code?.toUpperCase() ?? null, b.nameAr ?? null, b.nameEn ?? null])).rows[0]);
    if (!row) throw new NotFoundException();
    return row;
  }
}
