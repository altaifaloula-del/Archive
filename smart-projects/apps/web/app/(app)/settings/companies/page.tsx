'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDate, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

interface Company { id: string; name_ar: string; name_en: string | null; vat_number: string | null; currency: string; created_at: string; branches: number }
const blank = { nameAr: '', nameEn: '', vatNumber: '', currency: 'SAR' };

export default function CompaniesPage() {
  const { t, locale } = useI18n();
  const { can } = useSession();
  const [rows, setRows] = useState<Company[] | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Company | 'new' | null>(null);
  const [form, setForm] = useState(blank);
  const [formError, setFormError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const load = useCallback(() => api<Company[]>('/companies').then(setRows).catch((e) => setError(errorText(e, t))), [t]);
  useEffect(() => { void load(); }, [load]);

  const open = (c: Company | 'new') => {
    setEditing(c); setFormError(''); setFieldErrors({});
    setForm(c === 'new' ? blank : { nameAr: c.name_ar, nameEn: c.name_en ?? '', vatNumber: c.vat_number ?? '', currency: c.currency });
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const body = { nameAr: form.nameAr, nameEn: form.nameEn || null, vatNumber: form.vatNumber || null, currency: form.currency.toUpperCase() };
    try {
      if (editing === 'new') await api('/companies', { method: 'POST', body });
      else if (editing) await api(`/companies/${editing.id}`, { method: 'PATCH', body });
      setEditing(null); await load();
    } catch (err: any) {
      setFormError(errorText(err, t));
      setFieldErrors(Object.fromEntries((err.body?.issues ?? []).map((i: any) => [i.path, i.message])));
    }
  };

  return (
    <>
      <PageHeader title={t('companies_title')} hint={t('companies_hint')}
        actions={can('settings.create') && <Button icon="plus" onClick={() => open('new')}>{t('add_company')}</Button>} />
      <Alert>{error}</Alert>
      <Card>
        {!rows ? <Empty>{t('loading')}</Empty> : rows.length === 0 ? <Empty>{t('none')}</Empty> : (
          <div className="table-wrap" tabIndex={0}>
            <table className="table">
              <thead><tr><th>{t('name_ar')}</th><th>{t('name_en')}</th><th>{t('vat_number')}</th><th>{t('currency')}</th><th>{t('branches')}</th><th>{t('created_at')}</th><th /></tr></thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id}>
                    <td><strong>{c.name_ar}</strong></td>
                    <td dir="ltr" className="ltr">{c.name_en ?? '—'}</td>
                    <td className="num" dir="ltr">{c.vat_number ?? <Badge tone="gold">—</Badge>}</td>
                    <td>{c.currency}</td>
                    <td className="num">{c.branches}</td>
                    <td className="muted small">{fmtDate(c.created_at, locale)}</td>
                    <td className="actions-cell">{can('settings.edit') && <Button variant="secondary" className="btn-sm" onClick={() => open(c)}>{t('edit')}</Button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal open={!!editing} title={editing === 'new' ? t('add_company') : t('edit')} onClose={() => setEditing(null)}>
        <form className="form" onSubmit={save} id="company-form">
          <Alert>{formError}</Alert>
          <Field label={t('name_ar')} error={fieldErrors.nameAr}>{(id) => <Input id={id} dir="rtl" required value={form.nameAr} onChange={(e) => setForm({ ...form, nameAr: e.target.value })} />}</Field>
          <Field label={`${t('name_en')} (${t('optional')})`} error={fieldErrors.nameEn}>{(id) => <Input id={id} dir="ltr" value={form.nameEn} onChange={(e) => setForm({ ...form, nameEn: e.target.value })} />}</Field>
          <div className="form form-2">
            <Field label={t('vat_number')} hint={t('vat_hint')} error={fieldErrors.vatNumber}>{(id) => <Input id={id} dir="ltr" inputMode="numeric" maxLength={15} value={form.vatNumber} onChange={(e) => setForm({ ...form, vatNumber: e.target.value.replace(/\D/g, '') })} />}</Field>
            <Field label={t('currency')} error={fieldErrors.currency}>{(id) => <Input id={id} dir="ltr" maxLength={3} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })} />}</Field>
          </div>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Button variant="secondary" onClick={() => setEditing(null)}>{t('cancel')}</Button>
            <Button type="submit">{t('save')}</Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
