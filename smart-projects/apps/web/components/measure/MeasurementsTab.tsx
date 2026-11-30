'use client';
import Link from 'next/link';
import { CurtainSettings, formatLength, LengthParseError, parseLength, rectangle, Unit } from '@smart-projects/measure';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Icon } from '@/components/icons';
import { Alert, Badge, Button, Card, Empty, Field, Input, Kpi, Modal, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { actionLabels, errorText, fmtDate, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { ItemRef } from '@/lib/types';
import { CatalogChoices, issueText, len, loadUnit, metres, OpeningEditor, OpeningRow, unitLabel } from './OpeningEditor';

interface Room { id: string; name: string; room_type: string | null; ceiling_height_mm: number | null; geometry: { areaMm2: number; perimeterMm: number; carpet: { totalLengthMm: number } } | null; openings: OpeningRow[] }
interface Floor { id: string; name: string; level: number; rooms: Room[] }
interface Site { id: string; name: string; address: string | null; floors: Floor[] }
export interface MeasureData {
  set: { status: 'draft' | 'submitted' | 'approved'; version: number; note: string | null; submitted_by_name: string | null; submitted_at: string | null; approved_by_name: string | null; approved_at: string | null };
  settings: Partial<CurtainSettings>;
  rights: { create: boolean; edit: boolean; delete: boolean; approve: boolean };
  totals: { curtains: { openings: number; fabricOrderMm: number; liningOrderMm: number; trackOrderMm: number; hooks: number }; blinds: { openings: number; areaMm2: number; fabricOrderMm: number }; invalid: number; warnings: number;
    byItem: { itemId: string; sku: string; nameAr: string; nameEn: string | null; unit: string; quantity: number; openings: number }[] };
  approvals: { version: number; approved_at: string; approved_by_name: string | null }[];
  sites: Site[];
}

type NodeForm = { kind: 'site' | 'floor' | 'room'; parentId: string; id?: string; name: string; extra: string; length?: string; width?: string };
type Action = 'submit' | 'approve' | 'return' | 'reopen';

export function MeasurementsTab({ projectId }: { projectId: string }) {
  const { t, locale } = useI18n();
  const [d, setD] = useState<MeasureData | null>(null);
  const [error, setError] = useState('');
  const [unit, setUnit] = useState<Unit>('cm');
  const [editor, setEditor] = useState<{ roomId: string; opening: OpeningRow | null; nonce: number } | null>(null);
  const [node, setNode] = useState<NodeForm | null>(null);
  const [nodeErr, setNodeErr] = useState('');
  const [action, setAction] = useState<Action | null>(null);
  const [note, setNote] = useState('');
  const [actionErr, setActionErr] = useState('');
  const [history, setHistory] = useState<{ opening: OpeningRow; rows: any[] } | null>(null);
  const { canAny } = useSession();
  const [catalog, setCatalog] = useState<CatalogChoices | null>(null);
  useEffect(() => {
    if (!canAny('catalog.view')) return;
    api<{ items: ItemRef[] }>('/items?limit=500').then(({ items }) => setCatalog({
      fabric: items.filter((i) => i.kind === 'fabric'), blind_fabric: items.filter((i) => i.kind === 'blind_fabric'),
      lining: items.filter((i) => i.kind === 'lining'), track: items.filter((i) => i.kind === 'track'),
    })).catch(() => undefined);
  }, [canAny]);

  const load = useCallback(() => api<MeasureData>(`/projects/${projectId}/measurements`).then((x) => { setD(x); setError(''); }).catch((e) => setError(errorText(e, t))), [projectId, t]);
  useEffect(() => { void load(); setUnit(loadUnit()); }, [load]);
  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;

  const draft = d.set.status === 'draft';
  const u = unitLabel(unit, locale);

  const saveNode = async (e: FormEvent) => {
    e.preventDefault(); setNodeErr('');
    const n = node!;
    try {
      if (n.kind === 'site') {
        const body = { name: n.name, address: n.extra || null };
        await (n.id ? api(`/sites/${n.id}`, { method: 'PATCH', body }) : api(`/projects/${projectId}/sites`, { method: 'POST', body }));
      } else if (n.kind === 'floor') {
        const body = { name: n.name, level: Number(n.extra) || 0 };
        await (n.id ? api(`/floors/${n.id}`, { method: 'PATCH', body }) : api(`/sites/${n.parentId}/floors`, { method: 'POST', body }));
      } else {
        const p = (s?: string) => (s && s.trim() ? parseLength(s, unit) : null);
        const L = p(n.length), W = p(n.width), ceiling = p(n.extra);
        const body = { name: n.name, ceilingHeightMm: ceiling, ...(L && W ? { outline: rectangle(L, W) } : {}) };
        await (n.id ? api(`/rooms/${n.id}`, { method: 'PATCH', body }) : api(`/floors/${n.parentId}/rooms`, { method: 'POST', body }));
      }
      setNode(null); await load();
    } catch (err) { setNodeErr(err instanceof LengthParseError ? t('err_validation_failed') : errorText(err, t)); }
  };
  const remove = async (table: string, id: string) => {
    if (!confirm(t('confirm_delete'))) return;
    try { await api(`/${table}/${id}`, { method: 'DELETE' }); await load(); } catch (e) { setError(errorText(e, t)); }
  };
  const runAction = async () => {
    setActionErr('');
    try { await api(`/projects/${projectId}/measurements/${action}`, { method: 'POST', body: { note: note || undefined } }); setAction(null); setNote(''); await load(); }
    catch (e: any) {
      setActionErr(e?.body?.openings?.length
        ? e.body.openings.map((o: any) => `${o.label}: ${o.issues.map((i: any) => issueText(i, t)).join('، ')}`).join(' — ')
        : errorText(e, t));
    }
  };
  const showHistory = async (o: OpeningRow) => {
    try { setHistory({ opening: o, rows: await api(`/openings/${o.id}/history`) }); } catch (e) { setError(errorText(e, t)); }
  };

  const actions: { key: Action; label: TKey; when: boolean; variant: 'primary' | 'secondary' | 'danger' }[] = [
    { key: 'submit', label: 'm_submit', when: draft && d.rights.edit, variant: 'primary' },
    { key: 'approve', label: 'm_approve', when: d.set.status === 'submitted' && d.rights.approve, variant: 'primary' },
    { key: 'return', label: 'm_return', when: d.set.status === 'submitted' && d.rights.approve, variant: 'secondary' },
    { key: 'reopen', label: 'm_reopen', when: d.set.status === 'approved' && d.rights.approve, variant: 'secondary' },
  ];
  const tone = d.set.status === 'approved' ? 'success' : d.set.status === 'submitted' ? 'gold' : 'neutral';

  return (
    <div className="stack measure-tab">
      <Alert>{error}</Alert>
      <Card className="measure-status">
        <div className="spread">
          <div className="row">
            <Badge tone={tone}>{t(`m_status_${d.set.status}` as TKey)}</Badge>
            <span className="muted small">{t('m_version')} {d.set.version}</span>
            {d.set.status === 'approved' && <span className="small">{t('m_approved_by')}: <strong>{d.set.approved_by_name}</strong> · {fmtDate(d.set.approved_at!, locale)}</span>}
            {d.set.status === 'submitted' && <span className="small">{t('m_submitted_by')}: <strong>{d.set.submitted_by_name}</strong> · {fmtDate(d.set.submitted_at!, locale)}</span>}
          </div>
          <div className="row">
            <Link className="btn btn-secondary btn-sm" href={`/projects/${projectId}/measurements/print`}><Icon name="ruler" size={16} />{t('m_print')}</Link>
            {actions.filter((a) => a.when).map((a) => (
              <Button key={a.key} variant={a.variant} className="btn-sm" onClick={() => { setActionErr(''); setAction(a.key); }}>{t(a.label)}</Button>
            ))}
          </div>
        </div>
        {d.set.note && <p className="small" style={{ margin: '8px 0 0' }}>“{d.set.note}”</p>}
        {!draft && <p className="muted small" style={{ margin: '8px 0 0' }}>{t('m_locked_hint')}</p>}
      </Card>

      <div className="grid grid-kpi">
        <Kpi icon="ruler" label={`${t('m_curtain_openings')} · ${t('m_total_fabric')}`} value={metres(d.totals.curtains.fabricOrderMm, locale)} compact />
        <Kpi icon="ruler" label={t('m_total_track')} value={metres(d.totals.curtains.trackOrderMm, locale)} compact />
        <Kpi icon="layers" label={`${t('m_blind_openings')} · ${t('m_total_blind_area')}`} value={`${(d.totals.blinds.areaMm2 / 1e6).toFixed(2)} ${locale === 'ar' ? 'م٢' : 'm²'}`} compact />
        <Kpi icon="checklist" label={`${t('m_curtain_openings')} / ${t('m_blind_openings')}`} value={`${d.totals.curtains.openings} / ${d.totals.blinds.openings}`} compact />
      </div>
      {d.totals.curtains.liningOrderMm > 0 && <p className="small muted" style={{ margin: 0 }}>{t('m_total_lining')}: {metres(d.totals.curtains.liningOrderMm, locale)}</p>}

      {d.totals.byItem.length > 0 && (
        <Card title={t('m_materials')}>
          <div className="table-wrap" tabIndex={0}><table className="table materials-table">
            <thead><tr><th>{t('sku')}</th><th>{t('item')}</th><th>{t('m_openings_count')}</th><th>{t('m_fabric_order')}</th></tr></thead>
            <tbody>{d.totals.byItem.map((x) => (
              <tr key={x.itemId} data-material={x.sku}><td dir="ltr"><code>{x.sku}</code></td><td>{locale === 'ar' ? x.nameAr : x.nameEn ?? x.nameAr}</td>
                <td className="num">{x.openings}</td><td className="num"><strong>{x.quantity} {t(`u_${x.unit}` as TKey)}</strong></td></tr>
            ))}</tbody>
          </table></div>
        </Card>
      )}
      {d.sites.length === 0 && <Card><Empty>{t('m_no_sites')}</Empty></Card>}
      {d.sites.map((s) => (
        <Card key={s.id} className="site-card" title={`${t('m_site')}: ${s.name}`} actions={draft && (
          <div className="row">
            {d.rights.create && <Button variant="secondary" className="btn-sm" icon="plus" onClick={() => { setNodeErr(''); setNode({ kind: 'floor', parentId: s.id, name: '', extra: String(s.floors.length) }); }}>{t('m_add_floor')}</Button>}
            {d.rights.edit && <Button variant="ghost" className="btn-sm" onClick={() => setNode({ kind: 'site', parentId: projectId, id: s.id, name: s.name, extra: s.address ?? '' })}>{t('edit')}</Button>}
            {d.rights.delete && <Button variant="ghost" className="btn-sm" onClick={() => remove('sites', s.id)}>{t('delete')}</Button>}
          </div>)}>
          {s.address && <p className="muted small" style={{ marginTop: 0 }}>{s.address}</p>}
          {s.floors.map((f) => (
            <section key={f.id} className="floor-block">
              <div className="spread floor-head">
                <h3>{f.name}</h3>
                {draft && <div className="row">
                  {d.rights.create && <Button variant="secondary" className="btn-sm" icon="plus" onClick={() => { setNodeErr(''); setNode({ kind: 'room', parentId: f.id, name: '', extra: '' }); }}>{t('m_add_room')}</Button>}
                  {d.rights.delete && <Button variant="ghost" className="btn-sm" onClick={() => remove('floors', f.id)}>{t('delete')}</Button>}
                </div>}
              </div>
              {f.rooms.map((r) => (
                <div key={r.id} className="room-block" data-room={r.name}>
                  <div className="spread room-head">
                    <div>
                      <strong>{r.name}</strong>
                      {r.geometry && <span className="muted small"> · {t('m_area')} {(r.geometry.areaMm2 / 1e6).toFixed(2)} {locale === 'ar' ? 'م٢' : 'm²'} · {t('m_carpet')} {metres(r.geometry.carpet.totalLengthMm, locale)}</span>}
                      {r.ceiling_height_mm && <span className="muted small"> · {t('m_ceiling_height')} {len(r.ceiling_height_mm, unit, locale)}</span>}
                    </div>
                    {draft && <div className="row">
                      {d.rights.create && <Button className="btn-sm" icon="plus" onClick={() => setEditor({ roomId: r.id, opening: null, nonce: Date.now() })}>{t('m_add_opening')}</Button>}
                      {d.rights.delete && <Button variant="ghost" className="btn-sm" onClick={() => remove('rooms', r.id)}>{t('delete')}</Button>}
                    </div>}
                  </div>
                  {r.openings.length > 0 && (
                    <div className="table-wrap" tabIndex={0}>
                      <table className="table openings-table">
                        <thead><tr>
                          <th>{t('m_opening')}</th><th>{t('m_width')} × {t('m_height')} ({u})</th><th>{t('m_mount')}</th>
                          <th>{t('m_track_width')}</th><th>{t('m_drop')}</th><th>{t('m_widths')}</th><th>{t('m_fabric_order')}</th><th />
                        </tr></thead>
                        <tbody>
                          {r.openings.map((o) => {
                            const c = o.calc, res = c.ok ? c.result! : null;
                            return (
                              <tr key={o.id} data-opening={o.label}>
                                <td><strong>{o.label}</strong>{o.quantity > 1 && <Badge tone="navy">× {o.quantity}</Badge>}
                                  <div className="muted small">{t(`mp_${o.product}` as TKey)}{o.product === 'curtain' && o.length_type ? ` · ${t(`ml_${o.length_type}` as TKey)}` : ''}</div>
                                  {o.fabric_item && <div className="small item-line"><span className="swatch" style={{ background: o.fabric_item.color_hex ?? 'transparent' }} /><span dir="ltr">{o.fabric_item.sku}</span></div>}</td>
                                <td className="num"><bdi dir="ltr">{formatLength(o.width_mm, unit)} × {formatLength(o.height_mm, unit)}</bdi></td>
                                <td>{t(`mm_${o.mount}` as TKey)}</td>
                                <td className="num">{res ? len(res.product === 'curtain' ? res.trackWidthMm : res.blindWidthMm, unit, locale) : '—'}</td>
                                <td className="num">{res ? len(res.product === 'curtain' ? res.finishedDropMm : res.blindDropMm, unit, locale) : '—'}</td>
                                <td className="num">{res?.product === 'curtain' ? (res.totalWidths ?? '—') : '—'}</td>
                                <td className="num"><strong>{res ? metres(res.fabricOrderMm, locale) : '—'}</strong>
                                  {c.issues.map((i) => <div key={i.code} className={`small ${i.severity === 'error' ? 'text-danger' : 'muted'}`}><Icon name="alert" size={12} /> {issueText(i, t)}</div>)}</td>
                                <td className="actions-cell">
                                  <div className="row" style={{ justifyContent: 'flex-end' }}>
                                    <Button variant="secondary" className="btn-sm" onClick={() => setEditor({ roomId: r.id, opening: o, nonce: Date.now() })}>{draft && d.rights.edit ? t('edit') : t('details')}</Button>
                                    <Button variant="ghost" className="btn-sm" onClick={() => showHistory(o)}>{t('m_history')}</Button>
                                    {draft && d.rights.delete && <Button variant="ghost" className="btn-sm" onClick={() => remove('openings', o.id)}>{t('delete')}</Button>}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ))}
            </section>
          ))}
        </Card>
      ))}
      {draft && d.rights.create && <div><Button icon="plus" onClick={() => { setNodeErr(''); setNode({ kind: 'site', parentId: projectId, name: '', extra: '' }); }}>{t('m_add_site')}</Button></div>}

      {d.approvals.length > 0 && (
        <Card title={t('m_approvals')}>
          <ul className="checklist">{d.approvals.map((a) => (
            <li key={a.version} className="spread small"><span>{t('m_version')} {a.version} · {a.approved_by_name}</span><span className="muted">{fmtDate(a.approved_at, locale)}</span></li>
          ))}</ul>
        </Card>
      )}

      {editor && (
        <OpeningEditor key={editor.nonce} roomId={editor.roomId} opening={editor.opening} settings={d.settings}
          onClose={() => { setEditor(null); setUnit(loadUnit()); }} onSaved={load} readOnly={!draft || !d.rights.edit} catalog={catalog} />
      )}

      <Modal open={!!node} title={node ? t(node.kind === 'site' ? 'm_add_site' : node.kind === 'floor' ? 'm_add_floor' : 'm_add_room') : ''} onClose={() => setNode(null)}>
        {node && (
          <form className="form" onSubmit={saveNode}>
            <Alert>{nodeErr}</Alert>
            <Field label={t('name')}>{(id) => <Input id={id} required autoFocus value={node.name} onChange={(e) => setNode({ ...node, name: e.target.value })} />}</Field>
            {node.kind === 'site' && <Field label={t('address')}>{(id) => <Input id={id} value={node.extra} onChange={(e) => setNode({ ...node, extra: e.target.value })} />}</Field>}
            {node.kind === 'floor' && <Field label={t('m_level')}>{(id) => <Input id={id} type="number" dir="ltr" value={node.extra} onChange={(e) => setNode({ ...node, extra: e.target.value })} />}</Field>}
            {node.kind === 'room' && <>
              <Field label={`${t('m_ceiling_height')} (${u})`}>{(id) => <Input id={id} dir="ltr" inputMode="decimal" value={node.extra} onChange={(e) => setNode({ ...node, extra: e.target.value })} />}</Field>
              <div className="form form-2">
                <Field label={`${t('m_room_length')} (${u})`} hint={t('m_room_dims_hint')}>{(id) => <Input id={id} dir="ltr" inputMode="decimal" value={node.length ?? ''} onChange={(e) => setNode({ ...node, length: e.target.value })} />}</Field>
                <Field label={`${t('m_room_width')} (${u})`}>{(id) => <Input id={id} dir="ltr" inputMode="decimal" value={node.width ?? ''} onChange={(e) => setNode({ ...node, width: e.target.value })} />}</Field>
              </div>
            </>}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <Button variant="secondary" onClick={() => setNode(null)}>{t('cancel')}</Button>
              <Button type="submit">{t('save')}</Button>
            </div>
          </form>
        )}
      </Modal>

      <Modal open={!!action} title={action ? t(actions.find((a) => a.key === action)!.label) : ''} onClose={() => setAction(null)}
        footer={<><Button variant="secondary" onClick={() => setAction(null)}>{t('cancel')}</Button><Button onClick={runAction}>{t('confirm')}</Button></>}>
        <div className="form">
          <Alert>{actionErr}</Alert>
          <Field label={t('stage_note')}>{(id) => <Textarea id={id} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
        </div>
      </Modal>

      <Modal open={!!history} title={`${t('m_history')}: ${history?.opening.label ?? ''}`} onClose={() => setHistory(null)}>
        {history && (
          <ol className="timeline">
            {history.rows.map((h) => {
              const changed = h.before ? Object.keys(h.after ?? {}).filter((k) => !['updated_at', 'updated_by'].includes(k) && JSON.stringify(h.before[k]) !== JSON.stringify(h.after?.[k])) : [];
              return (
                <li key={h.id}>
                  <div className="spread"><strong>{actionLabels[h.action]?.[locale === 'ar' ? 0 : 1] ?? h.action}</strong><span className="muted small">{fmtDate(h.occurred_at, locale)} · {h.actor_name ?? t('system')}</span></div>
                  {changed.length > 0 && <ul className="small" style={{ margin: '4px 0 0', paddingInlineStart: 18 }}>{changed.map((k) => (
                    <li key={k} dir="auto"><code>{k}</code>: {String(h.before[k] ?? '—')} → <strong>{String(h.after[k] ?? '—')}</strong>{k.endsWith('_mm') ? ' mm' : ''}</li>
                  ))}</ul>}
                </li>
              );
            })}
          </ol>
        )}
      </Modal>
    </div>
  );
}
