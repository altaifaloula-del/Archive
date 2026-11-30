'use client';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { blankContact, ContactFields, ContactForm, issuesToMap } from '@/components/ContactFields';
import { Alert, Badge, Button, Card, Empty, Input, Modal, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDate, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { CONTACT_KINDS } from '@/lib/types';

interface Row { id: string; kind: string; name: string; company_name: string | null; phone: string | null; email: string | null; city: string | null; projects: number; next_follow_up: string | null }
export default function ContactsPage() {
  const { t, locale } = useI18n();
  const { canAny } = useSession();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [total, setTotal] = useState(0);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('');
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<ContactForm>(blankContact);
  const [formError, setFormError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const qs = new URLSearchParams({ ...(q ? { q } : {}), ...(kind ? { kind } : {}), limit: '100' });
    try { const r = await api<{ items: Row[]; total: number }>(`/contacts?${qs}`); setRows(r.items); setTotal(r.total); }
    catch (e) { setError(errorText(e, t)); }
  }, [q, kind, t]);
  useEffect(() => { const h = setTimeout(load, 250); return () => clearTimeout(h); }, [load]);

  const save = async (e: FormEvent) => {
    e.preventDefault(); setFormError(''); setFieldErrors({});
    try { await api('/contacts', { method: 'POST', body: form }); setOpen(false); setForm(blankContact); await load(); }
    catch (err) { setFormError(errorText(err, t)); setFieldErrors(issuesToMap(err)); }
  };

  return (
    <>
      <PageHeader title={t('contacts_title')} hint={t('contacts_hint')}
        actions={canAny('contacts.create') && <Button icon="plus" onClick={() => { setForm(blankContact); setFormError(''); setFieldErrors({}); setOpen(true); }}>{t('add_contact')}</Button>} />
      <Alert>{error}</Alert>
      <Card>
        <div className="toolbar">
          <Input type="search" aria-label={t('search')} placeholder={t('search_contacts')} value={q} onChange={(e) => setQ(e.target.value)} />
          <Select aria-label={t('kind')} value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">{t('all')}</option>
            {CONTACT_KINDS.map((k) => <option key={k} value={k}>{t(`kind_${k}` as TKey)}</option>)}
          </Select>
          <span className="muted small num">{total}</span>
        </div>
        {!rows ? <Empty>{t('loading')}</Empty> : rows.length === 0 ? <Empty>{t('none')}</Empty> : (
          <div className="table-wrap" tabIndex={0}>
            <table className="table">
              <thead><tr><th>{t('name')}</th><th>{t('kind')}</th><th>{t('phone')}</th><th>{t('city')}</th><th>{t('nav_projects')}</th><th>{t('next_follow_up')}</th></tr></thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id}>
                    <td><Link href={`/contacts/${c.id}`}><strong>{c.name}</strong></Link>{c.company_name && <div className="muted small">{c.company_name}</div>}</td>
                    <td><Badge tone={c.kind === 'customer' ? 'gold' : 'neutral'}>{t(`kind_${c.kind}` as TKey)}</Badge></td>
                    <td dir="ltr" className="ltr num small">{c.phone ?? '—'}</td>
                    <td>{c.city ?? '—'}</td>
                    <td className="num">{c.projects}</td>
                    <td className="small">{c.next_follow_up
                      ? <span className={new Date(c.next_follow_up) < new Date() ? 'text-danger' : ''}>{fmtDate(c.next_follow_up, locale)}</span> : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal open={open} title={t('add_contact')} onClose={() => setOpen(false)}>
        <form className="form" onSubmit={save}>
          <Alert>{formError}</Alert>
          <ContactFields form={form} setForm={setForm} errors={fieldErrors} />
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Button variant="secondary" onClick={() => setOpen(false)}>{t('cancel')}</Button>
            <Button type="submit">{t('save')}</Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
