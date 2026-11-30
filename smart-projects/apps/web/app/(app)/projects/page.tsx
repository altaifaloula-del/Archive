'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { issuesToMap } from '@/components/ContactFields';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, ProgressBar, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDay, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { Member, Stage, statusTone } from '@/lib/types';

interface Row {
  id: string; code: string; name: string; status: string; stage_key: string; stage: Stage | null; due_date: string | null;
  type_name_ar: string; type_name_en: string; client_name: string | null; manager_name: string | null; branch_name_ar: string;
  progress: number; late: boolean; open_tasks: number;
}
interface Setup { branches: { id: string; code: string; name_ar: string; name_en: string | null }[]; types: { id: string; key: string; name_ar: string; name_en: string }[] }

const blank = { name: '', projectTypeId: '', branchId: '', clientContactId: '', managerMembershipId: '', startDate: '', dueDate: '', budget: '', siteCity: '' };

function ProjectsPage() {
  const { t, locale } = useI18n();
  const { canAny } = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('active');
  const [late, setLate] = useState(params.get('late') === 'true');
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [clients, setClients] = useState<{ id: string; name: string }[]>([]);
  const [form, setForm] = useState(blank);
  const [formError, setFormError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const L = (ar: string, en: string | null) => (locale === 'ar' ? ar : en ?? ar);

  const load = useCallback(async () => {
    const qs = new URLSearchParams({ ...(q ? { q } : {}), ...(status ? { status } : {}), ...(late ? { late: 'true' } : {}) });
    try { setRows(await api<Row[]>(`/projects?${qs}`)); } catch (e) { setError(errorText(e, t)); }
  }, [q, status, late, t]);
  useEffect(() => { const h = setTimeout(load, 250); return () => clearTimeout(h); }, [load]);

  const openNew = async () => {
    setFormError(''); setFieldErrors({});
    try {
      const [s, m, c] = await Promise.all([
        api<Setup>('/lookup/project-setup'), api<Member[]>('/lookup/members'),
        canAny('contacts.view') ? api<{ items: { id: string; name: string }[] }>('/contacts?kind=customer&limit=200').then((r) => r.items) : Promise.resolve([]),
      ]);
      setSetup(s); setMembers(m); setClients(c);
      const preferred = s.types.find((x) => x.key === 'curtains_furnishings') ?? s.types[0];
      setForm({ ...blank, projectTypeId: preferred?.id ?? '', branchId: s.branches[0]?.id ?? '' });
      setOpen(true);
    } catch (e) { setError(errorText(e, t)); }
  };
  const create = async (e: FormEvent) => {
    e.preventDefault(); setFormError(''); setFieldErrors({});
    const body = {
      name: form.name, projectTypeId: form.projectTypeId, branchId: form.branchId,
      clientContactId: form.clientContactId || null, managerMembershipId: form.managerMembershipId || null,
      startDate: form.startDate || null, dueDate: form.dueDate || null, budget: form.budget ? Number(form.budget) : null, siteCity: form.siteCity || null,
    };
    try { const p = await api<{ id: string }>('/projects', { method: 'POST', body }); router.push(`/projects/${p.id}`); }
    catch (err) { setFormError(errorText(err, t)); setFieldErrors(issuesToMap(err)); }
  };
  const set = (k: keyof typeof blank) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  return (
    <>
      <PageHeader title={t('projects_title')} hint={t('projects_hint')}
        actions={canAny('projects.create') && <Button icon="plus" onClick={openNew}>{t('new_project')}</Button>} />
      <Alert>{error}</Alert>
      <Card>
        <div className="toolbar">
          <Input type="search" aria-label={t('search')} placeholder={`${t('search')}…`} value={q} onChange={(e) => setQ(e.target.value)} />
          <Select aria-label={t('status')} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">{t('all')}</option>
            {['active', 'on_hold', 'closed', 'cancelled'].map((s) => <option key={s} value={s}>{t(`st_${s}` as TKey)}</option>)}
          </Select>
          <label className="row small"><input type="checkbox" checked={late} onChange={(e) => setLate(e.target.checked)} />{t('only_late')}</label>
        </div>
        {!rows ? <Empty>{t('loading')}</Empty> : rows.length === 0 ? <Empty>{t('no_projects')}</Empty> : (
          <div className="table-wrap" tabIndex={0}>
            <table className="table">
              <thead><tr><th>{t('code')}</th><th>{t('project_name')}</th><th>{t('client')}</th><th>{t('stage')}</th><th>{t('progress')}</th><th>{t('due_date')}</th><th>{t('manager')}</th></tr></thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id}>
                    <td className="num" dir="ltr"><Link href={`/projects/${p.id}`}>{p.code}</Link></td>
                    <td><Link href={`/projects/${p.id}`}><strong>{p.name}</strong></Link>
                      <div className="muted small">{L(p.type_name_ar, p.type_name_en)} · {p.branch_name_ar}</div></td>
                    <td>{p.client_name ?? '—'}</td>
                    <td>{p.status === 'active' ? <Badge tone="navy">{p.stage ? L(p.stage.name_ar, p.stage.name_en) : p.stage_key}</Badge>
                      : <Badge tone={statusTone(p.status)}>{t(`st_${p.status}` as TKey)}</Badge>}</td>
                    <td style={{ minWidth: 120 }}><ProgressBar value={p.progress} label={t('progress')} /></td>
                    <td className="small num">{fmtDay(p.due_date, locale)} {p.late && <Badge tone="danger">{t('late')}</Badge>}</td>
                    <td className="small">{p.manager_name ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal open={open} title={t('new_project')} onClose={() => setOpen(false)}>
        {setup && (
          <form className="form" onSubmit={create}>
            <Alert>{formError}</Alert>
            <Field label={t('project_name')} error={fieldErrors.name}>{(id) => <Input id={id} required value={form.name} onChange={set('name')} />}</Field>
            <div className="form form-2">
              <Field label={t('project_type')}>{(id) => (
                <Select id={id} value={form.projectTypeId} onChange={set('projectTypeId')}>{setup.types.map((x) => <option key={x.id} value={x.id}>{L(x.name_ar, x.name_en)}</option>)}</Select>
              )}</Field>
              <Field label={t('branch')}>{(id) => (
                <Select id={id} value={form.branchId} onChange={set('branchId')}>{setup.branches.map((b) => <option key={b.id} value={b.id}>{b.code} · {L(b.name_ar, b.name_en)}</option>)}</Select>
              )}</Field>
              {clients.length > 0 && <Field label={t('client')}>{(id) => (
                <Select id={id} value={form.clientContactId} onChange={set('clientContactId')}>
                  <option value="">—</option>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              )}</Field>}
              <Field label={t('manager')}>{(id) => (
                <Select id={id} value={form.managerMembershipId} onChange={set('managerMembershipId')}>
                  <option value="">—</option>{members.map((m) => <option key={m.membership_id} value={m.membership_id}>{m.full_name}</option>)}
                </Select>
              )}</Field>
              <Field label={t('start_date')}>{(id) => <Input id={id} type="date" value={form.startDate} onChange={set('startDate')} />}</Field>
              <Field label={t('due_date')} error={fieldErrors.dueDate}>{(id) => <Input id={id} type="date" value={form.dueDate} min={form.startDate || undefined} onChange={set('dueDate')} />}</Field>
              <Field label={`${t('budget')} (SAR)`}>{(id) => <Input id={id} type="number" min={0} step="0.01" dir="ltr" value={form.budget} onChange={set('budget')} />}</Field>
              <Field label={t('site_city')}>{(id) => <Input id={id} value={form.siteCity} onChange={set('siteCity')} />}</Field>
            </div>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <Button variant="secondary" onClick={() => setOpen(false)}>{t('cancel')}</Button>
              <Button type="submit" disabled={!form.name.trim() || !form.branchId}>{t('create')}</Button>
            </div>
          </form>
        )}
      </Modal>
    </>
  );
}

export default ProjectsPage;
