'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDay, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

interface Row { id: string; number: string; title: string; status: string; due_date: string | null; project_name: string | null; invited: number; responded: number }
interface Item { id: string; sku: string; name_ar: string; unit: string; kind: string }
const TONE: Record<string, 'neutral' | 'gold' | 'success' | 'danger'> = { draft: 'neutral', sent: 'gold', closed: 'success', cancelled: 'danger' };

export default function RfqsPage() {
  const { t, locale } = useI18n();
  const { canAny } = useSession();
  const router = useRouter();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const [formErr, setFormErr] = useState('');
  const [items, setItems] = useState<Item[]>([]);
  const [suppliers, setSuppliers] = useState<{ id: string; name: string }[]>([]);
  const [projects, setProjects] = useState<{ id: string; code: string; name: string }[]>([]);
  const [f, setF] = useState({ title: '', projectId: '', dueDate: '', lines: [{ itemId: '', quantity: '1' }], supplierIds: [] as string[] });
  useEffect(() => { api<Row[]>('/rfqs').then(setRows).catch((e) => setError(errorText(e, t))); }, [t]);
  const openNew = async () => {
    setFormErr('');
    const [i, s, p] = await Promise.all([
      api<{ items: Item[] }>('/items?limit=500').then((r) => r.items.filter((x) => x.kind !== 'service')).catch(() => []),
      api<{ items: { id: string; name: string }[] }>('/contacts?kind=supplier&limit=200').then((r) => r.items).catch(() => []),
      api<{ id: string; code: string; name: string }[]>('/projects?status=active').catch(() => []),
    ]);
    setItems(i); setSuppliers(s); setProjects(p);
    setF({ title: '', projectId: '', dueDate: '', lines: [{ itemId: i[0]?.id ?? '', quantity: '1' }], supplierIds: [] });
    setOpen(true);
  };
  const create = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const r = await api<{ id: string }>('/rfqs', { method: 'POST', body: { title: f.title, projectId: f.projectId || null, dueDate: f.dueDate || null,
        lines: f.lines.filter((l) => l.itemId).map((l) => ({ itemId: l.itemId, quantity: Number(l.quantity) })), supplierIds: f.supplierIds } });
      router.push(`/rfqs/${r.id}`);
    } catch (err) { setFormErr(errorText(err, t)); }
  };
  const setLine = (i: number, patch: Partial<{ itemId: string; quantity: string }>) => setF({ ...f, lines: f.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  return (
    <>
      <PageHeader title={t('rfq_title')} hint={t('rfq_hint')} actions={canAny('procurement.create') && <Button icon="plus" onClick={openNew}>{t('rfq_new')}</Button>} />
      <Alert>{error}</Alert>
      <Card>
        {!rows ? <Empty>{t('loading')}</Empty> : !rows.length ? <Empty>—</Empty> : (
          <div className="table-wrap" tabIndex={0}><table className="table">
            <thead><tr><th>{t('po_number')}</th><th>{t('doc_name')}</th><th>{t('project_name')}</th><th>{t('status')}</th><th>{t('rfq_due')}</th><th className="num">{t('rfq_responded')}</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}><td><Link href={`/rfqs/${r.id}`}><bdi dir="ltr">{r.number}</bdi></Link></td><td>{r.title}</td><td>{r.project_name ?? '—'}</td>
                <td><Badge tone={TONE[r.status]}>{t(`rfqs_${r.status}` as TKey)}</Badge></td><td>{fmtDay(r.due_date, locale)}</td>
                <td className="num">{r.responded} / {r.invited}</td></tr>))}</tbody>
          </table></div>)}
      </Card>
      <Modal open={open} title={t('rfq_new')} onClose={() => setOpen(false)}
        footer={<><Button variant="secondary" onClick={() => setOpen(false)}>{t('cancel')}</Button>
          <Button type="submit" form="rfq-form" disabled={!f.supplierIds.length || f.title.trim().length < 2}>{t('create')}</Button></>}>
        <form id="rfq-form" onSubmit={create}>
          <Alert>{formErr}</Alert>
          <Field label={t('doc_name')}>{(id) => <Input id={id} required value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />}</Field>
          <div className="grid grid-2">
            <Field label={t('po_project')}>{(id) => <Select id={id} value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })}>
              <option value="">—</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.code} — {p.name}</option>)}</Select>}</Field>
            <Field label={t('rfq_due')}>{(id) => <Input id={id} type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} />}</Field>
          </div>
          {f.lines.map((l, i) => (
            <div key={i} className="grid grid-2" style={{ gridTemplateColumns: '1fr 120px auto', alignItems: 'end' }}>
              <Field label={`${t('rfq_item')} ${i + 1}`}>{(id) => <Select id={id} value={l.itemId} onChange={(e) => setLine(i, { itemId: e.target.value })}>
                {items.map((x) => <option key={x.id} value={x.id}>{x.sku} — {x.name_ar} ({t(`u_${x.unit}` as TKey)})</option>)}</Select>}</Field>
              <Field label={t('po_qty')}>{(id) => <Input id={id} type="number" min="0.001" step="any" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} />}</Field>
              {f.lines.length > 1 && <Button variant="secondary" className="btn-sm" aria-label={t('delete')} onClick={() => setF({ ...f, lines: f.lines.filter((_, j) => j !== i) })}>×</Button>}
            </div>))}
          <Button variant="secondary" className="btn-sm" icon="plus" onClick={() => setF({ ...f, lines: [...f.lines, { itemId: items[0]?.id ?? '', quantity: '1' }] })}>{t('po_add_line')}</Button>
          <fieldset className="checks" style={{ marginTop: 12 }}><legend>{t('rfq_suppliers')}</legend>
            {suppliers.map((s) => <label key={s.id} className="row small"><input type="checkbox" checked={f.supplierIds.includes(s.id)}
              onChange={(e) => setF({ ...f, supplierIds: e.target.checked ? [...f.supplierIds, s.id] : f.supplierIds.filter((x) => x !== s.id) })} /> {s.name}</label>)}
          </fieldset>
        </form>
      </Modal>
    </>
  );
}
