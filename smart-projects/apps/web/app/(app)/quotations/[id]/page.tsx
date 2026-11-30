'use client';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { quoteTotals, QuoteTotals } from '@smart-projects/measure';
import { FormEvent, Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { QStatusBadge } from '@/components/quote/QuotationsTab';
import { groupLines, KINDS, QDetail, QLine, UNITS } from '@/components/quote/types';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fill, fmtDate, fmtDay, fmtMoney, TKey, useI18n } from '@/lib/i18n';

type Action = 'submit' | 'approve' | 'return' | 'send' | 'accept' | 'reject' | 'delete';
type Edit = Partial<Pick<QLine, 'description' | 'quantity' | 'unit_price' | 'discount_pct' | 'vat_rate' | 'unit_cost' | 'group_label'>>;
interface ItemHit { id: string; sku: string; name_ar: string; name_en: string | null; unit: string; sale_price: string; cost_price?: string | null; vat_rate: string; kind: string }

const FIELD: Record<keyof Edit, string> = {
  description: 'description', quantity: 'quantity', unit_price: 'unitPrice', discount_pct: 'discountPct', vat_rate: 'vatRate', unit_cost: 'unitCost', group_label: 'groupLabel',
};
const blankLine = { kind: 'material' as QLine['kind'], itemId: '', groupLabel: '', description: '', quantity: '1', unit: 'm', unitPrice: '', discountPct: '0', vatRate: '15', unitCost: '' };

