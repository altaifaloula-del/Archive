'use client';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fill, fmtDate, fmtDay, TKey, useI18n } from '@/lib/i18n';

interface D { warranty: { starts_on: string; ends_on: string; terms: string | null; active: boolean } | null;
  requests: { id: string; number: string; title: string; status: string; priority: string; under_warranty: boolean; rating: number | null; created_at: string }[];
  rights: { create: boolean; edit: boolean } }
const CATS = ['motor', 'track', 'fabric', 'installation', 'cleaning', 'other'] as const;

export function ServiceTab({ projectId }: { projectId: string }) {
  const { t, locale } = useI18n();
  const [d, setD] = useState<D | null>(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState<{ title: string; description: string; category: string; priority: string } | null>(null);
  const [formErr, setFormErr] = useState('');
  const load = useCallback(() => api<D>(`/projects/${projectId}/service`).then(setD).catch((e) => setError(errorText(e, t))), [projectId, t]);
  useEffect(() => { void load(); }, [load]);
  const create = async (e: FormEvent) => {
    e.preventDefault(); if (!form) return;
    try { await api(`/projects/${projectId}/maintenance`, { method: 'POST', body: { ...form, description: form.description || null } }); setForm(null); await load(); }
    catch (err) { setFormErr(errorText(err, t)); }
  };
  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  return (
    <div className="stack">
      <Card title={t('wr_title')}>
        {!d.warranty ? <Empty>{t('wr_none')}</Empty> : <p>
          <Badge tone={d.warranty.active ? 'success' : 'neutral'}>{d.warranty.active ? t('active') : t('portal_warranty_expired')}</Badge>{' '}
          {fill(t('wr_period'), { from: fmtDay(d.warranty.starts_on, locale), to: fmtDay(d.warranty.ends_on, locale) })}
          {d.warranty.terms && <span className="small muted" style={{ display: 'block', whiteSpace: 'pre-wrap' }}>{d.warranty.terms}</span>}</p>}
      </Card>
      <Card title={t('portal_maintenance')} actions={d.rights.create && <Button className="btn-sm" icon="plus" onClick={() => { setFormErr(''); setForm({ title: '', description: '', category: 'other', priority: 'normal' }); }}>{t('mt_new')}</Button>}>
        {!d.requests.length ? <Empty>—</Empty> : <div className="table-wrap" tabIndex={0}><table className="table">
          <thead><tr><th>{t('po_number')}</th><th>{t('mr_title')}</th><th>{t('status')}</th><th>{t('created_at')}</th></tr></thead>
          <tbody>{d.requests.map((r) => <tr key={r.id}><td><Link href={`/maintenance/${r.id}`}><bdi dir="ltr">{r.number}</bdi></Link></td>
            <td>{r.title}{r.priority === 'urgent' && <> <Badge tone="danger">{t('mrp_urgent')}</Badge></>}<div className="small muted">{r.under_warranty ? t('mr_under_warranty') : t('mr_paid')}</div></td>
            <td><Badge tone={r.status === 'open' ? 'gold' : 'navy'}>{t(`mrs_${r.status}` as TKey)}</Badge>{r.rating ? ` ${'★'.repeat(r.rating)}` : ''}</td>
            <td className="small">{fmtDate(r.created_at, locale)}</td></tr>)}</tbody></table></div>}
      </Card>
      <Modal open={!!form} title={t('mt_new')} onClose={() => setForm(null)}
        footer={<><Button variant="secondary" onClick={() => setForm(null)}>{t('cancel')}</Button><Button type="submit" form="mr-form">{t('create')}</Button></>}>
        {form && <form id="mr-form" onSubmit={create}><Alert>{formErr}</Alert>
          <Field label={t('mr_title')}>{(id) => <Input id={id} required minLength={3} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />}</Field>
          <div className="grid grid-2">
            <Field label={t('mr_category')}>{(id) => <Select id={id} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
              {CATS.map((c) => <option key={c} value={c}>{t(`mrc_${c}` as TKey)}</option>)}</Select>}</Field>
            <Field label={t('mr_priority')}>{(id) => <Select id={id} value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
              {['low', 'normal', 'urgent'].map((c) => <option key={c} value={c}>{t(`mrp_${c}` as TKey)}</option>)}</Select>}</Field>
          </div>
          <Field label={t('mr_description')}>{(id) => <Textarea id={id} rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />}</Field>
        </form>}
      </Modal>
    </div>
  );
}
