/**
 * The AI Advisory Council: registry of the 15 agents, their roles, skills, read tools and rules.
 *
 * Engine "rules-v1": every agent is a set of deterministic checks over the tenant's own records. A finding
 * always carries the numbers it is based on (evidence) and links to the records, so a person can verify it.
 * No external language model is called (deferred by the owner: see docs/15-phase-11-report.md); the
 * Narrator interface in council.ts is where one can be plugged in later, behind the same permission checks.
 *
 * Agents are advisory. They can only PROPOSE the actions listed in PROPOSABLE; a person approves.
 */

export type Severity = 'info' | 'warning' | 'critical';
export type ActionKey = 'create_task' | 'draft_reorder_po' | 'send_client_reminder';

/** The only actions an agent may propose, and the permission the approver must hold to execute each one. */
export const PROPOSABLE: Record<ActionKey, { permission: string; ar: string; en: string }> = {
  create_task: { permission: 'tasks.create', ar: 'إنشاء مهمة متابعة', en: 'Create a follow-up task' },
  draft_reorder_po: { permission: 'purchase_orders.create', ar: 'إعداد أمر شراء مسودة لإعادة الطلب', en: 'Prepare a draft reorder purchase order' },
  send_client_reminder: { permission: 'contacts.edit', ar: 'إرسال تذكير للعميل عبر البوابة', en: 'Send the client a reminder in the portal' },
};

/** Operations the master command reserves for people. No agent has a tool for them; listed for the UI and the tests. */
export const FORBIDDEN_FOR_AGENTS = [
  'execute_payment', 'issue_purchase_order', 'approve_purchase_order', 'transfer_stock', 'change_approved_price', 'edit_contract',
  'approve_final_measurements', 'delete_data', 'change_permissions', 'close_project',
] as const;

export interface Proposal { action: ActionKey; payload: Record<string, unknown> }
export interface Finding {
  severity: Severity; projectId?: string | null; entity?: string; entityId?: string | null;
  facts: unknown;                       // what makes this finding this finding (part of the fingerprint)
  titleAr: string; titleEn: string; detailAr: string; detailEn: string;
  evidence: Record<string, unknown>; proposal?: Proposal;
}
export interface Rule {
  key: string;
  /** Permission needed to see the finding. Project findings are checked on the project, the others tenant-wide. */
  perm: string;
  sql: string;
  params?: (cfg: Cfg) => unknown[];
  make: (r: any, cfg: Cfg) => Finding | null;
}
export type Cfg = Record<string, number>;
export interface Agent {
  key: string; nameAr: string; nameEn: string; roleAr: string; roleEn: string;
  skillsAr: string[]; skillsEn: string[];
  /** Read tools: the modules the agent reads. The requester needs at least one of these permissions for the agent to run. */
  tools: string[];
  proposes: ActionKey[];
  defaults: Cfg;
  rules: Rule[];
}

