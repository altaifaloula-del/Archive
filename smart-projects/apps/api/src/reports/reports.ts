/**
 * Report registry. Every report is one SQL query over the tenant's records, run under row-level security, with
 * project rows limited to the projects the user may see for the report's permission. The same rows feed the screen,
 * CSV, Excel and the printed (PDF) version, so they always agree. Parameters: $1 from, $2 to (dates), $3 project.
 */
export type ColType = 'text' | 'int' | 'number' | 'money' | 'pct' | 'date';
export interface Col { key: string; ar: string; en: string; type: ColType; total?: boolean; values?: Record<string, [string, string]> }

/** Stored codes shown as words, the same on screen, CSV, Excel and paper. */
const PROJECT_STATUS = { active: ['نشط', 'Active'], on_hold: ['متوقف مؤقتاً', 'On hold'], closed: ['مغلق', 'Closed'], cancelled: ['ملغى', 'Cancelled'] } as Record<string, [string, string]>;
const MEASURE_STATUS = { draft: ['مسودة', 'Draft'], submitted: ['بانتظار الاعتماد', 'Submitted'], approved: ['معتمدة', 'Approved'] } as Record<string, [string, string]>;
const QUOTE_STATUS = { draft: ['مسودة', 'Draft'], pending_approval: ['بانتظار الاعتماد', 'Pending approval'], approved: ['معتمد', 'Approved'], sent: ['مرسل', 'Sent'],
  accepted: ['مقبول', 'Accepted'], rejected: ['مرفوض', 'Rejected'], superseded: ['مستبدل', 'Superseded'] } as Record<string, [string, string]>;
const PO_STATUS = { draft: ['مسودة', 'Draft'], pending_approval: ['بانتظار الاعتماد', 'Pending approval'], approved: ['معتمد', 'Approved'], sent: ['مرسل للمورد', 'Sent'],
  partially_received: ['مستلم جزئياً', 'Partially received'], received: ['مستلم', 'Received'], closed: ['مغلق', 'Closed'], cancelled: ['ملغى', 'Cancelled'] } as Record<string, [string, string]>;
const JOB_STATUS = { scheduled: ['مجدولة', 'Scheduled'], in_progress: ['جارية', 'In progress'], completed: ['منجزة', 'Completed'], cancelled: ['ملغاة', 'Cancelled'] } as Record<string, [string, string]>;
const INVOICE_KIND = { invoice: ['فاتورة', 'Invoice'], credit_note: ['إشعار دائن', 'Credit note'] } as Record<string, [string, string]>;
export interface Report {
  key: string; group: string; ar: string; en: string; descAr: string; descEn: string;
  /** Data permission (project-scoped where the rows belong to projects). */
  perm: string;
  /** True when every row is a project's row and is filtered per project; false for tenant-wide data (checked tenant-wide). */
  projectScoped: boolean;
  dateLabelAr?: string; dateLabelEn?: string;
  landscape?: boolean;
  /** The query takes $4: whether the user may see costs (finance.view or catalog.edit). */
  costs?: boolean;
  cols: Col[];
  sql: string;
}

const F = (dateExpr: string) => `($1::date IS NULL OR ${dateExpr} >= $1::date) AND ($2::date IS NULL OR ${dateExpr} <= $2::date)`;
const P = (projExpr: string) => `($3::uuid IS NULL OR ${projExpr} = $3::uuid)`;
const SEE = (perm: string, projExpr: string) => `${projExpr} IN (SELECT sp.visible_projects('${perm}'))`;

