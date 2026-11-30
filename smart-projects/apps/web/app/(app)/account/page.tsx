'use client';
import QRCode from 'qrcode';
import { FormEvent, useState } from 'react';
import { Alert, Badge, Button, Card, Field, Input, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { MySessions } from '@/components/security/MySessions';

export default function AccountPage() {
  const { t, locale, setLocale } = useI18n();
  const { me, reload } = useSession();

  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  const [pwMsg, setPwMsg] = useState<{ ok?: string; err?: string }>({});

  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState('');
  const [disablePw, setDisablePw] = useState('');
  const [mfaErr, setMfaErr] = useState('');

  const changePassword = async (e: FormEvent) => {
    e.preventDefault(); setPwMsg({});
    try { await api('/auth/password', { method: 'POST', body: pw }); setPw({ currentPassword: '', newPassword: '' }); setPwMsg({ ok: t('password_changed') }); }
    catch (err) { setPwMsg({ err: errorText(err, t) }); }
  };
  const startMfa = async () => {
    setMfaErr('');
    try {
      const r = await api<{ secret: string; otpauthUrl: string }>('/auth/mfa/setup', { method: 'POST' });
      setSetup({ secret: r.secret, qr: await QRCode.toString(r.otpauthUrl, { type: 'svg', margin: 1, color: { dark: '#0B1F3A', light: '#FFFFFF' } }) });
    } catch (err) { setMfaErr(errorText(err, t)); }
  };
  const enableMfa = async (e: FormEvent) => {
    e.preventDefault(); setMfaErr('');
    try { await api('/auth/mfa/enable', { method: 'POST', body: { code } }); setSetup(null); setCode(''); await reload(); }
    catch (err) { setMfaErr(errorText(err, t)); }
  };
  const disableMfa = async (e: FormEvent) => {
    e.preventDefault(); setMfaErr('');
    try { await api('/auth/mfa/disable', { method: 'POST', body: { code, password: disablePw } }); setCode(''); setDisablePw(''); await reload(); }
    catch (err) { setMfaErr(errorText(err, t)); }
  };
  const changeLang = async (l: 'ar' | 'en') => {
    setLocale(l);
    await api('/auth/me', { method: 'PATCH', body: { locale: l } }).catch(() => undefined);
  };

  return (
    <>
      <PageHeader title={t('account_title')} />
      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <div className="stack">
          <Card title={t('profile')}>
            <dl className="form" style={{ margin: 0 }}>
              <div><dt className="small muted">{t('full_name')}</dt><dd style={{ margin: 0 }}><strong>{me.user.full_name}</strong></dd></div>
              <div><dt className="small muted">{t('email')}</dt><dd style={{ margin: 0 }} dir="ltr" className="ltr">{me.user.email}</dd></div>
              <div><dt className="small muted">{t('interface_language')}</dt><dd style={{ margin: '4px 0 0' }} className="row">
                <Button variant={locale === 'ar' ? 'primary' : 'secondary'} className="btn-sm" onClick={() => changeLang('ar')} lang="ar">العربية</Button>
                <Button variant={locale === 'en' ? 'primary' : 'secondary'} className="btn-sm" onClick={() => changeLang('en')} lang="en">English</Button>
              </dd></div>
            </dl>
          </Card>

          <Card title={t('change_password')}>
            <form className="form" onSubmit={changePassword}>
              <Alert>{pwMsg.err}</Alert><Alert tone="success">{pwMsg.ok}</Alert>
              <Field label={t('current_password')}>{(id) => <Input id={id} type="password" dir="ltr" autoComplete="current-password" required value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} />}</Field>
              <Field label={t('new_password')} hint={t('password_rule')}>{(id) => <Input id={id} type="password" dir="ltr" autoComplete="new-password" required minLength={10} value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} />}</Field>
              <div><Button type="submit" disabled={!pw.currentPassword || pw.newPassword.length < 10}>{t('save')}</Button></div>
            </form>
          </Card>
        </div>

        <Card title={t('mfa_title')} actions={me.user.mfa_enabled ? <Badge tone="success">{t('enabled')}</Badge> : <Badge tone="gold">{t('no')}</Badge>}>
          <div className="form">
            <Alert>{mfaErr}</Alert>
            {me.user.mfa_enabled ? (
              <form className="form" onSubmit={disableMfa}>
                <Alert tone="success">{t('mfa_enabled_msg')}</Alert>
                <Field label={t('mfa_code')}>{(id) => <Input id={id} inputMode="numeric" dir="ltr" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />}</Field>
                <Field label={t('current_password')}>{(id) => <Input id={id} type="password" dir="ltr" value={disablePw} onChange={(e) => setDisablePw(e.target.value)} />}</Field>
                <div><Button variant="danger" type="submit" disabled={code.length !== 6 || !disablePw}>{t('mfa_disable')}</Button></div>
              </form>
            ) : !setup ? (
              <>
                <p className="muted" style={{ margin: 0 }}>{t('mfa_disabled_msg')}</p>
                <div><Button icon="shield" onClick={startMfa}>{t('mfa_start')}</Button></div>
              </>
            ) : (
              <form className="form" onSubmit={enableMfa}>
                <p style={{ margin: 0 }}>{t('mfa_scan')}</p>
                <div style={{ width: 200, maxWidth: '100%' }} dangerouslySetInnerHTML={{ __html: setup.qr }} aria-label="QR" role="img" />
                <div><span className="small muted">{t('mfa_manual')}</span><div className="secret" data-testid="mfa-secret">{setup.secret}</div></div>
                <Field label={t('mfa_code')}>{(id) => <Input id={id} inputMode="numeric" autoComplete="one-time-code" dir="ltr" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />}</Field>
                <div><Button type="submit" disabled={code.length !== 6}>{t('mfa_enable')}</Button></div>
              </form>
            )}
          </div>
        </Card>
      </div>
      <div className="grid grid-2" style={{ alignItems: 'start', marginTop: 16 }}><MySessions /></div>
    </>
  );
}
