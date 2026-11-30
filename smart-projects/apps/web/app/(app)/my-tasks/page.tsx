'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Card, Empty, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDay, TKey, todayIso, useI18n } from '@/lib/i18n';
import { Task, TASK_STATUSES, TaskStatus } from '@/lib/types';

type Group = 'group_overdue' | 'group_today' | 'group_upcoming' | 'group_no_date' | 'ts_done';

export default function MyTasksPage() {
  const { t, locale } = useI18n();
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => api<Task[]>(`/my-tasks?includeDone=${showDone}`).then(setTasks).catch((e) => setError(errorText(e, t))), [showDone, t]);
  useEffect(() => { void load(); }, [load]);

  const setStatus = async (task: Task, status: TaskStatus) => {
    setError('');
    try { await api(`/tasks/${task.id}`, { method: 'PATCH', body: { status } }); await load(); } catch (e) { setError(errorText(e, t)); }
  };

  const today = todayIso();
  const groupOf = (x: Task): Group => x.status === 'done' ? 'ts_done' : !x.due_date ? 'group_no_date'
    : x.due_date < today ? 'group_overdue' : x.due_date === today ? 'group_today' : 'group_upcoming';
  const order: Group[] = ['group_overdue', 'group_today', 'group_upcoming', 'group_no_date', 'ts_done'];

  return (
    <>
      <PageHeader title={t('my_tasks_title')} hint={t('my_tasks_hint')}
        actions={<label className="row small"><input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />{t('show_done')}</label>} />
      <Alert>{error}</Alert>
      {!tasks ? <Card><Empty>{t('loading')}</Empty></Card> : tasks.length === 0 ? <Card><Empty>{t('no_tasks')}</Empty></Card> : (
        <div className="stack">
          {order.map((g) => {
            const list = tasks.filter((x) => groupOf(x) === g);
            if (!list.length) return null;
            return (
              <Card key={g} title={`${t(g as TKey)} · ${list.length}`} className={g === 'group_overdue' ? 'card-danger' : ''}>
                <ul className="task-list">
                  {list.map((x) => (
                    <li key={x.id} data-task={x.id}>
                      <div style={{ minWidth: 0 }}>
                        <strong>{x.title}</strong>
                        <div className="small muted"><Link href={`/projects/${x.project_id}`}><span dir="ltr" className="num">{x.project_code}</span> · {x.project_name}</Link></div>
                      </div>
                      <div className="row">
                        {x.priority !== 'normal' && <Badge tone={x.priority === 'urgent' ? 'danger' : 'gold'}>{t(`pr_${x.priority}` as TKey)}</Badge>}
                        <span className={`small num ${x.overdue ? 'text-danger' : 'muted'}`}>{fmtDay(x.due_date, locale)}</span>
                        <Select aria-label={`${t('status')}: ${x.title}`} value={x.status} onChange={(e) => setStatus(x, e.target.value as TaskStatus)} className="select-sm">
                          {TASK_STATUSES.map((s) => <option key={s} value={s}>{t(`ts_${s}` as TKey)}</option>)}
                        </Select>
                      </div>
                    </li>
                  ))}
                </ul>
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}
