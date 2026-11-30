'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Empty, Input } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDay, TKey, useI18n } from '@/lib/i18n';

interface R { rfq: { id: string; number: string; title: string; status: string; due_date: string | null; notes: string | null; my_status: string; awarded: boolean };
  lines: { id: string; description: string; quantity: string; unit: string }[];
  quotes: { line_id: string; unit_price: string; lead_time_days: number | null; note: string | null }[] }

export default function PortalRfq() {
  const { id } = useParams<{ id: string }>();
  const { t, locale } = useI18n();
  const [d, setD] = useState<R | null>(null);
  const [form, setForm] = useState<Record<string, { price: string; lead: string }>>({});
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const load = useCallback(() => api<R>(`/portal/rfqs/${id}`).then((r) => {
    setD(r); setForm(Object.fromEntries(r.lines.map((l) => { const q = r.quotes.find((x) => x.line_id === l.id); return [l.id, { price: q?.unit_price ?? '', lead: q?.lead_time_days?.toString() ?? '' }]; })));
  }).catch((e) => setError(errorText(e, t))), [id, t]);
  useEffect(() => { void load(); }, [load]);
  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const open = d.rfq.status === 'sent';
  const submit = async (decline = false) => {
    setError(''); setMsg('');
    try {
      await api(`/portal/rfqs/${id}/quote`, { method: 'POST', body: decline ? { decline: true } : {
        lines: Object.entries(form).filter(([, v]) => v.price !== '').map(([lineId, v]) => ({ lineId, unitPrice: v.price, leadTimeDays: v.lead === '' ? null : Number(v.lead) })) } });
      setMsg(decline ? t('rfq_declined') : t('portal_rfq_submitted')); await load();
    } catch (e) { setError(errorText(e, t)); }
  };
  const total = d.lines.reduce((a, l) => a + Number(form[l.id]?.price || 0) * Number(l.quantity), 0);
  return (
    <>
      <Link href="/portal" className="small">{t('back')}</Link>
      <h1 className="portal-title">{d.rfq.title}</h1>
      <p className="muted"><bdi dir="ltr">{d.rfq.number}</bdi> · {t('inv_due')}: {fmtDay(d.rfq.due_date, locale)} · <Badge tone="navy">{t(`rfq_${d.rfq.my_status}` as TKey)}</Badge>
        {d.rfq.awarded && <> <Badge tone="success">{t('portal_awarded')}</Badge></>}</p>
      {d.rfq.notes && <Alert tone="info">{d.rfq.notes}</Alert>}
      <Alert>{error}</Alert>{msg && <Alert tone="success">{msg}</Alert>}
      <Card>
        <div className="table-wrap" tabIndex={0}><table className="table">
          <thead><tr><th>{t('item')}</th><th className="num">{t('po_qty')}</th><th className="num">{t('po_unit_cost')}</th><th className="num">{t('portal_lead_time')}</th></tr></thead>
          <tbody>{d.lines.map((l) => (
            <tr key={l.id} data-line={l.description}><td>{l.description}</td><td className="num">{Number(l.quantity)} {t(`u_${l.unit}` as TKey)}</td>
              <td className="num"><Input className="num-input" inputMode="decimal" aria-label={`${t('po_unit_cost')} ${l.description}`} disabled={!open} value={form[l.id]?.price ?? ''}
                onChange={(e) => setForm({ ...form, [l.id]: { ...form[l.id], price: e.target.value } })} /></td>
              <td className="num"><Input className="num-input narrow" inputMode="numeric" aria-label={`${t('portal_lead_time')} ${l.description}`} disabled={!open} value={form[l.id]?.lead ?? ''}
                onChange={(e) => setForm({ ...form, [l.id]: { ...form[l.id], lead: e.target.value } })} /></td></tr>))}</tbody>
        </table></div>
        <p className="num"><strong>{t('q_subtotal')}: {total.toLocaleString('en-US', { minimumFractionDigits: 2 })} SAR</strong></p>
        {open && <div className="row"><Button onClick={() => submit(false)}>{t('portal_rfq_quote')}</Button><Button variant="ghost" onClick={() => submit(true)}>{t('portal_rfq_decline')}</Button></div>}
      </Card>
    </>
  );
}
