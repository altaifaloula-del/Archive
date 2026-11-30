'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Icon } from '@/components/icons';
import { Alert, Card, Empty, Kpi, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { actionLabels, errorText, fmtDate, fmtMoney, moduleLabels, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

interface Summary {
  organisation: { companies: number; branches: number; active_staff: number; project_types: number };
  projects?: { active: number; late: number; on_hold: number; closed_this_month: number };
  projectsByStage?: { type_key: string; stage_key: string; name_ar: string | null; name_en: string | null; n: number }[];
  myTasks: { open: number; overdue: number; due_today: number };
  followUps?: { overdue: number; next_24h: number };
  samples?: { out: number; overdue: number };
  purchasing?: { pending_approval: number; open: number; overdue: number };
  stock?: { low: number };
  finance?: { overdue_amount: string; overdue_invoices: number; receivable: string; supplier_invoices_to_approve: number };
  payments?: { pending: number };
  service?: { open: number; urgent: number; scheduled: number };
  messages?: { unread: number };
  execution?: { jobs_today: number; work_orders_open: number; work_orders_overdue: number };
  quotations?: { pending_approval: number; sent: number; expired: number; sent_value: string };
  recentActivity?: { id: number; occurred_at: string; action: string; entity: string; actor_name: string | null }[];
}

export default function Dashboard() {
  const { t, locale } = useI18n();
  const { me, can, canAny } = useSession();
  const [ai, setAi] = useState<{ critical: number; pendingApprovals: number } | null>(null);
  const [s, setS] = useState<Summary | null>(null);
  const [setup, setSetup] = useState<{ sector: boolean; vat: boolean; team: boolean } | null>(null);
  const [error, setError] = useState('');
  const L = (pair?: [string, string], fallback = '') => (pair ? pair[locale === 'ar' ? 0 : 1] : fallback);

  useEffect(() => {
    if (!can('dashboard.view')) return;
    api<Summary>('/dashboard/summary').then(setS).catch((e) => setError(errorText(e, t)));
    if (canAny('ai_council.view')) api<{ critical: number; pendingApprovals: number }>('/ai/overview').then(setAi).catch(() => undefined);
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
            {s.projects && <Link href="/projects" className="kpi-link"><Kpi icon="folder" label={t('kpi_active_projects')} value={s.projects.active} /></Link>}
            {s.projects && <Link href="/projects?late=true" className={`kpi-link ${s.projects.late ? 'kpi-alert' : ''}`}><Kpi icon="alert" label={t('kpi_late_projects')} value={s.projects.late} /></Link>}
            <Link href="/my-tasks" className="kpi-link"><Kpi icon="checklist" label={t('kpi_my_open_tasks')} value={s.myTasks.open} /></Link>
            <Link href="/my-tasks" className={`kpi-link ${s.myTasks.overdue ? 'kpi-alert' : ''}`}><Kpi icon="calendar" label={t('kpi_my_overdue')} value={s.myTasks.overdue} /></Link>
            {s.quotations && <Link href="/quotations?status=pending_approval" className={`kpi-link ${s.quotations.pending_approval ? 'kpi-alert' : ''}`}><Kpi icon="quote" label={t('kpi_quotes_pending')} value={s.quotations.pending_approval} /></Link>}
            {s.quotations && <Link href="/quotations?status=sent" className="kpi-link"><Kpi icon="coins" label={`${t('kpi_quotes_sent')} · ${fmtMoney(s.quotations.sent_value, locale)}`} value={s.quotations.sent} /></Link>}
            {s.quotations && s.quotations.expired > 0 && <Link href="/quotations?status=expired" className="kpi-link kpi-alert"><Kpi icon="alert" label={t('kpi_quotes_expired')} value={s.quotations.expired} /></Link>}
            {ai && ai.critical > 0 && <Link href="/ai" className="kpi-link kpi-alert"><Kpi icon="spark" label={t('kpi_ai_critical')} value={ai.critical} /></Link>}
            {ai && ai.pendingApprovals > 0 && <Link href="/approvals" className="kpi-link"><Kpi icon="approve" label={t('kpi_ai_approvals')} value={ai.pendingApprovals} /></Link>}
            {s.service && s.service.open > 0 && <Link href="/maintenance?status=open" className={`kpi-link ${s.service.urgent ? 'kpi-alert' : ''}`}><Kpi icon="shield" label={s.service.urgent ? t('kpi_mr_urgent') : t('kpi_mr_open')} value={s.service.urgent || s.service.open} /></Link>}
            {s.messages && s.messages.unread > 0 && <Link href="/messages" className="kpi-link kpi-alert"><Kpi icon="contact" label={t('kpi_unread')} value={s.messages.unread} /></Link>}
            {s.finance && Number(s.finance.overdue_amount) > 0 && <Link href="/receivables" className="kpi-link kpi-alert"><Kpi icon="coins" label={`${t('kpi_ar_overdue')} · ${s.finance.overdue_invoices}`} value={fmtMoney(s.finance.overdue_amount, locale)} compact /></Link>}
            {s.payments && s.payments.pending > 0 && <Link href="/supplier-invoices?status=approved" className="kpi-link kpi-alert"><Kpi icon="coins" label={t('kpi_sp_pending')} value={s.payments.pending} /></Link>}
            {s.finance && s.finance.supplier_invoices_to_approve > 0 && <Link href="/supplier-invoices?status=draft" className="kpi-link"><Kpi icon="quote" label={t('kpi_si_pending')} value={s.finance.supplier_invoices_to_approve} /></Link>}
            {s.execution && <Link href="/installations" className="kpi-link"><Kpi icon="calendar" label={t('kpi_jobs_today')} value={s.execution.jobs_today} /></Link>}
            {s.execution && s.execution.work_orders_overdue > 0 && <Link href="/my-work" className="kpi-link kpi-alert"><Kpi icon="alert" label={t('kpi_wo_overdue')} value={s.execution.work_orders_overdue} /></Link>}
            {s.purchasing && s.purchasing.pending_approval > 0 && <Link href="/purchase-orders?status=pending_approval" className="kpi-link kpi-alert"><Kpi icon="cart" label={t('kpi_po_pending')} value={s.purchasing.pending_approval} /></Link>}
            {s.purchasing && s.purchasing.overdue > 0 && <Link href="/purchase-orders?status=overdue" className="kpi-link kpi-alert"><Kpi icon="alert" label={t('kpi_po_overdue')} value={s.purchasing.overdue} /></Link>}
            {s.stock && s.stock.low > 0 && <Link href="/stock?low=true" className="kpi-link kpi-alert"><Kpi icon="box" label={t('kpi_stock_low')} value={s.stock.low} /></Link>}
            {s.samples && <Link href="/samples" className={`kpi-link ${s.samples.overdue ? 'kpi-alert' : ''}`}><Kpi icon="tag" label={s.samples.overdue ? t('kpi_samples_overdue') : t('kpi_samples_out')} value={s.samples.overdue || s.samples.out} /></Link>}
          </div>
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
            {s.projectsByStage && (
              <Card title={t('projects_by_stage')} actions={<Link className="small" href="/projects">{t('nav_projects')}</Link>}>
                {s.projectsByStage.length === 0 ? <Empty>{t('no_projects')}</Empty> : (
                  <ul className="stage-bars">{(() => {
                    const max = Math.max(...s.projectsByStage!.map((x) => x.n));
                    return s.projectsByStage!.map((x) => (
                      <li key={x.type_key + x.stage_key}>
                        <span>{(locale === 'ar' ? x.name_ar : x.name_en) ?? x.stage_key}</span>
                        <span className="bar"><span style={{ width: `${(x.n / max) * 100}%` }} /></span>
                        <strong className="num">{x.n}</strong>
                      </li>
                    ));
                  })()}</ul>
                )}
              </Card>
            )}
            {s.followUps && (
              <Card title={t('follow_ups_due')} actions={<Link className="small" href="/contacts">{t('nav_contacts')}</Link>}>
                {s.followUps.overdue + s.followUps.next_24h === 0 ? <Empty>{t('no_follow_ups')}</Empty> : (
                  <ul className="checklist">
                    <li className="spread"><span className="text-danger">{t('overdue')}</span><strong className="num">{s.followUps.overdue}</strong></li>
                    <li className="spread"><span>24h</span><strong className="num">{s.followUps.next_24h}</strong></li>
                  </ul>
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
