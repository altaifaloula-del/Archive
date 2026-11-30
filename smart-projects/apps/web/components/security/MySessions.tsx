'use client';
import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Card } from '@/components/ui';
import { api } from '@/lib/api';
import { fmtDate, TKey, useI18n } from '@/lib/i18n';

interface S { id: string; created_at: string; last_seen_at: string; ip: string | null; user_agent: string | null; current: boolean }
interface H { occurred_at: string; outcome: string; ip: string | null }
export const device = (ua: string | null) => !ua ? '—' : /iPhone|Android|Mobile/i.test(ua) ? `📱 ${/iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : 'Mobile'}`
  : `💻 ${/Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : ua.slice(0, 30)}`;

/** The user's own sessions and recent sign-ins, with sign-out of any other session. */
export function MySessions() {
  const { t, locale } = useI18n();
  const [s, setS] = useState<S[]>([]);
  const [h, setH] = useState<H[]>([]);
  const load = useCallback(async () => { setS(await api<S[]>('/auth/sessions')); setH(await api<H[]>('/auth/login-history')); }, []);
  useEffect(() => { void load().catch(() => undefined); }, [load]);
  return (
    <>
      <Card title={t('my_sessions')}>
        <p className="small muted">{t('my_sessions_hint')}</p>
        <ul className="history-list" data-testid="my-sessions">{s.map((x) => <li key={x.id} className="spread">
          <span>{device(x.user_agent)} <bdi dir="ltr" className="small muted">{x.ip ?? ''}</bdi> <span className="small muted">· {fmtDate(x.last_seen_at, locale)}</span></span>
          {x.current ? <Badge tone="success">{t('this_device')}</Badge> : <Button className="btn-sm" variant="secondary" onClick={async () => { await api(`/auth/sessions/${x.id}`, { method: 'DELETE' }); await load(); }}>{t('sign_out')}</Button>}
        </li>)}</ul>
      </Card>
      <Card title={t('my_history')}>
        <ul className="history-list">{h.slice(0, 10).map((x, i) => <li key={i} className="spread small">
          <span><Badge tone={x.outcome === 'success' ? 'success' : 'danger'}>{t(`lo_${x.outcome}` as TKey)}</Badge> <bdi dir="ltr" className="muted">{x.ip ?? ''}</bdi></span>
          <span className="muted">{fmtDate(x.occurred_at, locale)}</span></li>)}</ul>
      </Card>
    </>
  );
}
