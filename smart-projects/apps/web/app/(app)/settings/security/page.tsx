'use client';
import { useCallback, useEffect, useState } from 'react';
import { device } from '@/components/security/MySessions';
import { Alert, Badge, Button, Card, Empty, PageHeader, Tabs } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDate, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

interface Sess { id: string; user_id: string; full_name: string; email: string; kind: string; created_at: string; last_seen_at: string; ip: string | null; user_agent: string | null }
interface Ev { occurred_at: string; email: string; full_name: string | null; outcome: string; ip: string | null }

export default function SecurityPage() {
  const { t, locale } = useI18n();
  const { can, me } = useSession();
  const [tab, setTab] = useState<'sessions' | 'history'>('sessions');
  const [s, setS] = useState<Sess[] | null>(null);
  const [h, setH] = useState<Ev[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try { setS(await api<Sess[]>('/security/sessions')); setH(await api<Ev[]>('/security/login-history')); } catch (e) { setError(errorText(e, t)); }
  }, [t]);
  useEffect(() => { void load(); }, [load]);
  const signOut = async (userId: string) => { try { await api(`/security/users/${userId}/revoke-sessions`, { method: 'POST', body: {} }); await load(); } catch (e) { setError(errorText(e, t)); } };
  return (
    <>
      <PageHeader title={t('se_title')} hint={t('se_hint')} />
      <Alert>{error}</Alert>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'sessions', label: t('se_sessions') }, { key: 'history', label: t('se_history') }]} />
      {tab === 'sessions' && <Card>{!s ? <Empty>{t('loading')}</Empty> : <div className="table-wrap" tabIndex={0}><table className="table">
        <thead><tr><th>{t('full_name')}</th><th>{t('se_device')}</th><th>{t('se_ip')}</th><th>{t('se_last_seen')}</th><th /></tr></thead>
        <tbody>{s.map((x) => <tr key={x.id}><td>{x.full_name}<div className="small muted"><bdi dir="ltr">{x.email}</bdi>{x.kind !== 'staff' && ` · ${x.kind}`}</div></td>
          <td className="small">{device(x.user_agent)}</td><td><bdi dir="ltr" className="small">{x.ip ?? '—'}</bdi></td><td className="small">{fmtDate(x.last_seen_at, locale)}</td>
          <td>{can('users.edit') && x.user_id !== me.user.id && <Button className="btn-sm" variant="danger" onClick={() => signOut(x.user_id)}>{t('se_signout_user')}</Button>}</td></tr>)}</tbody>
      </table></div>}</Card>}
      {tab === 'history' && <Card>{!h ? <Empty>{t('loading')}</Empty> : <div className="table-wrap" tabIndex={0}><table className="table" data-testid="login-history">
        <thead><tr><th>{t('se_last_seen')}</th><th>{t('email')}</th><th>{t('se_outcome')}</th><th>{t('se_ip')}</th></tr></thead>
        <tbody>{h.map((x, i) => <tr key={i}><td className="small">{fmtDate(x.occurred_at, locale)}</td><td><bdi dir="ltr">{x.email}</bdi><div className="small muted">{x.full_name}</div></td>
          <td><Badge tone={x.outcome === 'success' ? 'success' : 'danger'}>{t(`lo_${x.outcome}` as TKey)}</Badge></td><td><bdi dir="ltr" className="small">{x.ip ?? '—'}</bdi></td></tr>)}</tbody>
      </table></div>}</Card>}
    </>
  );
}
