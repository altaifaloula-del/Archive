'use client';
import { useEffect, useState } from 'react';
import { Alert, Badge, Card, Empty, PageHeader, ProgressBar } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fill, fmtDay, TKey, useI18n } from '@/lib/i18n';

interface Plan { key: string; name_ar: string; name_en: string; max_users: number | null; max_projects: number | null; max_storage_mb: number | null; features: string[]; monthly_sar: string | null }
interface Usage { plan: string; status: string; trial_ends_on: string | null; users: number; max_users: number | null; projects: number; max_projects: number | null;
  storage_mb: string; max_storage_mb: number | null; features: string[] }
const FEATURES = ['portals', 'ai_council', 'reports_export', 'integrations'];

export default function SubscriptionPage() {
  const { t, locale } = useI18n();
  const [d, setD] = useState<{ usage: Usage; plans: Plan[] } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api<{ usage: Usage; plans: Plan[] }>('/subscription').then(setD).catch((e) => setError(errorText(e, t))); }, [t]);
  if (!d) return <><PageHeader title={t('sb_title')} /><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const u = d.usage, cur = d.plans.find((p) => p.key === u.plan)!;
  const L = (p: Plan) => (locale === 'ar' ? p.name_ar : p.name_en);
  const meter = (label: TKey, n: number, max: number | null) => (
    <div style={{ marginBottom: 12 }}><div className="spread small"><span>{t(label)}</span><span><bdi dir="ltr">{n.toLocaleString('en-US')} / {max == null ? t('sb_unlimited') : max.toLocaleString('en-US')}</bdi></span></div>
      {max != null && <ProgressBar label={t(label)} value={Math.min(100, Math.round((n / max) * 100))} />}</div>);
  return (
    <>
      <PageHeader title={t('sb_title')} hint={t('sb_hint')} />
      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <Card title={`${t('sb_plan')}: ${L(cur)}`} actions={<Badge tone={u.status === 'active' ? 'success' : 'danger'}>{t(`ts_${u.status}` as TKey)}</Badge>}>
          {u.trial_ends_on && <Alert tone="info">{fill(t('sb_trial_until'), { date: fmtDay(u.trial_ends_on, locale) })}</Alert>}
          {meter('sb_users', u.users, u.max_users)}
          {meter('sb_projects', u.projects, u.max_projects)}
          {meter('sb_storage', Math.round(Number(u.storage_mb) * 10) / 10, u.max_storage_mb)}
          <div className="small"><strong>{t('sb_features')}:</strong> {FEATURES.map((f) => <Badge key={f} tone={u.features.includes(f) ? 'success' : 'neutral'}>{u.features.includes(f) ? '✓' : '✗'} {t(`ft_${f}` as TKey)}</Badge>)}</div>
        </Card>
        <Card title={t('sb_plans')}>
          <div className="table-wrap" tabIndex={0}><table className="table">
            <thead><tr><th /><th className="num">{t('sb_users')}</th><th className="num">{t('sb_projects')}</th><th className="num">{t('sb_storage')}</th><th className="num">{t('sb_monthly')}</th></tr></thead>
            <tbody>{d.plans.map((p) => <tr key={p.key} style={p.key === u.plan ? { background: 'var(--gold-100)' } : undefined}><td><strong>{L(p)}</strong>
              <div className="small muted">{p.features.map((f) => t(`ft_${f}` as TKey)).join('، ')}</div></td>
              <td className="num">{p.max_users ?? '∞'}</td><td className="num">{p.max_projects ?? '∞'}</td><td className="num">{p.max_storage_mb ?? '∞'}</td>
              <td className="num">{p.monthly_sar == null ? t('sb_contact') : Number(p.monthly_sar).toLocaleString('en-US')}</td></tr>)}</tbody>
          </table></div>
        </Card>
      </div>
    </>
  );
}
