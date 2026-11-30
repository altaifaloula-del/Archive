'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Empty, Field, Modal, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fill, fmtDay, fmtMoney, TKey, useI18n } from '@/lib/i18n';
import { POStatusBadge } from './po';
import { StockDialog, StockMode, Warehouse } from './StockDialog';

interface NeedRow {
  item_id: string; sku: string; name_ar: string; name_en: string | null; unit: string; supplier_name: string | null;
  needed: string; ordered: string; received: string; issued: string; on_hand: string; to_order: string;
}
interface Needs {
  accepted: { id: string; number: string; version: number; total: string }[];
  orders: { id: string; number: string; status: string; total: string; supplier_name: string; expected_date: string | null }[];
  items: NeedRow[]; costVisible: boolean; rights: { generate: boolean; issue: boolean };
}
interface Costs {
  items: { item_id: string; sku: string; name_ar: string; name_en: string | null; unit: string; est_qty: string; est_cost: string | null; actual_qty: string; actual_cost: string; committed_cost: string; variance: string | null }[];
  totals: { materials_est: string; materials_actual: string; materials_committed: string; services_est: string; revenue: string; quoted_cost: string };
}
const n = (v: string) => Number(v);

export function ProcurementTab({ projectId, viewCosts }: { projectId: string; viewCosts: boolean }) {
  const { t, locale } = useI18n();
  const [d, setD] = useState<Needs | null>(null);
  const [costs, setCosts] = useState<Costs | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [gen, setGen] = useState(false);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [wh, setWh] = useState('');
  const [genErr, setGenErr] = useState('');
  const [dialog, setDialog] = useState<StockMode | null>(null);
  const name = (r: { name_ar: string; name_en: string | null }) => (locale === 'ar' ? r.name_ar : r.name_en ?? r.name_ar);

  const load = useCallback(async () => {
    try {
      setD(await api<Needs>(`/projects/${projectId}/procurement`));
      if (viewCosts) setCosts(await api<Costs>(`/projects/${projectId}/cost-comparison`));
    } catch (e) { setError(errorText(e, t)); }
  }, [projectId, t, viewCosts]);
  useEffect(() => { void load(); }, [load]);

  const openGenerate = async () => {
    setGenErr('');
    const w = await api<Warehouse[]>('/warehouses').catch(() => []);
    setWarehouses(w); setWh(w[0]?.id ?? ''); setGen(true);
  };
  const generate = async () => {
    setGenErr('');
    try {
      const r = await api<{ created: { number: string }[]; skipped: { sku: string }[] }>(`/projects/${projectId}/procurement/generate`, { method: 'POST', body: { warehouseId: wh } });
      setGen(false);
      await load();
      setMsg([fill(t('pr_generated'), { n: r.created.length }), r.skipped.length ? fill(t('pr_skipped_no_supplier'), { items: r.skipped.map((s) => s.sku).join('، ') }) : ''].filter(Boolean).join(' '));
    } catch (e) { setGenErr(errorText(e, t)); }
  };

  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const toOrder = d.items.some((i) => n(i.to_order) > 0);
  const issuable = d.items.filter((i) => n(i.needed) - n(i.issued) > 0).map((i) => ({ itemId: i.item_id, quantity: String(Math.round((n(i.needed) - n(i.issued)) * 1000) / 1000) }));
  const returnable = d.items.filter((i) => n(i.issued) > 0).map((i) => ({ id: i.item_id, sku: i.sku, name: name(i), unit: i.unit, available: n(i.issued) }));
  const money = (v: string | null) => fmtMoney(v, locale);

  return (
    <div className="grid" style={{ gap: 16 }}>
      <Alert>{error}</Alert>
      {msg && <Alert tone="success">{msg}</Alert>}
      <Card title={t('pr_needs')} actions={<>
        {d.rights.generate && toOrder && <Button className="btn-sm" icon="cart" onClick={openGenerate}>{t('pr_generate')}</Button>}
        {d.rights.issue && <Button className="btn-sm" variant="secondary" icon="box" onClick={() => setDialog('issue')}>{t('pr_issue')}</Button>}
        {d.rights.issue && returnable.length > 0 && <Button className="btn-sm" variant="secondary" onClick={() => setDialog('return')}>{t('pr_return')}</Button>}
      </>}>
        <p className="small muted" style={{ marginTop: 0 }}>{t('pr_needs_hint')}{d.accepted.length > 0 && <> · {d.accepted.map((q) => <bdi key={q.id} dir="ltr">{q.number} v{q.version} </bdi>)}</>}</p>
        {!d.accepted.length && <Alert tone="info">{t('pr_no_accepted')}</Alert>}
        {d.items.length > 0 && (
          <div className="table-wrap" tabIndex={0}>
            <table className="table needs-table">
              <thead><tr><th>{t('item')}</th><th>{t('po_supplier')}</th><th className="num">{t('pr_needed')}</th><th className="num">{t('pr_ordered')}</th>
                <th className="num">{t('po_received')}</th><th className="num">{t('pr_issued')}</th><th className="num">{t('pr_on_hand')}</th><th className="num">{t('pr_to_order')}</th></tr></thead>
              <tbody>
                {d.items.map((i) => (
                  <tr key={i.item_id} data-item={i.sku}>
                    <td><strong><bdi dir="ltr">{i.sku}</bdi></strong> {name(i)}<div className="small muted">{t(`u_${i.unit}` as TKey)}</div></td>
                    <td>{i.supplier_name ?? <Badge tone="danger">{t('pr_supplier_missing')}</Badge>}</td>
                    <td className="num">{n(i.needed)}</td><td className="num">{n(i.ordered)}</td><td className="num">{n(i.received)}</td>
                    <td className="num">{n(i.issued)}</td><td className="num">{n(i.on_hand)}</td>
                    <td className="num">{n(i.to_order) > 0 ? <Badge tone="gold">{n(i.to_order)}</Badge> : '✓'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title={t('pr_orders')}>
        {!d.orders.length ? <Empty>{t('po_none')}</Empty> : (
          <div className="table-wrap" tabIndex={0}>
            <table className="table">
              <thead><tr><th>{t('po_number')}</th><th>{t('po_supplier')}</th><th>{t('status')}</th><th>{t('po_expected')}</th><th className="num">{t('q_total')}</th></tr></thead>
              <tbody>{d.orders.map((o) => (
                <tr key={o.id}>
                  <td><Link href={`/purchase-orders/${o.id}`}><bdi dir="ltr">{o.number}</bdi></Link></td><td>{o.supplier_name}</td>
                  <td><POStatusBadge status={o.status} /></td><td className="num">{fmtDay(o.expected_date, locale)}</td><td className="num">{money(o.total)}</td>
                </tr>))}</tbody>
            </table>
          </div>
        )}
      </Card>

      {costs && (
        <Card title={t('pr_costs')}>
          <div className="grid grid-kpi" style={{ marginBottom: 12 }}>
            <div className="kpi"><div><div className="kpi-label">{t('pr_revenue')}</div><div className="kpi-value num" style={{ fontSize: 20 }}>{money(costs.totals.revenue)}</div></div></div>
            <div className="kpi"><div><div className="kpi-label">{t('pr_materials')} · {t('pr_est')}</div><div className="kpi-value num" style={{ fontSize: 20 }}>{money(costs.totals.materials_est)}</div></div></div>
            <div className="kpi"><div><div className="kpi-label">{t('pr_materials')} · {t('pr_actual')}</div><div className="kpi-value num" style={{ fontSize: 20 }} data-testid="actual-cost">{money(costs.totals.materials_actual)}</div></div></div>
            <div className="kpi"><div><div className="kpi-label">{t('pr_committed')}</div><div className="kpi-value num" style={{ fontSize: 20 }}>{money(costs.totals.materials_committed)}</div></div></div>
          </div>
          <div className="table-wrap" tabIndex={0}>
            <table className="table">
              <thead><tr><th>{t('item')}</th><th className="num">{t('pr_est')}</th><th className="num">{t('pr_actual')}</th><th className="num">{t('pr_variance')}</th></tr></thead>
              <tbody>{costs.items.map((r) => (
                <tr key={r.item_id}>
                  <td><bdi dir="ltr">{r.sku}</bdi> {name(r)}</td>
                  <td className="num">{n(r.est_qty)} · {money(r.est_cost)}</td>
                  <td className="num">{n(r.actual_qty)} · {money(r.actual_cost)}</td>
                  <td className={`num ${r.variance && n(r.variance) > 0 ? 'text-danger' : ''}`}>{r.variance == null ? '—' : money(r.variance)}</td>
                </tr>))}
                <tr><td>{t('pr_services_est')}</td><td className="num">{money(costs.totals.services_est)}</td><td /><td /></tr>
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={gen} title={t('pr_generate')} onClose={() => setGen(false)}
        footer={<><Button variant="secondary" onClick={() => setGen(false)}>{t('cancel')}</Button><Button onClick={generate} disabled={!wh}>{t('pr_generate')}</Button></>}>
        <Alert>{genErr}</Alert>
        <p>{t('pr_generate_hint')}</p>
        <Field label={t('po_deliver_to')}>{(id) => <Select id={id} value={wh} onChange={(e) => setWh(e.target.value)}>
          {warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}</Select>}</Field>
      </Modal>
      {dialog && <StockDialog mode={dialog} open onClose={() => setDialog(null)} projectId={projectId}
        returnable={returnable} initial={dialog === 'issue' ? issuable : undefined}
        onDone={async (m) => { setDialog(null); await load(); setMsg(m); }} />}
    </div>
  );
}
