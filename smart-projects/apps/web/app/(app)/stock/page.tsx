'use client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { FormEvent, Suspense, useCallback, useEffect, useState } from 'react';
import { StockDialog, StockMode, Warehouse } from '@/components/stock/StockDialog';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Select, Tabs } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDate, fmtMoney, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

interface Row { item_id: string; warehouse_id: string; quantity: string; avg_cost?: string; value?: string; min_qty: string | null; low: boolean; on_order: string;
  sku: string; name_ar: string; name_en: string | null; unit: string; color_hex: string | null; warehouse_code: string; warehouse_name: string }
interface Move { id: number; quantity: string; unit_cost?: string; created_at: string; number: string; kind: string; note: string | null; po_id: string | null; po_number: string | null;
  sku: string; name_ar: string; name_en: string | null; unit: string; warehouse_code: string; project_id: string | null; project_code: string | null; project_name: string | null; created_by_name: string | null }

function StockPage() {
  const { t, locale } = useI18n();
  const { can } = useSession();
  const params = useSearchParams();
  const [tab, setTab] = useState<'levels' | 'ledger'>('levels');
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [wh, setWh] = useState('');
  const [q, setQ] = useState('');
  const [low, setLow] = useState(params.get('low') === 'true');
  const [data, setData] = useState<{ items: Row[]; costVisible: boolean; totalValue?: string } | null>(null);
  const [moves, setMoves] = useState<Move[] | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [dialog, setDialog] = useState<StockMode | null>(null);
  const [minEdit, setMinEdit] = useState<{ row: Row; value: string } | null>(null);
  const name = (r: { name_ar: string; name_en: string | null }) => (locale === 'ar' ? r.name_ar : r.name_en ?? r.name_ar);

  useEffect(() => { api<Warehouse[]>('/warehouses').then(setWarehouses).catch(() => undefined); }, []);
  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ ...(wh ? { warehouseId: wh } : {}), ...(q ? { q } : {}), ...(low ? { low: 'true' } : {}) });
      setData(await api(`/stock?${qs}`));
      if (tab === 'ledger') setMoves(await api<Move[]>(`/stock/movements?${wh ? `warehouseId=${wh}&` : ''}limit=200`));
    } catch (e) { setError(errorText(e, t)); }
  }, [wh, q, low, tab, t]);
  useEffect(() => { const h = setTimeout(load, 200); return () => clearTimeout(h); }, [load]);

  const saveMin = async (e: FormEvent) => {
    e.preventDefault();
    if (!minEdit) return;
    try {
      await api('/stock/min-qty', { method: 'PUT', body: { itemId: minEdit.row.item_id, warehouseId: minEdit.row.warehouse_id, minQty: minEdit.value === '' ? null : minEdit.value } });
      setMinEdit(null); await load();
    } catch (err) { setError(errorText(err, t)); }
  };
  const money = (v?: string | null) => fmtMoney(v, locale);

  return (
    <>
      <PageHeader title={t('stock_title')} hint={t('stock_hint')} actions={<>
        {can('inventory.create') && <Button icon="box" onClick={() => setDialog('issue')}>{t('stock_issue')}</Button>}
        {can('inventory.edit') && <Button variant="secondary" icon="swap2" onClick={() => setDialog('transfer')}>{t('stock_transfer')}</Button>}
        {can('inventory.approve') && <Button variant="secondary" icon="checklist" onClick={() => setDialog('count')}>{t('stock_count')}</Button>}
      </>} />
      <Alert>{error}</Alert>
      {msg && <Alert tone="success">{msg}</Alert>}
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'levels', label: t('stock_levels') }, { key: 'ledger', label: t('stock_ledger') }]} />
      <Card>
        <div className="toolbar">
          <Input type="search" aria-label={t('scan_hint')} placeholder={t('scan_hint')} value={q} onChange={(e) => setQ(e.target.value)} />
          <Select aria-label={t('warehouse')} value={wh} onChange={(e) => setWh(e.target.value)}>
            <option value="">{t('stock_all_wh')}</option>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
          </Select>
          {tab === 'levels' && <label className="row small"><input type="checkbox" checked={low} onChange={(e) => setLow(e.target.checked)} />{t('stock_low_only')}</label>}
          {data?.totalValue && <span className="muted small" style={{ marginInlineStart: 'auto' }}>{t('stock_total_value')}: <strong className="num" data-testid="stock-value">{money(data.totalValue)}</strong></span>}
        </div>
        {tab === 'levels' && (!data ? <Empty>{t('loading')}</Empty> : !data.items.length ? <Empty>{t('stock_none')}</Empty> : (
          <div className="table-wrap" tabIndex={0}>
            <table className="table">
              <thead><tr><th>{t('item')}</th><th>{t('warehouse')}</th><th className="num">{t('stock_qty')}</th><th className="num">{t('stock_on_order')}</th>
                <th className="num">{t('stock_min')}</th>{data.costVisible && <><th className="num">{t('stock_avg_cost')}</th><th className="num">{t('stock_value')}</th></>}</tr></thead>
              <tbody>{data.items.map((r) => (
                <tr key={`${r.item_id}-${r.warehouse_id}`} data-row={`${r.sku}@${r.warehouse_code}`}>
                  <td>{r.color_hex && <span className="swatch" style={{ background: r.color_hex }} />}<strong><bdi dir="ltr">{r.sku}</bdi></strong> {name(r)}</td>
                  <td><bdi dir="ltr">{r.warehouse_code}</bdi></td>
                  <td className="num"><strong>{Number(r.quantity)}</strong> <span className="small muted">{t(`u_${r.unit}` as TKey)}</span> {r.low && <Badge tone="danger">{t('stock_low')}</Badge>}</td>
                  <td className="num">{Number(r.on_order) || '—'}</td>
                  <td className="num">{can('inventory.edit')
                    ? <button type="button" className="link-btn" aria-label={`${t('stock_set_min')} ${r.sku}`} onClick={() => setMinEdit({ row: r, value: r.min_qty == null ? '' : String(Number(r.min_qty)) })}>{r.min_qty == null ? '—' : Number(r.min_qty)}</button>
                    : r.min_qty == null ? '—' : Number(r.min_qty)}</td>
                  {data.costVisible && <><td className="num">{money(r.avg_cost)}</td><td className="num">{money(r.value)}</td></>}
                </tr>))}</tbody>
            </table>
          </div>
        ))}
        {tab === 'ledger' && (!moves ? <Empty>{t('loading')}</Empty> : !moves.length ? <Empty>{t('stock_none')}</Empty> : (
          <div className="table-wrap" tabIndex={0}>
            <table className="table">
              <thead><tr><th>{t('created_at')}</th><th>{t('stock_doc')}</th><th>{t('item')}</th><th>{t('warehouse')}</th><th className="num">{t('po_qty')}</th>
                {data?.costVisible && <th className="num">{t('po_unit_cost')}</th>}<th>{t('project_name')}</th></tr></thead>
              <tbody>{moves.map((m) => (
                <tr key={m.id}>
                  <td className="small">{fmtDate(m.created_at, locale)}<div className="muted"><bdi>{m.created_by_name}</bdi></div></td>
                  <td><Badge tone={Number(m.quantity) > 0 ? 'success' : 'neutral'}>{t(`sk_${m.kind}` as TKey)}</Badge> <bdi dir="ltr">{m.number}</bdi>
                    {m.po_id && <div className="small"><Link href={`/purchase-orders/${m.po_id}`}><bdi dir="ltr">{m.po_number}</bdi></Link></div>}
                    {m.note && <div className="small muted">{m.note}</div>}</td>
                  <td><bdi dir="ltr">{m.sku}</bdi> {name(m)}</td>
                  <td><bdi dir="ltr">{m.warehouse_code}</bdi></td>
                  <td className={`num ${Number(m.quantity) < 0 ? 'text-danger' : ''}`}><bdi dir="ltr">{Number(m.quantity) > 0 ? '+' : ''}{Number(m.quantity)}</bdi></td>
                  {data?.costVisible && <td className="num">{money(m.unit_cost)}</td>}
                  <td>{m.project_id ? <Link href={`/projects/${m.project_id}`}>{m.project_name}</Link> : '—'}</td>
                </tr>))}</tbody>
            </table>
          </div>
        ))}
      </Card>
      {dialog && <StockDialog mode={dialog} open onClose={() => setDialog(null)} onDone={(m) => { setDialog(null); setMsg(m); void load(); }} />}
      <Modal open={!!minEdit} title={t('stock_set_min')} onClose={() => setMinEdit(null)}
        footer={<><Button variant="secondary" onClick={() => setMinEdit(null)}>{t('cancel')}</Button><Button type="submit" form="min-form">{t('save')}</Button></>}>
        {minEdit && <form id="min-form" onSubmit={saveMin}>
          <p><bdi dir="ltr">{minEdit.row.sku}</bdi> {name(minEdit.row)} · <bdi dir="ltr">{minEdit.row.warehouse_code}</bdi></p>
          <Field label={t('stock_min')}>{(id) => <Input id={id} inputMode="decimal" value={minEdit.value} onChange={(e) => setMinEdit({ ...minEdit, value: e.target.value })} />}</Field>
        </form>}
      </Modal>
    </>
  );
}

export default function Page() { return <Suspense><StockPage /></Suspense>; }
