// Phase 11 end-to-end tests over HTTP: the AI Advisory Council.
// Real records produce findings with evidence (overdue project, below-minimum margin, quotation built on outdated
// measurements, stock below its reorder point); running the council changes nothing but its own records; proposals
// wait for a person and are executed with the approver's permissions; agents see only what the requester may see;
// memory (dismissals, notes), superseding, settings and tenant isolation.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import request from 'supertest';
import { createApp } from '../app';
import { hashPassword } from '../common/crypto';
import { config } from '../config';

const PW = 'Strong-Pass-2026';
let app: Awaited<ReturnType<typeof createApp>>;
let server: any;
const owner = new Client({ connectionString: process.env.OWNER_URL });
function client() {
  const agent = request.agent(server);
  const w = (m: 'get' | 'post' | 'patch' | 'put' | 'delete') => (url: string) => (agent as any)[m](url).set('x-sp-csrf', '1');
  return { get: w('get'), post: w('post'), patch: w('patch'), put: w('put'), delete: w('delete') };
}
async function login(email: string) {
  const c = client();
  const r = await c.post('/auth/login').send({ email, password: PW });
  assert.equal(r.body.status, 'ok', JSON.stringify(r.body));
  return c;
}
const ok = (r: request.Response, status = 200) => { assert.equal(r.status, status, `${r.status} ${JSON.stringify(r.body)}`); return r.body; };
type C = ReturnType<typeof client>;
let admin: C, exec: C, acc: C, store: C, pmB: C, tech: C, other: C;
const S: Record<string, any> = {};
const day = (o: number) => new Date(Date.now() + 3 * 3600_000 + o * 86400_000).toISOString().slice(0, 10);
const counts = async () => (await owner.query(
  `SELECT (SELECT count(*) FROM sp.tasks)::int t, (SELECT count(*) FROM sp.purchase_orders)::int po, (SELECT count(*) FROM sp.portal_messages)::int m,
          (SELECT count(*) FROM sp.stock_movements)::int sm, (SELECT count(*) FROM sp.quotation_versions WHERE status = 'approved')::int qa`)).rows[0];
const find = (list: any[], rule: string, projectId?: string) => list.find((f) => f.rule === rule && (!projectId || f.project_id === projectId));

async function user(email: string, roleKey: string, scope: { scopeType: string; scopeId?: string } = { scopeType: 'tenant' }) {
  const roles = ok(await admin.get('/roles'));
  ok(await admin.post('/users').send({ email, fullName: email.split('@')[0], initialPassword: PW, role: { roleId: roles.find((r: any) => r.key === roleKey).id, ...scope } }), 201);
  return login(email);
}

