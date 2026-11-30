'use client';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { quoteTotals } from '@smart-projects/measure';
import { FormEvent, Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { PoDetail, PoLine, POStatusBadge } from '@/components/stock/po';
import { Alert, Button, Card, Empty, Field, Input, Modal, PageHeader, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fill, fmtDate, fmtDay, fmtMoney, TKey, useI18n } from '@/lib/i18n';

type Action = 'submit' | 'approve' | 'return' | 'send' | 'cancel' | 'close' | 'delete';
type Edit = Partial<Pick<PoLine, 'quantity' | 'unit_cost' | 'vat_rate'>>;
const FIELD: Record<keyof Edit, string> = { quantity: 'quantity', unit_cost: 'unitCost', vat_rate: 'vatRate' };
interface ItemHit { id: string; sku: string; name_ar: string; name_en: string | null; unit: string; kind: string; cost_price?: string | null }

export default function PurchaseOrderPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { t, locale } = useI18n();
  const [d, setD] = useState<PoDetail | null>(null);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [head, setHead] = useState({ expectedDate: '', notes: '' });
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [action, setAction] = useState<Action | null>(null);
  const [note, setNote] = useState('');
  const [actionErr, setActionErr] = useState('');
  const [receiving, setReceiving] = useState<Record<string, string> | null>(null);
  const [recNote, setRecNote] = useState('');
  const [recErr, setRecErr] = useState('');
  const [adding, setAdding] = useState<{ itemId: string; quantity: string; unitCost: string } | null>(null);
  const [hits, setHits] = useState<ItemHit[]>([]);
  const [addErr, setAddErr] = useState('');

  const load = useCallback(async () => {
    try {
      const r = await api<PoDetail>(`/purchase-orders/${id}`);
      setD(r); setEdits({}); setHead({ expectedDate: r.po.expected_date ?? '', notes: r.po.notes ?? '' });
    } catch (e) { setError(errorText(e, t)); }
  }, [id, t]);
  useEffect(() => { void load(); }, [load]);

  const live = useMemo(() => {
    if (!d) return null;
    try {
      return quoteTotals(d.lines.map((l) => { const e = { ...l, ...edits[l.id] }; return { quantity: e.quantity, unitPrice: e.unit_cost, vatRate: e.vat_rate }; }));
    } catch { return null; }
  }, [d, edits]);

  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const po = d.po;
  const draft = po.status === 'draft';
  const editable = draft && d.rights.edit;
  const money = (v: string | null | undefined) => fmtMoney(v, locale, po.currency);
  const name = (l: { item_name_ar: string; item_name_en: string | null }) => (locale === 'ar' ? l.item_name_ar : l.item_name_en ?? l.item_name_ar);
  const val = (l: PoLine, k: keyof Edit) => edits[l.id]?.[k] ?? l[k];
  const setVal = (l: PoLine, k: keyof Edit, v: string) => setEdits((s) => ({ ...s, [l.id]: { ...s[l.id], [k]: v } }));
  const open = (l: PoLine) => Math.round((Number(l.quantity) - Number(l.received_qty)) * 1000) / 1000;

  const saveLine = async (l: PoLine) => {
    const e = edits[l.id];
    const changed = e ? (Object.keys(e) as (keyof Edit)[]).filter((k) => e[k] !== l[k]) : [];
    if (!changed.length) return;
    try { await api(`/purchase-order-lines/${l.id}`, { method: 'PATCH', body: Object.fromEntries(changed.map((k) => [FIELD[k], e![k]])) }); await load(); }
    catch (err) { setError(errorText(err, t)); }
  };
  const saveHead = async () => {
    if (head.expectedDate === (po.expected_date ?? '') && head.notes === (po.notes ?? '')) return;
    try { await api(`/purchase-orders/${id}`, { method: 'PATCH', body: { expectedDate: head.expectedDate || null, notes: head.notes || null } }); await load(); setMsg(t('q_saved')); }
    catch (err) { setError(errorText(err, t)); }
  };
  const runAction = async () => {
    if (!action) return;
    setActionErr('');
    try {
      if (action === 'delete') { await api(`/purchase-orders/${id}`, { method: 'DELETE' }); router.push('/purchase-orders'); return; }
      await api(`/purchase-orders/${id}/${action}`, { method: 'POST', body: { note: note || undefined } });
      setAction(null); setNote(''); await load();
    } catch (err) { setActionErr(errorText(err, t)); }
  };
  const receive = async (e: FormEvent) => {
    e.preventDefault();
    if (!receiving) return;
    setRecErr('');
    const lines = Object.entries(receiving).filter(([, q]) => q && Number(q) > 0).map(([lineId, quantity]) => ({ lineId, quantity }));
    try {
      const r = await api<{ number: string }>(`/purchase-orders/${id}/receive`, { method: 'POST', body: { note: recNote || undefined, lines } });
      setReceiving(null); setMsg(fill(t('stock_done'), { number: r.number })); await load();
    } catch (err) { setRecErr(errorText(err, t)); }
  };
  const search = async (q: string) => {
    if (q.trim().length < 2) { setHits([]); return; }
    try { setHits((await api<{ items: ItemHit[] }>(`/items?q=${encodeURIComponent(q)}&limit=20`)).items.filter((i) => i.kind !== 'service')); } catch { setHits([]); }
  };
  const addLine = async (e: FormEvent) => {
    e.preventDefault();
    if (!adding) return;
    setAddErr('');
    try {
      await api(`/purchase-orders/${id}/lines`, { method: 'POST', body: { itemId: adding.itemId, quantity: adding.quantity, ...(adding.unitCost ? { unitCost: adding.unitCost } : {}) } });
      setAdding(null); setHits([]); await load();
    } catch (err) { setAddErr(errorText(err, t)); }
  };

  const actions: { a: Action; label: TKey; show: boolean; variant?: 'secondary' | 'danger' }[] = [
    { a: 'submit', label: 'po_submit', show: draft && d.rights.edit },
    { a: 'approve', label: 'po_approve', show: po.status === 'pending_approval' && d.rights.approve },
    { a: 'return', label: 'po_return', show: po.status === 'pending_approval' && d.rights.approve, variant: 'secondary' },
    { a: 'send', label: 'po_send', show: po.status === 'approved' && d.rights.edit },
    { a: 'close', label: 'po_close', show: po.status === 'partially_received' && d.rights.edit, variant: 'secondary' },
    { a: 'cancel', label: 'po_cancel', show: ['draft', 'pending_approval', 'approved', 'sent'].includes(po.status) && d.rights.edit && !(draft && d.rights.delete), variant: 'danger' },
    { a: 'delete', label: 'po_delete', show: draft && !po.submitted_at && d.rights.delete, variant: 'danger' },
  ];
  const canReceive = ['approved', 'sent', 'partially_received'].includes(po.status) && d.rights.receive;
  const totals = live ?? { subtotal: po.subtotal, vat: po.vat, total: po.total };
  const needsReason = action === 'cancel' || action === 'close';

  return (
    <>
      <PageHeader title={`${po.number} · ${d.supplier.name}`} hint={`${t('po_deliver_to')}: ${d.warehouse.code} — ${d.warehouse.name}${d.project ? ` · ${d.project.code} ${d.project.name}` : ''}`}
        actions={<>
          <POStatusBadge status={po.status} overdue={po.overdue} />
          <Link className="btn btn-secondary btn-sm" href={`/purchase-orders/${id}/print`}>{t('po_print')}</Link>
          {canReceive && <Button className="btn-sm" icon="box" onClick={() => { setRecErr(''); setRecNote(''); setReceiving(Object.fromEntries(d.lines.map((l) => [l.id, String(open(l))]))); }}>{t('po_receive')}</Button>}
          {actions.filter((x) => x.show).map((x) => (
            <Button key={x.a} className="btn-sm" variant={x.variant ?? 'primary'} onClick={() => { setActionErr(''); setNote(''); setAction(x.a); }}>{t(x.label)}</Button>))}
        </>} />
      <Alert>{error}</Alert>
      {msg && <Alert tone="success">{msg}</Alert>}
      {!draft && <Alert tone="info">{fill(t('po_locked'), { status: t(`pos_${po.status}` as TKey) })}</Alert>}

      <div className="quote-layout">
        <div>
          <Card title={t('po_lines')} actions={editable && <Button className="btn-sm" icon="plus" onClick={() => { setAddErr(''); setAdding({ itemId: '', quantity: '1', unitCost: '' }); }}>{t('po_add_line')}</Button>}>
            {!d.lines.length ? <Empty>{t('po_none')}</Empty> : (
              <div className="table-wrap" tabIndex={0}>
                <table className="table quote-lines">
                  <thead><tr><th>{t('item')}</th><th className="num">{t('po_qty')}</th><th className="num">{t('po_unit_cost')}</th><th className="num">{t('vat_rate')}</th>
                    <th className="num">{t('q_net')}</th><th className="num">{t('po_received')}</th><th /></tr></thead>
                  <tbody>{d.lines.map((l) => (
                    <tr key={l.id} data-sku={l.sku}>
                      <td><strong><bdi dir="ltr">{l.sku}</bdi></strong> {name(l)}{l.supplier_sku && <div className="small muted">{t('po_supplier_sku')}: <bdi dir="ltr">{l.supplier_sku}</bdi></div>}</td>
                      <td className="num">{editable ? <Input className="num-input" inputMode="decimal" aria-label={t('po_qty')} value={val(l, 'quantity')}
                        onChange={(e) => setVal(l, 'quantity', e.target.value)} onBlur={() => saveLine(l)} /> : Number(l.quantity)} <span className="small muted">{t(`u_${l.unit}` as TKey)}</span></td>
                      <td className="num">{editable ? <Input className="num-input" inputMode="decimal" aria-label={t('po_unit_cost')} value={val(l, 'unit_cost')}
                        onChange={(e) => setVal(l, 'unit_cost', e.target.value)} onBlur={() => saveLine(l)} /> : money(l.unit_cost)}</td>
                      <td className="num">{editable ? <Input className="num-input narrow" inputMode="decimal" aria-label={t('vat_rate')} value={val(l, 'vat_rate')}
                        onChange={(e) => setVal(l, 'vat_rate', e.target.value)} onBlur={() => saveLine(l)} /> : `${Number(l.vat_rate)}%`}</td>
                      <td className="num"><strong>{money(l.net)}</strong></td>
                      <td className="num" data-testid={`received-${l.sku}`}>{Number(l.received_qty)} / {Number(l.quantity)}</td>
                      <td className="actions-cell">{editable && <Button className="btn-sm" variant="ghost" onClick={async () => {
                        try { await api(`/purchase-order-lines/${l.id}`, { method: 'DELETE' }); await load(); } catch (err) { setError(errorText(err, t)); } }}>{t('delete')}</Button>}</td>
                    </tr>))}</tbody>
                </table>
              </div>
            )}
          </Card>
          <Card title={t('details_section')}>
            <div className="grid grid-2">
              <Field label={t('po_expected')}>{(fid) => <Input id={fid} type="date" value={head.expectedDate} disabled={!editable} onChange={(e) => setHead({ ...head, expectedDate: e.target.value })} onBlur={saveHead} />}</Field>
            </div>
            <Field label={t('q_notes')}>{(fid) => <Textarea id={fid} rows={2} value={head.notes} disabled={!editable} onChange={(e) => setHead({ ...head, notes: e.target.value })} onBlur={saveHead} />}</Field>
          </Card>
          {d.receipts.length > 0 && (
            <Card title={t('po_receipts')}>
              <ul className="timeline">{d.receipts.map((r) => (
                <li key={r.id}><div className="spread"><strong><bdi dir="ltr">{r.number}</bdi></strong>
                  <span className="small muted">{fmtDate(r.created_at, locale)} · <bdi>{r.created_by_name}</bdi></span></div>
                  <div className="small">{r.lines.map((x, i) => { const l = d.lines.find((y) => y.item_id === x.item_id);
                    return <Fragment key={i}>{i > 0 && ' · '}<bdi dir="ltr">{l?.sku}</bdi> {Number(x.quantity)}</Fragment>; })}</div>
                  {r.note && <div className="small muted">{r.note}</div>}</li>))}</ul>
            </Card>
          )}
        </div>
        <aside className="quote-side">
          <Card title={t('q_total')}>
            <dl className="totals">
              <dt>{t('q_subtotal')}</dt><dd>{money(totals.subtotal)}</dd>
              <dt>{t('q_vat')}</dt><dd>{money(totals.vat)}</dd>
              <dt className="grand">{t('q_grand_total')}</dt><dd className="grand" data-testid="po-total">{money(totals.total)}</dd>
            </dl>
          </Card>
          <Card title={t('po_supplier')}>
            <dl className="facts small">
              <dt>{t('po_supplier')}</dt><dd>{d.supplier.name}{d.supplier.phone && <div dir="ltr">{d.supplier.phone}</div>}</dd>
              {d.project && <><dt>{t('project_name')}</dt><dd><Link href={`/projects/${d.project.id}`}>{d.project.name}</Link></dd></>}
              <dt>{t('created_at')}</dt><dd>{fmtDate(po.created_at, locale)}{po.created_by_name && <> · <bdi>{po.created_by_name}</bdi></>}</dd>
              {po.submitted_by_name && <><dt>{t('po_submitted_by')}</dt><dd><bdi>{po.submitted_by_name}</bdi> · {fmtDate(po.submitted_at!, locale)}</dd></>}
              {po.approved_by_name && <><dt>{t('po_approved_by')}</dt><dd><bdi>{po.approved_by_name}</bdi> · {fmtDate(po.approved_at!, locale)}</dd></>}
              {po.status_note && <><dt>{t('q_note')}</dt><dd><bdi>{po.status_note}</bdi></dd></>}
              <dt>{t('po_expected')}</dt><dd>{fmtDay(po.expected_date, locale)}</dd>
            </dl>
          </Card>
        </aside>
      </div>

      <Modal open={!!action} title={action ? t(actions.find((x) => x.a === action)!.label) : ''} onClose={() => setAction(null)}
        footer={<><Button variant="secondary" onClick={() => setAction(null)}>{t('cancel')}</Button>
          <Button variant={action === 'cancel' || action === 'delete' ? 'danger' : 'primary'} onClick={runAction} disabled={needsReason && note.trim().length < 3}>
            {action ? t(actions.find((x) => x.a === action)!.label) : ''}</Button></>}>
        <Alert>{actionErr}</Alert>
        {action === 'approve' && <p className="small muted">{t('po_four_eyes')}</p>}
        {(action === 'approve' || action === 'submit') && <p>{t('q_grand_total')}: <strong className="num">{money(po.total)}</strong></p>}
        {action !== 'delete' && <Field label={needsReason ? t('po_reason') : t('q_note')}>{(fid) => <Textarea id={fid} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>}
      </Modal>

      <Modal open={!!receiving} title={t('po_receive')} onClose={() => setReceiving(null)}
        footer={<><Button variant="secondary" onClick={() => setReceiving(null)}>{t('cancel')}</Button><Button type="submit" form="receive-form">{t('po_receive')}</Button></>}>
        {receiving && <form id="receive-form" onSubmit={receive}>
          <Alert>{recErr}</Alert>
          <p className="small muted">{t('po_receive_hint')}</p>
          <table className="table">
            <thead><tr><th>{t('item')}</th><th className="num">{t('po_open_qty')}</th><th className="num">{t('po_received')}</th></tr></thead>
            <tbody>{d.lines.filter((l) => open(l) > 0).map((l) => (
              <tr key={l.id}><td><bdi dir="ltr">{l.sku}</bdi> {name(l)}</td><td className="num">{open(l)} {t(`u_${l.unit}` as TKey)}</td>
                <td className="num"><Input className="num-input" inputMode="decimal" aria-label={`${t('po_received')} ${l.sku}`} value={receiving[l.id] ?? ''}
                  onChange={(e) => setReceiving({ ...receiving, [l.id]: e.target.value })} /></td></tr>))}</tbody>
          </table>
          <Field label={t('q_note')}>{(fid) => <Input id={fid} value={recNote} onChange={(e) => setRecNote(e.target.value)} />}</Field>
        </form>}
      </Modal>

      <Modal open={!!adding} title={t('po_add_line')} onClose={() => setAdding(null)}
        footer={<><Button variant="secondary" onClick={() => setAdding(null)}>{t('cancel')}</Button><Button type="submit" form="po-line" disabled={!adding?.itemId}>{t('create')}</Button></>}>
        {adding && <form id="po-line" onSubmit={addLine}>
          <Alert>{addErr}</Alert>
          <Field label={t('item')}>{(fid) => <>
            <Input id={fid} list="po-hits" placeholder={t('q_search_item')} onChange={(e) => {
              void search(e.target.value);
              const h = hits.find((x) => x.sku === e.target.value);
              if (h) setAdding({ ...adding, itemId: h.id, unitCost: h.cost_price ?? '' });
            }} />
            <datalist id="po-hits">{hits.map((h) => <option key={h.id} value={h.sku}>{locale === 'ar' ? h.name_ar : h.name_en ?? h.name_ar}</option>)}</datalist></>}</Field>
          <div className="grid grid-2">
            <Field label={t('po_qty')}>{(fid) => <Input id={fid} inputMode="decimal" required value={adding.quantity} onChange={(e) => setAdding({ ...adding, quantity: e.target.value })} />}</Field>
            <Field label={t('po_unit_cost')}>{(fid) => <Input id={fid} inputMode="decimal" value={adding.unitCost} onChange={(e) => setAdding({ ...adding, unitCost: e.target.value })} />}</Field>
          </div>
        </form>}
      </Modal>
    </>
  );
}
