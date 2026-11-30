'use client';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { riyadhIso, Team } from '@/components/exec/common';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fill, fmtDate, fmtDay, TKey, todayIso, useI18n } from '@/lib/i18n';

interface D { request: { id: string; number: string; title: string; description: string | null; category: string; priority: string; status: string; source: string; under_warranty: boolean;
  resolution: string | null; rating: number | null; rating_comment: string | null; created_at: string; resolved_at: string | null };
  project: { id: string; code: string; name: string; site_address: string | null; client_id: string | null; client_name: string | null; client_phone: string | null };
  warranty: { starts_on: string; ends_on: string; terms: string | null } | null; files: { id: string; title: string; content_type: string; uploaded_via: string }[];
  job: { id: string; number: string; status: string; starts_at: string; team_name: string } | null; invoice: { id: string; number: string | null; status: string; total: string } | null;
  item: { sku: string; name_ar: string } | null; rights: { edit: boolean; schedule: boolean; invoice: boolean } }
type Act = 'schedule' | 'resolve' | 'close' | 'reopen' | 'cancel';

export default function MaintenancePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { t, locale } = useI18n();
  const [d, setD] = useState<D | null>(null);
  const [error, setError] = useState('');
  const [act, setAct] = useState<Act | null>(null);
  const [f, setF] = useState({ teamId: '', day: todayIso(), from: '09:00', to: '11:00', text: '', itemId: '' });
  const [teams, setTeams] = useState<Team[]>([]);
  const [items, setItems] = useState<{ id: string; sku: string; name_ar: string }[]>([]);
  const [formErr, setFormErr] = useState('');
  const load = useCallback(() => api<D>(`/maintenance/${id}`).then(setD).catch((e) => setError(errorText(e, t))), [id, t]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    api<Team[]>('/teams').then((x) => { const a = x.filter((y) => y.is_active && y.kind === 'installation'); setTeams(a); setF((s) => ({ ...s, teamId: a[0]?.id ?? '' })); }).catch(() => undefined);
    api<{ items: any[] }>('/items?limit=500').then((r) => setItems(r.items.filter((i) => i.kind !== 'service'))).catch(() => undefined);
  }, []);
  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const r = d.request;
  const run = async () => {
    setFormErr('');
    try {
      if (act === 'schedule') await api(`/maintenance/${id}/schedule`, { method: 'POST', body: { teamId: f.teamId, startsAt: riyadhIso(f.day, f.from), endsAt: riyadhIso(f.day, f.to) } });
      if (act === 'resolve') await api(`/maintenance/${id}/resolve`, { method: 'POST', body: { resolution: f.text, itemId: f.itemId || null } });
      if (act === 'close') await api(`/maintenance/${id}/close`, { method: 'POST', body: {} });
      if (act === 'reopen' || act === 'cancel') await api(`/maintenance/${id}/${act}`, { method: 'POST', body: { note: f.text } });
      setAct(null); await load();
    } catch (e) { setFormErr(errorText(e, t)); }
  };
  const invoice = async () => { try { const x = await api<{ id: string }>(`/maintenance/${id}/invoice`, { method: 'POST', body: {} }); router.push(`/invoices/${x.id}`); } catch (e) { setError(errorText(e, t)); } };
  const labels: Record<Act, TKey> = { schedule: 'mt_schedule', resolve: 'mt_resolve', close: 'mt_close', reopen: 'mt_reopen', cancel: 'mt_cancel' };
  const show = (a: Act) => d.rights.edit && ({ schedule: r.status === 'open' && d.rights.schedule, resolve: ['open', 'scheduled'].includes(r.status), close: r.status === 'resolved',
    reopen: r.status === 'resolved', cancel: ['open', 'scheduled'].includes(r.status) } as Record<Act, boolean>)[a];
  return (
    <>
      <PageHeader title={`${r.number} · ${r.title}`} hint={`${d.project.name} · ${d.project.client_name ?? ''}`} actions={<>
        <Badge tone={r.status === 'open' ? 'gold' : r.status === 'resolved' || r.status === 'closed' ? 'success' : 'navy'}>{t(`mrs_${r.status}` as TKey)}</Badge>
        <Badge tone={r.under_warranty ? 'success' : 'neutral'}>{r.under_warranty ? t('mr_under_warranty') : t('mr_paid')}</Badge>
        {(['schedule', 'resolve', 'close', 'reopen', 'cancel'] as Act[]).filter(show).map((a) => <Button key={a} className="btn-sm" variant={a === 'cancel' ? 'danger' : a === 'reopen' ? 'secondary' : 'primary'}
          onClick={() => { setFormErr(''); setF((s) => ({ ...s, text: '' })); setAct(a); }}>{t(labels[a])}</Button>)}
        {!r.under_warranty && d.rights.invoice && <Button className="btn-sm" variant="secondary" icon="coins" onClick={invoice}>{d.invoice ? `${t('mt_invoice')} ${d.invoice.number ?? ''}` : t('mt_invoice')}</Button>}
      </>} />
      <Alert>{error}</Alert>
      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <Card title={t('details_section')}>
          <dl className="facts small">
            <dt>{t('mr_category')}</dt><dd>{t(`mrc_${r.category}` as TKey)} · {t(`mrp_${r.priority}` as TKey)}</dd>
            {r.description && <><dt>{t('mr_description')}</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{r.description}</dd></>}
            <dt>{t('created_at')}</dt><dd>{fmtDate(r.created_at, locale)} {r.source === 'portal' && `· ${t('mt_source_portal')}`}</dd>
            <dt>{t('client')}</dt><dd>{d.project.client_name}{d.project.client_phone && <> · <bdi dir="ltr">{d.project.client_phone}</bdi></>}</dd>
            <dt>{t('wr_title')}</dt><dd>{d.warranty ? fill(t('wr_period'), { from: fmtDay(d.warranty.starts_on, locale), to: fmtDay(d.warranty.ends_on, locale) }) : '—'}</dd>
            {d.job && <><dt>{t('mt_visit')}</dt><dd><Link href={`/installation-jobs/${d.job.id}`}><bdi dir="ltr">{d.job.number}</bdi></Link> · {fmtDate(d.job.starts_at, locale)} · {d.job.team_name}</dd></>}
            {r.resolution && <><dt>{t('mt_resolution')}</dt><dd>{r.resolution}{d.item && <div className="small muted">{d.item.sku} {d.item.name_ar}</div>}</dd></>}
            {r.rating && <><dt>{t('portal_rated')}</dt><dd>{'★'.repeat(r.rating)}{'☆'.repeat(5 - r.rating)} {r.rating_comment}</dd></>}
            {d.project.client_id && <><dt>{t('portal_messages')}</dt><dd><Link href={`/messages?contact=${d.project.client_id}`}>{t('msg_reply')}</Link></dd></>}
          </dl>
        </Card>
        <Card title={t('ins_photos')}>
          {!d.files.length ? <Empty>{t('ins_no_photos')}</Empty> : <div className="photo-grid">{d.files.map((p) => (
            <a key={p.id} href={`/api/files/${p.id}`} target="_blank" rel="noreferrer" className="photo">{p.content_type.startsWith('image/') ? <img src={`/api/files/${p.id}`} alt={p.title} /> : <span>{p.title}</span>}
              <span className="small">{p.uploaded_via === 'portal' ? t('mt_source_portal') : ''}</span></a>))}</div>}
        </Card>
      </div>
      <Modal open={!!act} title={act ? t(labels[act]) : ''} onClose={() => setAct(null)}
        footer={<><Button variant="secondary" onClick={() => setAct(null)}>{t('cancel')}</Button><Button onClick={run}
          disabled={(act === 'resolve' || act === 'reopen' || act === 'cancel') && f.text.trim().length < 3}>{act ? t(labels[act]) : ''}</Button></>}>
        <Alert>{formErr}</Alert>
        {act === 'schedule' && <>
          <Field label={t('ins_team')}>{(fid) => <Select id={fid} value={f.teamId} onChange={(e) => setF({ ...f, teamId: e.target.value })}>{teams.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>}</Field>
          <div className="grid grid-3">
            <Field label={t('ins_date')}>{(fid) => <Input id={fid} type="date" value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} />}</Field>
            <Field label={t('ins_from')}>{(fid) => <Input id={fid} type="time" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />}</Field>
            <Field label={t('ins_to')}>{(fid) => <Input id={fid} type="time" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />}</Field>
          </div></>}
        {act === 'resolve' && <Field label={t('mt_part')}>{(fid) => <Select id={fid} value={f.itemId} onChange={(e) => setF({ ...f, itemId: e.target.value })}>
          <option value="">—</option>{items.map((i) => <option key={i.id} value={i.id}>{i.sku} — {i.name_ar}</option>)}</Select>}</Field>}
        {(act === 'resolve' || act === 'reopen' || act === 'cancel') && <Field label={act === 'resolve' ? t('mt_resolution') : t('po_reason')}>{(fid) =>
          <Textarea id={fid} rows={3} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} />}</Field>}
      </Modal>
    </>
  );
}
