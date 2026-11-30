import { Body, Controller, Get, NotFoundException, Post } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Ctx, RequestContext, RequireAnyScope, RequirePermission } from '../auth/context';
import { jsonSchema, parse } from '../common/http';
import { Db } from '../db/db.service';

const EnableBody = z.object({ templateKey: z.string().regex(/^[a-z_]+$/) });

@ApiTags('project types & sectors')
@Controller()
export class ProjectTypesController {
  constructor(private readonly db: Db) {}

  @Get('sector-templates')
  @RequirePermission('settings.view')
  @ApiOperation({ summary: 'Sector templates available to enable (e.g. curtains & furnishings).' })
  templates(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT t.*, EXISTS (SELECT 1 FROM sp.project_types p WHERE p.key = t.key) AS enabled
       FROM sp.sector_templates t ORDER BY t.key = 'general', t.name_en`)).rows);
  }

  @Get('project-types')
  @RequireAnyScope('settings.view', 'projects.view')
  list(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => (await c.query(
      `SELECT p.*, (SELECT count(*)::int FROM sp.projects x WHERE x.project_type_id = p.id) AS projects
       FROM sp.project_types p ORDER BY p.key = 'general', p.name_en`)).rows);
  }

  @Post('project-types/from-template')
  @RequirePermission('settings.create')
  @ApiOperation({ summary: 'Enable a sector for this tenant by copying its template (stages and custom fields).' })
  @ApiBody({ schema: jsonSchema(EnableBody) })
  async enable(@Ctx() ctx: RequestContext, @Body() raw: unknown) {
    const { templateKey } = parse(EnableBody, raw);
    const row = await this.db.tx(ctx, async (c) => {
      const r = (await c.query(
        `INSERT INTO sp.project_types (key, name_ar, name_en, default_stages, custom_fields_schema)
         SELECT key, name_ar, name_en, default_stages, custom_fields_schema FROM sp.sector_templates WHERE key = $1
         RETURNING *`, [templateKey])).rows[0];
      // Enabling curtains & furnishings also gives the catalogue its default categories.
      if (r && templateKey === 'curtains_furnishings') await c.query('SELECT sp.seed_curtain_categories()');
      return r;
    });
    if (!row) throw new NotFoundException({ error: 'template_not_found' });
    return row;
  }
}
