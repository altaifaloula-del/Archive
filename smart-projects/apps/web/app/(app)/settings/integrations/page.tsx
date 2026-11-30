'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Tabs } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fill, fmtDate, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

interface Key { id: string; name: string; prefix: string; scopes: string[]; created_at: string; expires_at: string | null; last_used_at: string | null; revoked_at: string | null;
  created_by_name: string; calls_30d: number }
interface Hook { id: string; name: string; url: string; events: string[]; is_active: boolean; sent: number; pending: number; dead: number }
interface Del { id: string; status: string; attempts: number; next_attempt_at: string; last_status_code: number | null; last_error: string | null; created_at: string; subscription: string; event: string }
interface Log { id: string; occurred_at: string; method: string; path: string; status: number; duration_ms: number; key_name: string; prefix: string }
type Tab = 'keys' | 'webhooks' | 'deliveries' | 'log';
const ev = (e: string) => `ev_${e.replace('.', '_')}` as TKey;

export default function IntegrationsPage() {
  const { t, locale } = useI18n();
  const { can } = useSession();
  const [tab, setTab] = useState<Tab>('keys');
  const [keys, setKeys] = useState<Key[]>([]);
  const [scopes, setScopes] = useState<string[]>([]);
  const [hooks, setHooks] = useState<{ enabled: boolean; events: string[]; subscriptions: Hook[] } | null>(null);
  const [dels, setDels] = useState<Del[]>([]);
  const [log, setLog] = useState<Log[]>([]);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [newKey, setNewKey] = useState<{ name: string; scopes: string[]; days: string } | null>(null);
  const [newHook, setNewHook] = useState<{ name: string; url: string; events: string[] } | null>(null);
  const [shown, setShown] = useState<{ label: string; value: string } | null>(null);
  const load = useCallback(async () => {
    try {
      setKeys(await api<Key[]>('/integrations/api-keys'));
      setHooks(await api('/integrations/webhooks'));
      setDels(await api<Del[]>('/integrations/deliveries'));
      setLog(await api<Log[]>('/integrations/log'));
    } catch (e) { setError(errorText(e, t)); }
  }, [t]);
  useEffect(() => { void load(); api<string[]>('/integrations/api-keys/scopes').then(setScopes).catch(() => undefined); }, [load]);
  const createKey = async (e: FormEvent) => {
    e.preventDefault(); if (!newKey) return; setError('');
    try {
      const r = await api<{ key: string }>('/integrations/api-keys', { method: 'POST', body: { name: newKey.name, scopes: newKey.scopes, expiresInDays: newKey.days ? Number(newKey.days) : null } });
      setNewKey(null); setShown({ label: t('in_key_once'), value: r.key }); await load();
    } catch (err) { setError(errorText(err, t)); }
  };
  const createHook = async (e: FormEvent) => {
    e.preventDefault(); if (!newHook) return; setError('');
    try { const r = await api<{ secret: string }>('/integrations/webhooks', { method: 'POST', body: newHook }); setNewHook(null); setShown({ label: t('in_secret_once'), value: r.secret }); await load(); }
    catch (err) { setError(errorText(err, t)); }
  };
  const act = async (fn: () => Promise<unknown>) => { setError(''); setMsg(''); try { await fn(); await load(); } catch (e) { setError(errorText(e, t)); } };
  const test = (id: string) => act(async () => {
    const r = await api<{ ok: boolean; code: number | null; error: string | null }>(`/integrations/webhooks/${id}/test`, { method: 'POST', body: {} });
    setMsg(r.ok ? fill(t('in_test_ok'), { code: r.code ?? '' }) : fill(t('in_test_fail'), { error: r.error ?? r.code ?? '' }));
  });
  const toggle = (arr: string[], v: string) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  return (
    <>
      <PageHeader title={t('in_title')} hint={t('in_hint')} />
      <Alert>{error}</Alert>
      {msg && <Alert tone="info">{msg}</Alert>}
      {shown && <Alert tone="success"><div>{shown.label}</div><code className="mono" data-testid="secret-once" style={{ wordBreak: 'break-all' }}>{shown.value}</code></Alert>}
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ key: 'keys', label: t('in_keys') }, { key: 'webhooks', label: t('in_webhooks') }, { key: 'deliveries', label: t('in_deliveries') }, { key: 'log', label: t('in_log') }]} />
      {tab === 'keys' && <Card actions={can('integrations.create') && <Button className="btn-sm" icon="plus" onClick={() => setNewKey({ name: '', scopes: [], days: '' })}>{t('in_new_key')}</Button>}>
        {!keys.length ? <Empty>{t('in_none')}</Empty> : <div className="table-wrap" tabIndex={0}><table className="table">
          <thead><tr><th>{t('doc_name')}</th><th>{t('in_scopes')}</th><th>{t('in_last_used')}</th><th className="num">{t('in_calls')}</th><th /></tr></thead>
          <tbody>{keys.map((k) => <tr key={k.id} data-key={k.name}><td>{k.name}<div className="small muted"><bdi dir="ltr" className="mono">{k.prefix}_…</bdi> · {k.created_by_name}</div></td>
            <td className="small"><bdi dir="ltr">{k.scopes.join(', ')}</bdi></td>
            <td className="small">{k.last_used_at ? fmtDate(k.last_used_at, locale) : '—'}{k.expires_at && <div className="muted">⏱ {fmtDate(k.expires_at, locale)}</div>}</td>
            <td className="num">{k.calls_30d}</td>
            <td>{k.revoked_at ? <Badge tone="danger">{t('in_revoked')}</Badge> : can('integrations.edit') && <Button className="btn-sm" variant="danger" onClick={() => act(() => api(`/integrations/api-keys/${k.id}/revoke`, { method: 'POST', body: {} }))}>{t('in_revoke')}</Button>}</td></tr>)}</tbody>
        </table></div>}
      </Card>}
      {tab === 'webhooks' && hooks && <Card actions={can('integrations.create') && <Button className="btn-sm" icon="plus" onClick={() => setNewHook({ name: '', url: 'https://', events: [] })}>{t('in_new_hook')}</Button>}>
        {!hooks.enabled && <Alert tone="info">{t('in_disabled_note')}</Alert>}
        {!hooks.subscriptions.length ? <Empty>{t('in_none')}</Empty> : <div className="table-wrap" tabIndex={0}><table className="table">
          <thead><tr><th>{t('doc_name')}</th><th>{t('in_events')}</th><th className="num">{t('ds_sent')}</th><th className="num">{t('ds_pending')}</th><th className="num">{t('ds_dead')}</th><th /></tr></thead>
          <tbody>{hooks.subscriptions.map((h) => <tr key={h.id}><td>{h.name}<div className="small muted"><bdi dir="ltr">{h.url}</bdi></div></td>
            <td className="small">{h.events.map((e) => t(ev(e))).join('، ')}</td><td className="num">{h.sent}</td><td className="num">{h.pending}</td><td className="num">{h.dead}</td>
            <td className="row-actions">{can('integrations.edit') && <>
              <label className="row small"><input type="checkbox" checked={h.is_active} onChange={(e) => act(() => api(`/integrations/webhooks/${h.id}`, { method: 'PATCH', body: { isActive: e.target.checked } }))} />{t('active')}</label>
              <Button className="btn-sm" variant="secondary" onClick={() => test(h.id)}>{t('in_test')}</Button></>}</td></tr>)}</tbody>
        </table></div>}
      </Card>}
      {tab === 'deliveries' && <Card>{!dels.length ? <Empty>{t('in_none')}</Empty> : <div className="table-wrap" tabIndex={0}><table className="table">
        <thead><tr><th>{t('in_events')}</th><th>{t('doc_name')}</th><th>{t('status')}</th><th className="num">{t('in_attempts')}</th><th>{t('created_at')}</th><th /></tr></thead>
        <tbody>{dels.map((d) => <tr key={d.id}><td>{t(ev(d.event))}</td><td>{d.subscription}</td>
          <td><Badge tone={d.status === 'sent' ? 'success' : d.status === 'dead' ? 'danger' : 'gold'}>{t(`ds_${d.status}` as TKey)}</Badge>
            {d.last_error && <div className="small muted"><bdi dir="ltr">{d.last_status_code ?? ''} {d.last_error}</bdi></div>}</td>
          <td className="num">{d.attempts}</td><td className="small">{fmtDate(d.created_at, locale)}</td>
          <td>{d.status !== 'sent' && can('integrations.edit') && <Button className="btn-sm" variant="secondary" onClick={() => act(() => api(`/integrations/deliveries/${d.id}/retry`, { method: 'POST', body: {} }))}>{t('in_retry')}</Button>}</td></tr>)}</tbody>
      </table></div>}</Card>}
      {tab === 'log' && <Card>{!log.length ? <Empty>{t('in_none')}</Empty> : <div className="table-wrap" tabIndex={0}><table className="table">
        <thead><tr><th>{t('created_at')}</th><th>{t('in_keys')}</th><th>{t('in_url')}</th><th className="num">{t('status')}</th><th className="num">ms</th></tr></thead>
        <tbody>{log.map((l) => <tr key={l.id}><td className="small">{fmtDate(l.occurred_at, locale)}</td><td>{l.key_name}</td><td><bdi dir="ltr" className="mono">{l.method} {l.path}</bdi></td>
          <td className="num"><Badge tone={l.status < 300 ? 'success' : l.status < 500 ? 'gold' : 'danger'}>{l.status}</Badge></td><td className="num">{l.duration_ms}</td></tr>)}</tbody>
      </table></div>}</Card>}
      <Modal open={!!newKey} title={t('in_new_key')} onClose={() => setNewKey(null)}
        footer={<><Button variant="secondary" onClick={() => setNewKey(null)}>{t('cancel')}</Button><Button type="submit" form="key-form" disabled={!newKey?.scopes.length}>{t('create')}</Button></>}>
        {newKey && <form id="key-form" onSubmit={createKey}>
          <Field label={t('in_key_name')}>{(id) => <Input id={id} required minLength={2} value={newKey.name} onChange={(e) => setNewKey({ ...newKey, name: e.target.value })} />}</Field>
          <Field label={t('in_expires')}>{(id) => <Input id={id} type="number" min={1} max={730} value={newKey.days} onChange={(e) => setNewKey({ ...newKey, days: e.target.value })} />}</Field>
          <fieldset className="checks" style={{ maxHeight: 260, overflow: 'auto' }}><legend>{t('in_scopes')}</legend>
            {scopes.map((s) => <label key={s} className="row small"><input type="checkbox" checked={newKey.scopes.includes(s)} onChange={() => setNewKey({ ...newKey, scopes: toggle(newKey.scopes, s) })} /><bdi dir="ltr">{s}</bdi></label>)}</fieldset>
        </form>}
      </Modal>
      <Modal open={!!newHook} title={t('in_new_hook')} onClose={() => setNewHook(null)}
        footer={<><Button variant="secondary" onClick={() => setNewHook(null)}>{t('cancel')}</Button><Button type="submit" form="hook-form" disabled={!newHook?.events.length}>{t('create')}</Button></>}>
        {newHook && hooks && <form id="hook-form" onSubmit={createHook}>
          <Field label={t('doc_name')}>{(id) => <Input id={id} required minLength={2} value={newHook.name} onChange={(e) => setNewHook({ ...newHook, name: e.target.value })} />}</Field>
          <Field label={t('in_url')}>{(id) => <Input id={id} dir="ltr" required value={newHook.url} onChange={(e) => setNewHook({ ...newHook, url: e.target.value })} />}</Field>
          <fieldset className="checks"><legend>{t('in_events')}</legend>
            {hooks.events.map((e) => <label key={e} className="row small"><input type="checkbox" checked={newHook.events.includes(e)} onChange={() => setNewHook({ ...newHook, events: toggle(newHook.events, e) })} />{t(ev(e))} <bdi dir="ltr" className="muted">{e}</bdi></label>)}</fieldset>
        </form>}
      </Modal>
    </>
  );
}
