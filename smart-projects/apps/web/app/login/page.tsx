'use client';
import { FormEvent, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Icon } from '@/components/icons';
import { Alert, Button, Field, Input } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, useI18n } from '@/lib/i18n';

type Step = 'credentials' | 'mfa' | 'tenant';

export default function LoginPage() {
  const { t, locale, setLocale } = useI18n();
  const router = useRouter();
  const [step, setStep] = useState<Step>('credentials');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [tenants, setTenants] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function attempt(extra: { totpCode?: string; tenantId?: string } = {}) {
    setBusy(true); setError('');
    try {
      const body = { email, password, ...(code ? { totpCode: code } : {}), ...extra };
      const r = await api<{ status: string; tenants?: { id: string; name: string }[] }>('/auth/login', { method: 'POST', body });
      if (r.status === 'ok') { router.replace('/'); return; }
      if (r.status === 'mfa_required') setStep('mfa');
      if (r.status === 'select_tenant') { setTenants(r.tenants ?? []); setStep('tenant'); }
    } catch (e) {
      setError(errorText(e, t));
      if (step === 'mfa') setCode('');
    } finally {
      setBusy(false);
    }
  }
  const submit = (e: FormEvent) => { e.preventDefault(); void attempt(); };

  return (
    <div className="auth">
      <section className="auth-art" aria-hidden="true">
        <img src="/logo-mark.svg" alt="" width={56} height={56} style={{ borderRadius: 12 }} />
        <div>
          <h2>{locale === 'ar' ? <>من القياس إلى <em>التسليم</em>، في منصة واحدة.</> : <>From measurement to <em>handover</em>, in one platform.</>}</h2>
          <p>{locale === 'ar'
            ? 'إدارة المشاريع والقياسات والتسعير والمشتريات والتنفيذ لكل القطاعات، بدءاً بالستائر والمفروشات.'
            : 'Projects, measurements, pricing, procurement and execution for every sector — starting with curtains & furnishings.'}</p>
        </div>
        <svg className="plan" viewBox="0 0 256 256" fill="none">
          <path d="M192 64H64V128H192V192H64" stroke="#C9A227" strokeWidth="14" strokeLinecap="square" opacity=".35" />
          <path d="M64 226H192M64 218V234M192 218V234" stroke="#E9D9A6" strokeWidth="2" opacity=".5" />
        </svg>
        <small style={{ color: '#7F93B1' }}>© SMART PROJECTS</small>
      </section>

      <section className="auth-panel">
        <div className="auth-box">
          <div className="auth-top">
            <Button variant="ghost" icon="globe" onClick={() => setLocale(locale === 'ar' ? 'en' : 'ar')} lang={locale === 'ar' ? 'en' : 'ar'}>
              {t('language')}
            </Button>
          </div>
          <img className="logo" src="/logo-horizontal.svg" alt={`SMART PROJECTS — ${t('app_name')}`} />

          {step === 'credentials' && (
            <form className="form" onSubmit={submit} noValidate>
              <div><h1 style={{ fontSize: 24 }}>{t('login_title')}</h1><p className="muted" style={{ margin: '4px 0 0' }}>{t('login_subtitle')}</p></div>
              <Alert>{error}</Alert>
              <Field label={t('email')}>{(id) => (
                <Input id={id} type="email" dir="ltr" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value.trim())} />
              )}</Field>
              <Field label={t('password')}>{(id) => (
                <Input id={id} type="password" dir="ltr" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
              )}</Field>
              <Button type="submit" disabled={busy || !email || !password}>{busy ? t('loading') : t('sign_in')}</Button>
            </form>
          )}

          {step === 'mfa' && (
            <form className="form" onSubmit={submit}>
              <div className="row"><Icon name="shield" /><h1 style={{ fontSize: 22 }}>{t('mfa_title')}</h1></div>
              <p className="muted" style={{ margin: 0 }}>{t('mfa_prompt')}</p>
              <Alert>{error}</Alert>
              <Field label={t('mfa_code')}>{(id) => (
                <Input id={id} inputMode="numeric" autoComplete="one-time-code" dir="ltr" maxLength={6} autoFocus
                  value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} style={{ letterSpacing: 6, fontSize: 20 }} />
              )}</Field>
              <div className="row">
                <Button type="submit" disabled={busy || code.length !== 6}>{t('verify')}</Button>
                <Button variant="ghost" onClick={() => { setStep('credentials'); setCode(''); setError(''); }}>{t('back')}</Button>
              </div>
            </form>
          )}

          {step === 'tenant' && (
            <div className="form">
              <h1 style={{ fontSize: 22 }}>{t('choose_tenant')}</h1>
              <p className="muted" style={{ margin: 0 }}>{t('choose_tenant_prompt')}</p>
              <Alert>{error}</Alert>
              <div className="tenant-list">
                {tenants.map((x) => (
                  <button key={x.id} type="button" disabled={busy} onClick={() => attempt({ tenantId: x.id })}>{x.name}</button>
                ))}
              </div>
              <Button variant="ghost" onClick={() => setStep('credentials')}>{t('back')}</Button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