before(async () => {
  config.loginRateLimit = 10_000;
  await owner.connect();
  for (const [t, e] of [['AIC', 'admin@ai.p11.test'], ['AIC2', 'admin@other.p11.test']]) {
    await owner.query('SELECT sp.provision_tenant($1,$1,$2,$3)', [t, e, 'مدير']);
    await owner.query('UPDATE sp.users SET password_hash = $2 WHERE email = $1', [e, await hashPassword(PW)]);
  }
  app = await createApp(); await app.init(); server = app.getHttpServer();
  admin = await login('admin@ai.p11.test');
  other = await login('admin@other.p11.test');
  S.tenant = (await owner.query("SELECT tenant_id FROM sp.memberships m JOIN sp.users u ON u.id = m.user_id WHERE u.email = 'admin@ai.p11.test'")).rows[0].tenant_id;
  // The owner connection is subject to row-level security too: read tenant AIC's records through it.
  await owner.query("SELECT set_config('app.tenant_id', $1, false)", [S.tenant]);
  const type = ok(await admin.post('/project-types/from-template').send({ templateKey: 'curtains_furnishings' }), 201).id;
  const branch = ok(await admin.get('/branches'))[0].id;
  S.client = ok(await admin.post('/contacts').send({ kind: 'customer', name: 'نورة السبيعي' }), 201).id;
  S.supplier = ok(await admin.post('/contacts').send({ kind: 'supplier', name: 'مصنع السكك' }), 201).id;
  S.pA = ok(await admin.post('/projects').send({ name: 'فيلا السبيعي', projectTypeId: type, branchId: branch, clientContactId: S.client, dueDate: day(-10) }), 201).id;
  S.pB = ok(await admin.post('/projects').send({ name: 'شقة العليا', projectTypeId: type, branchId: branch, clientContactId: S.client, dueDate: day(-5) }), 201).id;

  // Project A: approved measurements, a quotation at 5 % margin, then the measurements change (v2) after the quotation.
  const site = ok(await admin.post(`/projects/${S.pA}/sites`).send({ name: 'الفيلا' }), 201).id;
  const floor = ok(await admin.post(`/sites/${site}/floors`).send({ name: 'الأرضي', level: 0 }), 201).id;
  const room = ok(await admin.post(`/floors/${floor}/rooms`).send({ name: 'المجلس' }), 201).id;
  S.opening = ok(await admin.post(`/rooms/${room}/openings`).send({ label: 'النافذة', product: 'curtain', widthMm: 2000, heightMm: 1500, mount: 'wall', lengthType: 'floor', trackHeightMm: 2700 }), 201).id;
  ok(await admin.post(`/projects/${S.pA}/measurements/submit`).send({}));
  ok(await admin.post(`/projects/${S.pA}/measurements/approve`).send({}));
  const q = ok(await admin.post(`/projects/${S.pA}/quotations/from-measurements`).send({ title: 'ستائر الفيلا' }), 201).id;
  S.quote = q;
  S.qv = ok(await admin.get(`/quotations/${q}`)).version.id;
  ok(await admin.post(`/quotation-versions/${S.qv}/lines`).send({ kind: 'material', description: 'قماش', quantity: '10', unit: 'm', unitPrice: '100', unitCost: '95' }), 201);
  ok(await admin.post(`/quotation-versions/${S.qv}/submit`).send({}));
  ok(await admin.post(`/projects/${S.pA}/measurements/reopen`).send({ reason: 'العميل طلب تغيير عرض النافذة' }));
  ok(await admin.patch(`/openings/${S.opening}`).send({ widthMm: 2400 }));
  ok(await admin.post(`/projects/${S.pA}/measurements/submit`).send({}));
  ok(await admin.post(`/projects/${S.pA}/measurements/approve`).send({}));

  // Stock below its reorder point, with a supplier on the item.
  const cat = Object.fromEntries(ok(await admin.get('/item-categories')).map((c: any) => [c.key, c.id]));
  S.item = ok(await admin.post('/items').send({ categoryId: cat.track, sku: 'TRK-AI', nameAr: 'سكة ألمنيوم', unit: 'm', salePrice: 45, costPrice: 25, supplierContactId: S.supplier }), 201).id;
  S.wh = ok(await admin.post('/warehouses').send({ branchId: branch, code: 'MAIN', name: 'الرئيسي' }), 201).id;
  ok(await admin.post('/stock/count').send({ warehouseId: S.wh, note: 'رصيد افتتاحي', lines: [{ itemId: S.item, countedQty: '2', unitCost: '25' }] }));
  ok(await admin.put('/stock/min-qty').send({ itemId: S.item, warehouseId: S.wh, minQty: '10' }));

  exec = await user('exec@ai.p11.test', 'executive');
  acc = await user('acc@ai.p11.test', 'accountant');
  store = await user('store@ai.p11.test', 'storekeeper');
  tech = await user('tech@ai.p11.test', 'technician');
  pmB = await user('pmb@ai.p11.test', 'project_manager', { scopeType: 'project', scopeId: S.pB });
});
after(async () => { await app.close(); await owner.end(); });

describe('registry', () => {
  test('15 agents with roles, skills, read tools and rules; three proposable actions; the sensitive ones listed as forbidden', async () => {
    const r = ok(await admin.get('/ai/agents'));
    assert.equal(r.agents.length, 15);
    assert.equal(r.agents[0].key, 'orchestrator');
    assert.equal(r.engine, 'rules-v1');
    assert.equal(r.provider, 'none');
    assert.deepEqual(r.proposable.map((p: any) => p.key).sort(), ['create_task', 'draft_reorder_po', 'send_client_reminder']);
    for (const f of ['execute_payment', 'approve_purchase_order', 'transfer_stock', 'change_approved_price', 'edit_contract', 'approve_final_measurements', 'delete_data', 'change_permissions', 'close_project']) {
      assert.ok(r.forbidden.includes(f), f);
    }
    for (const a of r.agents.slice(1)) { assert.ok(a.rules.length >= 2, a.key); assert.ok(a.skillsAr.length && a.skillsEn.length && a.tools.length, a.key); }
  });
});

