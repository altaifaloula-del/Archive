'use client';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { PrintSettings, resetPrintSettings } from '@/components/print/Brand';
import { Alert, Button, Card, Empty, Field, Input, PageHeader, Select } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { errorText, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

export default function PrintSettingsPage() {
  const { t } = useI18n();
  const { can } = useSession();
  const edit = can('settings.edit');
  const [s, setS] = useState<PrintSettings | null>(null);
  const [f, setF] = useState({ paper: 'A4', orientation: 'portrait', headerNote: '', footerNote: '', showQr: true });
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const apply = (x: PrintSettings) => { setS(x); setF({ paper: x.paper, orientation: x.orientation, headerNote: x.header_note ?? '', footerNote: x.footer_note ?? '', showQr: x.show_qr }); resetPrintSettings(); };
  useEffect(() => { api<PrintSettings>('/print-settings').then(apply).catch((e) => setError(errorText(e, t))); }, [t]);
  const save = async (e: FormEvent) => {
    e.preventDefault(); setError(''); setMsg('');
    try { apply(await api<PrintSettings>('/print-settings', { method: 'PUT', body: { ...f, headerNote: f.headerNote || null, footerNote: f.footerNote || null } })); setMsg(t('saved')); }
    catch (err) { setError(errorText(err, t)); }
  };
  const upload = async () => {
    const x = file.current?.files?.[0]; if (!x) return; setError(''); setMsg('');
    const res = await fetch('/api/print-settings/logo', { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': x.type, 'x-sp-csrf': '1' }, body: x });
    const body = await res.json();
    if (!res.ok) { setError(errorText(new ApiError(res.status, body), t)); return; }
    apply(body); setMsg(t('saved'));
  };
  const remove = async () => { try { apply(await api<PrintSettings>('/print-settings/logo', { method: 'DELETE' })); } catch (e) { setError(errorText(e, t)); } };
  if (!s) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  return (
    <>
      <PageHeader title={t('ps_title')} hint={t('ps_hint')} />
      <Alert>{error}</Alert>
      {msg && <Alert tone="success">{msg}</Alert>}
      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <Card title={t('ps_logo')}>
          <div className="print-brand" style={{ marginBottom: 12 }}><img src="/logo-horizontal.svg" alt="SMART PROJECTS" style={{ height: 44 }} />
            {s.has_logo && <img className="logo-preview" src={`/api/print-settings/logo?v=${encodeURIComponent(s.updated_at ?? '')}`} alt={t('ps_logo')} />}</div>
          <p className="small muted">{t('ps_logo_hint')}</p>
          {edit && <div className="row"><input ref={file} type="file" accept="image/png,image/jpeg" aria-label={t('ps_logo')} onChange={upload} />
            {s.has_logo && <Button variant="secondary" className="btn-sm" onClick={remove}>{t('ps_logo_remove')}</Button>}</div>}
        </Card>
        <Card>
          <form onSubmit={save}>
            <div className="grid grid-2">
              <Field label={t('rp_paper')}>{(id) => <Select id={id} disabled={!edit} value={f.paper} onChange={(e) => setF({ ...f, paper: e.target.value })}><option>A4</option><option>A5</option></Select>}</Field>
              <Field label={t('rp_orientation')}>{(id) => <Select id={id} disabled={!edit} value={f.orientation} onChange={(e) => setF({ ...f, orientation: e.target.value })}>
                <option value="portrait">{t('or_portrait')}</option><option value="landscape">{t('or_landscape')}</option></Select>}</Field>
            </div>
            <Field label={t('ps_header')}>{(id) => <Input id={id} disabled={!edit} maxLength={300} value={f.headerNote} onChange={(e) => setF({ ...f, headerNote: e.target.value })} />}</Field>
            <Field label={t('ps_footer')}>{(id) => <Input id={id} disabled={!edit} maxLength={500} value={f.footerNote} onChange={(e) => setF({ ...f, footerNote: e.target.value })} />}</Field>
            <label className="row small"><input type="checkbox" disabled={!edit} checked={f.showQr} onChange={(e) => setF({ ...f, showQr: e.target.checked })} />{t('ps_qr')}</label>
            {edit && <Button type="submit" style={{ marginTop: 12 }}>{t('save')}</Button>}
          </form>
        </Card>
      </div>
    </>
  );
}
