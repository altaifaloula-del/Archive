'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { FormEvent, Suspense, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDay, fmtMoney, TKey, todayIso, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

interface Row { id: string; supplier_ref: string; status: string; total: string; variance: string | null; invoice_date: string; due_date: string | null;
  supplier_name: string; po_number: string | null; project_name: string | null; unpaid: string; pending_payments: number }
const FILTERS = ['', 'draft', 'unpaid', 'approved', 'rejected'] as const;
const tone = (s: string) => (s === 'approved' ? 'success' : s === 'rejected' ? 'danger' : 'gold') as 'success' | 'danger' | 'gold';

function List() {
  const { t, locale } = useI18n();
  const { can } = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const status = params.get('status') ?? '';
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState<{ supplierId: string; supplierRef: string; poId: string; invoiceDate: string; dueDate: string; subtotal: string; vat: string; notes: string } | null>(null);
  const [suppliers, setSuppliers] = useState<{ id: string; name: string }[]>([]);
  const [pos, setPos] = useState<{ id: string; number: string; supplier_name: string; status: string; total: string }[]>([]);
  const [formErr, setFormErr] = useState('');
  useEffect(() => { setRows(null); api<Row[]>(`/supplier-invoices${status ? `?status=${status}` : ''}`).then(setRows).catch((e) => setError(errorText(e, t))); }, [status, t]);

  const openNew = async () => {
    setFormErr('');
    const [s, p] = await Promise.all([api<{ items: any[] }>('/contacts?kind=supplier&limit=200').then((r) => r.items).catch(() => []), api<any[]>('/purchase-orders').catch(() => [])]);
    setSuppliers(s); setPos(p.filter((x) => ['partially_received', 'received', 'closed', 'sent'].includes(x.status)));
    setForm({ supplierId: s[0]?.id ?? '', supplierRef: '', poId: '', invoiceDate: todayIso(), dueDate: '', subtotal: '', vat: '', notes: '' });
  };
  const save = async (e: FormEvent) => {
    e.preventDefault(); if (!form) return; setFormErr('');
    try {
      const r = await api<{ id: string }>('/supplier-invoices', { method: 'POST', body: { ...form, poId: form.poId || null, dueDate: form.dueDate || null, notes: form.notes || null } });
      router.push(`/supplier-invoices/${r.id}`);
    } catch (err) { setFormErr(errorText(err, t)); }
  };
  const supplierName = suppliers.find((x) => x.id === form?.supplierId)?.name;
  return (
    <>
      <PageHeader title={t('si_title')} hint={t('si_hint')} actions={can('finance.create') && <Button icon="plus" onClick={openNew}>{t('si_new')}</Button>} />
      <Alert>{error}</Alert>
      <Card>
        <div className="toolbar"><Select aria-label={t('status')} value={status} onChange={(e) => router.replace(e.target.value ? `/supplier-invoices?status=${e.target.value}` : '/supplier-invoices')}>
          {FILTERS.map((f) => <option key={f} value={f}>{f ? t(`sis_${f}` as TKey) : t('all')}</option>)}</Select></div>
        {!rows ? <Empty>{t('loading')}</Empty> : !rows.length ? <Empty>{t('si_none')}</Empty> : (
          <div className="table-wrap" tabIndex={0}><table className="table">
            <thead><tr><th>{t('si_ref')}</th><th>{t('po_supplier')}</th><th>{t('si_po')}</th><th>{t('status')}</th><th>{t('si_date')}</th><th className="num">{t('q_total')}</th><th className="num">{t('si_unpaid')}</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}><td><Link href={`/supplier-invoices/${r.id}`}><bdi dir="ltr">{r.supplier_ref}</bdi></Link>{r.project_name && <div className="small muted">{r.project_name}</div>}</td>
                <td>{r.supplier_name}</td><td><bdi dir="ltr">{r.po_number ?? '—'}</bdi></td>
                <td><Badge tone={tone(r.status)}>{t(`sis_${r.status}` as TKey)}</Badge>{r.pending_payments > 0 && <Badge tone="gold">{t('sps_pending')}</Badge>}</td>
                <td className="num">{fmtDay(r.invoice_date, locale)}</td><td className="num">{fmtMoney(r.total, locale)}</td><td className="num">{fmtMoney(r.unpaid, locale)}</td></tr>))}</tbody>
          </table></div>
        )}
      </Card>
      <Modal open={!!form} title={t('si_new')} onClose={() => setForm(null)}
        footer={<><Button variant="secondary" onClick={() => setForm(null)}>{t('cancel')}</Button><Button type="submit" form="si-form">{t('save')}</Button></>}>
        {form && <form id="si-form" onSubmit={save}>
          <Alert>{formErr}</Alert>
          <div className="grid grid-2">
            <Field label={t('po_supplier')}>{(id) => <Select id={id} value={form.supplierId} onChange={(e) => setForm({ ...form, supplierId: e.target.value, poId: '' })}>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>}</Field>
            <Field label={t('si_po')}>{(id) => <Select id={id} value={form.poId} onChange={(e) => setForm({ ...form, poId: e.target.value })}>
              <option value="">—</option>{pos.filter((p) => p.supplier_name === supplierName).map((p) => <option key={p.id} value={p.id}>{p.number}</option>)}</Select>}</Field>
            <Field label={t('si_ref')}>{(id) => <Input id={id} required dir="ltr" value={form.supplierRef} onChange={(e) => setForm({ ...form, supplierRef: e.target.value })} />}</Field>
            <Field label={t('si_date')}>{(id) => <Input id={id} type="date" required value={form.invoiceDate} onChange={(e) => setForm({ ...form, invoiceDate: e.target.value })} />}</Field>
            <Field label={t('q_subtotal')}>{(id) => <Input id={id} required inputMode="decimal" value={form.subtotal} onChange={(e) => setForm({ ...form, subtotal: e.target.value, vat: e.target.value && !form.vat ? (Number(e.target.value) * 0.15).toFixed(2) : form.vat })} />}</Field>
            <Field label={t('q_vat')}>{(id) => <Input id={id} required inputMode="decimal" value={form.vat} onChange={(e) => setForm({ ...form, vat: e.target.value })} />}</Field>
          </div>
          <Field label={t('inv_due')}>{(id) => <Input id={id} type="date" value={form.dueDate} onChange={(e) => setForm({ ...form, dueDate: e.target.value })} />}</Field>
          <Field label={t('q_notes')}>{(id) => <Textarea id={id} rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />}</Field>
        </form>}
      </Modal>
    </>
  );
}
export default function Page() { return <Suspense><List /></Suspense>; }
