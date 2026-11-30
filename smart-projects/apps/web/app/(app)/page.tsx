'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Icon } from '@/components/icons';
import { Alert, Card, Empty, Kpi, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { actionLabels, errorText, fmtDate, moduleLabels, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

interface Summary {
  organisation: { companies: number; branches: number; active_staff: number; project_types: number };
  projectsByStatus?: { status: string; n: number }[];
  recentActivity?: { id: number; occurred_at: string; action: string; entity: string; actor_name: string | null }[];
}

export default function Dashboard() {
  const { t, locale } = useI18n();
  const { me, can } = useSession();
  const [s, setS] = useState<Summary | null>(null);
  const [setup, setSetup] = useState<{ sector: boolean; vat: boolean; team: boolean } | null>(null);
  const [error, setError] = useState('');
  const L = (pair?: [string, string], fallback = '') => (pair ? pair[locale === 'ar' ? 0 : 1] : fallback);

  useEffect(() => {
    if (!can('dashboard.view')) return;
    api<Summary>('/dashboard/summary').then(setS).catch((e) => setError(errorText(e, t)));
    if (can('settings.view') && can('users.view')) {
      Promise.all([api<any[]>('/project-types'), api<any[]>('/companies'), api<any[]>('/users')]).then(([types, cos, users]) => setSetup({
        sector: types.some((x) => x.key === 'curtains_furnishings'),
        vat: cos.length > 0 && cos.every((c) => c.vat_number),
        team: users.length > 1,
      })).catch(() => undefined);
    }
  }, [can, t]);

  const steps: { done: boolean; label: TKey; href: string }[] = setup ? [
    { done: setup.sector, label: 'setup_sector', href: '/settings/sectors' },
    { done: setup.vat, label: 'setup_company', href: '/settings/companies' },
    { done: setup.team, label: 'setup_users', href: '/settings/users' },
    { done: me.user.mfa_enabled, label: 'setup_mfa', href: '/account' },
  ] : [];

  return (
    <>
      <PageHeader title={`${t('welcome')} ${me.user.full_name}`} hint={me.tenant.name} />
      <Alert>{error}</Alert>
      {s && (
        <div className="stack">
          <div className="grid grid-kpi">
            <Kpi icon="building" label={t('kpi_companies')} value={s.organisation.companies} />
            <Kpi icon="branch" label={t('kpi_branches')} value={s.organisation.branches} />
            <Kpi icon="users" label={t('kpi_staff')} value={s.organisation.active_staff} />
            <Kpi icon="layers" label={t('kpi_project_types')} value={s.organisation.project_types} />
          </div>

          <div className="grid grid-2">
            {steps.length > 0 && steps.some((x) => !x.done) && (
              <Card title={t('setup_title')}>
                <ul className="checklist">
                  {steps.map((x) => (
                    <li key={x.label}>
                      <span className={`check ${x.done ? 'done' : ''}`}><Icon name="check" size={14} /></span>
                      {x.done ? <span className="done-text">{t(x.label)}</span> : <Link href={x.href}>{t(x.label)}</Link>}
                    </li>
                  ))}
                </ul>
              </Card>
            )}
            {s.projectsByStatus && (
              <Card title={t('projects_by_status')}>
                {s.projectsByStatus.length === 0 ? <Empty>{t('no_projects_yet')}</Empty> : (
                  <ul className="checklist">{s.projectsByStatus.map((p) => <li key={p.status} className="spread"><span>{p.status}</span><strong className="num">{p.n}</strong></li>)}</ul>
                )}
              </Card>
            )}
            {s.recentActivity && (
              <Card title={t('recent_activity')} actions={<Link className="small" href="/settings/audit">{t('nav_audit')}</Link>}>
                {s.recentActivity.length === 0 ? <Empty>{t('none')}</Empty> : (
                  <ul className="checklist">
                    {s.recentActivity.map((a) => (
                      <li key={a.id} className="spread small">
                        <span><strong>{a.actor_name ?? t('system')}</strong> · {L(actionLabels[a.action], a.action)} · {L(moduleLabels[a.entity], a.entity)}</span>
                        <span className="muted">{fmtDate(a.occurred_at, locale)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            )}
          </div>
        </div>
      )}
    </>
  );
}