const money = (v: unknown) => Number(v ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const n = (v: unknown) => Number(v ?? 0);
const days = (v: unknown) => Math.round(n(v));

// ---------------------------------------------------------------------------------------------
// 2. Project management
// ---------------------------------------------------------------------------------------------
const projectManagement: Agent = {
  key: 'project_management', nameAr: 'مستشار إدارة المشاريع', nameEn: 'Project Management Advisor',
  roleAr: 'يتابع المواعيد والمهام وتقدّم المراحل، ويتوقع التأخير قبل وقوعه.', roleEn: 'Watches deadlines, tasks and stage progress, and flags delays early.',
  skillsAr: ['تحليل الجدول الزمني', 'اكتشاف المهام المتأخرة', 'رصد المراحل المتوقفة'], skillsEn: ['Schedule analysis', 'Overdue task detection', 'Stalled stage detection'],
  tools: ['projects.view', 'tasks.view'], proposes: ['create_task'], defaults: { stalled_days: 21, overdue_critical_days: 14 },
  rules: [
    {
      key: 'pm_project_overdue', perm: 'projects.view',
      sql: `SELECT p.id, p.code, p.name, to_char(p.due_date,'YYYY-MM-DD') due, sp.today() - p.due_date AS late,
                   (SELECT count(*) FROM sp.tasks t WHERE t.project_id = p.id AND t.status <> 'done')::int AS open_tasks
            FROM sp.projects p WHERE p.status = 'active' AND p.due_date < sp.today()`,
      make: (r, c) => ({
        severity: r.late >= c.overdue_critical_days ? 'critical' : 'warning', projectId: r.id, entity: 'projects', entityId: r.id, facts: [r.due],
        titleAr: `المشروع ${r.code} تجاوز موعد التسليم`, titleEn: `Project ${r.code} is past its due date`,
        detailAr: `موعد التسليم ${r.due}، والتأخير ${r.late} يوماً، والمهام المفتوحة ${r.open_tasks}. يُقترح مراجعة الجدول مع العميل وتحديد موعد جديد.`,
        detailEn: `Due ${r.due}, ${r.late} days late, ${r.open_tasks} open tasks. Review the schedule with the client and agree a new date.`,
        evidence: { due_date: r.due, days_late: r.late, open_tasks: r.open_tasks },
        proposal: { action: 'create_task', payload: { projectId: r.id, title: `مراجعة الجدول الزمني مع العميل — تأخر ${r.late} يوماً`, priority: 'high', dueInDays: 2 } },
      }),
    },
    {
      key: 'pm_tasks_overdue', perm: 'tasks.view',
      sql: `SELECT p.id, p.code, count(*)::int AS n, min(t.due_date)::text AS oldest, max(sp.today() - t.due_date) AS worst,
                   string_agg(t.title, ' · ' ORDER BY t.due_date) FILTER (WHERE true) AS titles
            FROM sp.tasks t JOIN sp.projects p ON p.id = t.project_id
            WHERE p.status = 'active' AND t.status <> 'done' AND t.due_date < sp.today() GROUP BY p.id`,
      make: (r) => ({
        severity: r.n >= 5 ? 'critical' : 'warning', projectId: r.id, entity: 'projects', entityId: r.id, facts: [r.n, r.oldest],
        titleAr: `${r.n} مهام متأخرة في ${r.code}`, titleEn: `${r.n} overdue tasks in ${r.code}`,
        detailAr: `أقدمها مستحقة منذ ${r.oldest} (تأخر ${r.worst} يوماً): ${String(r.titles).slice(0, 300)}`,
        detailEn: `The oldest was due ${r.oldest} (${r.worst} days late): ${String(r.titles).slice(0, 300)}`,
        evidence: { overdue_tasks: r.n, oldest_due: r.oldest, worst_days_late: r.worst },
      }),
    },
    {
      key: 'pm_stage_stalled', perm: 'projects.view', params: (c) => [c.stalled_days],
      sql: `SELECT p.id, p.code, p.stage_key, sp.today() - coalesce((SELECT max(h.changed_at) FROM sp.project_stage_history h WHERE h.project_id = p.id), p.created_at)::date AS idle
            FROM sp.projects p WHERE p.status = 'active'
              AND sp.today() - coalesce((SELECT max(h.changed_at) FROM sp.project_stage_history h WHERE h.project_id = p.id), p.created_at)::date >= $1`,
      make: (r) => ({
        severity: 'info', projectId: r.id, entity: 'projects', entityId: r.id, facts: [r.stage_key],
        titleAr: `المشروع ${r.code} في نفس المرحلة منذ ${r.idle} يوماً`, titleEn: `Project ${r.code} has not changed stage for ${r.idle} days`,
        detailAr: 'تحقق من وجود عائق: قرار العميل، أو مواد، أو فريق.', detailEn: 'Check for a blocker: a client decision, materials or a team.',
        evidence: { stage: r.stage_key, idle_days: r.idle },
      }),
    },
    {
      key: 'pm_no_manager', perm: 'projects.view',
      sql: `SELECT p.id, p.code, p.name FROM sp.projects p WHERE p.status = 'active' AND p.manager_membership_id IS NULL`,
      make: (r) => ({
        severity: 'info', projectId: r.id, entity: 'projects', entityId: r.id, facts: [],
        titleAr: `لا يوجد مدير للمشروع ${r.code}`, titleEn: `Project ${r.code} has no manager`,
        detailAr: 'تحديد مسؤول واحد يسرّع القرارات ويحدد المساءلة.', detailEn: 'A single accountable owner speeds up decisions.', evidence: { project: r.name },
      }),
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// 3. Interior design
// ---------------------------------------------------------------------------------------------
const interiorDesign: Agent = {
  key: 'interior_design', nameAr: 'مستشار التصميم الداخلي', nameEn: 'Interior Design Advisor',
  roleAr: 'يراجع اختيار الأقمشة والعينات قبل التسعير والتنفيذ.', roleEn: 'Reviews fabric selections and samples before pricing and production.',
  skillsAr: ['اكتمال اختيار الأقمشة', 'متابعة العينات'], skillsEn: ['Fabric selection completeness', 'Sample follow-up'],
  tools: ['measurements.view', 'catalog.view'], proposes: [], defaults: {},
  rules: [
    {
      key: 'design_missing_fabric', perm: 'measurements.view',
      sql: `SELECT p.id, p.code, count(*)::int AS n, string_agg(o.label, '، ' ORDER BY o.sort) AS labels
            FROM sp.openings o JOIN sp.projects p ON p.id = o.project_id
            WHERE p.status = 'active' AND o.product = 'curtain' AND o.fabric_item_id IS NULL
              AND NOT EXISTS (SELECT 1 FROM sp.quotations q WHERE q.project_id = p.id)
            GROUP BY p.id`,
      make: (r) => ({
        severity: 'warning', projectId: r.id, entity: 'projects', entityId: r.id, facts: [r.n],
        titleAr: `${r.n} فتحات بلا قماش محدد في ${r.code}`, titleEn: `${r.n} openings without a fabric in ${r.code}`,
        detailAr: `حدّد القماش قبل إعداد عرض السعر حتى تُحسب الكميات والتكلفة بدقة: ${String(r.labels).slice(0, 200)}`,
        detailEn: `Choose the fabric before the quotation so quantities and cost are exact: ${String(r.labels).slice(0, 200)}`,
        evidence: { openings_without_fabric: r.n },
      }),
    },
    {
      key: 'design_sample_overdue', perm: 'catalog.view',
      sql: `SELECT s.id, s.code, to_char(s.due_back_at,'YYYY-MM-DD') due, sp.today() - s.due_back_at AS late, i.sku, ct.name AS holder, s.project_id
            FROM sp.samples s JOIN sp.items i ON i.id = s.item_id LEFT JOIN sp.contacts ct ON ct.id = s.holder_contact_id
            WHERE s.status = 'checked_out' AND s.due_back_at < sp.today()`,
      make: (r) => ({
        severity: r.late > 14 ? 'warning' : 'info', projectId: r.project_id, entity: 'samples', entityId: r.id, facts: [r.due],
        titleAr: `العينة ${r.code} لم تُعد منذ ${r.late} يوماً`, titleEn: `Sample ${r.code} is ${r.late} days overdue`,
        detailAr: `الصنف ${r.sku}${r.holder ? `، لدى ${r.holder}` : ''}. كان موعد الإرجاع ${r.due}.`, detailEn: `Item ${r.sku}${r.holder ? `, held by ${r.holder}` : ''}. Due back ${r.due}.`,
        evidence: { due_back: r.due, days_late: r.late, sku: r.sku },
      }),
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// 4. Measurement & quantity surveying
// ---------------------------------------------------------------------------------------------
const measurement: Agent = {
  key: 'measurement_qs', nameAr: 'مستشار القياسات وحصر الكميات', nameEn: 'Measurement & Quantity Surveying Advisor',
  roleAr: 'يكتشف التعارض بين القياسات المعتمدة وعروض الأسعار، والقياسات غير المعتادة.', roleEn: 'Detects conflicts between approved measurements and quotations, and unusual dimensions.',
  skillsAr: ['اكتشاف التعارضات', 'التحقق من الأبعاد', 'متابعة الاعتماد'], skillsEn: ['Conflict detection', 'Dimension sanity checks', 'Approval follow-up'],
  tools: ['measurements.view', 'quotations.view'], proposes: [], defaults: { pending_days: 3, max_width_mm: 8000, max_height_mm: 5000 },
  rules: [
    {
      key: 'mq_quotation_outdated', perm: 'quotations.view',
      sql: `SELECT q.id, q.number, q.project_id, p.code, q.measurement_version AS quoted, m.version AS current, v.status
            FROM sp.quotations q JOIN sp.projects p ON p.id = q.project_id JOIN sp.measurement_sets m ON m.project_id = q.project_id
            JOIN LATERAL (SELECT status FROM sp.quotation_versions v WHERE v.quotation_id = q.id ORDER BY version DESC LIMIT 1) v ON true
            WHERE m.status = 'approved' AND q.measurement_version IS NOT NULL AND q.measurement_version < m.version
              AND v.status IN ('draft','pending_approval','approved','sent')`,
      make: (r) => ({
        severity: 'critical', projectId: r.project_id, entity: 'quotations', entityId: r.id, facts: [r.quoted, r.current],
        titleAr: `تعارض: العرض ${r.number} مبني على قياسات قديمة`, titleEn: `Conflict: quotation ${r.number} uses outdated measurements`,
        detailAr: `العرض مبني على الإصدار ${r.quoted} من القياسات، والمعتمد الآن هو الإصدار ${r.current}. أعد بناء العرض قبل إرساله أو قبوله.`,
        detailEn: `The quotation uses measurement version ${r.quoted}; version ${r.current} is now approved. Rebuild it before it is sent or accepted.`,
        evidence: { quoted_version: r.quoted, approved_version: r.current, quotation_status: r.status },
      }),
    },
    {
      key: 'mq_pending_approval', perm: 'measurements.view', params: (c) => [c.pending_days],
      sql: `SELECT p.id, p.code, m.version, (now()::date - m.submitted_at::date) AS waiting
            FROM sp.measurement_sets m JOIN sp.projects p ON p.id = m.project_id
            WHERE m.status = 'submitted' AND m.submitted_at < now() - make_interval(days => $1::int)`,
      make: (r) => ({
        severity: 'warning', projectId: r.id, entity: 'projects', entityId: r.id, facts: [r.version],
        titleAr: `قياسات ${r.code} بانتظار الاعتماد منذ ${r.waiting} أيام`, titleEn: `Measurements of ${r.code} awaiting approval for ${r.waiting} days`,
        detailAr: 'التأخير هنا يؤخر عرض السعر والتصنيع.', detailEn: 'This holds up the quotation and production.', evidence: { version: r.version, days_waiting: r.waiting },
      }),
    },
    {
      key: 'mq_unusual_dimension', perm: 'measurements.view', params: (c) => [c.max_width_mm, c.max_height_mm],
      sql: `SELECT o.id, o.label, o.width_mm, o.height_mm, p.id AS project_id, p.code
            FROM sp.openings o JOIN sp.projects p ON p.id = o.project_id
            WHERE p.status = 'active' AND (o.width_mm > $1 OR o.height_mm > $2 OR o.width_mm < 200 OR o.height_mm < 200)`,
      make: (r) => ({
        severity: 'info', projectId: r.project_id, entity: 'openings', entityId: r.id, facts: [r.width_mm, r.height_mm],
        titleAr: `أبعاد غير معتادة للفتحة «${r.label}» في ${r.code}`, titleEn: `Unusual size for opening “${r.label}” in ${r.code}`,
        detailAr: `العرض ${r.width_mm / 10} سم والارتفاع ${r.height_mm / 10} سم. تحقّق من القياس أو من الوحدة قبل الاعتماد.`,
        detailEn: `Width ${r.width_mm / 10} cm, height ${r.height_mm / 10} cm. Check the measurement or the unit before approval.`,
        evidence: { width_mm: r.width_mm, height_mm: r.height_mm },
      }),
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// 5. Estimation & pricing
// ---------------------------------------------------------------------------------------------
const pricing: Agent = {
  key: 'estimation_pricing', nameAr: 'مستشار التقدير والتسعير', nameEn: 'Estimation & Pricing Advisor',
  roleAr: 'يراجع هوامش الربح واكتمال التكلفة وصلاحية العروض.', roleEn: 'Reviews margins, cost completeness and quotation validity.',
  skillsAr: ['مراجعة الهامش', 'اكتشاف البيع بأقل من التكلفة', 'متابعة انتهاء العروض'], skillsEn: ['Margin review', 'Below-cost detection', 'Expiry follow-up'],
  tools: ['quotations.view', 'finance.view'], proposes: ['create_task'], defaults: { min_margin_pct: 20, expiry_days: 3 },
  rules: [
    {
      key: 'ep_low_margin', perm: 'finance.view', params: (c) => [c.min_margin_pct],
      sql: `SELECT q.id, q.number, q.project_id, v.version, v.status, v.margin_pct, v.total, v.cost
            FROM sp.quotation_versions v JOIN sp.quotations q ON q.id = v.quotation_id
            WHERE v.status IN ('draft','pending_approval','approved','sent') AND v.cost_complete AND v.margin_pct < $1`,
      make: (r, c) => ({
        severity: n(r.margin_pct) < 0 ? 'critical' : 'warning', projectId: r.project_id, entity: 'quotations', entityId: r.id, facts: [r.version, r.margin_pct],
        titleAr: n(r.margin_pct) < 0 ? `العرض ${r.number} أقل من التكلفة` : `هامش منخفض في العرض ${r.number}`,
        titleEn: n(r.margin_pct) < 0 ? `Quotation ${r.number} is below cost` : `Low margin on quotation ${r.number}`,
        detailAr: `الهامش ${r.margin_pct}% (الحد الأدنى المعتمد ${c.min_margin_pct}%). الإجمالي ${money(r.total)} والتكلفة ${money(r.cost)}.`,
        detailEn: `Margin ${r.margin_pct}% (minimum ${c.min_margin_pct}%). Total ${money(r.total)}, cost ${money(r.cost)}.`,
        evidence: { version: r.version, status: r.status, margin_pct: n(r.margin_pct), total: n(r.total), cost: n(r.cost), min_margin_pct: c.min_margin_pct },
      }),
    },
    {
      key: 'ep_cost_incomplete', perm: 'quotations.view',
      sql: `SELECT q.id, q.number, q.project_id, v.version, v.status FROM sp.quotation_versions v JOIN sp.quotations q ON q.id = v.quotation_id
            WHERE v.status IN ('pending_approval','approved','sent') AND NOT v.cost_complete`,
      make: (r) => ({
        severity: 'info', projectId: r.project_id, entity: 'quotations', entityId: r.id, facts: [r.version],
        titleAr: `تكلفة غير مكتملة في العرض ${r.number}`, titleEn: `Incomplete cost on quotation ${r.number}`,
        detailAr: 'بعض البنود بلا تكلفة، فلا يمكن الحكم على الربحية.', detailEn: 'Some lines have no cost, so profitability cannot be judged.', evidence: { version: r.version, status: r.status },
      }),
    },
    {
      key: 'ep_expiring', perm: 'quotations.view', params: (c) => [c.expiry_days],
      sql: `SELECT q.id, q.number, q.project_id, to_char(q.valid_until,'YYYY-MM-DD') vu, q.valid_until - sp.today() AS left_days, v.total
            FROM sp.quotations q JOIN sp.quotation_versions v ON v.quotation_id = q.id AND v.status = 'sent'
            WHERE q.valid_until IS NOT NULL AND q.valid_until - sp.today() <= $1`,
      make: (r) => ({
        severity: r.left_days < 0 ? 'warning' : 'info', projectId: r.project_id, entity: 'quotations', entityId: r.id, facts: [r.vu, r.left_days < 0],
        titleAr: r.left_days < 0 ? `انتهت صلاحية العرض ${r.number} دون رد` : `صلاحية العرض ${r.number} تنتهي خلال ${r.left_days} يوم`,
        titleEn: r.left_days < 0 ? `Quotation ${r.number} expired without an answer` : `Quotation ${r.number} expires in ${r.left_days} days`,
        detailAr: `صالح حتى ${r.vu}، بقيمة ${money(r.total)}. تواصل مع العميل.`, detailEn: `Valid until ${r.vu}, worth ${money(r.total)}. Contact the client.`,
        evidence: { valid_until: r.vu, days_left: r.left_days, total: n(r.total) },
        proposal: { action: 'create_task', payload: { projectId: r.project_id, title: `متابعة العميل بشأن العرض ${r.number} قبل انتهاء صلاحيته`, priority: 'high', dueInDays: 1 } },
      }),
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// 6. Procurement
// ---------------------------------------------------------------------------------------------
const procurement: Agent = {
  key: 'procurement', nameAr: 'مستشار المشتريات', nameEn: 'Procurement Advisor',
  roleAr: 'يتابع أوامر الشراء المتأخرة والمعلّقة وأداء الموردين.', roleEn: 'Follows late and pending purchase orders and supplier performance.',
  skillsAr: ['متابعة التوريد', 'تقييم الموردين', 'طلبات التسعير'], skillsEn: ['Delivery follow-up', 'Supplier evaluation', 'RFQ follow-up'],
  tools: ['purchase_orders.view', 'procurement.view'], proposes: [], defaults: { approval_days: 2, min_on_time_pct: 70 },
  rules: [
    {
      key: 'pr_po_overdue', perm: 'purchase_orders.view',
      sql: `SELECT po.id, po.number, po.project_id, to_char(po.expected_date,'YYYY-MM-DD') exp, sp.today() - po.expected_date AS late, ct.name AS supplier, po.total
            FROM sp.purchase_orders po JOIN sp.contacts ct ON ct.id = po.supplier_contact_id
            WHERE po.status IN ('approved','sent','partially_received') AND po.expected_date < sp.today()`,
      make: (r) => ({
        severity: r.late > 7 ? 'critical' : 'warning', projectId: r.project_id, entity: 'purchase_orders', entityId: r.id, facts: [r.exp],
        titleAr: `أمر الشراء ${r.number} متأخر ${r.late} يوماً`, titleEn: `Purchase order ${r.number} is ${r.late} days late`,
        detailAr: `المورد ${r.supplier}، التسليم المتوقع ${r.exp}، القيمة ${money(r.total)}. قد يؤخر ذلك التصنيع والتركيب.`,
        detailEn: `Supplier ${r.supplier}, expected ${r.exp}, value ${money(r.total)}. This may delay production and installation.`,
        evidence: { expected: r.exp, days_late: r.late, supplier: r.supplier, total: n(r.total) },
      }),
    },
    {
      key: 'pr_po_waiting_approval', perm: 'purchase_orders.view', params: (c) => [c.approval_days],
      sql: `SELECT po.id, po.number, po.project_id, (now()::date - po.submitted_at::date) AS waiting, po.total
            FROM sp.purchase_orders po WHERE po.status = 'pending_approval' AND po.submitted_at < now() - make_interval(days => $1::int)`,
      make: (r) => ({
        severity: 'info', projectId: r.project_id, entity: 'purchase_orders', entityId: r.id, facts: [r.number],
        titleAr: `أمر الشراء ${r.number} ينتظر الاعتماد منذ ${r.waiting} أيام`, titleEn: `Purchase order ${r.number} awaiting approval for ${r.waiting} days`,
        detailAr: `القيمة ${money(r.total)}. الاعتماد قرار بشري ولا يتخذه المجلس.`, detailEn: `Value ${money(r.total)}. Approval is a human decision; the council does not take it.`,
        evidence: { days_waiting: r.waiting, total: n(r.total) },
      }),
    },
    {
      key: 'pr_rfq_due', perm: 'procurement.view',
      sql: `SELECT r.id, r.number, r.title, r.project_id, to_char(r.due_date,'YYYY-MM-DD') due,
                   (SELECT count(*) FROM sp.rfq_suppliers s WHERE s.rfq_id = r.id AND s.status = 'responded')::int AS answered,
                   (SELECT count(*) FROM sp.rfq_suppliers s WHERE s.rfq_id = r.id)::int AS invited
            FROM sp.rfqs r WHERE r.status = 'sent' AND r.due_date < sp.today()`,
      make: (r) => ({
        severity: 'info', projectId: r.project_id, entity: 'rfqs', entityId: r.id, facts: [r.answered],
        titleAr: `طلب التسعير ${r.number} انتهى موعده`, titleEn: `RFQ ${r.number} is past its due date`,
        detailAr: `ردّ ${r.answered} من ${r.invited} موردين. قارن العروض وقرر الترسية.`, detailEn: `${r.answered} of ${r.invited} suppliers answered. Compare and decide.`,
        evidence: { answered: r.answered, invited: r.invited, due: r.due },
      }),
    },
    {
      key: 'pr_supplier_unreliable', perm: 'purchase_orders.view', params: (c) => [c.min_on_time_pct],
      sql: `WITH d AS (
              SELECT po.supplier_contact_id s, count(*) delivered,
                     count(*) FILTER (WHERE po.expected_date IS NOT NULL AND (SELECT max(x.created_at)::date FROM sp.stock_documents x WHERE x.po_id = po.id) <= po.expected_date) on_time
              FROM sp.purchase_orders po WHERE po.status IN ('received','closed') GROUP BY 1)
            SELECT ct.id, ct.name, d.delivered::int, d.on_time::int, round(100.0 * d.on_time / d.delivered)::int AS pct,
                   (SELECT count(*) FROM sp.purchase_orders o WHERE o.supplier_contact_id = ct.id AND o.status IN ('approved','sent','partially_received'))::int AS open_orders
            FROM d JOIN sp.contacts ct ON ct.id = d.s WHERE d.delivered >= 3 AND 100.0 * d.on_time / d.delivered < $1`,
      make: (r) => ({
        severity: r.open_orders > 0 ? 'warning' : 'info', entity: 'contacts', entityId: r.id, facts: [r.delivered, r.on_time],
        titleAr: `المورد ${r.name} يتأخر كثيراً`, titleEn: `Supplier ${r.name} is often late`,
        detailAr: `سلّم ${r.on_time} من ${r.delivered} أوامر في موعدها (${r.pct}%). لديه ${r.open_orders} أوامر مفتوحة؛ ادعُ موردين آخرين في طلبات التسعير القادمة.`,
        detailEn: `${r.on_time} of ${r.delivered} orders on time (${r.pct}%). ${r.open_orders} open orders; invite other suppliers to the next RFQs.`,
        evidence: { delivered: r.delivered, on_time: r.on_time, on_time_pct: r.pct, open_orders: r.open_orders },
      }),
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// 7. Inventory
// ---------------------------------------------------------------------------------------------
const inventory: Agent = {
  key: 'inventory', nameAr: 'مستشار المخزون', nameEn: 'Inventory Advisor',
  roleAr: 'يرصد النقص تحت حد الطلب والمخزون الراكد.', roleEn: 'Flags stock below the reorder level and slow-moving stock.',
  skillsAr: ['إعادة الطلب', 'اكتشاف الهدر والمخزون الراكد'], skillsEn: ['Reordering', 'Waste and dead-stock detection'],
  tools: ['inventory.view'], proposes: ['draft_reorder_po'], defaults: { dead_days: 120 },
  rules: [
    {
      key: 'inv_low_stock', perm: 'inventory.view',
      sql: `SELECT i.id, i.sku, i.name_ar, i.unit, i.supplier_contact_id, i.min_order_qty, ct.name AS supplier, w.id AS wh, w.code AS wh_code,
                   l.quantity, l.min_qty
            FROM sp.stock_levels l JOIN sp.items i ON i.id = l.item_id JOIN sp.warehouses w ON w.id = l.warehouse_id
            LEFT JOIN sp.contacts ct ON ct.id = i.supplier_contact_id
            WHERE l.min_qty > 0 AND l.quantity < l.min_qty AND i.is_active`,
      make: (r) => {
        const qty = Math.max(n(r.min_qty) * 2 - n(r.quantity), n(r.min_order_qty) || 0);
        return {
          severity: n(r.quantity) <= 0 ? 'critical' : 'warning', entity: 'items', entityId: r.id, facts: [r.wh, n(r.quantity), n(r.min_qty)],
          titleAr: `${r.sku} تحت حد إعادة الطلب في ${r.wh_code}`, titleEn: `${r.sku} is below its reorder level in ${r.wh_code}`,
          detailAr: `الرصيد ${n(r.quantity)} والحد الأدنى ${n(r.min_qty)}. ${r.supplier ? `يُقترح طلب ${qty} من ${r.supplier} (مسودة تحتاج اعتماداً).` : 'لا يوجد مورد مسجل للصنف.'}`,
          detailEn: `On hand ${n(r.quantity)}, minimum ${n(r.min_qty)}. ${r.supplier ? `Suggest ordering ${qty} from ${r.supplier} (a draft that still needs approval).` : 'No supplier is set for this item.'}`,
          evidence: { on_hand: n(r.quantity), min_qty: n(r.min_qty), suggested_qty: qty, warehouse: r.wh_code },
          proposal: r.supplier_contact_id ? { action: 'draft_reorder_po', payload: { supplierId: r.supplier_contact_id, warehouseId: r.wh, lines: [{ itemId: r.id, quantity: String(qty) }] } } : undefined,
        };
      },
    },
    {
      key: 'inv_dead_stock', perm: 'inventory.view', params: (c) => [c.dead_days],
      sql: `SELECT i.id, i.sku, w.code AS wh_code, l.quantity, l.avg_cost, round(l.quantity * coalesce(l.avg_cost, 0), 2) AS value,
                   (SELECT max(m.created_at)::date FROM sp.stock_movements m WHERE m.item_id = l.item_id AND m.warehouse_id = l.warehouse_id)::text AS last_move
            FROM sp.stock_levels l JOIN sp.items i ON i.id = l.item_id JOIN sp.warehouses w ON w.id = l.warehouse_id
            WHERE l.quantity > 0 AND NOT EXISTS (SELECT 1 FROM sp.stock_movements m WHERE m.item_id = l.item_id AND m.warehouse_id = l.warehouse_id
                                                 AND m.created_at > now() - make_interval(days => $1::int))`,
      make: (r, c) => ({
        severity: 'info', entity: 'items', entityId: r.id, facts: [r.wh_code, n(r.quantity), r.last_move],
        titleAr: `مخزون راكد: ${r.sku} في ${r.wh_code}`, titleEn: `Slow-moving stock: ${r.sku} in ${r.wh_code}`,
        detailAr: `لا حركة منذ أكثر من ${c.dead_days} يوماً (آخرها ${r.last_move ?? '—'}). الكمية ${n(r.quantity)} بقيمة ${money(r.value)}. فكّر في استخدامه في مشاريع قادمة.`,
        detailEn: `No movement for over ${c.dead_days} days (last ${r.last_move ?? '—'}). ${n(r.quantity)} units worth ${money(r.value)}. Consider using it in upcoming projects.`,
        evidence: { quantity: n(r.quantity), value: n(r.value), last_movement: r.last_move },
      }),
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// 8. Execution & installation
// ---------------------------------------------------------------------------------------------
const execution: Agent = {
  key: 'execution', nameAr: 'مستشار التنفيذ والتركيب', nameEn: 'Execution & Installation Advisor',
  roleAr: 'يتأكد من جاهزية التصنيع قبل مواعيد التركيب، ويتابع الزيارات المتأخرة والتسليم.', roleEn: 'Checks production readiness before installations, and follows late visits and handovers.',
  skillsAr: ['جاهزية التركيب', 'متابعة الفرق', 'متابعة محاضر التسليم'], skillsEn: ['Installation readiness', 'Team follow-up', 'Handover follow-up'],
  tools: ['execution.view'], proposes: ['create_task'], defaults: { readiness_days: 2, handover_days: 3 },
  rules: [
    {
      key: 'ex_job_not_ready', perm: 'execution.view', params: (c) => [c.readiness_days],
      sql: `SELECT j.id, j.number, j.project_id, p.code, j.starts_at, wo.number AS wo_number, wo.status AS wo_status, t.name AS team
            FROM sp.installation_jobs j JOIN sp.projects p ON p.id = j.project_id JOIN sp.teams t ON t.id = j.team_id
            JOIN sp.work_orders wo ON wo.id = j.work_order_id
            WHERE j.status = 'scheduled' AND j.starts_at < now() + make_interval(days => $1::int) AND j.starts_at > now() AND wo.status <> 'completed'`,
      make: (r) => ({
        severity: 'critical', projectId: r.project_id, entity: 'installation_jobs', entityId: r.id, facts: [r.starts_at, r.wo_status],
        titleAr: `التركيب ${r.number} قريب وأمر العمل غير مكتمل`, titleEn: `Installation ${r.number} is close but its work order is not complete`,
        detailAr: `الموعد ${new Date(r.starts_at).toISOString().slice(0, 16).replace('T', ' ')} (فريق ${r.team})، وأمر العمل ${r.wo_number} حالته ${r.wo_status}. أكّد الجاهزية أو أعد الجدولة.`,
        detailEn: `Starts ${new Date(r.starts_at).toISOString().slice(0, 16).replace('T', ' ')} (team ${r.team}); work order ${r.wo_number} is ${r.wo_status}. Confirm readiness or reschedule.`,
        evidence: { starts_at: r.starts_at, work_order: r.wo_number, work_order_status: r.wo_status },
        proposal: { action: 'create_task', payload: { projectId: r.project_id, title: `تأكيد جاهزية أمر العمل ${r.wo_number} قبل التركيب ${r.number}`, priority: 'urgent', dueInDays: 1 } },
      }),
    },
    {
      key: 'ex_job_overdue', perm: 'execution.view',
      sql: `SELECT j.id, j.number, j.project_id, j.status, j.ends_at, t.name AS team FROM sp.installation_jobs j JOIN sp.teams t ON t.id = j.team_id
            WHERE j.status IN ('scheduled','in_progress') AND j.ends_at < now() - interval '1 day'`,
      make: (r) => ({
        severity: 'warning', projectId: r.project_id, entity: 'installation_jobs', entityId: r.id, facts: [r.status],
        titleAr: `زيارة ${r.number} انتهى وقتها ولم تُغلق`, titleEn: `Visit ${r.number} ended but was not closed`,
        detailAr: `الحالة ${r.status} (فريق ${r.team}). سجّل الإنجاز أو سبب التأجيل.`, detailEn: `Status ${r.status} (team ${r.team}). Record completion or the reason for delay.`,
        evidence: { status: r.status, ended: r.ends_at },
      }),
    },
    {
      key: 'ex_handover_missing', perm: 'execution.view', params: (c) => [c.handover_days],
      sql: `SELECT j.id, j.number, j.project_id, p.code, (now()::date - j.completed_at::date) AS since
            FROM sp.installation_jobs j JOIN sp.projects p ON p.id = j.project_id
            WHERE j.status = 'completed' AND j.completed_at < now() - make_interval(days => $1::int)
              AND NOT EXISTS (SELECT 1 FROM sp.handovers h WHERE h.project_id = j.project_id AND h.status = 'signed')`,
      make: (r) => ({
        severity: 'warning', projectId: r.project_id, entity: 'installation_jobs', entityId: r.id, facts: [r.number],
        titleAr: `لا محضر تسليم موقّع لـ ${r.code}`, titleEn: `No signed handover for ${r.code}`,
        detailAr: `اكتمل التركيب ${r.number} منذ ${r.since} أيام. الضمان لا يبدأ قبل توقيع المحضر، والدفعة الختامية تتأخر.`,
        detailEn: `Installation ${r.number} was completed ${r.since} days ago. The warranty does not start, and the final payment waits, until it is signed.`,
        evidence: { days_since_completion: r.since },
      }),
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// 9. Financial controller
// ---------------------------------------------------------------------------------------------
const finance: Agent = {
  key: 'financial_controller', nameAr: 'المراقب المالي', nameEn: 'Financial Controller Advisor',
  roleAr: 'يراقب المستحقات المتأخرة، وتجاوز التكلفة، وفروقات فواتير الموردين.', roleEn: 'Watches overdue receivables, cost overruns and supplier invoice variances.',
  skillsAr: ['التحصيل', 'مراقبة التكلفة', 'مطابقة الفواتير'], skillsEn: ['Collections', 'Cost control', 'Invoice matching'],
  tools: ['finance.view', 'payments.view'], proposes: ['send_client_reminder'], defaults: { overrun_pct: 10, variance_pct: 2, critical_days: 30 },
  rules: [
    {
      key: 'fc_overdue_receivable', perm: 'finance.view',
      sql: `SELECT i.id, i.number, i.project_id, p.client_contact_id, ct.name AS client, to_char(i.due_date,'YYYY-MM-DD') due, sp.today() - i.due_date AS late, i.total,
                   i.total - sp.invoice_credited(i.id) - coalesce((SELECT sum(r.amount) FROM sp.receipts r WHERE r.invoice_id = i.id AND r.status = 'posted'), 0) AS balance
            FROM sp.invoices i JOIN sp.projects p ON p.id = i.project_id LEFT JOIN sp.contacts ct ON ct.id = p.client_contact_id
            WHERE i.kind = 'invoice' AND i.status = 'issued' AND i.due_date < sp.today()`,
      make: (r, c) => n(r.balance) <= 0 ? null : ({
        severity: r.late > c.critical_days ? 'critical' : 'warning', projectId: r.project_id, entity: 'invoices', entityId: r.id, facts: [n(r.balance)],
        titleAr: `الفاتورة ${r.number} متأخرة السداد ${r.late} يوماً`, titleEn: `Invoice ${r.number} is ${r.late} days overdue`,
        detailAr: `المتبقي ${money(r.balance)} من ${money(r.total)} على ${r.client ?? '—'}، وكانت مستحقة في ${r.due}.`,
        detailEn: `${money(r.balance)} of ${money(r.total)} outstanding from ${r.client ?? '—'}, due ${r.due}.`,
        evidence: { balance: n(r.balance), total: n(r.total), due_date: r.due, days_late: r.late },
        proposal: r.client_contact_id ? { action: 'send_client_reminder', payload: { contactId: r.client_contact_id, projectId: r.project_id,
          body: `تذكير ودي: الفاتورة ${r.number} بمبلغ متبقٍ ${money(r.balance)} ر.س. كانت مستحقة بتاريخ ${r.due}. نسعد بخدمتكم، ويمكنكم الاطلاع على تفاصيلها من البوابة.` } } : undefined,
      }),
    },
    {
      key: 'fc_cost_overrun', perm: 'finance.view', params: (c) => [c.overrun_pct],
      sql: `WITH q AS (SELECT q.project_id, max(v.cost) AS planned FROM sp.quotation_versions v JOIN sp.quotations q ON q.id = v.quotation_id
                     WHERE v.status = 'accepted' AND v.cost_complete GROUP BY q.project_id),
                 a AS (SELECT project_id, sum(subtotal) AS actual FROM sp.purchase_orders WHERE project_id IS NOT NULL AND status NOT IN ('draft','pending_approval','cancelled') GROUP BY project_id)
            SELECT p.id, p.code, q.planned, a.actual, round((a.actual - q.planned) / nullif(q.planned, 0) * 100, 1) AS over_pct
            FROM q JOIN a ON a.project_id = q.project_id JOIN sp.projects p ON p.id = q.project_id
            WHERE q.planned > 0 AND a.actual > q.planned * (1 + $1::numeric / 100)`,
      make: (r) => ({
        severity: n(r.over_pct) > 25 ? 'critical' : 'warning', projectId: r.id, entity: 'projects', entityId: r.id, facts: [n(r.actual)],
        titleAr: `تجاوز التكلفة في ${r.code} بنسبة ${r.over_pct}%`, titleEn: `Cost overrun of ${r.over_pct}% on ${r.code}`,
        detailAr: `التكلفة المقدرة في العرض المقبول ${money(r.planned)}، والمشتريات المعتمدة ${money(r.actual)} قبل الضريبة. راجع الكميات والأسعار والهدر.`,
        detailEn: `Planned cost in the accepted quotation ${money(r.planned)}; approved purchases ${money(r.actual)} before VAT. Review quantities, prices and waste.`,
        evidence: { planned_cost: n(r.planned), purchases: n(r.actual), overrun_pct: n(r.over_pct) },
      }),
    },
    {
      key: 'fc_supplier_variance', perm: 'finance.view', params: (c) => [c.variance_pct],
      sql: `SELECT si.id, si.supplier_ref, si.project_id, ct.name AS supplier, si.subtotal, si.received_value, si.variance,
                   round(abs(si.variance) / nullif(si.received_value, 0) * 100, 1) AS pct
            FROM sp.supplier_invoices si JOIN sp.contacts ct ON ct.id = si.supplier_contact_id
            WHERE si.status = 'draft' AND si.received_value > 0 AND abs(si.variance) / si.received_value * 100 > $1`,
      make: (r) => ({
        severity: 'warning', projectId: r.project_id, entity: 'supplier_invoices', entityId: r.id, facts: [n(r.variance)],
        titleAr: `فرق في فاتورة المورد ${r.supplier_ref}`, titleEn: `Variance on supplier invoice ${r.supplier_ref}`,
        detailAr: `${r.supplier}: الفاتورة ${money(r.subtotal)} مقابل قيمة المستلم ${money(r.received_value)} (فرق ${r.pct}%). لا تعتمدها قبل التسوية.`,
        detailEn: `${r.supplier}: invoiced ${money(r.subtotal)} against ${money(r.received_value)} received (${r.pct}% variance). Do not approve before it is reconciled.`,
        evidence: { invoiced: n(r.subtotal), received_value: n(r.received_value), variance: n(r.variance), variance_pct: n(r.pct) },
      }),
    },
    {
      key: 'fc_payment_pending', perm: 'payments.view',
      sql: `SELECT sp_.id, sp_.number, sp_.amount, (now()::date - sp_.requested_at::date) AS waiting, si.project_id
            FROM sp.supplier_payments sp_ JOIN sp.supplier_invoices si ON si.id = sp_.supplier_invoice_id
            WHERE sp_.status = 'pending' AND sp_.requested_at < now() - interval '3 days'`,
      make: (r) => ({
        severity: 'info', projectId: r.project_id, entity: 'supplier_payments', entityId: r.id, facts: [r.number],
        titleAr: `طلب الدفعة ${r.number} ينتظر الاعتماد منذ ${r.waiting} أيام`, titleEn: `Payment request ${r.number} awaiting approval for ${r.waiting} days`,
        detailAr: `المبلغ ${money(r.amount)}. الاعتماد والتنفيذ قرار بشري حصراً.`, detailEn: `Amount ${money(r.amount)}. Approving and paying are human decisions only.`,
        evidence: { amount: n(r.amount), days_waiting: r.waiting },
      }),
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// 10. Quality assurance
// ---------------------------------------------------------------------------------------------
const quality: Agent = {
  key: 'quality', nameAr: 'مستشار ضبط الجودة', nameEn: 'Quality Assurance Advisor',
  roleAr: 'يحلل الأعطال المتكررة والتقييمات المنخفضة ليجد أصل المشكلة.', roleEn: 'Analyses repeat faults and low ratings to find the root cause.',
  skillsAr: ['تحليل الأعطال', 'رضا العملاء', 'جودة الأصناف'], skillsEn: ['Fault analysis', 'Customer satisfaction', 'Item quality'],
  tools: ['warranty.view'], proposes: [], defaults: { window_days: 90 },
  rules: [
    {
      key: 'qa_repeat_faults', perm: 'warranty.view', params: (c) => [c.window_days],
      sql: `SELECT p.id, p.code, count(*)::int AS n, string_agg(DISTINCT m.category, '، ') AS cats
            FROM sp.maintenance_requests m JOIN sp.projects p ON p.id = m.project_id
            WHERE m.created_at > now() - make_interval(days => $1::int) AND m.status <> 'cancelled' GROUP BY p.id HAVING count(*) >= 2`,
      make: (r, c) => ({
        severity: r.n >= 3 ? 'critical' : 'warning', projectId: r.id, entity: 'projects', entityId: r.id, facts: [r.n],
        titleAr: `أعطال متكررة في ${r.code}`, titleEn: `Repeat faults on ${r.code}`,
        detailAr: `${r.n} طلبات صيانة خلال ${c.window_days} يوماً (${r.cats}). راجع جودة التركيب أو المواد.`,
        detailEn: `${r.n} maintenance requests in ${c.window_days} days (${r.cats}). Review installation or material quality.`,
        evidence: { requests: r.n, categories: r.cats },
      }),
    },
    {
      key: 'qa_low_rating', perm: 'warranty.view', params: (c) => [c.window_days],
      sql: `SELECT m.id, m.number, m.project_id, m.rating, m.rating_comment FROM sp.maintenance_requests m
            WHERE m.rating <= 2 AND m.rated_at > now() - make_interval(days => $1::int)`,
      make: (r) => ({
        severity: 'warning', projectId: r.project_id, entity: 'maintenance_requests', entityId: r.id, facts: [r.rating],
        titleAr: `تقييم منخفض (${r.rating}/5) للطلب ${r.number}`, titleEn: `Low rating (${r.rating}/5) on ${r.number}`,
        detailAr: `تعليق العميل: ${r.rating_comment ?? '—'}. اتصل بالعميل لمعرفة السبب.`, detailEn: `Client comment: ${r.rating_comment ?? '—'}. Call the client to understand why.`,
        evidence: { rating: r.rating, comment: r.rating_comment },
      }),
    },
    {
      key: 'qa_item_faults', perm: 'warranty.view',
      sql: `SELECT i.id, i.sku, i.name_ar, count(*)::int AS n, ct.name AS supplier FROM sp.maintenance_requests m JOIN sp.items i ON i.id = m.item_id
            LEFT JOIN sp.contacts ct ON ct.id = i.supplier_contact_id GROUP BY i.id, ct.name HAVING count(*) >= 2`,
      make: (r) => ({
        severity: 'info', entity: 'items', entityId: r.id, facts: [r.n],
        titleAr: `الصنف ${r.sku} يتكرر في الأعطال`, titleEn: `Item ${r.sku} appears in repeated faults`,
        detailAr: `استُبدل ${r.n} مرات في طلبات الصيانة${r.supplier ? ` (المورد ${r.supplier})` : ''}. ناقش الجودة مع المورد أو فكّر في بديل.`,
        detailEn: `Replaced ${r.n} times in maintenance${r.supplier ? ` (supplier ${r.supplier})` : ''}. Raise quality with the supplier or consider an alternative.`,
        evidence: { replacements: r.n, supplier: r.supplier },
      }),
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// 11. Contracts & risk
// ---------------------------------------------------------------------------------------------
const contracts: Agent = {
  key: 'contracts_risk', nameAr: 'مستشار العقود والمخاطر', nameEn: 'Contracts & Risk Advisor',
  roleAr: 'يكشف العمل بلا موافقة موثقة، والتنفيذ قبل الدفعة المقدمة، وغياب العقد.', roleEn: 'Detects work without a documented acceptance, execution before the deposit, and missing contracts.',
  skillsAr: ['تحليل المخاطر', 'التوثيق التعاقدي'], skillsEn: ['Risk analysis', 'Contract documentation'],
  tools: ['projects.view', 'quotations.view', 'finance.view', 'documents.view'], proposes: [], defaults: { deposit_days: 7 },
  rules: [
    {
      key: 'cr_work_without_acceptance', perm: 'projects.view',
      sql: `SELECT p.id, p.code, (SELECT count(*) FROM sp.work_orders w WHERE w.project_id = p.id AND w.status <> 'cancelled')::int AS wos
            FROM sp.projects p WHERE p.status = 'active'
              AND EXISTS (SELECT 1 FROM sp.work_orders w WHERE w.project_id = p.id AND w.status <> 'cancelled')
              AND NOT EXISTS (SELECT 1 FROM sp.quotations q JOIN sp.quotation_versions v ON v.quotation_id = q.id WHERE q.project_id = p.id AND v.status = 'accepted')`,
      make: (r) => ({
        severity: 'critical', projectId: r.id, entity: 'projects', entityId: r.id, facts: [r.wos],
        titleAr: `تنفيذ دون عرض سعر مقبول في ${r.code}`, titleEn: `Work without an accepted quotation on ${r.code}`,
        detailAr: `يوجد ${r.wos} أوامر عمل، ولا يوجد عرض مقبول من العميل. خطر خلاف على النطاق والسعر.`, detailEn: `${r.wos} work orders exist without a client-accepted quotation: a scope and price dispute risk.`,
        evidence: { work_orders: r.wos },
      }),
    },
    {
      key: 'cr_no_deposit', perm: 'finance.view', params: (c) => [c.deposit_days],
      sql: `SELECT p.id, p.code, q.number, to_char(v.decided_at,'YYYY-MM-DD') accepted, v.total, (now()::date - v.decided_at::date) AS since,
                   EXISTS (SELECT 1 FROM sp.work_orders w WHERE w.project_id = p.id AND w.status <> 'cancelled') AS has_work
            FROM sp.quotation_versions v JOIN sp.quotations q ON q.id = v.quotation_id JOIN sp.projects p ON p.id = q.project_id
            WHERE v.status = 'accepted' AND v.decided_at < now() - make_interval(days => $1::int) AND p.status = 'active'
              AND NOT EXISTS (SELECT 1 FROM sp.receipts r WHERE r.project_id = p.id AND r.status = 'posted')`,
      make: (r) => ({
        severity: r.has_work ? 'critical' : 'warning', projectId: r.id, entity: 'projects', entityId: r.id, facts: [r.has_work],
        titleAr: `لا دفعة مقدمة في ${r.code}`, titleEn: `No deposit received on ${r.code}`,
        detailAr: `قُبل العرض ${r.number} (${money(r.total)}) في ${r.accepted} منذ ${r.since} أيام ولم يُسجَّل أي تحصيل${r.has_work ? '، والتنفيذ بدأ' : ''}.`,
        detailEn: `Quotation ${r.number} (${money(r.total)}) was accepted on ${r.accepted}, ${r.since} days ago, with no money received${r.has_work ? ', and work has started' : ''}.`,
        evidence: { accepted_on: r.accepted, total: n(r.total), days: r.since, work_started: r.has_work },
      }),
    },
    {
      key: 'cr_no_contract_document', perm: 'documents.view',
      sql: `SELECT p.id, p.code, q.number FROM sp.quotation_versions v JOIN sp.quotations q ON q.id = v.quotation_id JOIN sp.projects p ON p.id = q.project_id
            WHERE v.status = 'accepted' AND p.status = 'active'
              AND NOT EXISTS (SELECT 1 FROM sp.files f WHERE f.project_id = p.id AND f.category = 'contract')`,
      make: (r) => ({
        severity: 'info', projectId: r.id, entity: 'projects', entityId: r.id, facts: [r.number],
        titleAr: `لا يوجد عقد مؤرشف لـ ${r.code}`, titleEn: `No contract on file for ${r.code}`,
        detailAr: `العرض ${r.number} مقبول. ارفع العقد الموقّع في تبويب المستندات.`, detailEn: `Quotation ${r.number} is accepted. Upload the signed contract in the Documents tab.`,
        evidence: { quotation: r.number },
      }),
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// 12. Customer experience
// ---------------------------------------------------------------------------------------------
const customer: Agent = {
  key: 'customer_experience', nameAr: 'مستشار تجربة العملاء', nameEn: 'Customer Experience Advisor',
  roleAr: 'يرصد الرسائل بلا رد، وطلبات الصيانة الطويلة، واستفسارات العملاء المعلّقة.', roleEn: 'Flags unanswered messages, long maintenance requests and open client queries.',
  skillsAr: ['سرعة الاستجابة', 'متابعة الشكاوى'], skillsEn: ['Responsiveness', 'Complaint follow-up'],
  tools: ['contacts.view', 'warranty.view', 'measurements.view'], proposes: ['create_task'], defaults: { reply_hours: 24, maintenance_days: 7 },
  rules: [
    {
      key: 'cx_unanswered_message', perm: 'contacts.view', params: (c) => [c.reply_hours],
      sql: `SELECT DISTINCT ON (m.contact_id) m.id, m.contact_id, ct.name, m.body, m.created_at, m.project_id,
                   round(extract(epoch FROM now() - m.created_at) / 3600)::int AS hours
            FROM sp.portal_messages m JOIN sp.contacts ct ON ct.id = m.contact_id
            WHERE NOT EXISTS (SELECT 1 FROM sp.portal_messages x WHERE x.contact_id = m.contact_id AND x.created_at > m.created_at)
              AND m.direction = 'from_contact' AND m.created_at < now() - make_interval(hours => $1::int)
            ORDER BY m.contact_id, m.created_at DESC`,
      make: (r) => ({
        severity: r.hours > 72 ? 'critical' : 'warning', projectId: r.project_id, entity: 'portal_messages', entityId: r.id, facts: [r.id],
        titleAr: `رسالة ${r.name} بلا رد منذ ${r.hours} ساعة`, titleEn: `Message from ${r.name} unanswered for ${r.hours} hours`,
        detailAr: `«${String(r.body).slice(0, 160)}»`, detailEn: `“${String(r.body).slice(0, 160)}”`,
        evidence: { hours_waiting: r.hours, contact: r.name },
        proposal: r.project_id ? { action: 'create_task', payload: { projectId: r.project_id, title: `الرد على رسالة ${r.name}`, priority: 'urgent', dueInDays: 0 } } : undefined,
      }),
    },
    {
      key: 'cx_maintenance_slow', perm: 'warranty.view', params: (c) => [c.maintenance_days],
      sql: `SELECT m.id, m.number, m.title, m.project_id, m.status, (now()::date - m.created_at::date) AS age
            FROM sp.maintenance_requests m WHERE m.status IN ('open','scheduled') AND m.created_at < now() - make_interval(days => $1::int)`,
      make: (r) => ({
        severity: r.age > 14 ? 'critical' : 'warning', projectId: r.project_id, entity: 'maintenance_requests', entityId: r.id, facts: [r.status],
        titleAr: `طلب الصيانة ${r.number} مفتوح منذ ${r.age} يوماً`, titleEn: `Maintenance request ${r.number} open for ${r.age} days`,
        detailAr: `«${r.title}» — الحالة ${r.status}.`, detailEn: `“${r.title}” — status ${r.status}.`, evidence: { age_days: r.age, status: r.status },
      }),
    },
    {
      key: 'cx_measurement_query', perm: 'measurements.view',
      sql: `SELECT a.id, a.project_id, p.code, a.note, a.ref_version, a.decided_at FROM sp.customer_approvals a JOIN sp.projects p ON p.id = a.project_id
            WHERE a.subject = 'measurements' AND a.decision = 'rejected'
              AND NOT EXISTS (SELECT 1 FROM sp.customer_approvals b WHERE b.project_id = a.project_id AND b.subject = 'measurements' AND b.decided_at > a.decided_at)
              AND NOT EXISTS (SELECT 1 FROM sp.measurement_sets m WHERE m.project_id = a.project_id AND m.version > a.ref_version)`,
      make: (r) => ({
        severity: 'warning', projectId: r.project_id, entity: 'projects', entityId: r.project_id, facts: [r.id],
        titleAr: `استفسار العميل على قياسات ${r.code} لم يُعالج`, titleEn: `Client query on the measurements of ${r.code} is open`,
        detailAr: `ملاحظة العميل: «${r.note ?? ''}». لم يصدر إصدار قياسات جديد بعدها.`, detailEn: `Client note: “${r.note ?? ''}”. No new measurement version since.`,
        evidence: { version: r.ref_version, note: r.note },
      }),
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// 13. Business development
// ---------------------------------------------------------------------------------------------
const business: Agent = {
  key: 'business_development', nameAr: 'مستشار تطوير الأعمال', nameEn: 'Business Development Advisor',
  roleAr: 'يقيس نسبة الفوز بالعروض وقيمة الفرص المفتوحة وأسباب الرفض.', roleEn: 'Measures win rate, open pipeline value and reasons for losing.',
  skillsAr: ['تحليل المبيعات', 'أسباب الخسارة'], skillsEn: ['Sales analysis', 'Loss reasons'],
  tools: ['quotations.view'], proposes: [], defaults: { window_days: 90 },
  rules: [
    {
      key: 'bd_win_rate', perm: 'quotations.view', params: (c) => [c.window_days],
      sql: `SELECT count(*) FILTER (WHERE status = 'accepted')::int AS won, count(*) FILTER (WHERE status = 'rejected')::int AS lost,
                   coalesce(sum(total) FILTER (WHERE status = 'accepted'), 0) AS won_value,
                   string_agg(decision_note, ' · ') FILTER (WHERE status = 'rejected' AND decision_note IS NOT NULL) AS reasons
            FROM sp.quotation_versions WHERE status IN ('accepted','rejected') AND decided_at > now() - make_interval(days => $1::int)
            HAVING count(*) >= 3`,
      make: (r, c) => {
        const pct = Math.round((r.won / (r.won + r.lost)) * 100);
        return {
          severity: pct < 30 ? 'warning' : 'info', facts: [r.won, r.lost],
          titleAr: `نسبة الفوز بالعروض ${pct}% خلال ${c.window_days} يوماً`, titleEn: `Quotation win rate ${pct}% over ${c.window_days} days`,
          detailAr: `مقبول ${r.won} (${money(r.won_value)}) ومرفوض ${r.lost}.${r.reasons ? ` أسباب الرفض: ${String(r.reasons).slice(0, 250)}` : ''}`,
          detailEn: `${r.won} won (${money(r.won_value)}), ${r.lost} lost.${r.reasons ? ` Reasons: ${String(r.reasons).slice(0, 250)}` : ''}`,
          evidence: { won: r.won, lost: r.lost, win_rate_pct: pct, won_value: n(r.won_value) },
        };
      },
    },
    {
      key: 'bd_pipeline', perm: 'quotations.view',
      sql: `SELECT count(*)::int AS n, coalesce(sum(v.total), 0) AS value FROM sp.quotation_versions v WHERE v.status = 'sent' HAVING count(*) > 0`,
      make: (r) => ({
        severity: 'info', facts: [r.n, n(r.value)],
        titleAr: `${r.n} عروض مرسلة بانتظار قرار العملاء`, titleEn: `${r.n} quotations awaiting the client's decision`,
        detailAr: `قيمتها ${money(r.value)}. المتابعة المنتظمة ترفع نسبة الفوز.`, detailEn: `Worth ${money(r.value)}. Regular follow-up raises the win rate.`,
        evidence: { quotations: r.n, value: n(r.value) },
      }),
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// 14. Technical architecture (data quality of the tenant's setup)
// ---------------------------------------------------------------------------------------------
const technical: Agent = {
  key: 'technical_architecture', nameAr: 'مستشار البنية التقنية وجودة البيانات', nameEn: 'Technical Architecture Advisor',
  roleAr: 'يكتشف نقص البيانات الأساسية الذي يضعف الحسابات والتقارير.', roleEn: 'Finds gaps in master data that weaken calculations and reports.',
  skillsAr: ['جودة البيانات', 'اكتشاف التكرار'], skillsEn: ['Data quality', 'Duplicate detection'],
  tools: ['catalog.view', 'contacts.view', 'projects.view'], proposes: [], defaults: {},
  rules: [
    {
      key: 'ta_items_without_cost', perm: 'catalog.view',
      sql: `SELECT count(*)::int AS n, string_agg(sku, '، ' ORDER BY sku) AS skus FROM sp.items WHERE is_active AND kind <> 'service' AND coalesce(cost_price, 0) = 0 HAVING count(*) > 0`,
      make: (r) => ({
        severity: 'warning', facts: [r.n],
        titleAr: `${r.n} أصناف نشطة بلا سعر تكلفة`, titleEn: `${r.n} active items without a cost price`,
        detailAr: `الهامش والربحية لن تُحسب بدقة: ${String(r.skus).slice(0, 200)}`, detailEn: `Margins and profitability cannot be computed exactly: ${String(r.skus).slice(0, 200)}`,
        evidence: { items: r.n },
      }),
    },
    {
      key: 'ta_duplicate_contacts', perm: 'contacts.view',
      sql: `SELECT regexp_replace(phone, '\\D', '', 'g') AS ph, count(*)::int AS n, string_agg(name, '، ') AS names
            FROM sp.contacts WHERE phone IS NOT NULL AND is_active GROUP BY 1 HAVING count(*) > 1`,
      make: (r) => ({
        severity: 'info', facts: [r.ph, r.n],
        titleAr: `جهات اتصال مكررة بنفس الهاتف`, titleEn: `Duplicate contacts with the same phone`,
        detailAr: `${r.n} سجلات: ${r.names}. الدمج يمنع تشتت السجل والمستحقات.`, detailEn: `${r.n} records: ${r.names}. Merging keeps history and balances together.`,
        evidence: { records: r.n },
      }),
    },
    {
      key: 'ta_project_without_client', perm: 'projects.view',
      sql: `SELECT p.id, p.code FROM sp.projects p WHERE p.status = 'active' AND p.client_contact_id IS NULL`,
      make: (r) => ({
        severity: 'info', projectId: r.id, entity: 'projects', entityId: r.id, facts: [],
        titleAr: `المشروع ${r.code} بلا عميل`, titleEn: `Project ${r.code} has no client`,
        detailAr: 'لا يمكن إصدار عرض أو فاتورة أو منح وصول للبوابة دون عميل.', detailEn: 'No quotation, invoice or portal access is possible without a client.', evidence: {},
      }),
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// 15. Security & governance
// ---------------------------------------------------------------------------------------------
const security: Agent = {
  key: 'security_governance', nameAr: 'مستشار الأمن والحوكمة', nameEn: 'Security & Governance Advisor',
  roleAr: 'يراجع حماية الحسابات ذات الصلاحيات العالية والنشاط المريب.', roleEn: 'Reviews protection of privileged accounts and suspicious activity.',
  skillsAr: ['الحسابات المميزة', 'التحقق الثنائي', 'الحسابات الخاملة'], skillsEn: ['Privileged accounts', 'Two-factor authentication', 'Dormant accounts'],
  tools: ['users.view', 'audit_log.view'], proposes: [], defaults: { dormant_days: 60, max_admins: 3 },
  rules: [
    {
      key: 'sg_admin_without_mfa', perm: 'users.view',
      sql: `SELECT u.id, u.full_name, u.email FROM sp.role_assignments ra JOIN sp.roles r ON r.id = ra.role_id JOIN sp.memberships m ON m.id = ra.membership_id
            JOIN sp.users u ON u.id = m.user_id WHERE r.key = 'tenant_admin' AND m.is_active AND u.is_active AND NOT u.mfa_enabled`,
      make: (r) => ({
        severity: 'critical', entity: 'users', entityId: r.id, facts: [],
        titleAr: `مدير النظام ${r.full_name} بلا تحقق ثنائي`, titleEn: `Administrator ${r.full_name} has no two-factor authentication`,
        detailAr: 'حساب بصلاحيات كاملة تحميه كلمة مرور فقط. فعّل التحقق الثنائي من «حسابي».', detailEn: 'A full-access account protected by a password only. Enable 2FA from “My account”.',
        evidence: { email: String(r.email) },
      }),
    },
    {
      key: 'sg_locked_or_failing', perm: 'users.view',
      sql: `SELECT u.id, u.full_name, u.failed_logins, u.locked_until FROM sp.memberships m JOIN sp.users u ON u.id = m.user_id
            WHERE m.is_active AND (u.failed_logins >= 3 OR u.locked_until > now())`,
      make: (r) => ({
        severity: 'warning', entity: 'users', entityId: r.id, facts: [r.failed_logins, !!r.locked_until],
        titleAr: `محاولات دخول فاشلة على حساب ${r.full_name}`, titleEn: `Failed sign-ins on ${r.full_name}'s account`,
        detailAr: `${r.failed_logins} محاولات فاشلة متتالية${r.locked_until ? '، والحساب مقفل مؤقتاً' : ''}. تحقق من صاحب الحساب.`,
        detailEn: `${r.failed_logins} consecutive failures${r.locked_until ? ', the account is temporarily locked' : ''}. Check with the user.`,
        evidence: { failed_logins: r.failed_logins, locked: !!r.locked_until },
      }),
    },
    {
      key: 'sg_dormant_accounts', perm: 'users.view', params: (c) => [c.dormant_days],
      sql: `SELECT u.id, u.full_name, (SELECT max(a.occurred_at)::date FROM sp.audit_log a WHERE a.action = 'login' AND a.actor_user_id = u.id)::text AS last_login
            FROM sp.memberships m JOIN sp.users u ON u.id = m.user_id
            WHERE m.is_active AND m.kind = 'staff' AND m.created_at < now() - make_interval(days => $1::int)
              AND NOT EXISTS (SELECT 1 FROM sp.audit_log a WHERE a.action = 'login' AND a.actor_user_id = u.id AND a.occurred_at > now() - make_interval(days => $1::int))`,
      make: (r, c) => ({
        severity: 'info', entity: 'users', entityId: r.id, facts: [r.last_login],
        titleAr: `حساب خامل: ${r.full_name}`, titleEn: `Dormant account: ${r.full_name}`,
        detailAr: `لا دخول منذ أكثر من ${c.dormant_days} يوماً (آخر دخول ${r.last_login ?? '—'}). أوقف الحساب إن لم يعد مستخدماً (قرار بشري).`,
        detailEn: `No sign-in for over ${c.dormant_days} days (last ${r.last_login ?? '—'}). Deactivate it if no longer used (a human decision).`,
        evidence: { last_login: r.last_login },
      }),
    },
    {
      key: 'sg_many_admins', perm: 'users.view', params: (c) => [c.max_admins],
      sql: `SELECT count(DISTINCT ra.membership_id)::int AS n FROM sp.role_assignments ra JOIN sp.roles r ON r.id = ra.role_id JOIN sp.memberships m ON m.id = ra.membership_id
            WHERE r.key = 'tenant_admin' AND m.is_active HAVING count(DISTINCT ra.membership_id) > $1`,
      make: (r, c) => ({
        severity: 'warning', facts: [r.n],
        titleAr: `${r.n} مديري نظام`, titleEn: `${r.n} administrators`,
        detailAr: `أكثر من ${c.max_admins}. مبدأ أقل صلاحية يقتضي حصر الصلاحيات الكاملة.`, detailEn: `More than ${c.max_admins}. Least privilege means few full-access accounts.`,
        evidence: { administrators: r.n },
      }),
    },
  ],
};

// ---------------------------------------------------------------------------------------------
// 1. Chief orchestrator (no rules of its own: runs the others, ranks, detects cross-agent patterns, summarises)
// ---------------------------------------------------------------------------------------------
export const ORCHESTRATOR = {
  key: 'orchestrator', nameAr: 'كبير المستشارين (المنسّق)', nameEn: 'Chief AI Orchestrator',
  roleAr: 'يدير المجلس: يختار الوكلاء المسموح بهم لطالب الاستشارة، ويرتّب النتائج حسب الخطورة، ويربط المؤشرات المتعددة على نفس المشروع، ويعدّ الملخص التنفيذي.',
  roleEn: 'Runs the council: picks the agents the requester may use, ranks findings by severity, links signals on the same project, and writes the executive summary.',
  skillsAr: ['التنسيق', 'ترتيب الأولويات', 'الملخص التنفيذي', 'ربط المخاطر'], skillsEn: ['Orchestration', 'Prioritisation', 'Executive summary', 'Risk correlation'],
  tools: ['ai_council.view'], proposes: [] as ActionKey[],
};

export const AGENTS: Agent[] = [projectManagement, interiorDesign, measurement, pricing, procurement, inventory, execution, finance, quality, contracts, customer, business, technical, security];
export const AGENT_KEYS = [ORCHESTRATOR.key, ...AGENTS.map((a) => a.key)];
