'use client';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fmtTime, JobBadge } from '@/components/exec/common';
import { Alert, Badge, Button, Card, Empty, Field, Modal, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fill, fmtDate, fmtDay, useI18n } from '@/lib/i18n';
import { uploadPhoto } from '@/lib/image';

interface Job {
  job: { id: string; number: string; status: string; starts_at: string; ends_at: string; address: string | null; notes: string | null; status_note: string | null;
    project_id: string; started_at: string | null; completed_at: string | null; started_by_name: string | null; completed_by_name: string | null };
  project: { id: string; code: string; name: string; site_city: string | null; site_address: string | null; client_name: string | null; client_phone: string | null };
  team: { id: string; name: string; color: string; members: string[] };
  checklist: { id: string; label: string; required: boolean; done: boolean; note: string | null; done_at: string | null; done_by_name: string | null }[];
  photos: { id: string; filename: string; caption: string | null; checklist_id: string | null; created_at: string; created_by_name: string | null }[];
  handovers: { id: string; number: string; status: string }[];
  workOrder: { id: string; number: string; status: string } | null;
  rights: { edit: boolean; create: boolean };
}

/** The visit as the installer sees it on a phone: where, who, checklist, photos, then the handover. */
export default function InstallationJobPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { t, locale } = useI18n();
  const [d, setD] = useState<Job | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [action, setAction] = useState<'start' | 'complete' | 'cancel' | null>(null);
  const [note, setNote] = useState('');
  const [formErr, setFormErr] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const load = useCallback(() => api<Job>(`/installation-jobs/${id}`).then(setD).catch((e) => setError(errorText(e, t))), [id, t]);
  useEffect(() => { void load(); }, [load]);
  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const j = d.job;
  const site = j.address ?? d.project.site_address ?? d.project.site_city ?? '';
  const running = j.status === 'in_progress';
  const open = ['scheduled', 'in_progress'].includes(j.status);
  const missing = d.checklist.filter((k) => k.required && !k.done);

  const tick = async (k: Job['checklist'][number], done: boolean) => {
    setError('');
    setD({ ...d, checklist: d.checklist.map((x) => (x.id === k.id ? { ...x, done } : x)) });       // instant feedback
    try { await api(`/installation-checklist/${k.id}`, { method: 'PATCH', body: { done } }); await load(); } catch (e) { setError(errorText(e, t)); await load(); }
  };
  const run = async () => {
    setFormErr('');
    try { await api(`/installation-jobs/${id}/${action}`, { method: 'POST', body: { note: note || undefined } }); setAction(null); setNote(''); await load(); }
    catch (e: any) { setFormErr(e?.code === 'checklist_incomplete' ? fill(t('ins_incomplete'), { items: (e.body.open as string[]).join('، ') }) : errorText(e, t)); }
  };
  const addPhotos = async (files: FileList | null) => {
    if (!files?.length) return;
    setError('');
    for (const f of Array.from(files)) {
      setBusy(t('ins_uploading'));
      try { await uploadPhoto(`/installation-jobs/${id}/photos`, f); } catch (e) { setError(errorText(e, t)); }
    }
    setBusy(''); if (file.current) file.current.value = ''; await load();
  };
  const handover = async () => {
    const existing = d.handovers[0];
    if (existing) { router.push(`/handovers/${existing.id}`); return; }
    try { const r = await api<{ id: string }>(`/projects/${j.project_id}/handovers`, { method: 'POST', body: { jobId: id } }); router.push(`/handovers/${r.id}`); }
    catch (e) { setError(errorText(e, t)); }
  };

  return (
    <div className="job-page">
      <div className="job-head">
        <div className="spread">
          <div><h1>{d.project.name}</h1><div className="small muted"><bdi dir="ltr">{j.number}</bdi> · <bdi dir="ltr">{d.project.code}</bdi></div></div>
          <JobBadge status={j.status} />
        </div>
        <div className="job-when"><span className="team-dot" style={{ background: d.team.color }} /><strong>{d.team.name}</strong> ·
          <span className="num"> {fmtDay(j.starts_at, locale)} {fmtTime(j.starts_at, locale)}–{fmtTime(j.ends_at, locale)}</span></div>
        <div className="job-actions">
          {site && <a className="btn btn-secondary btn-sm" target="_blank" rel="noreferrer" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(site)}`}>{t('ins_open_map')}</a>}
          {d.project.client_phone && <a className="btn btn-secondary btn-sm" href={`tel:${d.project.client_phone}`}>{t('ins_call_client')}</a>}
          <Link className="btn btn-secondary btn-sm" href={`/projects/${j.project_id}`}>{t('back')}</Link>
        </div>
        {site && <p className="small" style={{ margin: '6px 0 0' }}>{site}{d.project.client_name && <> · {d.project.client_name} <bdi dir="ltr">{d.project.client_phone}</bdi></>}</p>}
        {j.notes && <p className="small muted" style={{ margin: '4px 0 0' }}>{j.notes}</p>}
      </div>
      <Alert>{error}</Alert>
      {busy && <Alert tone="info">{busy}</Alert>}

      {d.rights.edit && open && (
        <div className="job-main-action">
          {j.status === 'scheduled' && <Button onClick={() => { setFormErr(''); setAction('start'); }}>{t('ins_start')}</Button>}
          {running && <Button onClick={() => { setFormErr(''); setAction('complete'); }} disabled={missing.length > 0}>{t('ins_complete')}</Button>}
          <Button variant="ghost" onClick={() => { setFormErr(''); setNote(''); setAction('cancel'); }}>{t('ins_cancel')}</Button>
        </div>
      )}
      {j.status === 'completed' && d.rights.edit && <div className="job-main-action"><Button icon="checklist" onClick={handover}>{d.handovers[0] ? `${t('ho_title')} ${d.handovers[0].number}` : t('ho_new')}</Button></div>}

      <Card title={`${t('ins_checklist')} · ${d.checklist.filter((k) => k.done).length}/${d.checklist.length}`}>
        {!running && open && <p className="small muted" style={{ marginTop: 0 }}>{t('ins_start_first')}</p>}
        <ul className="checklist">
          {d.checklist.map((k) => (
            <li key={k.id} className={k.done ? 'done' : ''}>
              <label>
                <input type="checkbox" checked={k.done} disabled={!running || !d.rights.edit} onChange={(e) => tick(k, e.target.checked)} />
                <span>{k.label}{k.required && <Badge tone="neutral">{t('ins_required')}</Badge>}</span>
              </label>
              {k.done_by_name && <div className="small muted"><bdi>{k.done_by_name}</bdi> · {fmtDate(k.done_at!, locale)}</div>}
            </li>
          ))}
        </ul>
      </Card>

      <Card title={t('ins_photos')} actions={d.rights.edit && open && <>
        <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" multiple hidden aria-label={t('ins_add_photo')}
          onChange={(e) => addPhotos(e.target.files)} data-testid="photo-input" />
        <Button className="btn-sm" icon="plus" onClick={() => file.current?.click()}>{t('ins_add_photo')}</Button></>}>
        {!d.photos.length ? <Empty>{t('ins_no_photos')}</Empty> : (
          <div className="photo-grid">{d.photos.map((p) => (
            <a key={p.id} href={`/api/attachments/${p.id}`} target="_blank" rel="noreferrer" className="photo">
              <img src={`/api/attachments/${p.id}`} alt={p.caption ?? p.filename} loading="lazy" />
              <span className="small">{p.caption ?? p.filename}</span></a>))}</div>
        )}
      </Card>

      <Card title={t('details_section')}>
        <dl className="facts small">
          <dt>{t('ins_members')}</dt><dd>{d.team.members.join('، ') || '—'}</dd>
          {d.workOrder && <><dt>{t('wo_title')}</dt><dd><Link href={`/work-orders/${d.workOrder.id}`}><bdi dir="ltr">{d.workOrder.number}</bdi></Link></dd></>}
          {j.started_by_name && <><dt>{t('ins_started_by')}</dt><dd><bdi>{j.started_by_name}</bdi> · {fmtDate(j.started_at!, locale)}</dd></>}
          {j.completed_by_name && <><dt>{t('ins_completed_by')}</dt><dd><bdi>{j.completed_by_name}</bdi> · {fmtDate(j.completed_at!, locale)}</dd></>}
          {j.status_note && <><dt>{t('q_note')}</dt><dd>{j.status_note}</dd></>}
        </dl>
      </Card>

      <Modal open={!!action} title={action ? t(({ start: 'ins_start', complete: 'ins_complete', cancel: 'ins_cancel' } as const)[action]) : ''} onClose={() => setAction(null)}
        footer={<><Button variant="secondary" onClick={() => setAction(null)}>{t('cancel')}</Button>
          <Button variant={action === 'cancel' ? 'danger' : 'primary'} onClick={run} disabled={action === 'cancel' && note.trim().length < 3}>
            {action ? t(({ start: 'ins_start', complete: 'ins_complete', cancel: 'ins_cancel' } as const)[action]) : ''}</Button></>}>
        <Alert>{formErr}</Alert>
        <Field label={action === 'cancel' ? t('po_reason') : t('q_note')}>{(fid) => <Textarea id={fid} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      </Modal>
    </div>
  );
}
