'use client';
import { DragEvent, useState } from 'react';
import { Icon } from '@/components/icons';
import { Badge } from '@/components/ui';
import { api } from '@/lib/api';
import { fmtDay, TKey, useI18n } from '@/lib/i18n';
import { Stage, Task, TASK_STATUSES, TaskStatus } from '@/lib/types';

/** Position between neighbours so only the moved card is written. */
export function sortOrderAt(column: Task[], index: number): number {
  const before = column[index - 1]?.sort_order, after = column[index]?.sort_order;
  if (before === undefined && after === undefined) return 0;
  if (before === undefined) return after! - 1;
  if (after === undefined) return before + 1;
  return (before + after) / 2;
}

export function Kanban({ tasks, stages, canMove, onOpen, onAdd, onChanged, canAdd }: {
  tasks: Task[]; stages: Stage[]; canMove: (t: Task) => boolean; onOpen: (t: Task) => void; onAdd: (s: TaskStatus) => void;
  onChanged: (tasks: Task[]) => void; canAdd: boolean;
}) {
  const { t, locale } = useI18n();
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<{ status: TaskStatus; index: number } | null>(null);
  const [error, setError] = useState('');
  const stageName = (k: string | null) => { const s = stages.find((x) => x.key === k); return s ? (locale === 'ar' ? s.name_ar : s.name_en) : null; };
  const columns = Object.fromEntries(TASK_STATUSES.map((s) => [s, tasks.filter((x) => x.status === s).sort((a, b) => a.sort_order - b.sort_order)])) as Record<TaskStatus, Task[]>;

  const indexAt = (e: DragEvent<HTMLElement>, status: TaskStatus) => {
    const cards = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-card]')].filter((c) => c.dataset.card !== dragId);
    const i = cards.findIndex((c) => { const r = c.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; });
    return { status, index: i === -1 ? cards.length : i };
  };
  const drop = async (status: TaskStatus, index: number) => {
    const task = tasks.find((x) => x.id === dragId);
    setDragId(null); setOver(null);
    if (!task) return;
    const column = columns[status].filter((x) => x.id !== task.id);
    const sortOrder = sortOrderAt(column, index);
    const optimistic = tasks.map((x) => (x.id === task.id ? { ...x, status, sort_order: sortOrder, progress: status === 'done' ? 100 : x.progress } : x));
    onChanged(optimistic);
    try {
      const saved = await api<Task>(`/tasks/${task.id}/move`, { method: 'POST', body: { status, sortOrder } });
      onChanged(optimistic.map((x) => (x.id === saved.id ? { ...x, ...saved } : x)));
      setError('');
    } catch { onChanged(tasks); setError(t('err_permission_denied')); }
  };

  return (
    <>
      <p className="muted small" style={{ marginTop: 0 }}>{t('drag_hint')}</p>
      {error && <div className="alert alert-danger" role="alert">{error}</div>}
      <div className="kanban">
        {TASK_STATUSES.map((status) => (
          <section key={status} className={`kcol kcol-${status} ${over?.status === status ? 'over' : ''}`} aria-label={t(`ts_${status}` as TKey)}
            data-status={status}
            onDragOver={(e) => { if (!dragId) return; e.preventDefault(); setOver(indexAt(e, status)); }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null); }}
            onDrop={(e) => { e.preventDefault(); const p = indexAt(e, status); void drop(p.status, p.index); }}>
            <header className="kcol-head"><span>{t(`ts_${status}` as TKey)}</span><span className="badge badge-neutral num">{columns[status].length}</span></header>
            <div className="kcards">
              {columns[status].map((task, i) => (
                <div key={task.id}>
                  {over?.status === status && over.index === i && dragId !== task.id && <div className="kdrop" />}
                  <article className={`kcard ${dragId === task.id ? 'dragging' : ''} pr-${task.priority}`} data-card={task.id}
                    draggable={canMove(task)} onDragStart={(e) => { setDragId(task.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', task.id); }}
                    onDragEnd={() => { setDragId(null); setOver(null); }}>
                    <button type="button" className="kcard-open" onClick={() => onOpen(task)}>{task.title}</button>
                    {stageName(task.stage_key) && <div className="small muted">{stageName(task.stage_key)}</div>}
                    <div className="kcard-meta">
                      <span className="row small"><Icon name="user" size={14} />{task.assignee_name ?? t('unassigned')}</span>
                      {task.due_date && <span className={`row small num ${task.overdue ? 'text-danger' : ''}`}><Icon name="calendar" size={14} />{fmtDay(task.due_date, locale)}</span>}
                    </div>
                    <div className="kcard-meta">
                      {task.priority !== 'normal' && <Badge tone={task.priority === 'urgent' ? 'danger' : task.priority === 'high' ? 'gold' : 'neutral'}>{t(`pr_${task.priority}` as TKey)}</Badge>}
                      {task.depends_on.length > 0 && <span className="row small muted"><Icon name="link" size={14} />{task.depends_on.length}</span>}
                      {task.status !== 'done' && task.progress > 0 && <span className="small num muted">{task.progress}%</span>}
                    </div>
                  </article>
                </div>
              ))}
              {over?.status === status && over.index >= columns[status].filter((x) => x.id !== dragId).length && <div className="kdrop" />}
              {canAdd && <button type="button" className="kadd" onClick={() => onAdd(status)}><Icon name="plus" size={16} />{t('add_task')}</button>}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}
