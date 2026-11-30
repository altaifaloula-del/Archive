import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Ctx, Public, RequestContext, RequirePermission } from '../auth/context';
import { Db } from '../db/db.service';

@ApiTags('dashboard')
@Controller()
export class DashboardController {
  constructor(private readonly db: Db) {}

  @Get('dashboard/summary')
  @RequirePermission('dashboard.view')
  @ApiOperation({ summary: 'Live figures for the user. Sections the user may not see are omitted; project figures cover only visible projects.' })
  summary(@Ctx() ctx: RequestContext) {
    return this.db.tx(ctx, async (c) => {
      const can = async (k: string) => (await c.query('SELECT sp.has_permission($1,$2) ok', [ctx.userId, k])).rows[0].ok as boolean;
      const anyScope = async (k: string) => (await c.query(
        `SELECT EXISTS (SELECT 1 FROM sp.role_assignments ra JOIN sp.role_permissions rp ON rp.role_id = ra.role_id
                        WHERE ra.membership_id = $1 AND rp.permission_key = $2) ok`, [ctx.membershipId, k])).rows[0].ok as boolean;
      const out: Record<string, unknown> = {};
      out.organisation = (await c.query(
        `SELECT (SELECT count(*) FROM sp.companies)::int companies, (SELECT count(*) FROM sp.branches)::int branches,
                (SELECT count(*) FROM sp.memberships WHERE is_active AND kind = 'staff')::int active_staff,
                (SELECT count(*) FROM sp.project_types WHERE is_active)::int project_types`)).rows[0];
      if (await anyScope('projects.view')) {
        out.projects = (await c.query(
          `SELECT count(*) FILTER (WHERE status = 'active')::int active,
                  count(*) FILTER (WHERE status = 'active' AND due_date < sp.today())::int late,
                  count(*) FILTER (WHERE status = 'on_hold')::int on_hold,
                  count(*) FILTER (WHERE status = 'closed' AND closed_at >= date_trunc('month', now()))::int closed_this_month
           FROM sp.projects p WHERE p.id IN (SELECT sp.visible_projects('projects.view'))`)).rows[0];
        out.projectsByStage = (await c.query(
          `SELECT pt.key AS type_key, p.stage_key, s->>'name_ar' AS name_ar, s->>'name_en' AS name_en, count(*)::int n
           FROM sp.projects p JOIN sp.project_types pt ON pt.id = p.project_type_id
           LEFT JOIN LATERAL (SELECT x AS s, i FROM jsonb_array_elements(pt.default_stages) WITH ORDINALITY y(x, i) WHERE x->>'key' = p.stage_key) st ON true
           WHERE p.status = 'active' AND p.id IN (SELECT sp.visible_projects('projects.view'))
           GROUP BY pt.key, p.stage_key, s, st.i ORDER BY pt.key, st.i`)).rows;
      }
      out.myTasks = (await c.query(
        `SELECT count(*) FILTER (WHERE status <> 'done')::int open,
                count(*) FILTER (WHERE status <> 'done' AND due_date < sp.today())::int overdue,
                count(*) FILTER (WHERE status <> 'done' AND due_date = sp.today())::int due_today
         FROM sp.tasks WHERE assignee_membership_id = $1`, [ctx.membershipId])).rows[0];
      if (await anyScope('contacts.view')) {
        out.followUps = (await c.query(
          `SELECT count(*) FILTER (WHERE follow_up_at < now())::int overdue,
                  count(*) FILTER (WHERE follow_up_at >= now() AND follow_up_at < now() + interval '1 day')::int next_24h
           FROM sp.contact_interactions WHERE NOT follow_up_done AND follow_up_at IS NOT NULL AND created_by = sp.current_user_id()`)).rows[0];
      }
      if (await anyScope('catalog.view')) {
        out.samples = (await c.query(
          `SELECT count(*) FILTER (WHERE status = 'checked_out')::int out,
                  count(*) FILTER (WHERE status = 'checked_out' AND due_back_at < sp.today())::int overdue
           FROM sp.samples`)).rows[0];
      }
      if (await anyScope('quotations.view')) {
        out.quotations = (await c.query(
          `SELECT count(*) FILTER (WHERE v.status = 'pending_approval')::int pending_approval,
                  count(*) FILTER (WHERE v.status = 'sent' AND q.valid_until >= sp.today())::int sent,
                  count(*) FILTER (WHERE v.status = 'sent' AND q.valid_until < sp.today())::int expired,
                  coalesce(sum(v.total) FILTER (WHERE v.status = 'sent' AND q.valid_until >= sp.today()), 0)::text sent_value
           FROM sp.quotations q JOIN sp.quotation_versions v ON v.quotation_id = q.id
           WHERE v.status IN ('pending_approval','sent') AND q.project_id IN (SELECT sp.visible_projects('quotations.view'))`)).rows[0];
      }
      if (await anyScope('purchase_orders.view')) {
        out.purchasing = (await c.query(
          `SELECT count(*) FILTER (WHERE status = 'pending_approval')::int pending_approval,
                  count(*) FILTER (WHERE status IN ('approved','sent','partially_received'))::int open,
                  count(*) FILTER (WHERE status IN ('approved','sent','partially_received') AND expected_date < sp.today())::int overdue
           FROM sp.purchase_orders po
           WHERE sp.has_permission($1, 'purchase_orders.view') OR (po.project_id IS NOT NULL AND po.project_id IN (SELECT sp.visible_projects('purchase_orders.view')))`, [ctx.userId])).rows[0];
      }
      if (await anyScope('inventory.view')) {
        out.stock = (await c.query(
          `SELECT count(*) FILTER (WHERE min_qty IS NOT NULL AND quantity <= min_qty)::int low FROM sp.stock_levels`)).rows[0];
      }
      if (await anyScope('execution.view')) {
        out.execution = (await c.query(
          `SELECT (SELECT count(*) FROM sp.installation_jobs j WHERE j.status IN ('scheduled','in_progress')
                     AND (j.starts_at AT TIME ZONE 'Asia/Riyadh')::date = sp.today() AND j.project_id IN (SELECT sp.visible_projects('execution.view')))::int AS jobs_today,
                  (SELECT count(*) FROM sp.work_orders w WHERE w.status IN ('released','in_progress') AND w.project_id IN (SELECT sp.visible_projects('execution.view')))::int AS work_orders_open,
                  (SELECT count(*) FROM sp.work_orders w WHERE w.status IN ('released','in_progress') AND w.due_date < sp.today()
                     AND w.project_id IN (SELECT sp.visible_projects('execution.view')))::int AS work_orders_overdue`)).rows[0];
      }
      if (await anyScope('finance.view')) {
        out.finance = (await c.query(
          `SELECT coalesce(sum(balance) FILTER (WHERE due_date < sp.today()), 0)::numeric(14,2)::text AS overdue_amount,
                  count(*) FILTER (WHERE due_date < sp.today())::int AS overdue_invoices,
                  coalesce(sum(balance), 0)::numeric(14,2)::text AS receivable,
                  (SELECT count(*) FROM sp.supplier_invoices WHERE status = 'draft')::int AS supplier_invoices_to_approve
           FROM (SELECT i.due_date, i.total - sp.invoice_credited(i.id)
                   - coalesce((SELECT sum(amount) FROM sp.receipts r WHERE r.invoice_id = i.id AND r.status = 'posted'), 0) AS balance
                 FROM sp.invoices i WHERE i.kind = 'invoice' AND i.status = 'issued' AND i.project_id IN (SELECT sp.visible_projects('finance.view'))) x WHERE balance > 0`)).rows[0];
      }
      if (await anyScope('payments.approve')) {
        out.payments = (await c.query(
          "SELECT count(*)::int AS pending FROM sp.supplier_payments WHERE status = 'pending' AND requested_by <> sp.current_user_id()")).rows[0];
      }
      if (await anyScope('warranty.view')) {
        out.service = (await c.query(
          `SELECT count(*) FILTER (WHERE status = 'open')::int open, count(*) FILTER (WHERE status = 'open' AND priority = 'urgent')::int urgent,
                  count(*) FILTER (WHERE status = 'scheduled')::int scheduled
           FROM sp.maintenance_requests r WHERE r.project_id IN (SELECT sp.visible_projects('warranty.view'))`)).rows[0];
      }
      if (await anyScope('contacts.view')) {
        out.messages = (await c.query("SELECT count(*)::int unread FROM sp.portal_messages WHERE direction = 'from_contact' AND read_at IS NULL")).rows[0];
      }
      if (await can('audit_log.view')) {
        out.recentActivity = (await c.query(
          `SELECT a.id, a.occurred_at, a.action, a.entity, u.full_name AS actor_name
           FROM sp.audit_log a LEFT JOIN sp.users u ON u.id = a.actor_user_id ORDER BY a.id DESC LIMIT 8`)).rows;
      }
      return out;
    });
  }

  @Public()
  @Get('health')
  async health() {
    await this.db.query('SELECT 1');
    return { status: 'ok' };
  }
}
