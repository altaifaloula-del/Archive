'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { ContactFields, ContactForm, issuesToMap } from '@/components/ContactFields';
import { Icon } from '@/components/icons';
import { PortalAccessCard, SupplierPerformanceCard } from '@/components/service/PortalAccessCard';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDate, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { INTERACTION_KINDS } from '@/lib/types';

interface Interaction { id: string; kind: string; summary: string; occurred_at: string; follow_up_at: string | null; follow_up_done: boolean; created_by_name: string | null; project_code: string | null }
interface Contact {
  id: string; kind: string; name: string; company_name: string | null; phone: string | null; email: string | null; vat_number: string | null;
  cr_number: string | null; city: string | null; address: string | null; notes: string | null;
  interactions: Interaction[]; projects: { id: string; code: string; name: string; status: string; due_date: string | null }[];
}

/** <input type="datetime-local"> value → ISO string with the browser's offset. */
const localToIso = (v: string) => (v ? new Date(v).toISOString() : null);

export default function ContactPage() {
  const { id } = useParams<{ id: string }>();
  const { t, locale } = useI18n();
  const { canAny } = useSession();
  const [c, setC] = useState<Contact | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<ContactForm | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [log, setLog] = useState({ kind: 'call', summary: '', followUpAt: '' });
  const [logError, setLogError] = useState('');

  const load = useCallback(() => api<Contact>(`/contacts/${id}`).then(setC).catch((e) => setError(errorText(e, t))), [id, t]);
  useEffect(() => { void load(); }, [load]);
  const canLog = canAny('contacts.edit', 'contacts.create');

  const openEdit = () => {
    if (!c) return;
    setForm({ kind: c.kind, name: c.name, companyName: c.company_name ?? '', phone: c.phone ?? '', email: c.email ?? '', vatNumber: c.vat_number ?? '',
      crNumber: c.cr_number ?? '', city: c.city ?? '', address: c.address ?? '', notes: c.notes ?? '' });
    setFieldErrors({}); setFormError(''); setEditing(true);
  };
  const saveEdit = async (e: FormEvent) => {
    e.preventDefault();
    try { await api(`/contacts/${id}`, { method: 'PATCH', body: form }); setEditing(false); await load(); }
    catch (err) { setFormError(errorText(err, t)); setFieldErrors(issuesToMap(err)); }
  };
  const addLog = async (e: FormEvent) => {
    e.preventDefault(); setLogError('');
    try {
      await api(`/contacts/${id}/interactions`, { method: 'POST', body: { kind: log.kind, summary: log.summary, followUpAt: localToIso(log.followUpAt) } });
      setLog({ kind: log.kind, summary: '', followUpAt: '' }); await load();
    } catch (err) { setLogError(errorText(err, t)); }
  };
  const done = async (i: Interaction) => {
    try { await api(`/interactions/${i.id}`, { method: 'PATCH', body: { followUpDone: true } }); await load(); } catch (err) { setError(errorText(err, t)); }
  };

  if (!c) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  return (
    <>
      <PageHeader title={c.name} hint={c.company_name ?? undefined}
        actions={<>
          <Link className="btn btn-secondary" href="/contacts">{t('back')}</Link>
          {canAny('contacts.edit') && <Button icon="user" onClick={openEdit}>{t('edit')}</Button>}
        </>} />
      <Alert>{error}</Alert>
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 2fr)', alignItems: 'start' }} data-layout="split">
        <div className="stack">
          <Card title={t('contact_details')}>
            <dl className="facts">
              <dt>{t('kind')}</dt><dd><Badge tone={c.kind === 'customer' ? 'gold' : 'neutral'}>{t(`kind_${c.kind}` as TKey)}</Badge></dd>
              <dt>{t('phone')}</dt><dd dir="ltr" className="ltr">{c.phone ? <a href={`tel:${c.phone.replace(/\s/g, '')}`}>{c.phone}</a> : '—'}</dd>
              <dt>{t('email')}</dt><dd dir="ltr" className="ltr">{c.email ? <a href={`mailto:${c.email}`}>{c.email}</a> : '—'}</dd>
              <dt>{t('city')}</dt><dd>{c.city ?? '—'}</dd>
              <dt>{t('address')}</dt><dd>{c.address ?? '—'}</dd>
              <dt>{t('vat_number')}</dt><dd dir="ltr" className="num">{c.vat_number ?? '—'}</dd>
              <dt>{t('cr_number')}</dt><dd dir="ltr" className="num">{c.cr_number ?? '—'}</dd>
            </dl>
            {c.notes && <p className="small" style={{ whiteSpace: 'pre-wrap', marginBottom: 0 }}>{c.notes}</p>}
          </Card>
          <Card title={t('linked_projects')}>
            {c.projects.length === 0 ? <Empty>{t('none')}</Empty> : (
              <ul className="checklist">{c.projects.map((p) => (
                <li key={p.id} className="spread"><Link href={`/projects/${p.id}`}><span className="num" dir="ltr">{p.code}</span> · {p.name}</Link>
                  <Badge>{t(`st_${p.status}` as TKey)}</Badge></li>
              ))}</ul>
            )}
          </Card>
          {(c.kind === 'customer' || c.kind === 'supplier') && canAny('users.view') && <PortalAccessCard contactId={c.id} email={c.email} name={c.name} />}
          {c.kind === 'supplier' && canAny('procurement.view', 'purchase_orders.view') && <SupplierPerformanceCard contactId={c.id} />}
        </div>

        <Card title={t('interactions')}>
          {canLog && (
            <form className="form log-form" onSubmit={addLog}>
              <Alert>{logError}</Alert>
              <div className="form form-2">
                <Field label={t('kind')}>{(fid) => (
                  <Select id={fid} value={log.kind} onChange={(e) => setLog({ ...log, kind: e.target.value })}>
                    {INTERACTION_KINDS.map((k) => <option key={k} value={k}>{t(`int_${k}` as TKey)}</option>)}
                  </Select>
                )}</Field>
                <Field label={`${t('follow_up_at')} (${t('optional')})`}>{(fid) => (
                  <Input id={fid} type="datetime-local" value={log.followUpAt} onChange={(e) => setLog({ ...log, followUpAt: e.target.value })} />
                )}</Field>
              </div>
              <Field label={t('summary')}>{(fid) => <Textarea id={fid} required value={log.summary} onChange={(e) => setLog({ ...log, summary: e.target.value })} />}</Field>
              <div><Button type="submit" icon="plus" disabled={!log.summary.trim()}>{t('add_interaction')}</Button></div>
            </form>
          )}
          {c.interactions.length === 0 ? <Empty>{t('none')}</Empty> : (
            <ol className="timeline">
              {c.interactions.map((i) => {
                const overdue = i.follow_up_at && !i.follow_up_done && new Date(i.follow_up_at) < new Date();
                return (
                  <li key={i.id}>
                    <div className="spread">
                      <strong>{t(`int_${i.kind}` as TKey)}{i.project_code && <span className="muted small num" dir="ltr"> · {i.project_code}</span>}</strong>
                      <span className="muted small">{fmtDate(i.occurred_at, locale)} · {i.created_by_name ?? '—'}</span>
                    </div>
                    <p style={{ margin: '4px 0', whiteSpace: 'pre-wrap' }}>{i.summary}</p>
                    {i.follow_up_at && (
                      <div className="row small">
                        <Icon name="calendar" size={16} />
                        <span>{t('follow_up_at')}: {fmtDate(i.follow_up_at, locale)}</span>
                        {i.follow_up_done ? <Badge tone="success">{t('follow_up_done')}</Badge>
                          : <>{overdue && <Badge tone="danger">{t('overdue')}</Badge>}
                            {canLog && <Button variant="secondary" className="btn-sm" onClick={() => done(i)}>{t('mark_done')}</Button>}</>}
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </Card>
      </div>

      <Modal open={editing} title={t('edit')} onClose={() => setEditing(false)}>
        {form && (
          <form className="form" onSubmit={saveEdit}>
            <Alert>{formError}</Alert>
            <ContactFields form={form} setForm={setForm} errors={fieldErrors} />
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <Button variant="secondary" onClick={() => setEditing(false)}>{t('cancel')}</Button>
              <Button type="submit">{t('save')}</Button>
            </div>
          </form>
        )}
      </Modal>
    </>
  );
}

