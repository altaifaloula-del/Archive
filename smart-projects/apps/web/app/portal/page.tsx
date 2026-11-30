'use client';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDate, fmtDay, fmtMoney, TKey, todayIso, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

interface Proj { id: string; code: string; name: string; status: string; stage: { name_ar: string; name_en: string } | null; stage_index: number | null; stages: number;
  due_date: string | null; next_visit: string | null; site_city: string | null }
interface Sup {
  rfqs: { id: string; number: string; title: string; status: string; due_date: string | null; my_status: string; awarded: boolean }[];
  orders: { id: string; number: string; status: string; total: string; expected_date: string | null; acknowledged_at: string | null }[];
  invoices: { id: string; supplier_ref: string; status: string; total: string; invoice_date: string; po_number: string | null; paid: string }[];
  performance: { orders: number; delivered: number; on_time: number; late_open: number; avg_invoice_variance_pct: string | null; rfqs_invited: number; rfqs_answered: number };
}

function CustomerHome() {
  const { t, locale } = useI18n();
  const [rows, setRows] = useState<Proj[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api<Proj[]>('/portal/projects').then(setRows).catch((e) => setError(errorText(e, t))); }, [t]);
  if (!rows) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  return (
    <>
      <h1 className="portal-title">{t('portal_my_projects')}</h1>
      {!rows.length ? <Card><Empty>{t('portal_no_projects')}</Empty></Card> : (
        <div className="portal-cards">{rows.map((p) => (
          <Link key={p.id} href={`/portal/projects/${p.id}`} className="card portal-project" data-project={p.code}>
            <div className="spread"><strong>{p.name}</strong><bdi dir="ltr" className="small muted">{p.code}</bdi></div>
            <div className="small muted">{t('portal_stage')}</div>
            <div className="portal-stage">{p.stage ? (locale === 'ar' ? p.stage.name_ar : p.stage.name_en) : '—'}</div>
            <div className="progress"><div style={{ width: `${Math.round(((p.stage_index ?? 0) / Math.max(1, p.stages)) * 100)}%` }} /></div>
            {p.next_visit && <div className="small">{t('portal_next_visit')}: <strong>{fmtDate(p.next_visit, locale)}</strong></div>}
          </Link>))}</div>
      )}
    </>
  );
}

