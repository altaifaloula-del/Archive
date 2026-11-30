'use client';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Warehouse } from '@/components/stock/StockDialog';
import { Alert, Badge, Button, Card, Empty, Field, Modal, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDay, fmtMoney, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

interface D { rfq: { id: string; number: string; title: string; status: string; due_date: string | null; awarded_contact_id: string | null; awarded_po_id: string | null };
  lines: { id: string; sku: string; description: string; quantity: string; unit: string }[];
  suppliers: { contact_id: string; name: string; status: string; note: string | null }[];
  quotes: { contact_id: string; line_id: string; unit_price: string; lead_time_days: number | null; note: string | null }[];
  totals: { contact_id: string; total: string; complete: boolean; lead_time_days: number | null }[]; best: Record<string, string | null> }
const TONE: Record<string, 'neutral' | 'gold' | 'success' | 'danger'> = { draft: 'neutral', sent: 'gold', closed: 'success', cancelled: 'danger' };

export default function RfqPage() {
  const { id } = useParams<{ id: string }>();
  const { t, locale } = useI18n();
  const { canAny } = useSession();
  const router = useRouter();
  const [d, setD] = useState<D | null>(null);
  const [error, setError] = useState('');
  const [award, setAward] = useState<{ contactId: string; warehouseId: string } | null>(null);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const load = useCallback(() => api<D>(`/rfqs/${id}`).then(setD).catch((e) => setError(errorText(e, t))), [id, t]);
  useEffect(() => { void load(); }, [load]);
  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const r = d.rfq;
  const post = async (path: string, body: object = {}) => { setError(''); try { await api(`/rfqs/${id}/${path}`, { method: 'POST', body }); await load(); } catch (e) { setError(errorText(e, t)); } };
  const openAward = async (contactId: string) => {
    const w = await api<Warehouse[]>('/warehouses').catch(() => []);
    setWarehouses(w); setAward({ contactId, warehouseId: w[0]?.id ?? '' });
  };
  const doAward = async () => {
    if (!award) return;
    try { const po = await api<{ id: string }>(`/rfqs/${id}/award`, { method: 'POST', body: award }); router.push(`/purchase-orders/${po.id}`); }
    catch (e) { setError(errorText(e, t)); setAward(null); }
  };
  const quote = (c: string, l: string) => d.quotes.find((q) => q.contact_id === c && q.line_id === l);
  const minTotal = Math.min(...d.totals.filter((x) => x.complete).map((x) => Number(x.total)));
  return (
    <>
      <PageHeader title={`${r.number} · ${r.title}`} hint={r.due_date ? `${t('rfq_due')}: ${fmtDay(r.due_date, locale)}` : undefined} actions={<>
        <Badge tone={TONE[r.status]}>{t(`rfqs_${r.status}` as TKey)}</Badge>
        {r.status === 'draft' && canAny('procurement.edit') && <Button className="btn-sm" onClick={() => post('send')}>{t('rfq_send')}</Button>}
        {['draft', 'sent'].includes(r.status) && canAny('procurement.edit') && <Button className="btn-sm" variant="danger" onClick={() => post('cancel')}>{t('cancel')}</Button>}
        {r.awarded_po_id && <Link className="btn btn-secondary btn-sm" href={`/purchase-orders/${r.awarded_po_id}`}>{t('rfq_po')}</Link>}
      </>} />
      <Alert>{error}</Alert>
      <Card title={t('rfq_compare')}>
        <div className="table-wrap" tabIndex={0}><table className="table compare">
          <thead><tr><th>{t('rfq_item')}</th><th className="num">{t('po_qty')}</th>
            {d.suppliers.map((s) => <th key={s.contact_id} className="num">{s.name}<div className="small muted">{t(`rfq_${s.status}` as TKey)}</div></th>)}</tr></thead>
          <tbody>
            {d.lines.map((l) => (
              <tr key={l.id}><td>{l.description}</td><td className="num">{Number(l.quantity)} {t(`u_${l.unit}` as TKey)}</td>
                {d.suppliers.map((s) => { const q = quote(s.contact_id, l.id); const best = d.best[l.id] === s.contact_id;
                  return <td key={s.contact_id} className={`num ${best ? 'best' : ''}`}>{q ? fmtMoney(q.unit_price, locale) : '—'}
                    {q?.lead_time_days != null && <div className="small muted">{q.lead_time_days} {t('rfq_days')}</div>}
                    {best && <div className="small">{t('rfq_best')}</div>}</td>; })}</tr>))}
            <tr className="total-row"><th colSpan={2}>{t('q_total')}</th>
              {d.suppliers.map((s) => { const x = d.totals.find((y) => y.contact_id === s.contact_id)!;
                return <td key={s.contact_id} className={`num ${x.complete && Number(x.total) === minTotal ? 'best' : ''}`}>
                  <strong>{Number(x.total) > 0 ? fmtMoney(x.total, locale) : '—'}</strong>{!x.complete && <div className="small muted">{t('rfq_incomplete')}</div>}
                  {r.awarded_contact_id === s.contact_id && <div><Badge tone="success">{t('rfqs_closed')}</Badge></div>}
                  {r.status === 'sent' && x.complete && canAny('purchase_orders.create') &&
                    <div><Button className="btn-sm" onClick={() => openAward(s.contact_id)}>{t('rfq_award')}</Button></div>}</td>; })}</tr>
          </tbody>
        </table></div>
        {d.suppliers.some((s) => s.note) && <ul className="small">{d.suppliers.filter((s) => s.note).map((s) => <li key={s.contact_id}><strong>{s.name}:</strong> {s.note}</li>)}</ul>}
      </Card>
      <Modal open={!!award} title={t('rfq_award')} onClose={() => setAward(null)}
        footer={<><Button variant="secondary" onClick={() => setAward(null)}>{t('cancel')}</Button><Button onClick={doAward} disabled={!award?.warehouseId}>{t('rfq_award')}</Button></>}>
        {award && <><p className="small">{t('rfq_award_hint')}</p>
          <Field label={t('po_deliver_to')}>{(fid) => <Select id={fid} value={award.warehouseId} onChange={(e) => setAward({ ...award, warehouseId: e.target.value })}>
            {warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}</Select>}</Field></>}
      </Modal>
    </>
  );
}
