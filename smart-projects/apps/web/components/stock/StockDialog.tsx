'use client';
import { FormEvent, useEffect, useMemo, useState } from 'react';
import { Alert, Button, Field, Input, Modal, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fill, TKey, useI18n } from '@/lib/i18n';

export type StockMode = 'issue' | 'return' | 'transfer' | 'count';
export interface Warehouse { id: string; code: string; name: string; is_active: boolean; branch_id: string; address: string | null; items_in_stock: number }
export interface Level { item_id: string; warehouse_id: string; quantity: string; sku: string; name_ar: string; name_en: string | null; unit: string; kind: string }
interface Opt { id: string; sku: string; name: string; unit: string; available?: number }
interface Line { itemId: string; quantity: string; unitCost: string }

const TITLE: Record<StockMode, TKey> = { issue: 'stock_issue', return: 'pr_return', transfer: 'stock_transfer', count: 'stock_count' };

/**
 * One dialog for the four stock documents. Item choices: what is in the chosen warehouse (issue, transfer),
 * what the project holds (return, passed in), or any stockable catalogue item (count).
 */
export function StockDialog({ mode, open, onClose, onDone, projectId, returnable, initial }: {
  mode: StockMode; open: boolean; onClose: () => void; onDone: (msg: string) => void;
  projectId?: string; returnable?: Opt[]; initial?: { itemId: string; quantity: string }[];
}) {
  const { t, locale } = useI18n();
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [projects, setProjects] = useState<{ id: string; code: string; name: string }[]>([]);
  const [wh, setWh] = useState('');
  const [to, setTo] = useState('');
  const [project, setProject] = useState(projectId ?? '');
  const [levels, setLevels] = useState<Level[]>([]);
  const [levelsFor, setLevelsFor] = useState('');   // the warehouse whose stock is in `levels`
  const [catalog, setCatalog] = useState<Opt[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // With pre-filled lines, the table waits until the warehouse stock is known and the lines are limited to it.
  const [ready, setReady] = useState(true);
  const name = (r: { name_ar: string; name_en: string | null }) => (locale === 'ar' ? r.name_ar : r.name_en ?? r.name_ar);

  useEffect(() => {
    if (!open) return;
    setError(''); setNote(''); setBusy(false); setReady(!(mode === 'issue' && initial?.length));
    setLines(initial?.length ? initial.map((l) => ({ ...l, unitCost: '' })) : [{ itemId: '', quantity: '', unitCost: '' }]);
    api<Warehouse[]>('/warehouses').then((w) => { setWarehouses(w); setWh((x) => x || w[0]?.id || ''); setTo((x) => x || w[1]?.id || ''); }).catch(() => undefined);
    if (mode === 'issue' && !projectId) api<{ id: string; code: string; name: string }[]>('/projects?status=active').then(setProjects).catch(() => undefined);
    if (mode === 'count') api<{ items: any[] }>('/items?limit=500').then((r) => setCatalog(r.items.filter((i) => i.kind !== 'service')
      .map((i) => ({ id: i.id, sku: i.sku, name: name(i), unit: i.unit })))).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, projectId]);
  useEffect(() => {
    if (!open || !wh) return;
    api<{ items: Level[] }>(`/stock?warehouseId=${wh}`).then((r) => { setLevels(r.items); setLevelsFor(wh); }).catch(() => { setLevels([]); setLevelsFor(wh); });
  }, [open, wh]);

  const options: Opt[] = useMemo(() => {
    if (mode === 'return') return returnable ?? [];
    const inWh = levels.map((l) => ({ id: l.item_id, sku: l.sku, name: name(l), unit: l.unit, available: Number(l.quantity) }));
    if (mode === 'count') return [...inWh, ...catalog.filter((c) => !inWh.some((x) => x.id === c.id)).map((c) => ({ ...c, available: 0 }))];
    return inWh.filter((o) => (o.available ?? 0) > 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, levels, catalog, returnable, locale]);
  const opt = (id: string) => options.find((o) => o.id === id);
  // Pre-filled lines (what the project still needs) are limited to what this warehouse holds, once its stock is known.
  useEffect(() => {
    if (!open || mode !== 'issue' || !initial?.length || !levelsFor) return;
    const avail = new Map(options.map((o) => [o.id, o.available ?? 0]));
    const ls = initial.filter((l) => (avail.get(l.itemId) ?? 0) > 0)
      .map((l) => ({ itemId: l.itemId, quantity: String(Math.min(Number(l.quantity), avail.get(l.itemId)!)), unitCost: '' }));
    setLines(ls.length ? ls : [{ itemId: '', quantity: '', unitCost: '' }]);
    setReady(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, levelsFor]);
  const set = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(''); setBusy(true);
    const ls = lines.filter((l) => l.itemId && l.quantity !== '');
    try {
      let r: { number: string | null };
      if (mode === 'count') {
        r = await api('/stock/count', { method: 'POST', body: { warehouseId: wh, note, lines: ls.map((l) => ({ itemId: l.itemId, countedQty: l.quantity, ...(l.unitCost ? { unitCost: l.unitCost } : {}) })) } });
      } else if (mode === 'transfer') {
        r = await api('/stock/transfer', { method: 'POST', body: { fromWarehouseId: wh, toWarehouseId: to, note: note || undefined, lines: ls.map(({ itemId, quantity }) => ({ itemId, quantity })) } });
      } else {
        r = await api(`/stock/${mode}`, { method: 'POST', body: { warehouseId: wh, projectId: project, note: note || undefined, lines: ls.map(({ itemId, quantity }) => ({ itemId, quantity })) } });
      }
      onDone(r.number ? fill(t('stock_done'), { number: r.number }) : t('stock_no_change'));
    } catch (err) { setError(errorText(err, t)); setBusy(false); }
  };

  return (
    <Modal open={open} title={t(TITLE[mode])} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>{t('cancel')}</Button><Button type="submit" form="stock-form" disabled={busy}>{t('save')}</Button></>}>
      <form id="stock-form" onSubmit={submit} className="stock-form">
        <Alert>{error}</Alert>
        {mode === 'count' && <Alert tone="info">{t('stock_count_hint')}</Alert>}
        <div className="grid grid-2">
          <Field label={mode === 'transfer' ? t('stock_from') : t('warehouse')}>{(id) => (
            <Select id={id} value={wh} onChange={(e) => setWh(e.target.value)} required>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
            </Select>)}</Field>
          {mode === 'transfer' && <Field label={t('stock_to')}>{(id) => (
            <Select id={id} value={to} onChange={(e) => setTo(e.target.value)} required>
              {warehouses.filter((w) => w.id !== wh).map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
            </Select>)}</Field>}
          {mode === 'issue' && !projectId && <Field label={t('project_name')}>{(id) => (
            <Select id={id} value={project} onChange={(e) => setProject(e.target.value)} required>
              <option value="" />
              {projects.map((p) => <option key={p.id} value={p.id}>{p.code} — {p.name}</option>)}
            </Select>)}</Field>}
        </div>
        {!ready ? <p className="muted">{t('loading')}</p> : <>
        <table className="table stock-lines">
          <thead><tr><th>{t('item')}</th>{mode === 'count' && <th className="num">{t('stock_recorded')}</th>}
            <th className="num">{mode === 'count' ? t('stock_counted') : t('po_qty')}</th>{mode === 'count' && <th className="num">{t('stock_unit_cost_opt')}</th>}<th /></tr></thead>
          <tbody>
            {lines.map((l, i) => {
              const o = opt(l.itemId);
              return (
                <tr key={i}>
                  <td>
                    <Select aria-label={t('item')} value={l.itemId} onChange={(e) => set(i, { itemId: e.target.value })}>
                      <option value="" />
                      {options.filter((x) => x.id === l.itemId || !lines.some((y) => y.itemId === x.id)).map((x) => (
                        <option key={x.id} value={x.id}>{x.sku} — {x.name}{mode !== 'count' && x.available != null ? ` (${x.available} ${t(`u_${x.unit}` as TKey)})` : ''}</option>))}
                    </Select>
                  </td>
                  {mode === 'count' && <td className="num">{o ? o.available ?? 0 : '—'}</td>}
                  <td className="num"><Input className="num-input" inputMode="decimal" aria-label={mode === 'count' ? t('stock_counted') : t('po_qty')}
                    value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value })} />{o && <span className="small muted"> {t(`u_${o.unit}` as TKey)}</span>}</td>
                  {mode === 'count' && <td className="num"><Input className="num-input" inputMode="decimal" aria-label={t('stock_unit_cost_opt')} value={l.unitCost} onChange={(e) => set(i, { unitCost: e.target.value })} /></td>}
                  <td className="actions-cell">{lines.length > 1 && <Button className="btn-sm" variant="ghost" onClick={() => setLines((ls) => ls.filter((_, k) => k !== i))}>{t('delete')}</Button>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <Button className="btn-sm" variant="secondary" icon="plus" onClick={() => setLines((ls) => [...ls, { itemId: '', quantity: '', unitCost: '' }])}>{t('stock_add_item')}</Button>
        </>}
        <Field label={mode === 'count' ? t('po_reason') : t('q_note')}>{(id) => <Textarea id={id} rows={2} value={note} required={mode === 'count'} onChange={(e) => setNote(e.target.value)} />}</Field>
      </form>
    </Modal>
  );
}
