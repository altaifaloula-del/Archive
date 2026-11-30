'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { MeasurementsTab } from '@/components/measure/MeasurementsTab';
import { QuotationsTab } from '@/components/quote/QuotationsTab';
import { ProcurementTab } from '@/components/stock/ProcurementTab';
import { ExecutionTab } from '@/components/exec/ExecutionTab';
import { FinanceTab } from '@/components/fin/FinanceTab';
import { DocumentsTab } from '@/components/service/DocumentsTab';
import { AdvisorTab } from '@/components/ai/AdvisorTab';
import { ServiceTab } from '@/components/service/ServiceTab';
import { Gantt } from '@/components/project/Gantt';
import { Kanban } from '@/components/project/Kanban';
import { SectorFields } from '@/components/project/SectorFields';
import { StageStepper } from '@/components/project/StageStepper';
import { TaskModal } from '@/components/project/TaskModal';
import { Alert, Badge, Button, Card, Empty, Field, Kpi, Modal, PageHeader, ProgressBar, Tabs, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fill, fmtDate, fmtDay, fmtMoney, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { Member, ProjectDetail, ProjectStatus, statusTone, Task, TaskStatus } from '@/lib/types';

type Tab = 'overview' | 'kanban' | 'gantt' | 'measurements' | 'quotations' | 'procurement' | 'execution' | 'finance' | 'service' | 'documents' | 'advisor' | 'history';

export default function ProjectPage() {
  const { id } = useParams<{ id: string }>();
  const { t, locale } = useI18n();
  const { me, canAny } = useSession();
  const [p, setP] = useState<ProjectDetail | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('kanban');
  const [taskModal, setTaskModal] = useState<{ task: Task | null; status?: TaskStatus; nonce: number } | null>(null);
  const [statusTarget, setStatusTarget] = useState<ProjectStatus | null>(null);
  const [statusNote, setStatusNote] = useState('');
  const [statusErr, setStatusErr] = useState('');

  const load = useCallback(async () => {
    try {
      const [pd, ts] = await Promise.all([api<ProjectDetail>(`/projects/${id}`), api<Task[]>(`/projects/${id}/tasks`)]);
      setP(pd); setTasks(ts);
    } catch (e) { setError(errorText(e, t)); }
  }, [id, t]);
  useEffect(() => { void load(); api<Member[]>('/lookup/members').then(setMembers).catch(() => undefined); }, [load]);

  const changeStatus = async () => {
    setStatusErr('');
    try { await api(`/projects/${id}/status`, { method: 'POST', body: { status: statusTarget, note: statusNote || undefined } }); setStatusTarget(null); setStatusNote(''); await load(); }
    catch (e) { setStatusErr(errorText(e, t)); }
  };

  if (!p) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const L = (ar: string | null | undefined, en: string | null | undefined) => (locale === 'ar' ? ar : en ?? ar) ?? '';
  const stageName = (k: string | null) => { const s = p.type.stages.find((x) => x.key === k); return s ? L(s.name_ar, s.name_en) : k ?? '—'; };
  const active = p.status === 'active';
  const final = p.status === 'closed' || p.status === 'cancelled';
  // Assignee rights: the API decides; the UI mirrors it for the user's own tasks.
  const canMove = (task: Task) => p.rights.editTask || task.assignee_membership_id === me.membershipId;

  const statusActions: { to: ProjectStatus; label: TKey; approve: boolean }[] = final
    ? [{ to: 'active', label: 'reopen', approve: true }]
    : [
      p.status === 'on_hold' ? { to: 'active', label: 'resume', approve: false } : { to: 'on_hold', label: 'put_on_hold', approve: false },
      { to: 'closed', label: 'close_project', approve: true }, { to: 'cancelled', label: 'cancel_project', approve: true },
    ];

  return (
    <>
      <PageHeader title={p.name}
        hint={`${p.code} · ${L(p.type.name_ar, p.type.name_en)} · ${L(p.branch.name_ar, p.branch.name_en)}`}
        actions={<>
          <Badge tone={statusTone(p.status)}>{t(`st_${p.status}` as TKey)}</Badge>
          {p.late && <Badge tone="danger">{t('late')}</Badge>}
          {statusActions.filter((a) => (a.approve ? p.rights.approve : p.rights.editProject)).map((a) => (
            <Button key={a.label} variant={a.to === 'cancelled' ? 'danger' : 'secondary'} className="btn-sm" onClick={() => { setStatusErr(''); setStatusTarget(a.to); }}>
              {t(a.label)}</Button>
          ))}
        </>} />
      <Alert>{error}</Alert>

      <Card className="stage-card">
        <StageStepper projectId={p.id} stages={p.type.stages} current={p.stage_key} editable={p.rights.editProject && active} onMoved={load} />
      </Card>

      <div className="grid grid-kpi" style={{ margin: '16px 0' }}>
        <div className="kpi"><div style={{ flex: 1 }}><div className="kpi-label">{t('progress')}</div><ProgressBar value={p.progress} label={t('progress')} /></div></div>
        <Kpi icon="checklist" label={`${t('task_stats')} · ${t('tasks_done')}`} value={`${p.taskStats.done}/${p.taskStats.total}`} />
        <Kpi icon="alert" label={t('tasks_overdue')} value={p.taskStats.overdue} />
        <Kpi icon="calendar" label={t('due_date')} value={fmtDay(p.due_date, locale)} compact />
      </div>

      <Tabs<Tab> value={tab} onChange={setTab} tabs={[
        { key: 'kanban', label: t('tab_kanban') }, { key: 'gantt', label: t('tab_gantt') },
        ...(p.rights.viewMeasurements ? [{ key: 'measurements' as Tab, label: t('tab_measurements') }] : []),
        ...(p.rights.viewQuotations ? [{ key: 'quotations' as Tab, label: t('tab_quotations') }] : []),
        ...(p.rights.viewProcurement ? [{ key: 'procurement' as Tab, label: t('tab_procurement') }] : []),
        ...(p.rights.viewExecution ? [{ key: 'execution' as Tab, label: t('tab_execution') }] : []),
        ...(p.rights.viewFinance ? [{ key: 'finance' as Tab, label: t('tab_finance') }] : []),
        ...(p.rights.viewService ? [{ key: 'service' as Tab, label: t('tab_service') }] : []),
        ...(p.rights.viewDocuments ? [{ key: 'documents' as Tab, label: t('tab_documents') }] : []),
        ...(canAny('ai_council.view') ? [{ key: 'advisor' as Tab, label: t('tab_advisor') }] : []),
        { key: 'overview', label: t('tab_overview') }, { key: 'history', label: t('tab_history') },
      ]} />

      {tab === 'measurements' && <MeasurementsTab projectId={p.id} />}
      {tab === 'quotations' && <QuotationsTab projectId={p.id} />}
      {tab === 'finance' && <FinanceTab projectId={p.id} />}
      {tab === 'service' && <ServiceTab projectId={p.id} />}
      {tab === 'documents' && <DocumentsTab projectId={p.id} />}
      {tab === 'advisor' && <AdvisorTab projectId={p.id} />}
      {tab === 'execution' && <ExecutionTab projectId={p.id} siteAddress={p.site_address} />}
      {tab === 'procurement' && <ProcurementTab projectId={p.id} viewCosts={p.rights.viewCosts} />}

      {tab === 'kanban' && (
        <Card>
          <Kanban tasks={tasks} stages={p.type.stages} canMove={canMove} canAdd={p.rights.createTask && !final}
            onOpen={(task) => setTaskModal({ task, nonce: Date.now() })} onAdd={(status) => setTaskModal({ task: null, status, nonce: Date.now() })}
            onChanged={(next) => { setTasks(next); void api<ProjectDetail>(`/projects/${id}`).then(setP); }} />
        </Card>
      )}

      {tab === 'gantt' && (
        <Card actions={p.rights.createTask && !final && <Button className="btn-sm" icon="plus" onClick={() => setTaskModal({ task: null, nonce: Date.now() })}>{t('add_task')}</Button>}
          title={t('tab_gantt')}>
          <Gantt tasks={tasks} onOpen={(task) => setTaskModal({ task, nonce: Date.now() })} />
        </Card>
      )}

      {tab === 'overview' && (
        <div className="grid grid-2" style={{ alignItems: 'start' }}>
          <Card title={t('details_section')}>
            <dl className="facts">
              <dt>{t('client')}</dt><dd>{p.client ? <Link href={`/contacts/${p.client.id}`}>{p.client.name}</Link> : '—'}
                {p.client?.phone && <div className="small muted" dir="ltr">{p.client.phone}</div>}</dd>
              <dt>{t('manager')}</dt><dd>{p.manager?.full_name ?? '—'}</dd>
              <dt>{t('start_date')}</dt><dd className="num">{fmtDay(p.start_date, locale)}</dd>
              <dt>{t('due_date')}</dt><dd className="num">{fmtDay(p.due_date, locale)}</dd>
              <dt>{t('budget')}</dt><dd className="num">{fmtMoney(p.budget, locale)}</dd>
              <dt>{t('site_city')}</dt><dd>{p.site_city ?? '—'}</dd>
              <dt>{t('site_address')}</dt><dd>{p.site_address ?? '—'}</dd>
            </dl>
            {p.description && <p style={{ whiteSpace: 'pre-wrap', marginBottom: 0 }}>{p.description}</p>}
          </Card>
          <Card title={t('sector_fields')}>
            <SectorFields key={JSON.stringify(p.custom_fields)} projectId={p.id} schema={p.type.schema} values={p.custom_fields}
              editable={p.rights.editProject && !final} onSaved={load} />
          </Card>
        </div>
      )}

      {tab === 'history' && (
        <Card title={t('tab_history')}>
          <ol className="timeline">
            {p.history.map((h) => (
              <li key={h.id}>
                <div className="spread">
                  <strong>{h.from_stage === null && h.from_status === null ? t('history_created')
                    : h.from_status !== h.to_status
                      ? fill(t('history_status'), { from: t(`st_${h.from_status}` as TKey), to: t(`st_${h.to_status}` as TKey) })
                      : fill(t('history_stage'), { from: stageName(h.from_stage), to: stageName(h.to_stage) })}</strong>
                  <span className="muted small">{fmtDate(h.changed_at, locale)} · {h.changed_by_name ?? t('system')}</span>
                </div>
                {h.note && <p style={{ margin: '4px 0 0' }}>{h.note}</p>}
              </li>
            ))}
          </ol>
        </Card>
      )}

      {taskModal && <TaskModal key={taskModal.nonce} open projectId={p.id} task={taskModal?.task ?? null} initialStatus={taskModal?.status}
        stages={p.type.stages} members={members} tasks={tasks} rights={p.rights} myMembershipId={me.membershipId}
        onClose={() => setTaskModal(null)} onSaved={load} />}

      <Modal open={!!statusTarget} title={statusTarget ? `${t('change_status')}: ${t(`st_${statusTarget}` as TKey)}` : ''} onClose={() => setStatusTarget(null)}
        footer={<><Button variant="secondary" onClick={() => setStatusTarget(null)}>{t('cancel')}</Button>
          <Button variant={statusTarget === 'cancelled' ? 'danger' : 'primary'} onClick={changeStatus}>{t('confirm')}</Button></>}>
        <div className="form">
          <Alert>{statusErr}</Alert>
          <Field label={t('stage_note')}>{(fid) => <Textarea id={fid} value={statusNote} onChange={(e) => setStatusNote(e.target.value)} />}</Field>
        </div>
      </Modal>
    </>
  );
}
