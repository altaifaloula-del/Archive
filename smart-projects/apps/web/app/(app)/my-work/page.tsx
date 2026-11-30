'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { fmtTime, fmtWeekday, JobBadge, WoBadge } from '@/components/exec/common';
import { Alert, Card, Empty, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDay, useI18n } from '@/lib/i18n';

interface MyWork {
  jobs: { id: string; number: string; status: string; starts_at: string; ends_at: string; team_name: string; team_color: string; project_name: string; site: string | null }[];
  workOrders: { id: string; number: string; status: string; due_date: string | null; project_name: string; lines: number; done: number }[];
}

export default function MyWorkPage() {
  const { t, locale } = useI18n();
  const [d, setD] = useState<MyWork | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api<MyWork>('/my-work').then(setD).catch((e) => setError(errorText(e, t))); }, [t]);
  return (
    <>
      <PageHeader title={t('my_work_title')} hint={t('my_work_hint')} />
      <Alert>{error}</Alert>
      {!d ? <Empty>{t('loading')}</Empty> : !d.jobs.length && !d.workOrders.length ? <Card><Empty>{t('my_no_work')}</Empty></Card> : (
        <div className="grid" style={{ gap: 16 }}>
          {d.jobs.length > 0 && <Card title={t('ins_jobs')}>
            <ul className="work-list">{d.jobs.map((j) => (
              <li key={j.id}><Link href={`/installation-jobs/${j.id}`} style={{ borderInlineStartColor: j.team_color }}>
                <div className="spread"><strong>{j.project_name}</strong><JobBadge status={j.status} /></div>
                <div className="small"><span className="num">{fmtWeekday(j.starts_at, locale)} · {fmtTime(j.starts_at, locale)}–{fmtTime(j.ends_at, locale)}</span></div>
                <div className="small muted">{j.team_name}{j.site ? ` · ${j.site}` : ''}</div></Link></li>))}</ul>
          </Card>}
          {d.workOrders.length > 0 && <Card title={t('wo_orders')}>
            <ul className="work-list">{d.workOrders.map((w) => (
              <li key={w.id}><Link href={`/work-orders/${w.id}`}>
                <div className="spread"><strong><bdi dir="ltr">{w.number}</bdi> · {w.project_name}</strong><WoBadge status={w.status} /></div>
                <div className="small muted">{t('wo_progress')}: {w.done}/{w.lines} · {t('wo_due')}: {fmtDay(w.due_date, locale)}</div></Link></li>))}</ul>
          </Card>}
        </div>
      )}
    </>
  );
}