describe('a consultation', () => {
  test('finds the real problems, with evidence, and executes nothing', async () => {
    const before = await counts();
    const run = ok(await admin.post('/ai/runs').send({}), 201);
    assert.equal(run.agents.length, 14);
    assert.deepEqual(run.skipped.filter((x: any) => x.reason.startsWith('error')), [], 'every rule ran without error');
    assert.deepEqual(await counts(), before, 'the council changed no business record');
    S.run = run.id;
    const list = ok(await admin.get('/ai/findings'));
    const overdue = find(list, 'pm_project_overdue', S.pA);
    assert.ok(overdue, 'overdue project');
    assert.equal(overdue.evidence.days_late, 10);
    const conflict = find(list, 'mq_quotation_outdated', S.pA);
    assert.ok(conflict, 'quotation on outdated measurements');
    assert.equal(conflict.severity, 'critical');
    assert.deepEqual([conflict.evidence.quoted_version, conflict.evidence.approved_version], [1, 2]);
    const margin = find(list, 'ep_low_margin', S.pA);
    assert.ok(margin, 'low margin');
    const qv = ok(await admin.get(`/quotations/${S.quote}`)).version;
    assert.equal(margin.evidence.margin_pct, Number(qv.margin_pct), 'the evidence is the quotation\'s own margin');
    assert.ok(margin.evidence.margin_pct < 20);
    const low = find(list, 'inv_low_stock');
    assert.deepEqual([low.evidence.on_hand, low.evidence.min_qty, low.evidence.suggested_qty], [2, 10, 18]);
    const risk = find(list, 'orc_project_at_risk', S.pA);
    assert.ok(risk && risk.evidence.advisors.length >= 3, 'the orchestrator links the signals on project A');
    assert.ok(run.summary.text.ar.length > 20 && run.summary.text.en.length > 20);
    assert.ok(run.summary.proposals >= 3);
    const audit = (await owner.query("SELECT count(*)::int n FROM sp.audit_log WHERE entity = 'ai_runs' AND entity_id = $1", [run.id])).rows[0].n;
    assert.equal(audit, 1, 'the run is in the audit log');
  });

  test('consulting again does not duplicate open findings', async () => {
    const before = ok(await admin.get('/ai/findings')).length;
    const run = ok(await admin.post('/ai/runs').send({}), 201);
    assert.equal(run.summary.new, 0);
    assert.equal(ok(await admin.get('/ai/findings')).length, before);
  });
});

describe('agents see only what the requester may see', () => {
  test('no council permission: no access at all', async () => {
    assert.equal((await tech.post('/ai/runs').send({})).status, 403);
    assert.equal((await tech.get('/ai/findings')).status, 403);
    assert.equal((await tech.get('/approvals')).status, 403);
  });

  test('view-only storekeeper: cannot consult; sees no costs, margins or quotation findings', async () => {
    assert.equal((await store.post('/ai/runs').send({})).status, 403);
    const rules = new Set(ok(await store.get('/ai/findings')).map((f: any) => f.rule));
    assert.ok(rules.has('inv_low_stock'));
    for (const r of ['ep_low_margin', 'mq_quotation_outdated', 'fc_cost_overrun']) assert.ok(!rules.has(r), r);
  });

  test('a project manager scoped to project B: the council runs within project B only', async () => {
    const run = ok(await pmB.post('/ai/runs').send({}), 201);
    assert.ok(run.skipped.some((s: any) => s.agent === 'security_governance' && s.reason === 'no_permission'));
    const list = ok(await pmB.get('/ai/findings'));
    assert.ok(find(list, 'pm_project_overdue', S.pB));
    assert.ok(list.every((f: any) => f.project_id === S.pB), JSON.stringify(list.map((f: any) => [f.rule, f.project_id])));
    // the run's own summary counts only what this person may see (no hint of project A's findings)
    assert.equal(run.summary.total, list.length);
    assert.doesNotMatch(run.summary.text.ar + run.summary.text.en, /فيلا السبيعي|P-\d{4}-0001/);
    assert.equal((await pmB.post('/ai/runs').send({ projectId: S.pA })).status, 404);
    assert.equal((await pmB.get(`/ai/memory?projectId=${S.pA}`)).status, 404);
  });
});

