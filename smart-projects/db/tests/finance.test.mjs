// Tests for migration 011: invoice totals and finality, gapless numbers at issue, credit-note and milestone limits,
// receipts against the balance (also concurrently), supplier invoice and payment four-eyes rules, isolation.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const owner = new pg.Client({ connectionString: process.env.OWNER_URL });
const api = new pg.Client({ connectionString: process.env.API_URL });
const api2 = new pg.Client({ connectionString: process.env.API_URL });
const T = {};
const one = async (c, sql, p) => (await c.query(sql, p)).rows[0];
let seq = 0;
const no = (p) => `${p}-${++seq}-${Math.random().toString(36).slice(2, 7)}`;

async function as(tenantId, userId, fn, { commit = false, client = api } = {}) {
  await client.query('BEGIN');
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [tenantId ?? '', userId ?? '']);
    const r = await fn(client);
    await client.query(commit ? 'COMMIT' : 'ROLLBACK');
    return r;
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
}
const fails = async (c, fn, re) => { await c.query('SAVEPOINT s'); await assert.rejects(fn(), re); await c.query('ROLLBACK TO s'); };

async function setup(k) {
  const { id } = await one(owner, 'SELECT sp.provision_tenant($1,$1,$2,$3) id', [`Fin ${k}`, `admin@${k}.fin.test`, `Admin ${k}`]);
  const admin = (await one(owner, 'SELECT id FROM sp.users WHERE email=$1', [`admin@${k}.fin.test`])).id;
  const x = { id, admin };
  // A second administrator, so that four-eyes rules can be exercised.
  x.second = (await one(owner, "INSERT INTO sp.users (email, full_name) VALUES ($1, 'Second') RETURNING id", [`second@${k}.fin.test`])).id;
  await owner.query('BEGIN');
  await owner.query("SELECT set_config('app.tenant_id', $1, true)", [id]);
  const m = (await one(owner, "INSERT INTO sp.memberships (tenant_id, user_id) VALUES ($1, $2) RETURNING id", [id, x.second])).id;
  await owner.query(`INSERT INTO sp.role_assignments (tenant_id, membership_id, role_id, scope_type)
    SELECT $1, $2, ra.role_id, 'tenant' FROM sp.role_assignments ra JOIN sp.memberships am ON am.id = ra.membership_id WHERE am.user_id = $3`, [id, m, admin]);
  await owner.query('COMMIT');
  await as(id, admin, async (c) => {
    x.project = (await one(c, "INSERT INTO sp.projects (branch_id, project_type_id, name) SELECT b.id, t.id, 'p' FROM sp.branches b, sp.project_types t LIMIT 1 RETURNING id")).id;
    x.supplier = (await one(c, "INSERT INTO sp.contacts (kind, name) VALUES ('supplier','مورد') RETURNING id")).id;
    x.customer = (await one(c, "INSERT INTO sp.contacts (kind, name) VALUES ('customer','عميل') RETURNING id")).id;
    const q = (await one(c, "INSERT INTO sp.quotations (project_id, number, title) VALUES ($1, $2, 'عرض') RETURNING id", [x.project, no('Q')])).id;
    x.qv = (await one(c, 'INSERT INTO sp.quotation_versions (quotation_id, version) VALUES ($1, 1) RETURNING id', [q])).id;
  }, { commit: true });
  return x;
}
const invoice = async (c, x, lines, extra = {}) => {
  const id = (await one(c, `INSERT INTO sp.invoices (project_id, title, kind, original_invoice_id, reason, quotation_version_id, milestone_pct)
    VALUES ($1, 'فاتورة', $2, $3, $4, $5, $6) RETURNING id`,
  [x.project, extra.kind ?? 'invoice', extra.original ?? null, extra.reason ?? null, extra.qv ?? null, extra.pct ?? null])).id;
  for (const [q, p, v = 15] of lines) {
    await c.query("INSERT INTO sp.invoice_lines (invoice_id, description, quantity, unit, unit_price, vat_rate) VALUES ($1,'بند',$2,'each',$3,$4)", [id, q, p, v]);
  }
  return id;
};
const issue = async (c, id) => {
  const n = (await one(c, "SELECT sp.next_number('tax_invoice', 'INV') n")).n;
  await c.query("UPDATE sp.invoices SET status = 'issued', number = $2, issued_at = now(), qr_tlv = 'AQ==', invoice_type = 'simplified' WHERE id = $1", [id, n]);
  return n;
};
const receipt = (c, x, inv, amount) => c.query(
  "INSERT INTO sp.receipts (number, project_id, invoice_id, amount, method, received_on) VALUES ($1,$2,$3,$4,'cash',sp.today()) RETURNING id", [no('RCPT'), x.project, inv, amount])
  .then((r) => r.rows[0].id);

before(async () => {
  await owner.connect(); await api.connect(); await api2.connect();
  T.a = await setup('a'); T.b = await setup('b');
});
after(async () => { await owner.end(); await api.end(); await api2.end(); });