export default function QuotationPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { t, locale } = useI18n();
  const [d, setD] = useState<QDetail | null>(null);
  const [versionNo, setVersionNo] = useState<number | null>(null);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [header, setHeader] = useState<{ discount: string; notes: string; terms: string; title: string; validUntil: string } | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [action, setAction] = useState<Action | null>(null);
  const [note, setNote] = useState('');
  const [actionErr, setActionErr] = useState('');
  const [adding, setAdding] = useState<typeof blankLine | null>(null);
  const [addErr, setAddErr] = useState('');
  const [hits, setHits] = useState<ItemHit[]>([]);

  const load = useCallback(async (v: number | null = versionNo) => {
    try {
      const r = await api<QDetail>(`/quotations/${id}${v ? `?version=${v}` : ''}`);
      setD(r); setEdits({});
      setHeader({ discount: r.version.discount_pct, notes: r.version.notes ?? '', terms: r.version.terms ?? '', title: r.quotation.title, validUntil: r.quotation.valid_until ?? '' });
    } catch (e) { setError(errorText(e, t)); }
  }, [id, t, versionNo]);
  useEffect(() => { void load(); }, [load]);

  const latest = d ? d.versions[0]?.version === d.version.version : false;
  const draft = !!d && d.version.status === 'draft' && latest;
  const editable = draft && d!.rights.edit;

  // Live totals from what is on screen (the server recomputes the same numbers when it saves).
  const live: QuoteTotals | null = useMemo(() => {
    if (!d || !header) return null;
    try {
      return quoteTotals(d.lines.map((l) => {
        const e = { ...l, ...edits[l.id] };
        return { quantity: e.quantity, unitPrice: e.unit_price, discountPct: e.discount_pct, vatRate: e.vat_rate, unitCost: d.costVisible ? e.unit_cost ?? null : null };
      }), header.discount || '0');
    } catch { return null; }
  }, [d, edits, header]);

  if (!d || !header) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const v = d.version;
  const money = (x: string | null | undefined) => fmtMoney(x, locale, d.quotation.currency ?? 'SAR');
  const val = (l: QLine, k: keyof Edit) => (edits[l.id]?.[k] ?? l[k] ?? '') as string;
  const setVal = (l: QLine, k: keyof Edit, value: string) => setEdits((s) => ({ ...s, [l.id]: { ...s[l.id], [k]: value } }));
  const flash = () => { setSaved(t('q_saved')); setTimeout(() => setSaved(''), 1500); };

  const saveLine = async (l: QLine) => {
    const e = edits[l.id];
    if (!e) return;
    const changed = (Object.keys(e) as (keyof Edit)[]).filter((k) => (e[k] ?? '') !== (l[k] ?? ''));
    if (!changed.length) return;
    setError('');
    try {
      await api(`/quotation-lines/${l.id}`, { method: 'PATCH', body: Object.fromEntries(changed.map((k) => [FIELD[k], k === 'group_label' || k === 'unit_cost' ? e[k] || null : e[k]])) });
      await load(); flash();
    } catch (err) { setError(errorText(err, t)); }
  };
  const removeLine = async (l: QLine) => {
    try { await api(`/quotation-lines/${l.id}`, { method: 'DELETE' }); await load(); } catch (err) { setError(errorText(err, t)); }
  };
  const saveHeader = async () => {
    setError('');
    try {
      if (header.discount !== v.discount_pct || header.notes !== (v.notes ?? '') || header.terms !== (v.terms ?? '')) {
        await api(`/quotation-versions/${v.id}`, { method: 'PATCH', body: { discountPct: header.discount || '0', notes: header.notes || null, terms: header.terms || null } });
      }
      if (header.title !== d.quotation.title || header.validUntil !== (d.quotation.valid_until ?? '')) {
        await api(`/quotations/${id}`, { method: 'PATCH', body: { title: header.title, validUntil: header.validUntil || null } });
      }
      await load(); flash();
    } catch (err) { setError(errorText(err, t)); }
  };

  const searchItems = async (q: string) => {
    if (q.trim().length < 2) { setHits([]); return; }
    try { setHits((await api<{ items: ItemHit[] }>(`/items?q=${encodeURIComponent(q)}&limit=20`)).items); } catch { setHits([]); }
  };
  const pickItem = (sku: string) => {
    const it = hits.find((h) => h.sku === sku);
    if (!it || !adding) return;
    setAdding({ ...adding, itemId: it.id, description: `${locale === 'ar' ? it.name_ar : it.name_en ?? it.name_ar} (${it.sku})`, unit: it.unit,
      unitPrice: it.sale_price, vatRate: it.vat_rate, unitCost: it.cost_price ?? '', kind: it.kind === 'service' ? 'service' : 'material' });
  };
  const addLine = async (ev: FormEvent) => {
    ev.preventDefault();
    if (!adding) return;
    setAddErr('');
    try {
      await api(`/quotation-versions/${v.id}/lines`, { method: 'POST', body: {
        kind: adding.kind, itemId: adding.itemId || null, groupLabel: adding.groupLabel || null, description: adding.description, quantity: adding.quantity,
        unit: adding.unit, unitPrice: adding.unitPrice || '0', discountPct: adding.discountPct || '0', vatRate: adding.vatRate || '0',
        ...(d.costVisible && adding.unitCost ? { unitCost: adding.unitCost } : {}),
      } });
      setAdding(null); setHits([]); await load();
    } catch (err) { setAddErr(errorText(err, t)); }
  };

  const runAction = async () => {
    if (!action) return;
    setActionErr('');
    try {
      if (action === 'delete') { await api(`/quotations/${id}`, { method: 'DELETE' }); router.push(`/projects/${d.project.id}`); return; }
      await api(`/quotation-versions/${v.id}/${action}`, { method: 'POST', body: { note: note || undefined } });
      setAction(null); setNote(''); await load();
    } catch (err) { setActionErr(errorText(err, t)); }
  };
  const revise = async () => {
    setError('');
    try { await api(`/quotations/${id}/revise`, { method: 'POST', body: {} }); setVersionNo(null); await load(null); }
    catch (err) { setError(errorText(err, t)); }
  };

  const actions: { a: Action; label: TKey; show: boolean; variant?: 'secondary' | 'danger' }[] = latest ? [
    { a: 'submit', label: 'q_submit', show: v.status === 'draft' && d.rights.edit },
    { a: 'approve', label: 'q_approve', show: v.status === 'pending_approval' && d.rights.approve },
    { a: 'return', label: 'q_return', show: v.status === 'pending_approval' && d.rights.approve, variant: 'secondary' },
    { a: 'send', label: 'q_send', show: v.status === 'approved' && d.rights.edit },
    { a: 'accept', label: 'q_accept', show: v.status === 'sent' && d.rights.edit },
    { a: 'reject', label: 'q_reject', show: v.status === 'sent' && d.rights.edit, variant: 'danger' },
    { a: 'delete', label: 'q_delete', show: v.status === 'draft' && v.version === 1 && d.rights.delete, variant: 'danger' },
  ] : [];
  const canRevise = latest && d.rights.edit && !['draft', 'accepted'].includes(v.status);

  const groups = groupLines(d.lines);
  const groupNames = [...new Set(d.lines.map((l) => l.group_label).filter(Boolean))] as string[];
  const shown = live ?? { subtotal: v.subtotal, discount: v.discount_amount, taxable: v.taxable, vat: v.vat, total: v.total, vatByRate: v.vat_breakdown, cost: v.cost ?? null, marginPct: v.margin_pct == null ? null : Number(v.margin_pct), costComplete: !!v.cost_complete } as QuoteTotals;
  const lowMargin = d.costVisible && shown.marginPct != null && shown.marginPct < d.minMarginPct;
  const cols = d.costVisible ? 8 : 7;

  return (
    <>
      <PageHeader title={`${d.quotation.number} · ${d.quotation.title}`}
        hint={`${d.project.code} · ${d.project.name}${d.project.client_name ? ` · ${d.project.client_name}` : ''}`}
        actions={<>
          <QStatusBadge status={v.status} expired={d.quotation.expired && latest} />
          <Link className="btn btn-secondary btn-sm" href={`/projects/${d.project.id}`}>{t('back')}</Link>
          <Link className="btn btn-secondary btn-sm" href={`/quotations/${id}/print?version=${v.version}`}>{t('q_print')}</Link>
          {canRevise && <Button className="btn-sm" variant="secondary" icon="plus" onClick={revise}>{t('q_revise')}</Button>}
          {actions.filter((x) => x.show).map((x) => (
            <Button key={x.a} className="btn-sm" variant={x.variant ?? 'primary'} onClick={() => { setActionErr(''); setNote(''); setAction(x.a); }}>{t(x.label)}</Button>
          ))}
        </>} />
      <Alert>{error}</Alert>
      {saved && <Alert tone="success">{saved}</Alert>}
      {!draft && <Alert tone="info">{fill(t('q_locked'), { status: t(`qs_${v.status}` as TKey) })}</Alert>}
      {d.warnings.includes('unpriced_material') && <Alert tone="info">{t('q_unpriced')}</Alert>}

      <div className="quote-layout">
        <div>
          <Card title={t('q_lines')} actions={editable && <Button className="btn-sm" icon="plus" onClick={() => { setAddErr(''); setAdding({ ...blankLine }); }}>{t('q_add_line')}</Button>}>
            {!d.lines.length ? <Empty>{t('q_none')}</Empty> : (
              <div className="table-wrap" tabIndex={0}>
                <table className="table quote-lines">
                  <thead><tr>
                    <th>{t('q_line_desc')}</th><th className="num">{t('q_qty')}</th><th>{t('unit')}</th><th className="num">{t('q_unit_price')}</th>
                    <th className="num">{t('q_line_discount')}</th>{d.costVisible && <th className="num">{t('q_unit_cost')}</th>}<th className="num">{t('q_net')}</th><th />
                  </tr></thead>
                  <tbody>
                    {groups.map((g, gi) => [
                      g.label ? <tr key={`g${gi}`} className="quote-group"><td colSpan={cols}>{g.label}</td></tr> : null,
                      ...g.lines.map((l) => (
                        <tr key={l.id} data-line={l.id} data-desc={l.description}>
                          <td>
                            {editable ? <Input className="desc-input" aria-label={t('q_line_desc')} value={val(l, 'description')} onChange={(e) => setVal(l, 'description', e.target.value)} onBlur={() => saveLine(l)} />
                              : l.description}
                            <div className="small muted">{t(`qk_${l.kind}` as TKey)}{l.vat_rate !== '15.00' ? ` · ${t('q_vat')} ${Number(l.vat_rate)}%` : ''}</div>
                          </td>
                          {(['quantity'] as const).map((k) => <td key={k} className="num">{editable
                            ? <Input className="num-input" inputMode="decimal" aria-label={t('q_qty')} value={val(l, k)} onChange={(e) => setVal(l, k, e.target.value)} onBlur={() => saveLine(l)} />
                            : Number(l.quantity)}</td>)}
                          <td>{t(`u_${l.unit}` as TKey)}</td>
                          <td className="num">{editable
                            ? <Input className="num-input" inputMode="decimal" aria-label={t('q_unit_price')} value={val(l, 'unit_price')} onChange={(e) => setVal(l, 'unit_price', e.target.value)} onBlur={() => saveLine(l)} />
                            : money(l.unit_price)}</td>
                          <td className="num">{editable
                            ? <Input className="num-input narrow" inputMode="decimal" aria-label={t('q_line_discount')} value={val(l, 'discount_pct')} onChange={(e) => setVal(l, 'discount_pct', e.target.value)} onBlur={() => saveLine(l)} />
                            : Number(l.discount_pct) ? `${Number(l.discount_pct)}%` : '—'}</td>
                          {d.costVisible && <td className="num muted">{editable
                            ? <Input className="num-input" inputMode="decimal" aria-label={t('q_unit_cost')} value={val(l, 'unit_cost')} onChange={(e) => setVal(l, 'unit_cost', e.target.value)} onBlur={() => saveLine(l)} />
                            : l.unit_cost != null ? money(l.unit_cost) : '—'}</td>}
                          <td className="num"><strong>{money(l.net)}</strong></td>
                          <td className="actions-cell">{editable && <Button className="btn-sm" variant="ghost" aria-label={`${t('delete')} ${l.description}`} onClick={() => removeLine(l)}>{t('delete')}</Button>}</td>
                        </tr>
                      )),
                    ])}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title={t('details_section')}>
            <div className="grid grid-2">
              <Field label={t('q_title')}>{(fid) => <Input id={fid} value={header.title} disabled={!editable} onChange={(e) => setHeader({ ...header, title: e.target.value })} />}</Field>
              <Field label={t('q_valid_until')}>{(fid) => <Input id={fid} type="date" value={header.validUntil} disabled={!editable} onChange={(e) => setHeader({ ...header, validUntil: e.target.value })} />}</Field>
            </div>
            <Field label={t('q_notes')}>{(fid) => <Textarea id={fid} rows={2} value={header.notes} disabled={!editable} onChange={(e) => setHeader({ ...header, notes: e.target.value })} />}</Field>
            <Field label={t('q_terms')}>{(fid) => <Textarea id={fid} rows={4} value={header.terms} disabled={!editable} onChange={(e) => setHeader({ ...header, terms: e.target.value })} />}</Field>
            {editable && <Button onClick={saveHeader}>{t('save')}</Button>}
          </Card>
        </div>

        <aside className="quote-side">
          <Card title={t('q_total')}>
            <dl className="totals">
              <dt>{t('q_subtotal')}</dt><dd>{money(shown.subtotal)}</dd>
              <dt>
                {editable ? <label className="row" style={{ gap: 6 }}>{t('q_header_discount')}
                  <Input className="num-input narrow" inputMode="decimal" aria-label={t('q_header_discount')} value={header.discount} onChange={(e) => setHeader({ ...header, discount: e.target.value })} onBlur={saveHeader} /></label>
                  : `${t('q_discount')}${Number(v.discount_pct) ? ` (${Number(v.discount_pct)}%)` : ''}`}
              </dt><dd>{Number(shown.discount) ? `− ${money(shown.discount)}` : '—'}</dd>
              <dt>{t('q_taxable')}</dt><dd>{money(shown.taxable)}</dd>
              {shown.vatByRate.map((r) => <Fragment key={r.rate}><dt>{fill(t('q_vat_at'), { rate: Number(r.rate) })}</dt><dd>{money(r.vat)}</dd></Fragment>)}
              <dt className="grand">{t('q_grand_total')}</dt><dd className="grand" data-testid="grand-total">{money(shown.total)}</dd>
            </dl>
            {d.costVisible && (
              <div className={`margin-box ${lowMargin ? 'low' : ''}`}>
                <div className="spread"><span>{t('q_cost_total')}</span><strong className="num">{money(shown.cost)}</strong></div>
                <div className="spread"><span>{t('q_margin')}</span><strong className="num" data-testid="margin">{shown.marginPct == null ? '—' : `${shown.marginPct}%`}</strong></div>
                {lowMargin && <div className="small">{fill(t('q_low_margin'), { min: d.minMarginPct })}</div>}
                {!shown.costComplete && <div className="small muted">{t('q_cost_incomplete')}</div>}
              </div>
            )}
          </Card>

          <Card title={t('q_history')}>
            <ul className="version-list">
              {d.versions.map((x) => (
                <li key={x.id}>
                  <button type="button" className={`link-btn ${x.version === v.version ? 'current' : ''}`} onClick={() => { setVersionNo(x.version); void load(x.version); }}>
                    {t('q_version')} {x.version}</button>
                  <QStatusBadge status={x.status} />
                  <span className="num small">{money(x.total)}</span>
                </li>
              ))}
            </ul>
            <dl className="facts small">
              {d.quotation.measurement_version && <><dt>{t('tab_measurements')}</dt><dd>{fill(t('q_measurement_ref'), { v: d.quotation.measurement_version })}</dd></>}
              <dt>{t('created_at')}</dt><dd>{fmtDate(v.created_at, locale)}{v.created_by_name && <> · <bdi>{v.created_by_name}</bdi></>}</dd>
              {v.submitted_by_name && <><dt>{t('q_submitted_by')}</dt><dd><bdi>{v.submitted_by_name}</bdi> · {fmtDate(v.submitted_at!, locale)}</dd></>}
              {v.approved_by_name && <><dt>{t('q_approved_by')}</dt><dd><bdi>{v.approved_by_name}</bdi> · {fmtDate(v.approved_at!, locale)}</dd></>}
              {v.decision_note && <><dt>{t('q_note')}</dt><dd><bdi>{v.decision_note}</bdi></dd></>}
              <dt>{t('q_valid_until')}</dt><dd>{fmtDay(d.quotation.valid_until, locale)} {d.quotation.expired && <Badge tone="danger">{t('q_expired')}</Badge>}</dd>
            </dl>
          </Card>
        </aside>
      </div>

      <div className="quote-sticky" aria-hidden><span>{t('q_grand_total')}</span><strong className="num">{money(shown.total)}</strong>
        {d.costVisible && shown.marginPct != null && <span className={lowMargin ? 'low' : ''}>{t('q_margin')} {shown.marginPct}%</span>}</div>

      <Modal open={!!adding} title={t('q_add_line')} onClose={() => setAdding(null)}
        footer={<><Button variant="secondary" onClick={() => setAdding(null)}>{t('cancel')}</Button><Button type="submit" form="add-line">{t('create')}</Button></>}>
        {adding && (
          <form id="add-line" onSubmit={addLine}>
            <Alert>{addErr}</Alert>
            <Field label={t('q_pick_item')}>{(fid) => <>
              <Input id={fid} list="item-hits" placeholder={t('q_search_item')} onChange={(e) => { void searchItems(e.target.value); pickItem(e.target.value); }} />
              <datalist id="item-hits">{hits.map((h) => <option key={h.id} value={h.sku}>{locale === 'ar' ? h.name_ar : h.name_en ?? h.name_ar}</option>)}</datalist>
            </>}</Field>
            <div className="grid grid-2">
              <Field label={t('q_kind')}>{(fid) => <Select id={fid} value={adding.kind} onChange={(e) => setAdding({ ...adding, kind: e.target.value as QLine['kind'] })}>
                {KINDS.map((k) => <option key={k} value={k}>{t(`qk_${k}` as TKey)}</option>)}</Select>}</Field>
              <Field label={t('q_group')}>{(fid) => <><Input id={fid} list="groups" value={adding.groupLabel} onChange={(e) => setAdding({ ...adding, groupLabel: e.target.value })} />
                <datalist id="groups">{groupNames.map((g) => <option key={g} value={g} />)}</datalist></>}</Field>
            </div>
            <Field label={t('q_line_desc')}>{(fid) => <Input id={fid} required value={adding.description} onChange={(e) => setAdding({ ...adding, description: e.target.value })} />}</Field>
            <div className="grid grid-3">
              <Field label={t('q_qty')}>{(fid) => <Input id={fid} required inputMode="decimal" value={adding.quantity} onChange={(e) => setAdding({ ...adding, quantity: e.target.value })} />}</Field>
              <Field label={t('unit')}>{(fid) => <Select id={fid} value={adding.unit} onChange={(e) => setAdding({ ...adding, unit: e.target.value })}>
                {UNITS.map((u) => <option key={u} value={u}>{t(`u_${u}` as TKey)}</option>)}</Select>}</Field>
              <Field label={t('q_unit_price')}>{(fid) => <Input id={fid} required inputMode="decimal" value={adding.unitPrice} onChange={(e) => setAdding({ ...adding, unitPrice: e.target.value })} />}</Field>
              <Field label={t('q_line_discount')}>{(fid) => <Input id={fid} inputMode="decimal" value={adding.discountPct} onChange={(e) => setAdding({ ...adding, discountPct: e.target.value })} />}</Field>
              <Field label={t('vat_rate')}>{(fid) => <Input id={fid} inputMode="decimal" value={adding.vatRate} onChange={(e) => setAdding({ ...adding, vatRate: e.target.value })} />}</Field>
              {d.costVisible && <Field label={t('q_unit_cost')}>{(fid) => <Input id={fid} inputMode="decimal" value={adding.unitCost} onChange={(e) => setAdding({ ...adding, unitCost: e.target.value })} />}</Field>}
            </div>
          </form>
        )}
      </Modal>

      <Modal open={!!action} title={action ? t(actions.find((x) => x.a === action)?.label ?? 'q_submit') : ''} onClose={() => setAction(null)}
        footer={<><Button variant="secondary" onClick={() => setAction(null)}>{t('cancel')}</Button>
          <Button variant={action === 'reject' || action === 'delete' ? 'danger' : 'primary'} onClick={runAction}>{action ? t(actions.find((x) => x.a === action)?.label ?? 'q_submit') : ''}</Button></>}>
        <Alert>{actionErr}</Alert>
        {action === 'accept' && <Alert tone="info">{t('q_confirm_accept')}</Alert>}
        {action === 'delete' ? <p>{t('q_confirm_delete')}</p> : (
          <Field label={action === 'reject' ? t('q_reason') : t('q_note')}>{(fid) => <Textarea id={fid} rows={3} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
        )}
        {(action === 'approve' || action === 'submit') && <p className="small muted">{t('q_grand_total')}: <strong className="num">{money(v.total)}</strong>
          {d.costVisible && v.margin_pct != null && <> · {t('q_margin')}: <strong className="num">{Number(v.margin_pct)}%</strong></>}</p>}
      </Modal>
    </>
  );
}