describe('human approval workflow', () => {
  test('a proposal is executed only by someone holding the underlying permission', async () => {
    const pending = ok(await admin.get('/approvals'));
    S.taskReq = pending.find((r: any) => r.action === 'create_task' && r.project_id === S.pA && r.rule === 'pm_project_overdue');
    S.taskReqB = pending.find((r: any) => r.action === 'create_task' && r.project_id === S.pB);
    S.poReq = pending.find((r: any) => r.action === 'draft_reorder_po');
    assert.ok(S.taskReq && S.taskReqB && S.poReq);
    // the executive may approve requests in general, but has no right to create tasks: refused, nothing created
    const t0 = (await counts()).t;
    const r = await exec.post(`/approvals/${S.taskReq.id}/approve`).send({});
    assert.equal(r.status, 403);
    assert.deepEqual(r.body.required, ['tasks.create']);
    assert.equal((await counts()).t, t0);
    assert.equal(ok(await exec.get('/approvals')).find((x: any) => x.id === S.taskReq.id).can_decide, false);
    // the accountant cannot create purchase orders
    assert.equal((await acc.post(`/approvals/${S.poReq.id}/approve`).send({})).status, 403);
  });

  test('approved: the task is created in the approver\'s name; the reorder becomes a DRAFT purchase order', async () => {
    const t = ok(await admin.post(`/approvals/${S.taskReq.id}/approve`).send({ note: 'موافق' }));
    assert.equal(t.status, 'executed');
    const task = (await owner.query('SELECT title, project_id, created_by, priority FROM sp.tasks WHERE id = $1', [t.result.id])).rows[0];
    assert.equal(task.project_id, S.pA);
    assert.match(task.title, /مراجعة الجدول الزمني/);
    const adminId = (await owner.query("SELECT id FROM sp.users WHERE email = 'admin@ai.p11.test'")).rows[0].id;
    assert.equal(task.created_by, adminId);
    const f = ok(await admin.get('/ai/findings?status=all')).find((x: any) => x.id === S.taskReq.finding_id);
    assert.equal(f.status, 'accepted');
    assert.equal((await admin.post(`/approvals/${S.taskReq.id}/approve`).send({})).status, 409, 'executed once');

    const p = ok(await admin.post(`/approvals/${S.poReq.id}/approve`).send({}));
    const po = ok(await admin.get(`/purchase-orders/${p.result.id}`));
    assert.equal(po.po.status, 'draft', 'the council never approves a purchase order');
    assert.equal(Number(po.lines[0].quantity), 18);
  });

  test('rejection needs a reason and is recorded', async () => {
    assert.equal((await admin.post(`/approvals/${S.taskReqB.id}/reject`).send({ note: '' })).status, 400);
    ok(await admin.post(`/approvals/${S.taskReqB.id}/reject`).send({ note: 'الموعد متفق عليه مع العميل' }));
    const r = ok(await admin.get('/approvals?status=rejected')).find((x: any) => x.id === S.taskReqB.id);
    assert.equal(r.decision_note, 'الموعد متفق عليه مع العميل');
    assert.ok(r.decided_by_name);
  });

  test('a client reminder is sent only when a person approves it', async () => {
    await owner.query('BEGIN');
    const id = (await owner.query(
      `INSERT INTO sp.approval_requests (tenant_id, number, agent_key, action, required_permission, project_id, payload)
       VALUES ($1, 'APR-T-1', 'financial_controller', 'send_client_reminder', 'contacts.edit', $2, $3) RETURNING id`,
      [S.tenant, S.pA, { contactId: S.client, projectId: S.pA, body: 'تذكير ودي بالفاتورة المستحقة.' }])).rows[0].id;
    await owner.query('COMMIT');
    const before = (await counts()).m;
    ok(await admin.post(`/approvals/${id}/approve`).send({}));
    assert.equal((await counts()).m, before + 1);
    const msg = (await owner.query("SELECT direction, body FROM sp.portal_messages WHERE contact_id = $1 ORDER BY created_at DESC LIMIT 1", [S.client])).rows[0];
    assert.deepEqual([msg.direction, msg.body], ['to_contact', 'تذكير ودي بالفاتورة المستحقة.']);
  });
});

