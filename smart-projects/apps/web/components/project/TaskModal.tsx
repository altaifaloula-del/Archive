'use client';
import { FormEvent, useState } from 'react';
import { Icon } from '@/components/icons';
import { Alert, Button, Field, Input, Modal, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, TKey, useI18n } from '@/lib/i18n';
import { Member, ProjectDetail, Stage, Task, TASK_STATUSES, TaskStatus } from '@/lib/types';

const empty = { title: '', description: '', status: 'todo' as TaskStatus, priority: 'normal', stageKey: '', assigneeMembershipId: '',
  startDate: '', dueDate: '', estimatedHours: '', progress: '0' };

export function TaskModal({ open, projectId, task, initialStatus, stages, members, tasks, rights, myMembershipId, onClose, onSaved }: {
  open: boolean; projectId: string; task: Task | null; initialStatus?: TaskStatus; stages: Stage[]; members: Member[]; tasks: Task[];
  rights: ProjectDetail['rights']; myMembershipId: string; onClose: () => void; onSaved: () => void;
}) {
  const { t, locale } = useI18n();
  // Mounted fresh for every opening (keyed by the caller), so the form never starts from a previous task's values.
  const [f, setF] = useState(() => task ? {
    title: task.title, description: task.description ?? '', status: task.status, priority: task.priority, stageKey: task.stage_key ?? '',
    assigneeMembershipId: task.assignee_membership_id ?? '', startDate: task.start_date ?? '', dueDate: task.due_date ?? '',
    estimatedHours: task.estimated_hours ?? '', progress: String(task.progress),
  } : { ...empty, status: initialStatus ?? 'todo' });
  const [err, setErr] = useState('');
  const [dep, setDep] = useState('');
  const full = task ? rights.editTask : rights.createTask;
  const assigneeOnly = !!task && !rights.editTask && task.assignee_membership_id === myMembershipId;


  const set = (k: keyof typeof empty) => (e: { target: { value: string } }) => { const v = e.target.value; setF((prev) => ({ ...prev, [k]: v })); };
  const save = async (e: FormEvent) => {
    e.preventDefault(); setErr('');
    const body = assigneeOnly ? { status: f.status, progress: Number(f.progress) } : {
      title: f.title, description: f.description || null, status: f.status, priority: f.priority, stageKey: f.stageKey || null,
      assigneeMembershipId: f.assigneeMembershipId || null, startDate: f.startDate || null, dueDate: f.dueDate || null,
      estimatedHours: f.estimatedHours === '' ? null : Number(f.estimatedHours), progress: Number(f.progress),
    };
    try {
      if (task) await api(`/tasks/${task.id}`, { method: 'PATCH', body });
      else await api(`/projects/${projectId}/tasks`, { method: 'POST', body });
      onSaved(); onClose();
    } catch (e2) { setErr(errorText(e2, t)); }
  };
  const remove = async () => {
    if (!task || !confirm(t('confirm_delete'))) return;
    try { await api(`/tasks/${task.id}`, { method: 'DELETE' }); onSaved(); onClose(); } catch (e) { setErr(errorText(e, t)); }
  };
  const addDep = async () => {
    try { await api(`/tasks/${task!.id}/dependencies`, { method: 'POST', body: { dependsOnId: dep } }); setDep(''); onSaved(); }
    catch (e: any) { setErr(e?.body?.message && /cycle/.test(e.body.message) ? `${t('err_constraint_violation')} (cycle)` : errorText(e, t)); }
  };
  const removeDep = async (id: string) => {
    try { await api(`/tasks/${task!.id}/dependencies/${id}`, { method: 'DELETE' }); onSaved(); } catch (e) { setErr(errorText(e, t)); }
  };

  const ro = !full; // read-only for everything except status/progress in assignee mode
  const current = task ? tasks.find((x) => x.id === task.id) ?? task : null;
  const byId = new Map(tasks.map((x) => [x.id, x]));

  return (
    <Modal open={open} title={task ? t('task') : t('add_task')} onClose={onClose}>
      <form className="form" onSubmit={save}>
        <Alert>{err}</Alert>
        {assigneeOnly && <Alert tone="info">{t('assignee_only_hint')}</Alert>}
        <Field label={t('title')}>{(id) => <Input id={id} required disabled={ro} value={f.title} onChange={set('title')} />}</Field>
        <div className="form form-2">
          <Field label={t('status')}>{(id) => (
            <Select id={id} disabled={ro && !assigneeOnly} value={f.status} onChange={set('status')}>
              {TASK_STATUSES.map((s) => <option key={s} value={s}>{t(`ts_${s}` as TKey)}</option>)}
            </Select>
          )}</Field>
          <Field label={`${t('progress')} %`}>{(id) => (
            <Input id={id} type="number" min={0} max={100} step={5} dir="ltr" disabled={(ro && !assigneeOnly) || f.status === 'done'}
              value={f.status === 'done' ? '100' : f.progress} onChange={set('progress')} />
          )}</Field>
          <Field label={t('assignee')}>{(id) => (
            <Select id={id} disabled={ro} value={f.assigneeMembershipId} onChange={set('assigneeMembershipId')}>
              <option value="">{t('unassigned')}</option>{members.map((m) => <option key={m.membership_id} value={m.membership_id}>{m.full_name}</option>)}
            </Select>
          )}</Field>
          <Field label={t('stage')}>{(id) => (
            <Select id={id} disabled={ro} value={f.stageKey} onChange={set('stageKey')}>
              <option value="">—</option>{stages.map((s) => <option key={s.key} value={s.key}>{locale === 'ar' ? s.name_ar : s.name_en}</option>)}
            </Select>
          )}</Field>
          <Field label={t('start_date')}>{(id) => <Input id={id} type="date" disabled={ro} value={f.startDate} onChange={set('startDate')} />}</Field>
          <Field label={t('due_date')}>{(id) => <Input id={id} type="date" disabled={ro} min={f.startDate || undefined} value={f.dueDate} onChange={set('dueDate')} />}</Field>
          <Field label={t('priority')}>{(id) => (
            <Select id={id} disabled={ro} value={f.priority} onChange={set('priority')}>
              {['low', 'normal', 'high', 'urgent'].map((p) => <option key={p} value={p}>{t(`pr_${p}` as TKey)}</option>)}
            </Select>
          )}</Field>
          <Field label={t('estimated_hours')}>{(id) => <Input id={id} type="number" min={0} step={0.5} dir="ltr" disabled={ro} value={f.estimatedHours} onChange={set('estimatedHours')} />}</Field>
        </div>
        <Field label={t('description')}>{(id) => <Textarea id={id} disabled={ro} value={f.description} onChange={set('description')} />}</Field>

        {current && (
          <fieldset className="field">
            <legend>{t('depends_on')}</legend>
            {current.depends_on.length === 0 ? <span className="muted small">{t('no_dependencies')}</span> : (
              <div className="chips">{current.depends_on.map((d) => (
                <span key={d} className="chip"><Icon name="link" size={12} />{byId.get(d)?.title ?? d}
                  {rights.editTask && <button type="button" aria-label={t('delete')} onClick={() => removeDep(d)}><Icon name="x" size={12} /></button>}</span>
              ))}</div>
            )}
            {rights.editTask && (
              <div className="row" style={{ marginTop: 8 }}>
                <Select aria-label={t('add_dependency')} value={dep} onChange={(e) => setDep(e.target.value)} style={{ flex: 1 }}>
                  <option value="">{t('add_dependency')}…</option>
                  {tasks.filter((x) => x.id !== current.id && !current.depends_on.includes(x.id)).map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
                </Select>
                <Button variant="secondary" className="btn-sm" disabled={!dep} onClick={addDep}>{t('create')}</Button>
              </div>
            )}
          </fieldset>
        )}

        <div className="spread">
          <div>{task && rights.deleteTask && <Button variant="danger" onClick={remove}>{t('delete')}</Button>}</div>
          <div className="row">
            <Button variant="secondary" onClick={onClose}>{t('cancel')}</Button>
            {(full || assigneeOnly) && <Button type="submit">{t('save')}</Button>}
          </div>
        </div>
      </form>
    </Modal>
  );
}
