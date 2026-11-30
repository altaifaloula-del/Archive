import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';

/**
 * Checks a project-scoped permission for the current user (tenant-wide grant, or a grant on the
 * project's company, branch or the project itself). A project the user cannot see at all answers
 * 404, so its existence is not revealed; a visible project without the needed right answers 403.
 */
export async function requireProject(c: PoolClient, projectId: string, ...perms: string[]) {
  const r = (await c.query(
    `SELECT (sp.can_project('projects.view', $1) OR sp.can_project('tasks.view', $1)) AS visible,
            (SELECT bool_or(sp.can_project(k, $1)) FROM unnest($2::text[]) k) AS ok`, [projectId, perms])).rows[0];
  if (!r.visible) throw new NotFoundException({ error: 'project_not_found' });
  if (!r.ok) throw new ForbiddenException({ error: 'permission_denied', required: perms });
}

/** Rights of the current user on one project, sent to the UI so it only offers allowed actions. */
export async function projectRights(c: PoolClient, projectId: string) {
  const keys = ['projects.edit', 'projects.approve', 'tasks.create', 'tasks.edit', 'tasks.delete', 'measurements.view', 'quotations.view', 'procurement.view', 'purchase_orders.view', 'inventory.view', 'finance.view', 'catalog.edit', 'execution.view', 'warranty.view', 'documents.view'];
  const rows = (await c.query('SELECT k, sp.can_project(k, $1) ok FROM unnest($2::text[]) k', [projectId, keys])).rows;
  const can = Object.fromEntries(rows.map((r) => [r.k, r.ok]));
  return {
    editProject: can['projects.edit'], approve: can['projects.approve'],
    createTask: can['tasks.create'], editTask: can['tasks.edit'], deleteTask: can['tasks.delete'],
    viewMeasurements: can['measurements.view'], viewQuotations: can['quotations.view'],
    viewProcurement: can['procurement.view'] || can['purchase_orders.view'] || can['inventory.view'],
    viewCosts: can['finance.view'] || can['catalog.edit'],
    viewExecution: can['execution.view'],
    viewFinance: can['finance.view'],
    viewService: can['warranty.view'],
    viewDocuments: can['documents.view'],
  };
}
