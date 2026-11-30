'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Empty, Field, Input, Modal, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDate, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

interface Branch { id: string; company_id: string; code: string; name_ar: string; name_en: string | null; created_at: string; company_name_ar: string; company_name_en: string | null }
interface Company { id: string; name_ar: string; name_en: string | null }

export default function BranchesPage() {
  const { t, locale } = useI18n();
  const { can } = useSession();
  const [rows, setRows] = useState<Branch[] | null>(null);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Branch | 'new' | null>(null);
  const [form, setForm] = useState({ companyId: '', code: '', nameAr: '', nameEn: '' });
  const [formError, setFormError] = useState('');

  const load = useCallback(async () => {
    try {
      const [b, c] = await Promise.all([api<Branch[]>('/branches'), api<Company[]>('/companies')]);
      setRows(b); setCompanies(c);
    } catch (e) { setError(errorText(e, t)); }
  }, [t]);
  useEffect(() => { void load(); }, [load]);

  const open = (b: Branch | 'new') => {
    setEditing(b); setFormError('');
    setForm(b === 'new' ? { companyId: companies[0]?.id ?? '', code: '', nameAr: '', nameEn: '' }
      : { companyId: b.company_id, code: b.code, nameAr: b.name_ar, nameEn: b.name_en ?? '' });
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      if (editing === 'new') await api('/branches', { method: 'POST', body: { ...form, nameEn: form.nameEn || null } });
      else if (editing) await api(`/branches/${editing.id}`, { method: 'PATCH', body: { code: form.code, nameAr: form.nameAr, nameEn: form.nameEn || null } });
      setEditing(null); await load();
    } catch (err) { setFormError(errorText(err, t)); }
  };
  const companyName = (b: Branch) => (locale === 'ar' ? b.company_name_ar : b.company_name_en ?? b.company_name_ar);

  return (
    <>
      <PageHeader title={t('branches_title')} hint={t('branches_hint')}
        actions={can('settings.create') && <Button icon="plus" onClick={() => open('new')} disabled={!companies.length}>{t('add_branch')}</Button>} />
      <Alert>{error}</Alert>
      <Card>
        {!rows ? <Empty>{t('loading')}</Empty> : rows.length === 0 ? <Empty>{t('none')}</Empty> : (
          <div className="table-wrap" tabIndex={0}>
            <table className="table">
              <thead><tr><th>{t('code')}</th><th>{t('name_ar')}</th><th>{t('name_en')}</th><th>{t('company')}</th><th>{t('created_at')}</th><th /></tr></thead>
              <tbody>
                {rows.map((b) => (
                  <tr key={b.id}>
                    <td dir="ltr"><code>{b.code}</code></td>
                    <td><strong>{b.name_ar}</strong></td>
                    <td dir="ltr" className="ltr">{b.name_en ?? '—'}</td>
                    <td>{companyName(b)}</td>
                    <td className="muted small">{fmtDate(b.created_at, locale)}</td>
                    <td className="actions-cell">{can('settings.edit') && <Button variant="secondary" className="btn-sm" onClick={() => open(b)}>{t('edit')}</Button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal open={!!editing} title={editing === 'new' ? t('add_branch') : t('edit')} onClose={() => setEditing(null)}>
        <form className="form" onSubmit={save}>
          <Alert>{formError}</Alert>
          {editing === 'new' && (
            <Field label={t('company')}>{(id) => (
              <Select id={id} value={form.companyId} onChange={(e) => setForm({ ...form, companyId: e.target.value })}>
                {companies.map((c) => <option key={c.id} value={c.id}>{locale === 'ar' ? c.name_ar : c.name_en ?? c.name_ar}</option>)}
              </Select>
            )}</Field>
          )}
          <div className="form form-2">
            <Field label={t('code')} hint="JED-01">{(id) => <Input id={id} dir="ltr" required maxLength={20} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} />}</Field>
            <Field label={t('name_ar')}>{(id) => <Input id={id} dir="rtl" required value={form.nameAr} onChange={(e) => setForm({ ...form, nameAr: e.target.value })} />}</Field>
          </div>
          <Field label={`${t('name_en')} (${t('optional')})`}>{(id) => <Input id={id} dir="ltr" value={form.nameEn} onChange={(e) => setForm({ ...form, nameEn: e.target.value })} />}</Field>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Button variant="secondary" onClick={() => setEditing(null)}>{t('cancel')}</Button>
            <Button type="submit">{t('save')}</Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
