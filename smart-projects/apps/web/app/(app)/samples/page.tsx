'use client';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDate, fmtDay, TKey, todayIso, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { Member } from '@/lib/types';

interface Sample {
  id: string; code: string; item_id: string; sku: string; item_name_ar: string; item_name_en: string | null; color_name: string | null; color_hex: string | null;
  status: 'available' | 'checked_out' | 'lost' | 'retired'; location: string | null; holder_name: string | null; holder_kind: 'contact' | 'staff' | null;
  project_code: string | null; due_back_at: string | null; overdue: boolean;
}
const tone = (s: Sample) => (s.overdue ? 'danger' : s.status === 'available' ? 'success' : s.status === 'checked_out' ? 'gold' : 'neutral') as 'danger' | 'success' | 'gold' | 'neutral';

export default function SamplesPage() {
  const { t, locale } = useI18n();
  const { canAny } = useSession();
  const L = (ar: string | null, en: string | null) => (locale === 'ar' ? ar : en ?? ar) ?? '';
  const [rows, setRows] = useState<Sample[] | null>(null);
  const [status, setStatus] = useState('');
  const [overdue, setOverdue] = useState(false);
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [adding, setAdding] = useState<{ itemId: string; location: string } | null>(null);
  const [items, setItems] = useState<{ id: string; sku: string; name_ar: string; name_en: string | null }[]>([]);
  const [out, setOut] = useState<{ s: Sample; to: 'contact' | 'staff'; holderId: string; projectId: string; due: string; note: string } | null>(null);
  const [contacts, setContacts] = useState<{ id: string; name: string }[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [projects, setProjects] = useState<{ id: string; code: string; name: string }[]>([]);
  const [history, setHistory] = useState<{ s: Sample; rows: any[] } | null>(null);
  const [formErr, setFormErr] = useState('');

  const load = useCallback(async () => {
    const qs = new URLSearchParams({ ...(status ? { status } : {}), ...(overdue ? { overdue: 'true' } : {}), ...(q ? { q } : {}) });
    try { setRows(await api<Sample[]>(`/samples?${qs}`)); } catch (e) { setError(errorText(e, t)); }
  }, [status, overdue, q, t]);
  useEffect(() => { const h = setTimeout(load, 250); return () => clearTimeout(h); }, [load]);

  const openAdd = async () => {
    setFormErr('');
    try { setItems((await api<{ items: any[] }>('/items?limit=500')).items); setAdding({ itemId: '', location: '' }); } catch (e) { setError(errorText(e, t)); }
  };
  const openCheckout = async (s: Sample) => {
    setFormErr('');
    try {
      const [c, m, p] = await Promise.all([
        api<{ items: { id: string; name: string }[] }>('/contacts?kind=customer&limit=200').then((r) => r.items).catch(() => []),
        api<Member[]>('/lookup/members').catch(() => []), api<any[]>('/projects?status=active').catch(() => []),
      ]);
      setContacts(c); setMembers(m); setProjects(p);
      const due = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
      setOut({ s, to: 'contact', holderId: c[0]?.id ?? '', projectId: '', due, note: '' });
    } catch (e) { setError(errorText(e, t)); }
  };
  const act = async (path: string, body: object = {}) => {
    try { await api(path, { method: 'POST', body }); await load(); } catch (e) { setError(errorText(e, t)); }
  };
  const submitAdd = async (e: FormEvent) => {
    e.preventDefault();
    try { await api('/samples', { method: 'POST', body: { itemId: adding!.itemId, location: adding!.location || null } }); setAdding(null); await load(); }
    catch (err) { setFormErr(errorText(err, t)); }
  };
  const submitOut = async (e: FormEvent) => {
    e.preventDefault();
    const o = out!;
    try {
      await api(`/samples/${o.s.id}/checkout`, { method: 'POST', body: {
        ...(o.to === 'contact' ? { contactId: o.holderId } : { membershipId: o.holderId }), projectId: o.projectId || null, dueBackAt: o.due, note: o.note || undefined } });
      setOut(null); await load();
    } catch (err) { setFormErr(errorText(err, t)); }
  };
  const showHistory = async (s: Sample) => {
    try { setHistory({ s, rows: (await api<{ movements: any[] }>(`/samples/${s.id}`)).movements }); } catch (e) { setError(errorText(e, t)); }
  };
  const toggle = (id: string) => setSelected((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const canEdit = canAny('catalog.edit');

  return (
    <>
      <PageHeader title={t('samples_title')} hint={t('samples_hint')} actions={<>
        {selected.size > 0 && <Link className="btn btn-secondary" href={`/samples/labels?ids=${[...selected].join(',')}`}>{t('print_labels')} ({selected.size})</Link>}
        {canAny('catalog.create') && <Button icon="plus" onClick={openAdd}>{t('add_sample')}</Button>}
      </>} />
      <Alert>{error}</Alert>
      <Card>
        <div className="toolbar">
          <Input type="search" aria-label={t('search')} placeholder={`${t('search')}…`} value={q} onChange={(e) => setQ(e.target.value)} />
          <Select aria-label={t('status')} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">{t('all')}</option>{['available', 'checked_out', 'lost', 'retired'].map((s) => <option key={s} value={s}>{t(`ss_${s}` as TKey)}</option>)}
          </Select>
          <label className="row small"><input type="checkbox" checked={overdue} onChange={(e) => setOverdue(e.target.checked)} />{t('only_overdue')}</label>
        </div>
        {!rows ? <Empty>{t('loading')}</Empty> : rows.length === 0 ? <Empty>{t('none')}</Empty> : (
          <div className="table-wrap" tabIndex={0}>
            <table className="table">
              <thead><tr>
                <th><input type="checkbox" aria-label={t('select_all')} checked={selected.size === rows.length} onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} /></th>
                <th>{t('sample_code')}</th><th>{t('item')}</th><th>{t('status')}</th><th>{t('holder')}</th><th>{t('due_back')}</th><th />
              </tr></thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.id} data-sample={s.code}>
                    <td><input type="checkbox" aria-label={s.code} checked={selected.has(s.id)} onChange={() => toggle(s.id)} /></td>
                    <td dir="ltr"><code>{s.code}</code></td>
                    <td><span className="swatch" style={{ background: s.color_hex ?? 'transparent' }} /> <strong>{L(s.item_name_ar, s.item_name_en)}</strong>
                      <div className="muted small"><span dir="ltr">{s.sku}</span>{s.location ? ` · ${s.location}` : ''}</div></td>
                    <td><Badge tone={tone(s)}>{s.overdue ? t('overdue') : t(`ss_${s.status}` as TKey)}</Badge></td>
                    <td>{s.holder_name ?? '—'}{s.project_code && <div className="muted small" dir="ltr">{s.project_code}</div>}</td>
                    <td className={`num small ${s.overdue ? 'text-danger' : ''}`}>{s.due_back_at ? fmtDay(s.due_back_at, locale) : '—'}</td>
                    <td className="actions-cell"><div className="row" style={{ justifyContent: 'flex-end' }}>
                      {s.status === 'available' && <Button className="btn-sm" onClick={() => openCheckout(s)}>{t('checkout')}</Button>}
                      {s.status === 'checked_out' && <Button className="btn-sm" variant="secondary" onClick={() => act(`/samples/${s.id}/return`)}>{t('return_sample')}</Button>}
                      {canEdit && s.status !== 'lost' && s.status !== 'retired' && <Button className="btn-sm" variant="ghost" onClick={() => act(`/samples/${s.id}/status`, { status: 'lost' })}>{t('mark_lost')}</Button>}
                      {canEdit && s.status === 'lost' && <Button className="btn-sm" variant="ghost" onClick={() => act(`/samples/${s.id}/status`, { status: 'available' })}>{t('mark_found')}</Button>}
                      <Button className="btn-sm" variant="ghost" onClick={() => showHistory(s)}>{t('movements')}</Button>
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal open={!!adding} title={t('add_sample')} onClose={() => setAdding(null)}>
        {adding && <form className="form" onSubmit={submitAdd}>
          <Alert>{formErr}</Alert>
          <Field label={t('item')}>{(id) => (
            <Select id={id} required value={adding.itemId} onChange={(e) => setAdding({ ...adding, itemId: e.target.value })}>
              <option value="">—</option>{items.map((i) => <option key={i.id} value={i.id}>{i.sku} · {L(i.name_ar, i.name_en)}</option>)}
            </Select>
          )}</Field>
          <Field label={t('location')}>{(id) => <Input id={id} value={adding.location} onChange={(e) => setAdding({ ...adding, location: e.target.value })} />}</Field>
          <div className="row" style={{ justifyContent: 'flex-end' }}><Button variant="secondary" onClick={() => setAdding(null)}>{t('cancel')}</Button><Button type="submit">{t('save')}</Button></div>
        </form>}
      </Modal>

      <Modal open={!!out} title={`${t('checkout')}: ${out?.s.code ?? ''}`} onClose={() => setOut(null)}>
        {out && <form className="form" onSubmit={submitOut}>
          <Alert>{formErr}</Alert>
          <div className="row">
            {(['contact', 'staff'] as const).map((k) => (
              <label key={k} className="row small"><input type="radio" name="to" checked={out.to === k}
                onChange={() => setOut({ ...out, to: k, holderId: k === 'contact' ? contacts[0]?.id ?? '' : members[0]?.membership_id ?? '' })} />{t(k === 'contact' ? 'to_client' : 'to_staff')}</label>
            ))}
          </div>
          <Field label={t('holder')}>{(id) => (
            <Select id={id} required value={out.holderId} onChange={(e) => setOut({ ...out, holderId: e.target.value })}>
              {out.to === 'contact' ? contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>) : members.map((m) => <option key={m.membership_id} value={m.membership_id}>{m.full_name}</option>)}
            </Select>
          )}</Field>
          <Field label={`${t('nav_projects')} (${t('optional')})`}>{(id) => (
            <Select id={id} value={out.projectId} onChange={(e) => setOut({ ...out, projectId: e.target.value })}>
              <option value="">—</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
            </Select>
          )}</Field>
          <Field label={t('due_back')}>{(id) => <Input id={id} type="date" required min={todayIso()} value={out.due} onChange={(e) => setOut({ ...out, due: e.target.value })} />}</Field>
          <Field label={`${t('notes')} (${t('optional')})`}>{(id) => <Input id={id} value={out.note} onChange={(e) => setOut({ ...out, note: e.target.value })} />}</Field>
          <div className="row" style={{ justifyContent: 'flex-end' }}><Button variant="secondary" onClick={() => setOut(null)}>{t('cancel')}</Button><Button type="submit">{t('checkout')}</Button></div>
        </form>}
      </Modal>

      <Modal open={!!history} title={`${t('movements')}: ${history?.s.code ?? ''}`} onClose={() => setHistory(null)}>
        {history && <ol className="timeline">{history.rows.map((m) => (
          <li key={m.id}>
            <div className="spread"><strong>{t(`sa_${m.action}` as TKey)}{m.contact_name || m.staff_name ? ` — ${m.contact_name ?? m.staff_name}` : ''}</strong>
              <span className="muted small">{fmtDate(m.at, locale)} · {m.by_name ?? '—'}</span></div>
            {(m.project_code || m.due_back_at || m.note) && <p className="small" style={{ margin: '4px 0 0' }}>
              {m.project_code && <span dir="ltr">{m.project_code} </span>}{m.due_back_at && <>· {t('due_back')} {fmtDay(m.due_back_at, locale)} </>}{m.note && <>· {m.note}</>}</p>}
          </li>
        ))}</ol>}
      </Modal>
    </>
  );
}
