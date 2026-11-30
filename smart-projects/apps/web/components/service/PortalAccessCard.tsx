'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Empty, Field, Input } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fill, fmtDate, useI18n } from '@/lib/i18n';

interface U { membership_id: string; email: string; full_name: string; is_active: boolean; last_login: string | null }

/** Portal logins for a customer or supplier contact. */
export function PortalAccessCard({ contactId, email, name }: { contactId: string; email: string | null; name: string }) {
  const { t, locale } = useI18n();
  const [rows, setRows] = useState<U[] | null>(null);
  const [error, setError] = useState('');
  const [f, setF] = useState({ email: email ?? '', fullName: name });
  const [password, setPassword] = useState('');
  const load = useCallback(() => api<U[]>(`/contacts/${contactId}/portal-access`).then(setRows).catch((e) => setError(errorText(e, t))), [contactId, t]);
  useEffect(() => { void load(); }, [load]);
  const grant = async (e: FormEvent) => {
    e.preventDefault(); setError(''); setPassword('');
    try { const r = await api<{ temporaryPassword?: string }>(`/contacts/${contactId}/portal-access`, { method: 'POST', body: f }); setPassword(r.temporaryPassword ?? ''); await load(); }
    catch (err) { setError(errorText(err, t)); }
  };
  return (
    <Card title={t('pa_title')}>
      <p className="small muted">{t('pa_hint')}</p>
      <Alert>{error}</Alert>
      {password && <Alert tone="success"><span data-testid="temp-password">{fill(t('pa_password_once'), { password })}</span></Alert>}
      {!rows ? <Empty>{t('loading')}</Empty> : rows.map((u) => (
        <div key={u.membership_id} className="spread small"><span><bdi dir="ltr">{u.email}</bdi> {!u.is_active && <Badge tone="danger">{t('inactive')}</Badge>}</span>
          <span className="muted">{t('pa_last_login')}: {u.last_login ? fmtDate(u.last_login, locale) : '—'}</span></div>))}
      {rows && !rows.length && <form onSubmit={grant}>
        <Field label={t('email')}>{(id) => <Input id={id} type="email" dir="ltr" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />}</Field>
        <Field label={t('full_name')}>{(id) => <Input id={id} required minLength={2} value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} />}</Field>
        <Button type="submit" className="btn-sm">{t('pa_grant')}</Button>
      </form>}
    </Card>
  );
}

interface P { orders: number; delivered: number; on_time: number; late_open: number; avg_invoice_variance_pct: string | null; rfqs_invited: number; rfqs_answered: number }
export function SupplierPerformanceCard({ contactId }: { contactId: string }) {
  const { t } = useI18n();
  const [p, setP] = useState<P | null>(null);
  useEffect(() => { api<P>(`/contacts/${contactId}/supplier-performance`).then(setP).catch(() => undefined); }, [contactId]);
  if (!p) return null;
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');
  return (
    <Card title={t('portal_performance')}>
      <dl className="facts small">
        <dt>{t('portal_on_time')}</dt><dd>{pct(p.on_time, p.delivered)} ({p.on_time}/{p.delivered})</dd>
        <dt>{t('po_overdue')}</dt><dd>{p.late_open}</dd>
        <dt>{t('portal_response_rate')}</dt><dd>{pct(p.rfqs_answered, p.rfqs_invited)} ({p.rfqs_answered}/{p.rfqs_invited})</dd>
        <dt>{t('portal_invoice_accuracy')}</dt><dd>{p.avg_invoice_variance_pct == null ? '—' : `${p.avg_invoice_variance_pct}%`}</dd>
      </dl>
    </Card>
  );
}