function SupplierHome() {
  const { t, locale } = useI18n();
  const [d, setD] = useState<Sup | null>(null);
  const [error, setError] = useState('');
  const [inv, setInv] = useState<{ poId: string; supplierRef: string; invoiceDate: string; subtotal: string; vat: string; file: File | null } | null>(null);
  const [formErr, setFormErr] = useState('');
  const load = useCallback(() => api<Sup>('/portal/supplier').then(setD).catch((e) => setError(errorText(e, t))), [t]);
  useEffect(() => { void load(); }, [load]);
  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const p = d.performance;
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (!inv) return; setFormErr('');
    try {
      const r = await api<{ id: string }>('/portal/supplier-invoices', { method: 'POST', body: { poId: inv.poId || null, supplierRef: inv.supplierRef, invoiceDate: inv.invoiceDate, subtotal: inv.subtotal, vat: inv.vat } });
      if (inv.file) {
        const res = await fetch(`/api/portal/supplier-invoices/${r.id}/file?filename=${encodeURIComponent(inv.file.name)}`, { method: 'POST', credentials: 'same-origin',
          headers: { 'content-type': inv.file.type || 'application/pdf', 'x-sp-csrf': '1' }, body: inv.file });
        if (!res.ok) throw Object.assign(new Error('upload'), { status: res.status, code: (await res.json()).error });
      }
      setInv(null); await load();
    } catch (err) { setFormErr(errorText(err, t)); }
  };
  return (
    <>
      <h1 className="portal-title">{t('portal_supplier_home')}</h1>
      <div className="grid grid-kpi" style={{ marginBottom: 16 }}>
        <div className="kpi"><div><div className="kpi-label">{t('portal_on_time')}</div><div className="kpi-value">{pct(p.on_time, p.delivered)}</div></div></div>
        <div className="kpi"><div><div className="kpi-label">{t('portal_response_rate')}</div><div className="kpi-value">{pct(p.rfqs_answered, p.rfqs_invited)}</div></div></div>
        <div className="kpi"><div><div className="kpi-label">{t('portal_invoice_accuracy')}</div><div className="kpi-value">{p.avg_invoice_variance_pct == null ? '—' : `${p.avg_invoice_variance_pct}%`}</div></div></div>
      </div>
      <Card title={t('portal_rfqs')}>
        {!d.rfqs.length ? <Empty>—</Empty> : <ul className="work-list">{d.rfqs.map((r) => (
          <li key={r.id}><Link href={`/portal/rfqs/${r.id}`}><div className="spread"><strong>{r.title}</strong>
            <span>{r.awarded ? <Badge tone="success">{t('portal_awarded')}</Badge> : <Badge tone={r.status === 'sent' ? 'gold' : 'neutral'}>{t(`rfqs_${r.status}` as TKey)}</Badge>}
              {' '}<Badge tone="navy">{t(`rfq_${r.my_status}` as TKey)}</Badge></span></div>
            <div className="small muted"><bdi dir="ltr">{r.number}</bdi> · {fmtDay(r.due_date, locale)}</div></Link></li>))}</ul>}
      </Card>
      <Card title={t('portal_orders')}>
        {!d.orders.length ? <Empty>—</Empty> : <ul className="work-list">{d.orders.map((o) => (
          <li key={o.id}><Link href={`/portal/purchase-orders/${o.id}`}><div className="spread"><strong><bdi dir="ltr">{o.number}</bdi></strong>
            <span>{o.acknowledged_at ? <Badge tone="success">{t('portal_acknowledged')}</Badge> : <Badge tone="gold">{t('portal_acknowledge')}</Badge>}</span></div>
            <div className="small muted">{t(`pos_${o.status}` as TKey)} · {fmtMoney(o.total, locale)} · {t('po_expected')}: {fmtDay(o.expected_date, locale)}</div></Link></li>))}</ul>}
      </Card>
      <Card title={t('portal_supplier_invoices')} actions={<Button className="btn-sm" icon="plus" onClick={() => { setFormErr(''); setInv({ poId: d.orders[0]?.id ?? '', supplierRef: '', invoiceDate: todayIso(), subtotal: '', vat: '', file: null }); }}>{t('portal_submit_invoice')}</Button>}>
        {!d.invoices.length ? <Empty>—</Empty> : <table className="table"><tbody>{d.invoices.map((i) => (
          <tr key={i.id}><td><bdi dir="ltr">{i.supplier_ref}</bdi><div className="small muted">{i.po_number ?? ''}</div></td><td><Badge tone={i.status === 'approved' ? 'success' : i.status === 'rejected' ? 'danger' : 'gold'}>{t(`sis_${i.status}` as TKey)}</Badge></td>
            <td className="num">{fmtMoney(i.total, locale)}</td><td className="num small">{t('inv_paid')}: {fmtMoney(i.paid, locale)}</td></tr>))}</tbody></table>}
      </Card>
      <Modal open={!!inv} title={t('portal_submit_invoice')} onClose={() => setInv(null)}
        footer={<><Button variant="secondary" onClick={() => setInv(null)}>{t('cancel')}</Button><Button type="submit" form="sup-inv">{t('portal_send')}</Button></>}>
        {inv && <form id="sup-inv" onSubmit={submit}>
          <Alert>{formErr}</Alert>
          <Field label={t('si_po')}>{(id) => <Select id={id} value={inv.poId} onChange={(e) => setInv({ ...inv, poId: e.target.value })}>
            <option value="">—</option>{d.orders.map((o) => <option key={o.id} value={o.id}>{o.number}</option>)}</Select>}</Field>
          <div className="grid grid-2">
            <Field label={t('si_ref')}>{(id) => <Input id={id} required dir="ltr" value={inv.supplierRef} onChange={(e) => setInv({ ...inv, supplierRef: e.target.value })} />}</Field>
            <Field label={t('si_date')}>{(id) => <Input id={id} type="date" required value={inv.invoiceDate} onChange={(e) => setInv({ ...inv, invoiceDate: e.target.value })} />}</Field>
            <Field label={t('q_subtotal')}>{(id) => <Input id={id} required inputMode="decimal" value={inv.subtotal} onChange={(e) => setInv({ ...inv, subtotal: e.target.value, vat: e.target.value ? (Number(e.target.value) * 0.15).toFixed(2) : '' })} />}</Field>
            <Field label={t('q_vat')}>{(id) => <Input id={id} required inputMode="decimal" value={inv.vat} onChange={(e) => setInv({ ...inv, vat: e.target.value })} />}</Field>
          </div>
          <Field label={t('portal_invoice_file')}>{(id) => <input id={id} type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setInv({ ...inv, file: e.target.files?.[0] ?? null })} />}</Field>
        </form>}
      </Modal>
    </>
  );
}

export default function PortalHome() {
  const { me } = useSession();
  return me.kind === 'customer' ? <CustomerHome /> : <SupplierHome />;
}
