'use client';
import { fmtDay, TKey, todayIso, useI18n } from '@/lib/i18n';
import { Task } from '@/lib/types';

const DAY = 34, ROW = 40, HEAD = 52, LABEL = 220;
const toDay = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400_000;
const fromDay = (d: number) => new Date(d * 86400_000);

/**
 * Timeline of scheduled tasks. Positions use inline-start, so in Arabic time runs right-to-left;
 * dependency arrows are drawn in logical coordinates and mirrored for RTL.
 */
export function Gantt({ tasks, onOpen }: { tasks: Task[]; onOpen: (t: Task) => void }) {
  const { t, locale } = useI18n();
  const rtl = locale === 'ar';
  const scheduled = tasks.filter((x) => x.start_date || x.due_date).map((x) => {
    const s = toDay((x.start_date ?? x.due_date)!), e = toDay((x.due_date ?? x.start_date)!);
    return { task: x, start: s, end: Math.max(s, e) };
  }).sort((a, b) => a.start - b.start || a.end - b.end);
  const unscheduled = tasks.filter((x) => !x.start_date && !x.due_date);
  const today = toDay(todayIso());

  if (!scheduled.length) {
    return <p className="empty">{t('no_tasks')}</p>;
  }
  let from = Math.min(today, ...scheduled.map((x) => x.start)) - 2;
  let to = Math.max(today, ...scheduled.map((x) => x.end)) + 3;
  if (to - from < 21) to = from + 21;
  const days = to - from + 1, width = days * DAY;
  const row = new Map(scheduled.map((x, i) => [x.task.id, i]));
  const X = (logical: number) => (rtl ? width - logical : logical);

  const links = scheduled.flatMap(({ task, start }) => task.depends_on.map((dep) => {
    const p = scheduled[row.get(dep) ?? -1];
    if (!p) return null;
    const x1 = (p.end - from + 1) * DAY, y1 = row.get(dep)! * ROW + ROW / 2;
    const x2 = (start - from) * DAY, y2 = row.get(task.id)! * ROW + ROW / 2;
    const mid = Math.max(x1 + 8, Math.min(x2 - 8, x1 + 12));
    const pts: [number, number][] = [[x1, y1], [mid, y1], [mid, y2], [x2, y2]];
    return { id: `${dep}-${task.id}`, d: 'M' + pts.map(([x, y]) => `${X(x)} ${y}`).join(' L '), late: p.end >= start };
  }).filter(Boolean)) as { id: string; d: string; late: boolean }[];

  const fmtMonth = new Intl.DateTimeFormat(rtl ? 'ar-SA-u-nu-latn-ca-gregory' : 'en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const months: { start: number; label: string }[] = [];
  for (let d = from; d <= to; d++) {
    const dt = fromDay(d);
    if (d === from || dt.getUTCDate() === 1) months.push({ start: d - from, label: fmtMonth.format(dt) });
  }

  return (
    <>
      <div className="gantt" role="region" aria-label={t('tab_gantt')} tabIndex={0}>
        <div className="gantt-inner" style={{ width: LABEL + width, ['--day' as string]: `${DAY}px`, ['--row' as string]: `${ROW}px` }}>
          <div className="g-row g-header" style={{ height: HEAD }}>
            <div className="g-label" />
            <div className="g-track" style={{ width }}>
              {months.map((m) => <span key={m.start} className="g-month" style={{ insetInlineStart: m.start * DAY }}>{m.label}</span>)}
              {Array.from({ length: days }, (_, i) => {
                const dt = fromDay(from + i), wd = dt.getUTCDay();
                return <span key={i} className={`g-day ${wd === 5 || wd === 6 ? 'weekend' : ''} ${from + i === today ? 'is-today' : ''}`}
                  style={{ insetInlineStart: i * DAY }}>{dt.getUTCDate()}</span>;
              })}
            </div>
          </div>
          <div className="g-body">
            {scheduled.map(({ task, start, end }) => (
              <div key={task.id} className="g-row" style={{ height: ROW }}>
                <div className="g-label" title={task.title}><span>{task.title}</span><small className="muted">{task.assignee_name ?? ''}</small></div>
                <div className="g-track" style={{ width }}>
                  <button type="button" className={`g-bar s-${task.status} ${task.overdue ? 'overdue' : ''} ${task.status !== 'done' && task.progress < 50 ? 'low' : ''}`} data-task={task.id}
                    style={{ insetInlineStart: (start - from) * DAY + 2, width: (end - start + 1) * DAY - 4 }}
                    onClick={() => onOpen(task)}
                    aria-label={`${task.title}: ${fmtDay(task.start_date ?? task.due_date, locale)} – ${fmtDay(task.due_date ?? task.start_date, locale)}, ${t(`ts_${task.status}` as TKey)}, ${task.progress}%`}>
                    <span className="g-fill" style={{ width: `${task.status === 'done' ? 100 : task.progress}%` }} />
                    <span className="g-text">{task.progress}%</span>
                  </button>
                </div>
              </div>
            ))}
            <div className="g-today" style={{ insetInlineStart: LABEL + (today - from) * DAY + DAY / 2 }} aria-hidden="true"><span>{t('today')}</span></div>
            <svg className="g-links" width={width} height={scheduled.length * ROW} style={{ insetInlineStart: LABEL }} aria-hidden="true">
              <defs>
                <marker id="g-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" fill="currentColor" />
                </marker>
              </defs>
              {links.map((l) => <path key={l.id} d={l.d} className={l.late ? 'late' : ''} markerEnd="url(#g-arrow)" />)}
            </svg>
          </div>
        </div>
      </div>
      {unscheduled.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <h3 className="small muted" style={{ margin: '0 0 8px' }}>{t('unscheduled')}</h3>
          <div className="chips">{unscheduled.map((x) => (
            <button key={x.id} type="button" className="chip" style={{ paddingInline: 10, border: 0, cursor: 'pointer' }} onClick={() => onOpen(x)}>
              {x.title} <span className="muted">· {t(`ts_${x.status}` as TKey)}</span></button>
          ))}</div>
        </div>
      )}
    </>
  );
}