export const REPORTS: Report[] = [
  {
    key: 'projects', group: 'projects', ar: 'تقرير المشاريع', en: 'Projects report', perm: 'projects.view', projectScoped: true,
    descAr: 'حالة كل مشروع ومرحلته ومواعيده والمهام المفتوحة والمتأخرة.', descEn: 'Status, stage, dates, open and overdue tasks of every project.',
    dateLabelAr: 'تاريخ الإنشاء', dateLabelEn: 'Created', landscape: true,
    cols: [
      { key: 'code', ar: 'الرمز', en: 'Code', type: 'text' }, { key: 'name', ar: 'المشروع', en: 'Project', type: 'text' },
      { key: 'client', ar: 'العميل', en: 'Client', type: 'text' }, { key: 'stage', ar: 'المرحلة', en: 'Stage', type: 'text' },
      { key: 'status', ar: 'الحالة', en: 'Status', type: 'text', values: PROJECT_STATUS }, { key: 'start_date', ar: 'البداية', en: 'Start', type: 'date' },
      { key: 'due_date', ar: 'التسليم', en: 'Due', type: 'date' }, { key: 'days_late', ar: 'أيام التأخير', en: 'Days late', type: 'int', total: false },
      { key: 'open_tasks', ar: 'مهام مفتوحة', en: 'Open tasks', type: 'int', total: true }, { key: 'overdue_tasks', ar: 'مهام متأخرة', en: 'Overdue tasks', type: 'int', total: true },
    ],
    sql: `SELECT p.code, p.name, ct.name AS client,
            coalesce((SELECT s->>'name_ar' FROM jsonb_array_elements(pt.default_stages) s WHERE s->>'key' = p.stage_key LIMIT 1), p.stage_key) AS stage,
            p.status, p.start_date, p.due_date,
            CASE WHEN p.status = 'active' AND p.due_date < sp.today() THEN sp.today() - p.due_date END AS days_late,
            (SELECT count(*) FROM sp.tasks t WHERE t.project_id = p.id AND t.status <> 'done')::int AS open_tasks,
            (SELECT count(*) FROM sp.tasks t WHERE t.project_id = p.id AND t.status <> 'done' AND t.due_date < sp.today())::int AS overdue_tasks
          FROM sp.projects p JOIN sp.project_types pt ON pt.id = p.project_type_id LEFT JOIN sp.contacts ct ON ct.id = p.client_contact_id
          WHERE ${F('p.created_at::date')} AND ${P('p.id')} AND ${SEE('projects.view', 'p.id')} ORDER BY p.code`,
  },
  {
    key: 'measurements', group: 'measurements', ar: 'تقرير القياسات', en: 'Measurements report', perm: 'measurements.view', projectScoped: true,
    descAr: 'عدد الفتحات والمقاسات الإجمالية وحالة اعتماد القياسات لكل مشروع.', descEn: 'Openings, total sizes and approval status of the measurements per project.',
    dateLabelAr: 'تاريخ الاعتماد', dateLabelEn: 'Approved',
    cols: [
      { key: 'code', ar: 'المشروع', en: 'Project', type: 'text' }, { key: 'status', ar: 'حالة القياسات', en: 'Status', type: 'text', values: MEASURE_STATUS },
      { key: 'version', ar: 'الإصدار', en: 'Version', type: 'int' }, { key: 'approved_at', ar: 'اعتُمدت في', en: 'Approved on', type: 'date' },
      { key: 'openings', ar: 'الفتحات', en: 'Openings', type: 'int', total: true }, { key: 'pieces', ar: 'القطع', en: 'Pieces', type: 'int', total: true },
      { key: 'width_m', ar: 'مجموع العرض (م)', en: 'Total width (m)', type: 'number', total: true }, { key: 'area_m2', ar: 'المساحة (م²)', en: 'Area (m²)', type: 'number', total: true },
    ],
    sql: `SELECT p.code || ' — ' || p.name AS code, coalesce(m.status, 'draft') AS status, m.version, m.approved_at::date AS approved_at,
            count(o.id)::int AS openings, coalesce(sum(o.quantity), 0)::int AS pieces,
            round(coalesce(sum(o.width_mm * o.quantity), 0) / 1000.0, 2) AS width_m,
            round(coalesce(sum(o.width_mm::numeric * o.height_mm * o.quantity), 0) / 1000000.0, 2) AS area_m2
          FROM sp.projects p LEFT JOIN sp.measurement_sets m ON m.project_id = p.id LEFT JOIN sp.openings o ON o.project_id = p.id
          WHERE ($1::date IS NULL OR m.approved_at::date >= $1::date) AND ($2::date IS NULL OR m.approved_at::date <= $2::date) AND ${P('p.id')}
            AND ${SEE('measurements.view', 'p.id')}
          GROUP BY p.id, m.status, m.version, m.approved_at HAVING count(o.id) > 0 ORDER BY p.code`,
  },
  {
    key: 'quantities', group: 'measurements', ar: 'تقرير الكميات', en: 'Quantities report', perm: 'quotations.view', projectScoped: true,
    descAr: 'الكميات المطلوبة لكل صنف من آخر إصدار لعروض الأسعار غير الملغاة، مجمّعة بالوحدة.', descEn: 'Quantities per item from the latest version of every live quotation, by unit.',
    dateLabelAr: 'تاريخ العرض', dateLabelEn: 'Quotation date',
    cols: [
      { key: 'item', ar: 'الصنف / البند', en: 'Item / line', type: 'text' }, { key: 'unit', ar: 'الوحدة', en: 'Unit', type: 'text' },
      { key: 'quantity', ar: 'الكمية', en: 'Quantity', type: 'number', total: false }, { key: 'projects', ar: 'عدد المشاريع', en: 'Projects', type: 'int' },
      { key: 'accepted_qty', ar: 'منها في عروض مقبولة', en: 'In accepted quotations', type: 'number' },
    ],
    sql: `WITH v AS (SELECT DISTINCT ON (q.id) q.id AS qid, q.project_id, v.id, v.status FROM sp.quotations q JOIN sp.quotation_versions v ON v.quotation_id = q.id
                   WHERE ${F('q.created_at::date')} AND ${P('q.project_id')} AND ${SEE('quotations.view', 'q.project_id')} ORDER BY q.id, v.version DESC)
          SELECT coalesce(i.sku || ' — ' || i.name_ar, l.description) AS item, l.unit, round(sum(l.quantity), 3) AS quantity,
                 count(DISTINCT v.project_id)::int AS projects, round(sum(l.quantity) FILTER (WHERE v.status = 'accepted'), 3) AS accepted_qty
          FROM v JOIN sp.quotation_lines l ON l.version_id = v.id LEFT JOIN sp.items i ON i.id = l.item_id
          WHERE v.status NOT IN ('rejected','superseded') GROUP BY 1, 2 ORDER BY 1`,
  },
  {
    key: 'quotations', group: 'sales', ar: 'تقرير عروض الأسعار', en: 'Quotations report', perm: 'quotations.view', projectScoped: true,
    descAr: 'كل عرض بآخر إصدار وحالته وقيمته وتواريخ الإرسال والقرار.', descEn: 'Every quotation at its latest version: status, value, sent and decision dates.',
    dateLabelAr: 'تاريخ العرض', dateLabelEn: 'Quotation date', landscape: true,
    cols: [
      { key: 'number', ar: 'الرقم', en: 'Number', type: 'text' }, { key: 'project', ar: 'المشروع', en: 'Project', type: 'text' },
      { key: 'client', ar: 'العميل', en: 'Client', type: 'text' }, { key: 'version', ar: 'الإصدار', en: 'Version', type: 'int' },
      { key: 'status', ar: 'الحالة', en: 'Status', type: 'text', values: QUOTE_STATUS }, { key: 'sent_at', ar: 'أُرسل', en: 'Sent', type: 'date' },
      { key: 'decided_at', ar: 'القرار', en: 'Decided', type: 'date' }, { key: 'taxable', ar: 'قبل الضريبة', en: 'Before VAT', type: 'money', total: true },
      { key: 'total', ar: 'الإجمالي', en: 'Total', type: 'money', total: true },
    ],
    sql: `SELECT DISTINCT ON (q.id) q.number, p.code AS project, ct.name AS client, v.version, v.status, v.sent_at::date AS sent_at, v.decided_at::date AS decided_at, v.taxable, v.total
          FROM sp.quotations q JOIN sp.quotation_versions v ON v.quotation_id = q.id JOIN sp.projects p ON p.id = q.project_id LEFT JOIN sp.contacts ct ON ct.id = q.client_contact_id
          WHERE ${F('q.created_at::date')} AND ${P('q.project_id')} AND ${SEE('quotations.view', 'q.project_id')} ORDER BY q.id, v.version DESC`,
  },
  {
    key: 'purchasing', group: 'procurement', ar: 'تقرير المشتريات', en: 'Purchasing report', perm: 'purchase_orders.view', projectScoped: false,
    descAr: 'أوامر الشراء: المورد والحالة والقيمة ونسبة الاستلام والتأخير.', descEn: 'Purchase orders: supplier, status, value, received share and delays.',
    dateLabelAr: 'تاريخ الأمر', dateLabelEn: 'Order date', landscape: true,
    cols: [
      { key: 'number', ar: 'الرقم', en: 'Number', type: 'text' }, { key: 'supplier', ar: 'المورد', en: 'Supplier', type: 'text' },
      { key: 'project', ar: 'المشروع', en: 'Project', type: 'text' }, { key: 'status', ar: 'الحالة', en: 'Status', type: 'text', values: PO_STATUS },
      { key: 'expected_date', ar: 'التسليم المتوقع', en: 'Expected', type: 'date' }, { key: 'days_late', ar: 'أيام التأخير', en: 'Days late', type: 'int' },
      { key: 'received_pct', ar: 'المستلم %', en: 'Received %', type: 'pct' }, { key: 'subtotal', ar: 'قبل الضريبة', en: 'Before VAT', type: 'money', total: true },
      { key: 'total', ar: 'الإجمالي', en: 'Total', type: 'money', total: true },
    ],
    sql: `SELECT po.number, ct.name AS supplier, p.code AS project, po.status, po.expected_date,
            CASE WHEN po.status IN ('approved','sent','partially_received') AND po.expected_date < sp.today() THEN sp.today() - po.expected_date END AS days_late,
            (SELECT round(100 * sum(least(l.received_qty, l.quantity)) / nullif(sum(l.quantity), 0), 1) FROM sp.purchase_order_lines l WHERE l.po_id = po.id) AS received_pct,
            po.subtotal, po.total
          FROM sp.purchase_orders po JOIN sp.contacts ct ON ct.id = po.supplier_contact_id LEFT JOIN sp.projects p ON p.id = po.project_id
          WHERE ${F('po.created_at::date')} AND ${P('po.project_id')} AND po.status <> 'cancelled' ORDER BY po.created_at`,
  },
  {
    key: 'inventory', group: 'procurement', ar: 'تقرير المخزون', en: 'Inventory report', perm: 'inventory.view', projectScoped: false, costs: true,
    descAr: 'الرصيد لكل صنف ومستودع وحد إعادة الطلب، والقيمة بمتوسط التكلفة لمن يرى التكاليف.', descEn: 'On hand per item and warehouse, reorder point, and value at average cost for those who see costs.',
    cols: [
      { key: 'sku', ar: 'الرمز', en: 'SKU', type: 'text' }, { key: 'item', ar: 'الصنف', en: 'Item', type: 'text' }, { key: 'warehouse', ar: 'المستودع', en: 'Warehouse', type: 'text' },
      { key: 'unit', ar: 'الوحدة', en: 'Unit', type: 'text' }, { key: 'quantity', ar: 'الرصيد', en: 'On hand', type: 'number' },
      { key: 'min_qty', ar: 'حد إعادة الطلب', en: 'Reorder point', type: 'number' }, { key: 'below_min', ar: 'تحت الحد', en: 'Below', type: 'text' },
      { key: 'avg_cost', ar: 'متوسط التكلفة', en: 'Average cost', type: 'money' }, { key: 'value', ar: 'القيمة', en: 'Value', type: 'money', total: true },
    ],
    sql: `SELECT i.sku, i.name_ar AS item, w.code AS warehouse, i.unit, l.quantity, l.min_qty,
            CASE WHEN l.min_qty IS NOT NULL AND l.quantity <= l.min_qty THEN '⚠' ELSE '' END AS below_min,
            CASE WHEN $4::boolean THEN l.avg_cost END AS avg_cost, CASE WHEN $4::boolean THEN round(l.quantity * coalesce(l.avg_cost, 0), 2) END AS value
          FROM sp.stock_levels l JOIN sp.items i ON i.id = l.item_id JOIN sp.warehouses w ON w.id = l.warehouse_id
          WHERE (l.quantity <> 0 OR l.min_qty IS NOT NULL) AND ($1::date IS NULL OR $1::date IS NOT NULL) AND ($2::date IS NULL OR true) AND ($3::uuid IS NULL OR true)
          ORDER BY i.sku, w.code`,
  },
  {
    key: 'execution', group: 'execution', ar: 'تقرير التنفيذ والتركيب', en: 'Execution report', perm: 'execution.view', projectScoped: true,
    descAr: 'زيارات التركيب: الفريق والموعد والحالة والمدة الفعلية، ومحاضر التسليم.', descEn: 'Installation visits: team, slot, status, actual duration and handovers.',
    dateLabelAr: 'موعد الزيارة', dateLabelEn: 'Visit date', landscape: true,
    cols: [
      { key: 'number', ar: 'الزيارة', en: 'Visit', type: 'text' }, { key: 'project', ar: 'المشروع', en: 'Project', type: 'text' },
      { key: 'team', ar: 'الفريق', en: 'Team', type: 'text' }, { key: 'starts_at', ar: 'الموعد', en: 'Scheduled', type: 'date' },
      { key: 'status', ar: 'الحالة', en: 'Status', type: 'text', values: JOB_STATUS }, { key: 'hours', ar: 'المدة الفعلية (ساعة)', en: 'Actual hours', type: 'number', total: true },
      { key: 'on_time', ar: 'في الموعد', en: 'On time', type: 'text' }, { key: 'handover', ar: 'محضر التسليم', en: 'Handover', type: 'text' },
    ],
    sql: `SELECT j.number, p.code AS project, t.name AS team, (j.starts_at AT TIME ZONE 'Asia/Riyadh')::date AS starts_at, j.status,
            round(extract(epoch FROM j.completed_at - j.started_at) / 3600.0, 1) AS hours,
            CASE WHEN j.completed_at IS NULL THEN '' WHEN j.completed_at <= j.ends_at + interval '1 hour' THEN '✓' ELSE '✗' END AS on_time,
            (SELECT h.number FROM sp.handovers h WHERE h.job_id = j.id AND h.status = 'signed' LIMIT 1) AS handover
          FROM sp.installation_jobs j JOIN sp.projects p ON p.id = j.project_id JOIN sp.teams t ON t.id = j.team_id
          WHERE ${F("(j.starts_at AT TIME ZONE 'Asia/Riyadh')::date")} AND ${P('j.project_id')} AND ${SEE('execution.view', 'j.project_id')} ORDER BY j.starts_at`,
  },
  {
    key: 'invoices', group: 'finance', ar: 'التقرير المالي: الفواتير والتحصيل', en: 'Financial report: invoices and collection', perm: 'finance.view', projectScoped: true,
    descAr: 'الفواتير والإشعارات الدائنة الصادرة: الضريبة والمحصّل والمتبقي وأيام التأخير.', descEn: 'Issued invoices and credit notes: VAT, collected, balance and days overdue.',
    dateLabelAr: 'تاريخ الإصدار', dateLabelEn: 'Issue date', landscape: true,
    cols: [
      { key: 'number', ar: 'الرقم', en: 'Number', type: 'text' }, { key: 'kind', ar: 'النوع', en: 'Type', type: 'text', values: INVOICE_KIND },
      { key: 'issued_on', ar: 'التاريخ', en: 'Date', type: 'date' }, { key: 'client', ar: 'العميل', en: 'Client', type: 'text' },
      { key: 'project', ar: 'المشروع', en: 'Project', type: 'text' }, { key: 'subtotal', ar: 'قبل الضريبة', en: 'Before VAT', type: 'money', total: true },
      { key: 'vat', ar: 'الضريبة', en: 'VAT', type: 'money', total: true }, { key: 'total', ar: 'الإجمالي', en: 'Total', type: 'money', total: true },
      { key: 'collected', ar: 'المحصّل', en: 'Collected', type: 'money', total: true }, { key: 'balance', ar: 'المتبقي', en: 'Balance', type: 'money', total: true },
      { key: 'days_overdue', ar: 'أيام التأخير', en: 'Days overdue', type: 'int' },
    ],
    sql: `WITH x AS (
            SELECT i.number, i.kind, i.issued_at::date AS issued_on, i.buyer->>'name' AS client, p.code AS project, i.due_date,
                   CASE WHEN i.kind = 'credit_note' THEN -1 ELSE 1 END AS sgn, i.subtotal, i.vat, i.total,
                   CASE WHEN i.kind = 'invoice' THEN coalesce((SELECT sum(r.amount) FROM sp.receipts r WHERE r.invoice_id = i.id AND r.status = 'posted'), 0) ELSE 0 END AS collected,
                   CASE WHEN i.kind = 'invoice' THEN sp.invoice_credited(i.id) ELSE 0 END AS credited
            FROM sp.invoices i JOIN sp.projects p ON p.id = i.project_id
            WHERE i.status = 'issued' AND ${F('i.issued_at::date')} AND ${P('i.project_id')} AND ${SEE('finance.view', 'i.project_id')})
          SELECT number, kind, issued_on, client, project, sgn * subtotal AS subtotal, sgn * vat AS vat, sgn * total AS total, collected,
                 CASE WHEN kind = 'invoice' THEN total - credited - collected END AS balance,
                 CASE WHEN kind = 'invoice' AND total - credited - collected > 0 AND due_date < sp.today() THEN sp.today() - due_date END AS days_overdue
          FROM x ORDER BY issued_on, number`,
  },
  {
    key: 'vat_summary', group: 'finance', ar: 'ملخص ضريبة القيمة المضافة', en: 'VAT summary', perm: 'finance.view', projectScoped: false,
    descAr: 'لكل شهر: ضريبة المخرجات من الفواتير الصادرة (بعد الإشعارات الدائنة) وضريبة المدخلات من فواتير الموردين المعتمدة. للمراجعة قبل الإقرار.',
    descEn: 'Per month: output VAT on issued invoices (net of credit notes) and input VAT on approved supplier invoices. For review before filing.',
    dateLabelAr: 'التاريخ', dateLabelEn: 'Date',
    cols: [
      { key: 'month', ar: 'الشهر', en: 'Month', type: 'text' }, { key: 'sales', ar: 'المبيعات الخاضعة', en: 'Taxable sales', type: 'money', total: true },
      { key: 'output_vat', ar: 'ضريبة المخرجات', en: 'Output VAT', type: 'money', total: true }, { key: 'purchases', ar: 'المشتريات الخاضعة', en: 'Taxable purchases', type: 'money', total: true },
      { key: 'input_vat', ar: 'ضريبة المدخلات', en: 'Input VAT', type: 'money', total: true }, { key: 'net_vat', ar: 'الصافي المستحق', en: 'Net VAT due', type: 'money', total: true },
    ],
    sql: `WITH s AS (SELECT to_char(i.issued_at AT TIME ZONE 'Asia/Riyadh', 'YYYY-MM') m, sum(CASE WHEN i.kind = 'credit_note' THEN -i.subtotal ELSE i.subtotal END) sales,
                          sum(CASE WHEN i.kind = 'credit_note' THEN -i.vat ELSE i.vat END) vat
                   FROM sp.invoices i WHERE i.status = 'issued' AND ${F("(i.issued_at AT TIME ZONE 'Asia/Riyadh')::date")} AND ${P('i.project_id')} GROUP BY 1),
               b AS (SELECT to_char(si.invoice_date, 'YYYY-MM') m, sum(si.subtotal) purchases, sum(si.vat) vat
                   FROM sp.supplier_invoices si WHERE si.status = 'approved' AND ${F('si.invoice_date')} AND ($3::uuid IS NULL OR si.project_id = $3::uuid) GROUP BY 1)
          SELECT coalesce(s.m, b.m) AS month, coalesce(s.sales, 0) AS sales, coalesce(s.vat, 0) AS output_vat, coalesce(b.purchases, 0) AS purchases,
                 coalesce(b.vat, 0) AS input_vat, coalesce(s.vat, 0) - coalesce(b.vat, 0) AS net_vat
          FROM s FULL JOIN b ON b.m = s.m ORDER BY 1`,
  },
  {
    key: 'profitability', group: 'finance', ar: 'تقرير الربحية', en: 'Profitability report', perm: 'finance.view', projectScoped: true,
    descAr: 'لكل مشروع: الإيراد المفوتر صافياً من الإشعارات، وتكلفة المواد المصروفة والتكاليف المباشرة، والربح والهامش، مقارنة بالتكلفة المقدرة في العرض.',
    descEn: 'Per project: invoiced revenue net of credit notes, issued materials and direct costs, profit and margin, against the quoted cost.',
    landscape: true,
    cols: [
      { key: 'project', ar: 'المشروع', en: 'Project', type: 'text' }, { key: 'contract', ar: 'قيمة العقد قبل الضريبة', en: 'Contract (before VAT)', type: 'money', total: true },
      { key: 'revenue', ar: 'الإيراد المفوتر', en: 'Invoiced revenue', type: 'money', total: true }, { key: 'materials', ar: 'المواد', en: 'Materials', type: 'money', total: true },
      { key: 'direct', ar: 'تكاليف مباشرة', en: 'Direct costs', type: 'money', total: true }, { key: 'cost', ar: 'إجمالي التكلفة', en: 'Total cost', type: 'money', total: true },
      { key: 'profit', ar: 'الربح', en: 'Profit', type: 'money', total: true }, { key: 'margin_pct', ar: 'الهامش %', en: 'Margin %', type: 'pct' },
      { key: 'quoted_cost', ar: 'التكلفة المقدرة', en: 'Quoted cost', type: 'money', total: true },
    ],
    sql: `WITH x AS (
            SELECT p.code || ' — ' || p.name AS project,
              coalesce((SELECT sum(v.taxable) FROM sp.quotations q JOIN sp.quotation_versions v ON v.quotation_id = q.id WHERE q.project_id = p.id AND v.status = 'accepted'), 0) AS contract,
              coalesce((SELECT sum(CASE WHEN i.kind = 'credit_note' THEN -i.subtotal ELSE i.subtotal END) FROM sp.invoices i WHERE i.project_id = p.id AND i.status = 'issued'
                        AND ${F("(i.issued_at AT TIME ZONE 'Asia/Riyadh')::date")}), 0) AS revenue,
              coalesce((SELECT -sum(m.quantity * m.unit_cost) FROM sp.stock_movements m WHERE m.project_id = p.id AND ${F('m.created_at::date')}), 0)::numeric(14,2) AS materials,
              coalesce((SELECT sum(si.subtotal) FROM sp.supplier_invoices si WHERE si.project_id = p.id AND si.po_id IS NULL AND si.status = 'approved' AND ${F('si.invoice_date')}), 0) AS direct,
              coalesce((SELECT sum(v.cost) FROM sp.quotations q JOIN sp.quotation_versions v ON v.quotation_id = q.id WHERE q.project_id = p.id AND v.status = 'accepted'), 0) AS quoted_cost
            FROM sp.projects p WHERE ${P('p.id')} AND ${SEE('finance.view', 'p.id')})
          SELECT project, contract, revenue, materials, direct, materials + direct AS cost, revenue - materials - direct AS profit,
                 CASE WHEN revenue > 0 THEN round((revenue - materials - direct) / revenue * 100, 1) END AS margin_pct, quoted_cost
          FROM x WHERE contract > 0 OR revenue > 0 OR materials <> 0 OR direct > 0 ORDER BY project`,
  },
  {
    key: 'customers', group: 'contacts', ar: 'تقرير العملاء', en: 'Customers report', perm: 'finance.view', projectScoped: false,
    descAr: 'لكل عميل: المشاريع، والعروض المقبولة، والمفوتر والمحصّل والمتبقي، وتقييمات الصيانة.', descEn: 'Per customer: projects, accepted quotations, invoiced, collected, balance and service ratings.',
    dateLabelAr: 'الفترة', dateLabelEn: 'Period', landscape: true,
    cols: [
      { key: 'customer', ar: 'العميل', en: 'Customer', type: 'text' }, { key: 'projects', ar: 'المشاريع', en: 'Projects', type: 'int', total: true },
      { key: 'accepted', ar: 'عروض مقبولة', en: 'Accepted quotations', type: 'money', total: true }, { key: 'invoiced', ar: 'المفوتر', en: 'Invoiced', type: 'money', total: true },
      { key: 'collected', ar: 'المحصّل', en: 'Collected', type: 'money', total: true }, { key: 'balance', ar: 'المتبقي', en: 'Balance', type: 'money', total: true },
      { key: 'rating', ar: 'متوسط التقييم', en: 'Average rating', type: 'number' },
    ],
    sql: `SELECT ct.name AS customer, (SELECT count(*) FROM sp.projects p WHERE p.client_contact_id = ct.id)::int AS projects,
            coalesce((SELECT sum(v.total) FROM sp.quotations q JOIN sp.quotation_versions v ON v.quotation_id = q.id WHERE q.client_contact_id = ct.id AND v.status = 'accepted' AND ${F('v.decided_at::date')}), 0) AS accepted,
            coalesce((SELECT sum(CASE WHEN i.kind = 'credit_note' THEN -i.total ELSE i.total END) FROM sp.invoices i JOIN sp.projects p ON p.id = i.project_id
                      WHERE p.client_contact_id = ct.id AND i.status = 'issued' AND ${F('i.issued_at::date')}), 0) AS invoiced,
            coalesce((SELECT sum(r.amount) FROM sp.receipts r JOIN sp.projects p ON p.id = r.project_id WHERE p.client_contact_id = ct.id AND r.status = 'posted' AND ${F('r.received_on')}), 0) AS collected,
            coalesce((SELECT sum(i.total - sp.invoice_credited(i.id) - coalesce((SELECT sum(r.amount) FROM sp.receipts r WHERE r.invoice_id = i.id AND r.status = 'posted'), 0))
                      FROM sp.invoices i JOIN sp.projects p ON p.id = i.project_id WHERE p.client_contact_id = ct.id AND i.status = 'issued' AND i.kind = 'invoice'), 0) AS balance,
            (SELECT round(avg(m.rating), 1) FROM sp.maintenance_requests m JOIN sp.projects p ON p.id = m.project_id WHERE p.client_contact_id = ct.id AND m.rating IS NOT NULL) AS rating
          FROM sp.contacts ct WHERE ct.kind = 'customer' AND ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM sp.projects p WHERE p.id = $3::uuid AND p.client_contact_id = ct.id))
            AND EXISTS (SELECT 1 FROM sp.projects p WHERE p.client_contact_id = ct.id) ORDER BY balance DESC, customer`,
  },
  {
    key: 'suppliers', group: 'contacts', ar: 'تقرير الموردين', en: 'Suppliers report', perm: 'purchase_orders.view', projectScoped: false,
    descAr: 'لكل مورد: عدد الأوامر وقيمتها، والتسليم في الموعد، والأوامر المفتوحة، ومتوسط فرق الفواتير.', descEn: 'Per supplier: orders and value, on-time delivery, open orders, average invoice variance.',
    dateLabelAr: 'تاريخ الأمر', dateLabelEn: 'Order date', landscape: true,
    cols: [
      { key: 'supplier', ar: 'المورد', en: 'Supplier', type: 'text' }, { key: 'orders', ar: 'الأوامر', en: 'Orders', type: 'int', total: true },
      { key: 'value', ar: 'القيمة قبل الضريبة', en: 'Value before VAT', type: 'money', total: true }, { key: 'delivered', ar: 'المسلّمة', en: 'Delivered', type: 'int', total: true },
      { key: 'on_time_pct', ar: 'في الموعد %', en: 'On time %', type: 'pct' }, { key: 'open_orders', ar: 'مفتوحة', en: 'Open', type: 'int', total: true },
      { key: 'variance_pct', ar: 'متوسط فرق الفواتير %', en: 'Avg invoice variance %', type: 'pct' },
    ],
    sql: `WITH po AS (SELECT po.*, (SELECT max(d.created_at)::date FROM sp.stock_documents d WHERE d.po_id = po.id) AS last_receipt FROM sp.purchase_orders po
                    WHERE po.status NOT IN ('draft','pending_approval','cancelled') AND ${F('po.created_at::date')} AND ${P('po.project_id')})
          SELECT ct.name AS supplier, count(po.id)::int AS orders, coalesce(sum(po.subtotal), 0) AS value,
                 count(po.id) FILTER (WHERE po.status IN ('received','closed'))::int AS delivered,
                 round(100.0 * count(po.id) FILTER (WHERE po.status IN ('received','closed') AND po.last_receipt <= po.expected_date)
                       / nullif(count(po.id) FILTER (WHERE po.status IN ('received','closed') AND po.expected_date IS NOT NULL), 0), 1) AS on_time_pct,
                 count(po.id) FILTER (WHERE po.status IN ('approved','sent','partially_received'))::int AS open_orders,
                 (SELECT round(avg(abs(si.variance) / nullif(si.received_value, 0)) * 100, 1) FROM sp.supplier_invoices si
                   WHERE si.supplier_contact_id = ct.id AND si.received_value IS NOT NULL AND si.status <> 'rejected') AS variance_pct
          FROM sp.contacts ct JOIN po ON po.supplier_contact_id = ct.id WHERE ct.kind = 'supplier' GROUP BY ct.id ORDER BY value DESC`,
  },
  {
    key: 'performance', group: 'performance', ar: 'تقرير الأداء', en: 'Performance report', perm: 'execution.view', projectScoped: false,
    descAr: 'لكل فريق تركيب: الزيارات المنجزة، والالتزام بالموعد، ومتوسط المدة، وطلبات الصيانة اللاحقة، وتقييم العملاء.',
    descEn: 'Per installation team: visits completed, punctuality, average duration, later maintenance requests, client ratings.',
    dateLabelAr: 'موعد الزيارة', dateLabelEn: 'Visit date', landscape: true,
    cols: [
      { key: 'team', ar: 'الفريق', en: 'Team', type: 'text' }, { key: 'visits', ar: 'الزيارات', en: 'Visits', type: 'int', total: true },
      { key: 'completed', ar: 'المنجزة', en: 'Completed', type: 'int', total: true }, { key: 'on_time_pct', ar: 'في الموعد %', en: 'On time %', type: 'pct' },
      { key: 'avg_hours', ar: 'متوسط المدة (ساعة)', en: 'Average hours', type: 'number' }, { key: 'maintenance', ar: 'طلبات صيانة لاحقة', en: 'Later maintenance', type: 'int', total: true },
      { key: 'rating', ar: 'متوسط التقييم', en: 'Average rating', type: 'number' },
    ],
    sql: `WITH j AS (SELECT j.* FROM sp.installation_jobs j WHERE j.status <> 'cancelled' AND ${F("(j.starts_at AT TIME ZONE 'Asia/Riyadh')::date")} AND ${P('j.project_id')})
          SELECT t.name AS team, count(j.id)::int AS visits, count(j.id) FILTER (WHERE j.status = 'completed')::int AS completed,
                 round(100.0 * count(j.id) FILTER (WHERE j.completed_at <= j.ends_at + interval '1 hour') / nullif(count(j.id) FILTER (WHERE j.status = 'completed'), 0), 1) AS on_time_pct,
                 round(avg(extract(epoch FROM j.completed_at - j.started_at) / 3600.0) FILTER (WHERE j.status = 'completed'), 1) AS avg_hours,
                 (SELECT count(*) FROM sp.maintenance_requests m WHERE m.project_id IN (SELECT project_id FROM j j2 WHERE j2.team_id = t.id AND j2.status = 'completed')
                    AND m.created_at > (SELECT min(completed_at) FROM j j3 WHERE j3.team_id = t.id))::int AS maintenance,
                 (SELECT round(avg(m.rating), 1) FROM sp.maintenance_requests m WHERE m.project_id IN (SELECT project_id FROM j j2 WHERE j2.team_id = t.id) AND m.rating IS NOT NULL) AS rating
          FROM sp.teams t JOIN j ON j.team_id = t.id GROUP BY t.id ORDER BY t.name`,
  },
];
