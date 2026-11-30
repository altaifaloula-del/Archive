'use client';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { fmtTime, JobBadge, Team } from '@/components/exec/common';
import { Alert, Button, Card, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, todayIso, useI18n } from '@/lib/i18n';

interface Ev { id: string; number: string; status: string; starts_at: string; ends_at: string; team_id: string; team_name: string; team_color: string;
  project_id: string; project_code: string; project_name: string; site: string | null }
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
/** Saudi working week starts on Sunday. */
const weekStart = (iso: string) => addDays(iso, -new Date(`${iso}T00:00:00Z`).getUTCDay());
const riyadhDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date(iso));

export default function InstallationsPage() {
  const { t, locale } = useI18n();
  const [start, setStart] = useState(() => weekStart(todayIso()));
  const [team, setTeam] = useState('');
  const [teams, setTeams] = useState<Team[]>([]);
  const [events, setEvents] = useState<Ev[] | null>(null);
  const [error, setError] = useState('');
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(start, i)), [start]);
  useEffect(() => { api<Team[]>('/teams').then((x) => setTeams(x.filter((y) => y.kind === 'installation'))).catch(() => undefined); }, []);
  useEffect(() => {
    setEvents(null);
    api<Ev[]>(`/installation-jobs?from=${days[0]}&to=${days[6]}${team ? `&teamId=${team}` : ''}`).then(setEvents).catch((e) => setError(errorText(e, t)));
  }, [days, team, t]);
  const dayLabel = (d: string) => new Intl.DateTimeFormat(locale === 'ar' ? 'ar-SA-u-nu-latn-ca-gregory' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));
  const today = todayIso();

  return (
    <>
      <PageHeader title={t('ins_calendar')} hint={t('ins_calendar_hint')} />
      <Alert>{error}</Alert>
      <Card>
        <div className="toolbar">
          <Button variant="secondary" className="btn-sm" onClick={() => setStart(addDays(start, -7))}>{t('ins_prev')}</Button>
          <Button variant="secondary" className="btn-sm" onClick={() => setStart(weekStart(today))}>{t('ins_this_week')}</Button>
          <Button variant="secondary" className="btn-sm" onClick={() => setStart(addDays(start, 7))}>{t('ins_next')}</Button>
          <Select aria-label={t('ins_team')} value={team} onChange={(e) => setTeam(e.target.value)}>
            <option value="">{t('ins_all_teams')}</option>{teams.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </Select>
          <span className="small muted num" style={{ marginInlineStart: 'auto' }}>{dayLabel(days[0])} – {dayLabel(days[6])}</span>
        </div>
        <div className="week">
          {days.map((d) => {
            const list = (events ?? []).filter((e) => riyadhDay(e.starts_at) === d);
            return (
              <section key={d} className={`week-day ${d === today ? 'today' : ''}`} data-day={d}>
                <h3>{dayLabel(d)}</h3>
                {list.map((e) => (
                  <Link key={e.id} href={`/installation-jobs/${e.id}`} className="week-ev" style={{ borderInlineStartColor: e.team_color }}>
                    <span className="num small">{fmtTime(e.starts_at, locale)}–{fmtTime(e.ends_at, locale)}</span>
                    <strong>{e.project_name}</strong>
                    <span className="small muted">{e.team_name}{e.site ? ` · ${e.site}` : ''}</span>
                    <JobBadge status={e.status} />
                  </Link>
                ))}
              </section>
            );
          })}
        </div>
      </Card>
    </>
  );
}