test('invoices: totals by VAT rate, number only at issue, then final', async () => {
  const x = T.a;
  await as(x.id, x.admin, async (c) => {
    await fails(c, () => c.query("INSERT INTO sp.invoices (project_id, title, number) VALUES ($1, 'x', 'INV-1')", [x.project]), /assigned when issuing/);
    const id = await invoice(c, x, [['2', '1000.00'], ['1', '99.99', 0]]);
    const t = await one(c, 'SELECT subtotal, vat, total, number FROM sp.invoices WHERE id = $1', [id]);
    assert.deepEqual([t.subtotal, t.vat, t.total, t.number], ['2099.99', '300.00', '2399.99', null]);
    const empty = await invoice(c, x, []);
    await fails(c, () => issue(c, empty), /at least one line/);
    await fails(c, () => c.query("UPDATE sp.invoices SET status = 'issued' WHERE id = $1", [id]), /invoices_check/);
    const n1 = await issue(c, id);
    assert.match(n1, /^INV-\d{4}-\d{4}$/);
    await fails(c, () => c.query("UPDATE sp.invoice_lines SET unit_price = 1 WHERE invoice_id = $1", [id]), /issued invoice is final/);
    await fails(c, () => c.query("UPDATE sp.invoices SET title = 'x' WHERE id = $1", [id]), /issued invoice is final/);
    await fails(c, () => c.query('DELETE FROM sp.invoices WHERE id = $1', [id]), /cannot be deleted/);
    await fails(c, () => c.query("UPDATE sp.invoices SET status = 'draft' WHERE id = $1", [id]), /issued invoice is final/);
    // Numbers are consecutive.
    const n2 = await issue(c, await invoice(c, x, [['1', '10']]));
    assert.equal(Number(n2.slice(-4)), Number(n1.slice(-4)) + 1);
  });
});

test('credit notes: only against an issued invoice, never more than what is left', async () => {
  const x = T.a;
  await as(x.id, x.admin, async (c) => {
    const inv = await invoice(c, x, [['1', '1000']]);                // 1150 with VAT
    const draftCn = await invoice(c, x, [['1', '100']], { kind: 'credit_note', original: inv, reason: 'خصم لاحق' });
    await fails(c, () => issue(c, draftCn), /must refer to an issued invoice/);
    await issue(c, inv);
    await fails(c, () => invoice(c, x, [['1', '1']], { kind: 'credit_note', original: inv }), /invoices_check/, 'a reason is required');
    await issue(c, draftCn);                                          // 115
    await receipt(c, x, inv, '500.00');
    const big = await invoice(c, x, [['1', '500']], { kind: 'credit_note', original: inv, reason: 'إرجاع' });   // 575 > 1150 − 115 − 500 = 535
    await fails(c, () => issue(c, big), /more than what remains unpaid and uncredited on the invoice \(535\.00\)/);
    const ok = await invoice(c, x, [['1', '465.22']], { kind: 'credit_note', original: inv, reason: 'إرجاع' });  // 535.00
    await issue(c, ok);
    await fails(c, () => receipt(c, x, inv, '0.01'), /more than the balance due \(0\.00\)/);
  });
});

test('milestone invoices cannot pass 100 % of the quotation', async () => {
  const x = T.a;
  await as(x.id, x.admin, async (c) => {
    await issue(c, await invoice(c, x, [['1', '500']], { qv: x.qv, pct: 50 }));
    await issue(c, await invoice(c, x, [['1', '400']], { qv: x.qv, pct: 40 }));
    const third = await invoice(c, x, [['1', '200']], { qv: x.qv, pct: 20 });
    await fails(c, () => issue(c, third), /exceed 100% of the quotation \(already 90.00 %\)/);
  });
});

test('receipts: against issued invoices only, never above the balance (also concurrently), voided not deleted', async () => {
  const x = T.a;
  const inv = await as(x.id, x.admin, async (c) => { const id = await invoice(c, x, [['1', '1000']]); await issue(c, id); return id; }, { commit: true });
  await as(x.id, x.admin, async (c) => {
    const draft = await invoice(c, x, [['1', '1']]);
    await fails(c, () => receipt(c, x, draft, '1'), /against issued invoices/);
    const r = await receipt(c, x, inv, '150.00');
    await fails(c, () => c.query('DELETE FROM sp.receipts WHERE id = $1', [r]), /permission denied/);
    await fails(c, () => c.query('UPDATE sp.receipts SET amount = 1 WHERE id = $1', [r]), /cannot be changed/);
    await fails(c, () => c.query("UPDATE sp.receipts SET status = 'voided' WHERE id = $1", [r]), /receipts_check/);
    await c.query("UPDATE sp.receipts SET status = 'voided', void_reason = 'شيك مرتجع' WHERE id = $1", [r]);
    assert.equal((await one(c, 'SELECT voided_by FROM sp.receipts WHERE id = $1', [r])).voided_by, x.admin);
    await fails(c, () => c.query("UPDATE sp.receipts SET status = 'posted' WHERE id = $1", [r]), /cannot be changed/);
    await receipt(c, x, null, '999999');                               // on account: no invoice, no limit
  });
  // Two cashiers record 1000 each against an invoice of 1150 at the same time: one must fail.
  const pay = (client) => as(x.id, x.admin, async (c) => { await receipt(c, x, inv, '1000.00'); await new Promise((r) => setTimeout(r, 150)); }, { commit: true, client });
  const r = await Promise.allSettled([pay(api), pay(api2)]);
  assert.equal(r.filter((y) => y.status === 'fulfilled').length, 1);
  assert.match(String(r.find((y) => y.status === 'rejected').reason), /balance due \(150\.00\)/);
});

