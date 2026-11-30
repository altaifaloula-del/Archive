'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Empty, Field, Input, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDate, fmtDay, fmtMoney, TKey, useI18n } from '@/lib/i18n';

interface P { po: { id: string; number: string; status: string; subtotal: string; vat: string; total: string; expected_date: string | null; notes: string | null };
  lines: { description: string; quantity: string; unit: string; unit_cost: string; net: string; received_qty: string; supplier_sku: string | null }[];
  warehouse: { name: string; address: string | null }; acknowledgements: { confirmed_date: string | null; note: string | null; created_at: string }[]; receipts: { number: string; created_at: string }[] }

export default function PortalPo() {
  const { id } = useParams<{ id: string }>();
  const { t, locale } = useI18n();
  const [d, setD] = useState<P | null>(null);
  const [ack, setAck] = useState({ confirmedDate: '', note: '' });
  const [error, setError] = useState('');
  const load = useCallback(() => api<P>(`/portal/purchase-orders/${id}`).then((r) => { setD(r); setAck({ confirmedDate: r.po.expected_date ?? '', note: '' }); }).catch((e) => setError(errorText(e, t))), [id, t]);
  useEffect(() => { void load(); }, [load]);
  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const send = async () => { try { await api(`/portal/purchase-orders/${id}/acknowledge`, { method: 'POST', body: { confirmedDate: ack.confirmedDate || null, note: ack.note || undefined } }); await load(); } catch (e) { setError(errorText(e, t)); } };
  return (
    <>
      <Link href="/portal" className="small">{t('back')}</Link>
      <h1 className="portal-title"><bdi dir="ltr">{d.po.number}</bdi></h1>
      <p className="muted">{t(`pos_${d.po.status}` as TKey)} · {t('po_deliver_to')}: {d.warehouse.name}{d.warehouse.address ? ` — ${d.warehouse.address}` : ''} · {t('po_expected')}: {fmtDay(d.po.expected_date, locale)}</p>
      <Alert>{error}</Alert>
      <Card>
        <table className="table"><thead><tr><th>{t('item')}</th><th className="num">{t('po_qty')}</th><th className="num">{t('po_unit_cost')}</th><th className="num">{t('q_net')}</th><th className="num">{t('po_received')}</th></tr></thead>
          <tbody>{d.lines.map((l, i) => <tr key={i}><td>{l.description}{l.supplier_sku && <div className="small muted"><bdi dir="ltr">{l.supplier_sku}</bdi></div>}</td>
            <td className="num">{Number(l.quantity)} {t(`u_${l.unit}` as TKey)}</td><td className="num">{fmtMoney(l.unit_cost, locale)}</td><td className="num">{fmtMoney(l.net, locale)}</td><td className="num">{Number(l.received_qty)}</td></tr>)}</tbody></table>
        <dl className="totals"><dt>{t('q_subtotal')}</dt><dd>{fmtMoney(d.po.subtotal, locale)}</dd><dt>{t('q_vat')}</dt><dd>{fmtMoney(d.po.vat, locale)}</dd><dt className="grand">{t('q_grand_total')}</dt><dd className="grand">{fmtMoney(d.po.total, locale)}</dd></dl>
      </Card>
      <Card title={t('portal_acknowledge')}>
        {d.acknowledgements.map((a, i) => <p key={i} className="small">✓ {fmtDate(a.created_at, locale)}{a.confirmed_date && ` — ${t('po_expected')}: ${fmtDay(a.confirmed_date, locale)}`}{a.note && ` — ${a.note}`}</p>)}
        <div className="grid grid-2">
          <Field label={t('po_expected')}>{(fid) => <Input id={fid} type="date" value={ack.confirmedDate} onChange={(e) => setAck({ ...ack, confirmedDate: e.target.value })} />}</Field>
          <Field label={t('q_note')}>{(fid) => <Textarea id={fid} rows={1} value={ack.note} onChange={(e) => setAck({ ...ack, note: e.target.value })} />}</Field>
        </div>
        <Button onClick={send}>{t('portal_acknowledge')}</Button>
      </Card>
    </>
  );
}
