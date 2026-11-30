'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { METHODS } from '@/components/fin/ReceiptDialog';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDate, fmtDay, fmtMoney, TKey, useI18n } from '@/lib/i18n';

interface D {
  invoice: { id: string; supplier_ref: string; status: string; subtotal: string; vat: string; total: string; received_value: string | null; variance: string | null; invoice_date: string;
    due_date: string | null; notes: string | null; decision_note: string | null; created_by_name: string | null; approved_by_name: string | null; approved_at: string | null; needs_reason: boolean; project_id: string | null };
  supplier: { id: string; name: string; vat_number: string | null };
  po: { id: string; number: string; status: string; total: string } | null;
  payments: { id: string; number: string; amount: string; method: string; reference: string | null; status: string; requested_by_name: string | null; approved_by_name: string | null; paid_on: string | null; requested_at: string; decision_note: string | null }[];
  paid: string; available: string;
  rights: { approve: boolean; request: boolean; approvePayment: boolean; pay: boolean; delete: boolean };
}
type Act = { kind: 'approve' | 'reject' } | { kind: 'request' } | { kind: 'pay-approve' | 'pay-reject' | 'pay-paid'; id: string };

export default function SupplierInvoicePage() {
  const { id } = useParams<{ id: string }>();
  const { t, locale } = useI18n();
  const [d, setD] = useState<D | null>(null);
  const [error, setError] = useState('');
  const [act, setAct] = useState<Act | null>(null);
  const [note, setNote] = useState('');
  const [pay, setPay] = useState({ amount: '', method: 'bank_transfer', reference: '' });
  const [formErr, setFormErr] = useState('');
  const load = useCallback(() => api<D>(`/supplier-invoices/${id}`).then(setD).catch((e) => setError(errorText(e, t))), [id, t]);
  useEffect(() => { void load(); }, [load]);
  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const si = d.invoice;
  const money = (v: string | null) => fmtMoney(v, locale);
  const run = async (e?: FormEvent) => {
    e?.preventDefault(); if (!act) return; setFormErr('');
    try {
      if (act.kind === 'approve' || act.kind === 'reject') await api(`/supplier-invoices/${id}/${act.kind}`, { method: 'POST', body: { note: note || undefined } });
      if (act.kind === 'request') await api(`/supplier-invoices/${id}/payments`, { method: 'POST', body: { ...pay, reference: pay.reference || null } });
      if (act.kind === 'pay-approve') await api(`/supplier-payments/${act.id}/approve`, { method: 'POST', body: {} });
      if (act.kind === 'pay-reject') await api(`/supplier-payments/${act.id}/reject`, { method: 'POST', body: { note } });
      if (act.kind === 'pay-paid') await api(`/supplier-payments/${act.id}/paid`, { method: 'POST', body: { reference: note || null } });
      setAct(null); setNote(''); await load();
    } catch (err) { setFormErr(errorText(err, t)); }
  };
  const label: Record<Act['kind'], string> = { approve: t('si_approve'), reject: t('si_reject'), request: t('sp_request'), 'pay-approve': t('sp_approve'), 'pay-reject': t('sp_reject'), 'pay-paid': t('sp_paid') };

  return (
    <>
      <PageHeader title={`${d.supplier.name} · ${si.supplier_ref}`} hint={`${fmtDay(si.invoice_date, locale)}${d.po ? ` · ${d.po.number}` : ''}`} actions={<>
        <Badge tone={si.status === 'approved' ? 'success' : si.status === 'rejected' ? 'danger' : 'gold'}>{t(`sis_${si.status}` as TKey)}</Badge>
        <Link className="btn btn-secondary btn-sm" href="/supplier-invoices">{t('back')}</Link>
        {si.status === 'draft' && d.rights.approve && <><Button className="btn-sm" onClick={() => { setFormErr(''); setNote(''); setAct({ kind: 'approve' }); }}>{t('si_approve')}</Button>
          <Button className="btn-sm" variant="danger" onClick={() => { setFormErr(''); setNote(''); setAct({ kind: 'reject' }); }}>{t('si_reject')}</Button></>}
        {si.status === 'approved' && d.rights.request && Number(d.available) > 0 && <Button className="btn-sm" icon="coins" onClick={() => { setFormErr(''); setPay({ amount: d.available, method: 'bank_transfer', reference: '' }); setAct({ kind: 'request' }); }}>{t('sp_request')}</Button>}
      </>} />
      <Alert>{error}</Alert>
      {si.status === 'draft' && si.needs_reason && <Alert tone="info">{t('si_needs_reason')}</Alert>}
      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <Card title={t('q_total')}>
          <dl className="totals">
            <dt>{t('q_subtotal')}</dt><dd>{money(si.subtotal)}</dd><dt>{t('q_vat')}</dt><dd>{money(si.vat)}</dd>
            <dt className="grand">{t('q_grand_total')}</dt><dd className="grand">{money(si.total)}</dd>
            {si.received_value != null && <><dt>{t('si_received_value')}</dt><dd>{money(si.received_value)}</dd>
              <dt>{t('si_variance')}</dt><dd className={Number(si.variance) !== 0 ? 'text-danger' : ''} data-testid="variance">{money(si.variance)}</dd></>}
            <dt>{t('inv_paid')}</dt><dd>{money(d.paid)}</dd>
          </dl>
        </Card>
        <Card title={t('details_section')}>
          <dl className="facts small">
            <dt>{t('po_supplier')}</dt><dd>{d.supplier.name}{d.supplier.vat_number && <> · <bdi dir="ltr">{d.supplier.vat_number}</bdi></>}</dd>
            {d.po && <><dt>{t('si_po')}</dt><dd><Link href={`/purchase-orders/${d.po.id}`}><bdi dir="ltr">{d.po.number}</bdi></Link></dd></>}
            {si.project_id && <><dt>{t('project_name')}</dt><dd><Link href={`/projects/${si.project_id}`}>→</Link></dd></>}
            <dt>{t('inv_due')}</dt><dd>{fmtDay(si.due_date, locale)}</dd>
            <dt>{t('created_at')}</dt><dd><bdi>{si.created_by_name}</bdi></dd>
            {si.approved_by_name && <><dt>{t('po_approved_by')}</dt><dd><bdi>{si.approved_by_name}</bdi> · {fmtDate(si.approved_at!, locale)}</dd></>}
            {si.decision_note && <><dt>{t('q_note')}</dt><dd>{si.decision_note}</dd></>}
            {si.notes && <><dt>{t('q_notes')}</dt><dd>{si.notes}</dd></>}
          </dl>
        </Card>
      </div>
      <Card title={t('sp_payments')}>
        <p className="small muted" style={{ marginTop: 0 }}>{t('sp_four_eyes')}</p>
        {!d.payments.length ? <Empty>—</Empty> : (
          <div className="table-wrap" tabIndex={0}><table className="table">
            <thead><tr><th>{t('stock_doc')}</th><th>{t('status')}</th><th>{t('sp_requested_by')}</th><th>{t('rc_method')}</th><th className="num">{t('rc_amount')}</th><th /></tr></thead>
            <tbody>{d.payments.map((p) => (
              <tr key={p.id} data-payment={p.number}><td><bdi dir="ltr">{p.number}</bdi><div className="small muted">{fmtDate(p.requested_at, locale)}</div></td>
                <td><Badge tone={p.status === 'paid' ? 'success' : p.status === 'rejected' ? 'danger' : 'gold'}>{t(`sps_${p.status}` as TKey)}</Badge>
                  {p.approved_by_name && <div className="small muted">{t('po_approved_by')}: <bdi>{p.approved_by_name}</bdi></div>}</td>
                <td><bdi>{p.requested_by_name}</bdi></td><td>{t(`pm_${p.method}` as TKey)}{p.reference && <div className="small"><bdi dir="ltr">{p.reference}</bdi></div>}</td>
                <td className="num">{money(p.amount)}</td>
                <td className="actions-cell">
                  {p.status === 'pending' && d.rights.approvePayment && <><Button className="btn-sm" onClick={() => { setFormErr(''); setAct({ kind: 'pay-approve', id: p.id }); }}>{t('sp_approve')}</Button>
                    <Button className="btn-sm" variant="ghost" onClick={() => { setFormErr(''); setNote(''); setAct({ kind: 'pay-reject', id: p.id }); }}>{t('sp_reject')}</Button></>}
                  {p.status === 'approved' && d.rights.pay && <Button className="btn-sm" onClick={() => { setFormErr(''); setNote(''); setAct({ kind: 'pay-paid', id: p.id }); }}>{t('sp_paid')}</Button>}
                </td></tr>))}</tbody>
          </table></div>
        )}
      </Card>
      <Modal open={!!act} title={act ? label[act.kind] : ''} onClose={() => setAct(null)}
        footer={<><Button variant="secondary" onClick={() => setAct(null)}>{t('cancel')}</Button><Button type="submit" form="si-act">{act ? label[act.kind] : ''}</Button></>}>
        <form id="si-act" onSubmit={run}>
          <Alert>{formErr}</Alert>
          {act?.kind === 'request' ? <div className="grid grid-3">
            <Field label={t('rc_amount')}>{(fid) => <Input id={fid} inputMode="decimal" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} />}</Field>
            <Field label={t('rc_method')}>{(fid) => <Select id={fid} value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}>
              {METHODS.map((m) => <option key={m} value={m}>{t(`pm_${m}`)}</option>)}</Select>}</Field>
            <Field label={t('rc_reference')}>{(fid) => <Input id={fid} dir="ltr" value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} />}</Field>
          </div> : act?.kind === 'pay-approve' ? <p>{t('sp_four_eyes')}</p> : (
            <Field label={act?.kind === 'pay-paid' ? t('rc_reference') : act?.kind === 'approve' ? t('q_note') : t('po_reason')}>{(fid) =>
              <Textarea id={fid} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>)}
        </form>
      </Modal>
    </>
  );
}