test('supplier invoices and payments: no double booking, four eyes, never above the invoice', async () => {
  const x = T.a;
  const si = await as(x.id, x.admin, async (c) => {
    await fails(c, () => c.query("INSERT INTO sp.supplier_invoices (supplier_contact_id, supplier_ref, invoice_date, subtotal, vat) VALUES ($1,'A1',sp.today(),1,0)", [x.customer]), /must be a supplier/);
    const id = (await one(c, "INSERT INTO sp.supplier_invoices (supplier_contact_id, supplier_ref, invoice_date, subtotal, vat) VALUES ($1,'F-7781',sp.today(),1000,150) RETURNING id, total", [x.supplier]));
    assert.equal(id.total, '1150.00');
    await fails(c, () => c.query("INSERT INTO sp.supplier_invoices (supplier_contact_id, supplier_ref, invoice_date, subtotal, vat) VALUES ($1,'F-7781',sp.today(),1,0)", [x.supplier]), /duplicate key/);
    await fails(c, () => c.query("INSERT INTO sp.supplier_payments (number, supplier_invoice_id, amount, method) VALUES ($1,$2,10,'cash')", [no('PAY'), id.id]), /only approved supplier invoices/);
    await fails(c, () => c.query("UPDATE sp.supplier_invoices SET status = 'approved' WHERE id = $1", [id.id]), /entered a supplier invoice cannot approve it/);
    return id.id;
  }, { commit: true });
  await as(x.id, x.second, (c) => c.query("UPDATE sp.supplier_invoices SET status = 'approved' WHERE id = $1", [si]), { commit: true });
  const pay = await as(x.id, x.admin, async (c) => {
    await fails(c, () => c.query("UPDATE sp.supplier_invoices SET notes = 'x' WHERE id = $1", [si]), /approved and cannot change/);
    await fails(c, () => c.query("INSERT INTO sp.supplier_payments (number, supplier_invoice_id, amount, method) VALUES ($1,$2,1150.01,'bank_transfer')", [no('PAY'), si]), /more than what is left to pay \(1150\.00\)/);
    const p = (await one(c, "INSERT INTO sp.supplier_payments (number, supplier_invoice_id, amount, method) VALUES ($1,$2,1000,'bank_transfer') RETURNING id", [no('PAY'), si])).id;
    await fails(c, () => c.query("UPDATE sp.supplier_payments SET status = 'approved' WHERE id = $1", [p]), /requested a payment cannot approve it/);
    await fails(c, () => c.query("UPDATE sp.supplier_payments SET status = 'paid' WHERE id = $1", [p]), /invalid payment transition pending → paid/);
    await fails(c, () => c.query("INSERT INTO sp.supplier_payments (number, supplier_invoice_id, amount, method) VALUES ($1,$2,151,'cash')", [no('PAY'), si]), /left to pay \(150\.00\)/,
      'pending requests count against the invoice');
    return p;
  }, { commit: true });
  await as(x.id, x.second, async (c) => {
    await fails(c, () => c.query("UPDATE sp.supplier_payments SET amount = 1 WHERE id = $1", [pay]), /cannot be changed/);
    await c.query("UPDATE sp.supplier_payments SET status = 'approved' WHERE id = $1", [pay]);
    await c.query("UPDATE sp.supplier_payments SET status = 'paid', reference = 'TRX-1' WHERE id = $1", [pay]);
    const p = await one(c, 'SELECT approved_by, paid_by, paid_on FROM sp.supplier_payments WHERE id = $1', [pay]);
    assert.equal(p.approved_by, x.second);
    await fails(c, () => c.query('DELETE FROM sp.supplier_payments WHERE id = $1', [pay]), /permission denied/);
  });
});

test('another tenant sees nothing', async () => {
  const ids = await as(T.a.id, T.a.admin, async (c) => ({ inv: await invoice(c, T.a, [['1', '1']]) }), { commit: true });
  await as(T.b.id, T.b.admin, async (c) => {
    assert.equal((await c.query('SELECT 1 FROM sp.invoices WHERE id = $1', [ids.inv])).rowCount, 0);
    assert.equal((await c.query('SELECT 1 FROM sp.receipts')).rowCount, 0);
    assert.equal((await c.query('SELECT 1 FROM sp.supplier_invoices')).rowCount, 0);
    await fails(c, () => receipt(c, T.b, ids.inv, '1'), /foreign key/);
  });
});