describe('memory, superseding and settings', () => {
  test('a dismissed finding is remembered and not raised again while its facts are unchanged', async () => {
    const m = find(ok(await admin.get('/ai/findings')), 'ep_low_margin', S.pA);
    ok(await admin.post(`/ai/findings/${m.id}/dismiss`).send({ note: 'سعر خاص لعميل استراتيجي', remember: true }));
    const run = ok(await admin.post('/ai/runs').send({}), 201);
    assert.ok(run.summary.dismissedByMemory >= 1);
    assert.equal(find(ok(await admin.get('/ai/findings')), 'ep_low_margin', S.pA), undefined);
    assert.ok(ok(await admin.get('/ai/memory')).some((x: any) => x.kind === 'dismissal' && x.content === 'سعر خاص لعميل استراتيجي'));
  });

  test('a finding that no longer holds is superseded on the next consultation', async () => {
    const f = find(ok(await admin.get('/ai/findings')), 'pm_project_overdue', S.pB);
    ok(await admin.patch(`/projects/${S.pB}`).send({ dueDate: day(20) }));
    const run = ok(await admin.post('/ai/runs').send({ projectId: S.pB }), 201);
    assert.ok(run.summary.superseded >= 1);
    assert.equal(ok(await admin.get('/ai/findings?status=all')).find((x: any) => x.id === f.id).status, 'superseded');
  });

  test('notes for a project; settings: disable an agent, change a threshold (admins only)', async () => {
    ok(await admin.post('/ai/memory').send({ projectId: S.pA, content: 'العميل يفضّل التواصل مساءً' }), 201);
    assert.ok(ok(await admin.get(`/ai/memory?projectId=${S.pA}`)).some((x: any) => x.content === 'العميل يفضّل التواصل مساءً'));
    assert.equal((await exec.patch('/ai/agents/inventory').send({ enabled: false })).status, 403);
    assert.equal((await admin.patch('/ai/agents/inventory').send({ config: { not_a_setting: 1 } })).status, 400);
    ok(await admin.patch('/ai/agents/inventory').send({ enabled: false }));
    const run = ok(await admin.post('/ai/runs').send({}), 201);
    assert.ok(run.skipped.some((s: any) => s.agent === 'inventory' && s.reason === 'disabled'));
    ok(await admin.patch('/ai/agents/inventory').send({ enabled: true }));
    ok(await admin.patch('/ai/agents/project_management').send({ config: { overdue_critical_days: 5 } }));
    const pm = ok(await admin.get('/ai/agents')).agents.find((a: any) => a.key === 'project_management');
    assert.equal(pm.config.overdue_critical_days, 5);
  });

  test('failed sign-ins on an account are flagged by the security advisor', async () => {
    for (let i = 0; i < 3; i++) await client().post('/auth/login').send({ email: 'tech@ai.p11.test', password: 'wrong-password-x' });
    const run = ok(await admin.post('/ai/runs').send({ agents: ['security_governance'] }), 201);
    assert.deepEqual(run.skipped, []);
    const f = find(ok(await admin.get('/ai/findings')), 'sg_locked_or_failing');
    assert.ok(f && f.evidence.failed_logins >= 3, JSON.stringify(f));
  });

  test('tenant isolation', async () => {
    assert.equal(ok(await other.get('/ai/findings?status=all')).length, 0);
    assert.equal(ok(await other.get('/approvals?status=all')).length, 0);
    const f = ok(await admin.get('/ai/findings'))[0];
    assert.equal((await other.post(`/ai/findings/${f.id}/accept`).send({})).status, 404);
    assert.equal((await other.post(`/approvals/${S.poReq.id}/approve`).send({})).status, 404);
  });
});
