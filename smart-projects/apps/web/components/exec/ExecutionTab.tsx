'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fill, fmtDate, fmtDay, TKey, todayIso, useI18n } from '@/lib/i18n';
import { fmtTime, JobBadge, riyadhIso, Team, WoBadge } from './common';

interface Overview {
  approval: { version: number; approved_at: string } | null;
  openings: { id: string; label: string; location: string; product: string; quantity: number; ordered: boolean }[];
  workOrders: { id: string; number: string; status: string; due_date: string | null; team_name: string | null; lines: number; done: number; overdue: boolean }[];
  jobs: { id: string; number: string; status: string; starts_at: string; ends_at: string; team_name: string; team_color: string; checks: number; checks_done: number }[];
  handovers: { id: string; number: string; status: string; client_name: string | null; signed_at: string | null; created_at: string }[];
  rights: { create: boolean; edit: boolean; delete: boolean };
}

export function ExecutionTab({ projectId, siteAddress }: { projectId: string; siteAddress: string | null }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [d, setD] = useState<Overview | null>(null);
  const [teams, setTeams] = useState<Team[]>([]);
  const [error, setError] = useState('');
  const [wo, setWo] = useState<{ teamId: string; dueDate: string; notes: string; openings: string[] } | null>(null);
  const [job, setJob] = useState<{ teamId: string; day: string; from: string; to: string; address: string; workOrderId: string } | null>(null);
  const [formErr, setFormErr] = useState('');

  const load = useCallback(() => api<Overview>(`/projects/${projectId}/execution`).then(setD).catch((e) => setError(errorText(e, t))), [projectId, t]);
  useEffect(() => { void load(); api<Team[]>('/teams').then((x) => setTeams(x.filter((y) => y.is_active))).catch(() => undefined); }, [load]);

  const createWo = async (e: FormEvent) => {
    e.preventDefault(); if (!wo) return; setFormErr('');
    try {
      const r = await api<{ id: string }>(`/projects/${projectId}/work-orders`, { method: 'POST', body: { teamId: wo.teamId || null, dueDate: wo.dueDate || null, notes: wo.notes || null, openingIds: wo.openings } });
      router.push(`/work-orders/${r.id}`);
    } catch (err) { setFormErr(errorText(err, t)); }
  };
  const book = async (e: FormEvent) => {
    e.preventDefault(); if (!job) return; setFormErr('');
    try {
      const r = await api<{ id: string }>(`/projects/${projectId}/installation-jobs`, { method: 'POST', body: {
        teamId: job.teamId, startsAt: riyadhIso(job.day, job.from), endsAt: riyadhIso(job.day, job.to), address: job.address || null, workOrderId: job.workOrderId || null } });
      router.push(`/installation-jobs/${r.id}`);
    } catch (err) { setFormErr(errorText(err, t)); }
  };
  const newHandover = async () => {
    try {
      const lastJob = d?.jobs.filter((j) => j.status === 'completed').at(-1);
      const r = await api<{ id: string }>(`/projects/${projectId}/handovers`, { method: 'POST', body: { jobId: lastJob?.id ?? null } });
      router.push(`/handovers/${r.id}`);
    } catch (err) { setError(errorText(err, t)); }
  };

  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const free = d.openings.filter((o) => !o.ordered);

  return (
    <div className="grid" style={{ gap: 16 }}>
      <Alert>{error}</Alert>
      {!d.approval && <Alert tone="info">{t('q_need_measurements')}</Alert>}

      <Card title={t('wo_orders')} actions={d.rights.create && free.length > 0 &&
        <Button className="btn-sm" icon="plus" onClick={() => { setFormErr(''); setWo({ teamId: teams.find((x) => x.kind === 'workshop')?.id ?? '', dueDate: '', notes: '', openings: free.map((o) => o.id) }); }}>{t('wo_new')}</Button>}>
        {d.approval && <p className="small muted" style={{ marginTop: 0 }}>{fill(t('wo_measure_ref'), { v: d.approval.version })} · {t('wo_openings')}: {d.openings.length}
          {free.length > 0 && <> · <Badge tone="gold">{t('wo_not_ordered')}: {free.length}</Badge></>}</p>}
        {!d.workOrders.length ? <Empty>{t('wo_none')}</Empty> : (
          <div className="table-wrap" tabIndex={0}><table className="table">
            <thead><tr><th>{t('po_number')}</th><th>{t('status')}</th><th>{t('wo_team')}</th><th>{t('wo_due')}</th><th>{t('wo_progress')}</th></tr></thead>
            <tbody>{d.workOrders.map((w) => (
              <tr key={w.id}><td><Link href={`/work-orders/${w.id}`}><bdi dir="ltr">{w.number}</bdi></Link></td>
                <td><WoBadge status={w.status} />{w.overdue && <Badge tone="danger">{t('wo_overdue')}</Badge>}</td>
                <td>{w.team_name ?? '—'}</td><td className="num">{fmtDay(w.due_date, locale)}</td>
                <td className="num">{w.done}/{w.lines}</td></tr>))}</tbody>
          </table></div>
        )}
      </Card>

      <Card title={t('ins_jobs')} actions={d.rights.create && teams.some((x) => x.kind === 'installation') &&
        <Button className="btn-sm" icon="calendar" onClick={() => { setFormErr(''); setJob({ teamId: teams.find((x) => x.kind === 'installation')!.id, day: todayIso(), from: '09:00', to: '13:00', address: siteAddress ?? '', workOrderId: d.workOrders.find((w) => w.status !== 'cancelled')?.id ?? '' }); }}>{t('ins_book')}</Button>}>
        {!d.jobs.length ? <Empty>{t('ins_none')}</Empty> : (
          <div className="table-wrap" tabIndex={0}><table className="table">
            <thead><tr><th>{t('po_number')}</th><th>{t('ins_date')}</th><th>{t('ins_team')}</th><th>{t('status')}</th><th className="num">{t('ins_checks')}</th></tr></thead>
            <tbody>{d.jobs.map((j) => (
              <tr key={j.id}><td><Link href={`/installation-jobs/${j.id}`}><bdi dir="ltr">{j.number}</bdi></Link></td>
                <td className="num">{fmtDay(j.starts_at, locale)} · {fmtTime(j.starts_at, locale)}–{fmtTime(j.ends_at, locale)}</td>
                <td><span className="team-dot" style={{ background: j.team_color }} />{j.team_name}</td><td><JobBadge status={j.status} /></td>
                <td className="num">{j.checks_done}/{j.checks}</td></tr>))}</tbody>
          </table></div>
        )}
      </Card>

      <Card title={t('ho_list')} actions={d.rights.create && d.approval && <Button className="btn-sm" variant="secondary" icon="checklist" onClick={newHandover}>{t('ho_new')}</Button>}>
        {!d.handovers.length ? <Empty>—</Empty> : (
          <ul className="timeline">{d.handovers.map((h) => (
            <li key={h.id}><div className="spread"><Link href={`/handovers/${h.id}`}><bdi dir="ltr">{h.number}</bdi></Link>
              <Badge tone={h.status === 'signed' ? 'success' : 'gold'}>{h.status === 'signed' ? t('ho_signed') : t('ho_draft')}</Badge></div>
              <div className="small muted">{h.client_name ?? '—'} · {fmtDate(h.signed_at ?? h.created_at, locale)}</div></li>))}</ul>
        )}
      </Card>

      <Modal open={!!wo} title={t('wo_new')} onClose={() => setWo(null)}
        footer={<><Button variant="secondary" onClick={() => setWo(null)}>{t('cancel')}</Button><Button type="submit" form="wo-form" disabled={!wo?.openings.length}>{t('create')}</Button></>}>
        {wo && <form id="wo-form" onSubmit={createWo}>
          <Alert>{formErr}</Alert>
          <p className="small muted">{t('wo_new_hint')}</p>
          <fieldset className="check-list"><legend>{t('wo_openings')}</legend>
            {free.map((o) => <label key={o.id} className="row"><input type="checkbox" checked={wo.openings.includes(o.id)}
              onChange={(e) => setWo({ ...wo, openings: e.target.checked ? [...wo.openings, o.id] : wo.openings.filter((x) => x !== o.id) })} />
              {o.location} · {o.label}{o.quantity > 1 ? ` × ${o.quantity}` : ''} <span className="small muted">({t(`mp_${o.product}` as TKey)})</span></label>)}
          </fieldset>
          <div className="grid grid-2">
            <Field label={t('wo_team')}>{(id) => <Select id={id} value={wo.teamId} onChange={(e) => setWo({ ...wo, teamId: e.target.value })}>
              <option value="">—</option>{teams.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>}</Field>
            <Field label={t('wo_due')}>{(id) => <Input id={id} type="date" value={wo.dueDate} onChange={(e) => setWo({ ...wo, dueDate: e.target.value })} />}</Field>
          </div>
          <Field label={t('q_notes')}>{(id) => <Textarea id={id} rows={2} value={wo.notes} onChange={(e) => setWo({ ...wo, notes: e.target.value })} />}</Field>
        </form>}
      </Modal>

      <Modal open={!!job} title={t('ins_book')} onClose={() => setJob(null)}
        footer={<><Button variant="secondary" onClick={() => setJob(null)}>{t('cancel')}</Button><Button type="submit" form="job-form">{t('create')}</Button></>}>
        {job && <form id="job-form" onSubmit={book}>
          <Alert>{formErr}</Alert>
          <Field label={t('ins_team')}>{(id) => <Select id={id} value={job.teamId} onChange={(e) => setJob({ ...job, teamId: e.target.value })}>
            {teams.filter((x) => x.kind === 'installation').map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>}</Field>
          <div className="grid grid-3">
            <Field label={t('ins_date')}>{(id) => <Input id={id} type="date" required value={job.day} onChange={(e) => setJob({ ...job, day: e.target.value })} />}</Field>
            <Field label={t('ins_from')}>{(id) => <Input id={id} type="time" required value={job.from} onChange={(e) => setJob({ ...job, from: e.target.value })} />}</Field>
            <Field label={t('ins_to')}>{(id) => <Input id={id} type="time" required value={job.to} onChange={(e) => setJob({ ...job, to: e.target.value })} />}</Field>
          </div>
          <Field label={t('ins_address')}>{(id) => <Input id={id} value={job.address} onChange={(e) => setJob({ ...job, address: e.target.value })} />}</Field>
          <Field label={t('wo_title')}>{(id) => <Select id={id} value={job.workOrderId} onChange={(e) => setJob({ ...job, workOrderId: e.target.value })}>
            <option value="">—</option>{d.workOrders.filter((w) => w.status !== 'cancelled').map((w) => <option key={w.id} value={w.id}>{w.number}</option>)}</Select>}</Field>
        </form>}
      </Modal>
    </div>
  );
}
