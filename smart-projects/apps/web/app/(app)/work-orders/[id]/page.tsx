'use client';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { WoBadge } from '@/components/exec/common';
import { Spec, WoDetail, WoLine } from '@/components/exec/wo';
import { Warehouse } from '@/components/stock/StockDialog';
import { Alert, Button, Card, Empty, Field, Input, Modal, PageHeader, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fill, fmtDate, fmtDay, TKey, useI18n } from '@/lib/i18n';

const NEXT: Record<WoLine['status'], WoLine['status'][]> = { pending: ['in_progress', 'done'], in_progress: ['done', 'pending'], done: ['in_progress'] };

export default function WorkOrderPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { t, locale } = useI18n();
  const [d, setD] = useState<WoDetail | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [action, setAction] = useState<'release' | 'cancel' | 'delete' | null>(null);
  const [note, setNote] = useState('');
  const [issue, setIssue] = useState<{ warehouseId: string; lines: Record<string, string> } | null>(null);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [formErr, setFormErr] = useState('');

  const load = useCallback(() => api<WoDetail>(`/work-orders/${id}`).then(setD).catch((e) => setError(errorText(e, t))), [id, t]);
  useEffect(() => { void load(); }, [load]);
  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const w = d.workOrder;
  const live = ['released', 'in_progress', 'completed'].includes(w.status);
  const done = d.lines.filter((l) => l.status === 'done').length;

  const setStatus = async (l: WoLine, status: WoLine['status']) => {
    setError('');
    try { await api(`/work-order-lines/${l.id}`, { method: 'PATCH', body: { status } }); await load(); } catch (e) { setError(errorText(e, t)); }
  };
  const run = async () => {
    setFormErr('');
    try {
      if (action === 'delete') { await api(`/work-orders/${id}`, { method: 'DELETE' }); router.push(`/projects/${w.project_id}`); return; }
      await api(`/work-orders/${id}/${action}`, { method: 'POST', body: action === 'cancel' ? { note } : {} });
      setAction(null); setNote(''); await load();
    } catch (e) { setFormErr(errorText(e, t)); }
  };
  const openIssue = async () => {
    setFormErr('');
    const ws = await api<Warehouse[]>('/warehouses').catch(() => []);
    setWarehouses(ws);
    setIssue({ warehouseId: ws[0]?.id ?? '', lines: Object.fromEntries(d.materials.map((m) => [m.itemId, String(Math.max(0, Math.round((m.quantity - m.issued) * 1000) / 1000))])) });
  };
  const doIssue = async (e: FormEvent) => {
    e.preventDefault(); if (!issue) return; setFormErr('');
    try {
      const r = await api<{ number: string }>(`/work-orders/${id}/issue`, { method: 'POST', body: { warehouseId: issue.warehouseId,
        lines: Object.entries(issue.lines).filter(([, q]) => Number(q) > 0).map(([itemId, quantity]) => ({ itemId, quantity })) } });
      setIssue(null); setMsg(fill(t('stock_done'), { number: r.number })); await load();
    } catch (err) { setFormErr(errorText(err, t)); }
  };

  return (
    <>
      <PageHeader title={`${w.number} · ${d.project.name}`} hint={`${d.project.code}${d.project.client_name ? ` · ${d.project.client_name}` : ''} · ${fill(t('wo_measure_ref'), { v: w.measurement_version })}`}
        actions={<>
          <WoBadge status={w.status} />
          <Link className="btn btn-secondary btn-sm" href={`/projects/${w.project_id}`}>{t('back')}</Link>
          <Link className="btn btn-secondary btn-sm" href={`/work-orders/${id}/print`}>{t('wo_print')}</Link>
          {w.status === 'draft' && d.rights.edit && <Button className="btn-sm" onClick={() => { setFormErr(''); setAction('release'); }}>{t('wo_release')}</Button>}
          {['released', 'in_progress'].includes(w.status) && d.rights.issue && d.materials.length > 0 && <Button className="btn-sm" variant="secondary" icon="box" onClick={openIssue}>{t('wo_issue')}</Button>}
          {['draft', 'released', 'in_progress'].includes(w.status) && d.rights.edit && !(w.status === 'draft' && d.rights.delete) &&
            <Button className="btn-sm" variant="danger" onClick={() => { setFormErr(''); setNote(''); setAction('cancel'); }}>{t('wo_cancel')}</Button>}
          {w.status === 'draft' && d.rights.delete && <Button className="btn-sm" variant="danger" onClick={() => { setFormErr(''); setAction('delete'); }}>{t('wo_delete')}</Button>}
        </>} />
      <Alert>{error}</Alert>
      {msg && <Alert tone="success">{msg}</Alert>}
      {w.status_note && <Alert tone="info">{w.status_note}</Alert>}

      <div className="grid grid-kpi" style={{ marginBottom: 16 }}>
        <div className="kpi"><div style={{ flex: 1 }}><div className="kpi-label">{t('wo_progress')}</div>
          <div className="kpi-value num" data-testid="wo-progress">{done}/{d.lines.length}</div></div></div>
        <div className="kpi"><div><div className="kpi-label">{t('wo_team')}</div><div className="kpi-value" style={{ fontSize: 18 }}>{d.team?.name ?? '—'}</div></div></div>
        <div className="kpi"><div><div className="kpi-label">{t('wo_due')}</div><div className="kpi-value num" style={{ fontSize: 18 }}>{fmtDay(w.due_date, locale)}</div></div></div>
      </div>
      {w.notes && <Alert tone="info">{w.notes}</Alert>}

      <div className="wo-lines">
        {d.lines.map((l) => (
          <Card key={l.id} className={`wo-line wo-${l.status}`}>
            <div className="spread">
              <div><strong>{l.label}</strong>{l.quantity > 1 && <span className="muted"> × {l.quantity}</span>}
                <div className="small muted">{l.location} · {t(`mp_${l.product}` as TKey)}</div></div>
              <div className="row" data-line={l.label}>
                <span className={`wl-state wl-${l.status}`}>{t(`wl_${l.status}` as TKey)}</span>
                {live && d.rights.edit && NEXT[l.status].map((s) => (
                  <Button key={s} className="btn-sm" variant={s === 'done' ? 'primary' : 'secondary'} onClick={() => setStatus(l, s)}>{t(`wl_${s}` as TKey)}</Button>))}
              </div>
            </div>
            <Spec line={l} />
            {l.done_by_name && <div className="small muted">{t('wo_done_by')}: <bdi>{l.done_by_name}</bdi> · {fmtDate(l.done_at!, locale)}</div>}
          </Card>
        ))}
      </div>

      <div className="grid grid-2" style={{ marginTop: 16, alignItems: 'start' }}>
        <Card title={t('wo_materials')}>
          {!d.materials.length ? <Empty>—</Empty> : (
            <table className="table"><thead><tr><th>{t('item')}</th><th className="num">{t('pr_needed')}</th><th className="num">{t('wo_issued')}</th></tr></thead>
              <tbody>{d.materials.map((m) => (
                <tr key={m.itemId}><td><bdi dir="ltr">{m.sku}</bdi> {locale === 'ar' ? m.name_ar : m.name_en ?? m.name_ar}</td>
                  <td className="num">{m.quantity} {t(`u_${m.unit}` as TKey)}</td><td className="num">{m.issued}</td></tr>))}</tbody></table>
          )}
        </Card>
        <Card title={t('wo_issued_docs')}>
          {!d.issued.length ? <Empty>—</Empty> : <ul className="timeline">{d.issued.map((x) => (
            <li key={x.id}><div className="spread"><bdi dir="ltr">{x.number}</bdi><span className="small muted">{fmtDate(x.created_at, locale)} · {x.warehouse_name}</span></div>
              <div className="small">{x.lines.map((l) => `${l.sku} ${Number(l.quantity)}`).join(' · ')}</div></li>))}</ul>}
        </Card>
      </div>

      <Modal open={!!action} title={action ? t(({ release: 'wo_release', cancel: 'wo_cancel', delete: 'wo_delete' } as const)[action]) : ''} onClose={() => setAction(null)}
        footer={<><Button variant="secondary" onClick={() => setAction(null)}>{t('cancel')}</Button>
          <Button variant={action === 'release' ? 'primary' : 'danger'} onClick={run} disabled={action === 'cancel' && note.trim().length < 3}>
            {action ? t(({ release: 'wo_release', cancel: 'wo_cancel', delete: 'wo_delete' } as const)[action]) : ''}</Button></>}>
        <Alert>{formErr}</Alert>
        {action === 'cancel' && <Field label={t('po_reason')}>{(fid) => <Textarea id={fid} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>}
        {action === 'release' && <p>{d.lines.length} {t('wo_openings')}</p>}
      </Modal>

      <Modal open={!!issue} title={t('wo_issue')} onClose={() => setIssue(null)}
        footer={<><Button variant="secondary" onClick={() => setIssue(null)}>{t('cancel')}</Button><Button type="submit" form="wo-issue">{t('save')}</Button></>}>
        {issue && <form id="wo-issue" onSubmit={doIssue}>
          <Alert>{formErr}</Alert>
          <Field label={t('warehouse')}>{(fid) => <Select id={fid} value={issue.warehouseId} onChange={(e) => setIssue({ ...issue, warehouseId: e.target.value })}>
            {warehouses.map((x) => <option key={x.id} value={x.id}>{x.code} — {x.name}</option>)}</Select>}</Field>
          <table className="table"><tbody>{d.materials.map((m) => (
            <tr key={m.itemId}><td><bdi dir="ltr">{m.sku}</bdi> {m.name_ar}</td>
              <td className="num"><Input className="num-input" inputMode="decimal" aria-label={`${t('po_qty')} ${m.sku}`} value={issue.lines[m.itemId] ?? ''}
                onChange={(e) => setIssue({ ...issue, lines: { ...issue.lines, [m.itemId]: e.target.value } })} /> {t(`u_${m.unit}` as TKey)}</td></tr>))}</tbody></table>
        </form>}
      </Modal>
    </>
  );
}
