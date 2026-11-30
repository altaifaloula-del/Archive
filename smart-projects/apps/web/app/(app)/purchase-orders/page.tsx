'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { FormEvent, Suspense, useEffect, useState } from 'react';
import { POStatusBadge } from '@/components/stock/po';
import { Warehouse } from '@/components/stock/StockDialog';
import { Alert, Button, Card, Empty, Field, Input, Modal, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDay, fmtMoney, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

interface PoRow { id: string; number: string; status: string; total: string; expected_date: string | null; supplier_name: string; warehouse_name: string;
  project_id: string | null; project_code: string | null; project_name: string | null; overdue: boolean; received_pct: number | null }
const FILTERS = ['', 'draft', 'pending_approval', 'open', 'overdue', 'received', 'closed', 'cancelled'] as const;

function List() {
  const { t, locale } = useI18n();
  const { canAny } = useSession();
  const params = useSearchParams();
  const router = useRouter();
  const status = params.get('status') ?? '';
  const [rows, setRows] = useState<PoRow[] | null>(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState<{ supplierId: string; warehouseId: string; projectId: string; expectedDate: string } | null>(null);
  const [formErr, setFormErr] = useState('');
  const [suppliers, setSuppliers] = useState<{ id: string; name: string }[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [projects, setProjects] = useState<{ id: string; code: string; name: string }[]>([]);

  useEffect(() => {
    setRows(null);
    api<PoRow[]>(`/purchase-orders${status ? `?status=${status}` : ''}`).then(setRows).catch((e) => setError(errorText(e, t)));
  }, [status, t]);

  const openNew = async () => {
    setFormErr('');
    const [s, w, p] = await Promise.all([
      api<{ items: { id: string; name: string }[] }>('/contacts?kind=supplier&limit=200').then((r) => r.items).catch(() => []),
      api<Warehouse[]>('/warehouses').catch(() => []),
      api<{ id: string; code: string; name: string }[]>('/projects?status=active').catch(() => []),
    ]);
    setSuppliers(s); setWarehouses(w); setProjects(p);
    setForm({ supplierId: s[0]?.id ?? '', warehouseId: w[0]?.id ?? '', projectId: '', expectedDate: '' });
  };
  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!form) return;
    try {
      const r = await api<{ id: string }>('/purchase-orders', { method: 'POST', body: { supplierId: form.supplierId, warehouseId: form.warehouseId,
        projectId: form.projectId || null, expectedDate: form.expectedDate || null } });
      router.push(`/purchase-orders/${r.id}`);
    } catch (err) { setFormErr(errorText(err, t)); }
  };

  return (
    <>
      <PageHeader title={t('po_title')} hint={t('po_hint')} actions={canAny('purchase_orders.create') && <Button icon="plus" onClick={openNew}>{t('po_new')}</Button>} />
      <Alert>{error}</Alert>
      <Card>
        <div className="toolbar">
          <Select aria-label={t('status')} value={status} onChange={(e) => router.replace(e.target.value ? `/purchase-orders?status=${e.target.value}` : '/purchase-orders')}>
            {FILTERS.map((f) => <option key={f} value={f}>{f ? t(`pos_${f}` as TKey) : t('all')}</option>)}
          </Select>
        </div>
        {!rows ? <Empty>{t('loading')}</Empty> : !rows.length ? <Empty>{t('po_none')}</Empty> : (
          <div className="table-wrap" tabIndex={0}>
            <table className="table">
              <thead><tr><th>{t('po_number')}</th><th>{t('po_supplier')}</th><th>{t('project_name')}</th><th>{t('status')}</th>
                <th>{t('po_expected')}</th><th className="num">{t('po_received_pct')}</th><th className="num">{t('q_total')}</th></tr></thead>
              <tbody>{rows.map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/purchase-orders/${r.id}`}><bdi dir="ltr">{r.number}</bdi></Link><div className="small muted">{r.warehouse_name}</div></td>
                  <td>{r.supplier_name}</td>
                  <td>{r.project_id ? <Link href={`/projects/${r.project_id}`}>{r.project_name}</Link> : '—'}</td>
                  <td><POStatusBadge status={r.status} overdue={r.overdue} /></td>
                  <td className="num">{fmtDay(r.expected_date, locale)}</td>
                  <td className="num">{r.received_pct == null ? '—' : `${r.received_pct}%`}</td>
                  <td className="num">{fmtMoney(r.total, locale)}</td>
                </tr>))}</tbody>
            </table>
          </div>
        )}
      </Card>
      <Modal open={!!form} title={t('po_new')} onClose={() => setForm(null)}
        footer={<><Button variant="secondary" onClick={() => setForm(null)}>{t('cancel')}</Button><Button type="submit" form="po-form">{t('create')}</Button></>}>
        {form && <form id="po-form" onSubmit={create}>
          <Alert>{formErr}</Alert>
          <Field label={t('po_supplier')}>{(id) => <Select id={id} required value={form.supplierId} onChange={(e) => setForm({ ...form, supplierId: e.target.value })}>
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>}</Field>
          <Field label={t('po_deliver_to')}>{(id) => <Select id={id} required value={form.warehouseId} onChange={(e) => setForm({ ...form, warehouseId: e.target.value })}>
            {warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}</Select>}</Field>
          <Field label={t('po_project')}>{(id) => <Select id={id} value={form.projectId} onChange={(e) => setForm({ ...form, projectId: e.target.value })}>
            <option value="">—</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.code} — {p.name}</option>)}</Select>}</Field>
          <Field label={t('po_expected')}>{(id) => <Input id={id} type="date" value={form.expectedDate} onChange={(e) => setForm({ ...form, expectedDate: e.target.value })} />}</Field>
        </form>}
      </Modal>
    </>
  );
}

export default function PurchaseOrdersPage() { return <Suspense><List /></Suspense>; }
