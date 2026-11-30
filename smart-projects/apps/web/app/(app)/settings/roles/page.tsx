'use client';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, moduleLabels, roleLabel, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

interface Role { id: string; key: string; name_ar: string; name_en: string; is_system: boolean; permissions: string[]; assignments: number }
const ACTIONS = ['view', 'create', 'edit', 'delete', 'approve', 'export'] as const;

export default function RolesPage() {
  const { t, locale } = useI18n();
  const { can } = useSession();
  const [roles, setRoles] = useState<Role[] | null>(null);
  const [catalogue, setCatalogue] = useState<{ key: string; module: string; action: string }[]>([]);
  const [selected, setSelected] = useState<string>('');
  const [draft, setDraft] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ key: '', nameAr: '', nameEn: '', copyFrom: '' });
  const [formError, setFormError] = useState('');

  const load = useCallback(async (keep?: string) => {
    try {
      const [r, c] = await Promise.all([api<Role[]>('/roles'), api<any[]>('/permissions')]);
      setRoles(r); setCatalogue(c);
      const sel = r.find((x) => x.id === keep) ?? r[0];
      if (sel) { setSelected(sel.id); setDraft(new Set(sel.permissions)); }
    } catch (e) { setError(errorText(e, t)); }
  }, [t]);
  useEffect(() => { void load(); }, [load]);

  const role = roles?.find((r) => r.id === selected);
  const modules = useMemo(() => [...new Set(catalogue.map((p) => p.module))], [catalogue]);
  const editable = !!role && !role.is_system && can('roles.edit');
  const dirty = !!role && (role.permissions.length !== draft.size || role.permissions.some((p) => !draft.has(p)));

  const pick = (r: Role) => { setSelected(r.id); setDraft(new Set(r.permissions)); setMsg(''); setError(''); };
  const toggle = (key: string) => { const d = new Set(draft); if (d.has(key)) d.delete(key); else d.add(key); setDraft(d); };
  const save = async () => {
    try { await api(`/roles/${role!.id}/permissions`, { method: 'PUT', body: { permissions: [...draft] } }); setMsg(t('saved')); await load(role!.id); }
    catch (e) { setError(errorText(e, t)); }
  };
  const remove = async () => {
    if (!confirm(t('confirm_delete'))) return;
    try { await api(`/roles/${role!.id}`, { method: 'DELETE' }); await load(); } catch (e) { setError(errorText(e, t)); }
  };
  const create = async (e: FormEvent) => {
    e.preventDefault(); setFormError('');
    const base = roles?.find((r) => r.id === form.copyFrom);
    try {
      const r = await api<Role>('/roles', { method: 'POST', body: { key: form.key, nameAr: form.nameAr, nameEn: form.nameEn, permissions: base?.permissions ?? [] } });
      setCreating(false); await load(r.id);
    } catch (err) { setFormError(errorText(err, t)); }
  };

  return (
    <>
      <PageHeader title={t('roles_title')} hint={t('roles_hint')}
        actions={can('roles.create') && <Button icon="plus" onClick={() => { setForm({ key: '', nameAr: '', nameEn: '', copyFrom: '' }); setFormError(''); setCreating(true); }}>{t('new_role')}</Button>} />
      <Alert>{error}</Alert>
      {!roles ? <Card><Empty>{t('loading')}</Empty></Card> : (
        <div className="grid" style={{ gridTemplateColumns: 'minmax(220px, 300px) minmax(0, 1fr)', alignItems: 'start' }} data-layout="roles">
          <Card>
            <div className="tenant-list" role="listbox" aria-label={t('roles')}>
              {roles.map((r) => (
                <button key={r.id} type="button" role="option" aria-selected={r.id === selected} onClick={() => pick(r)}
                  style={r.id === selected ? { borderColor: 'var(--navy-900)', background: 'var(--navy-100)' } : undefined}>
                  <div className="spread"><span>{roleLabel(r, locale)}</span>
                    <Badge tone={r.is_system ? 'navy' : 'gold'}>{r.is_system ? t('system_role') : t('custom_role')}</Badge></div>
                  <div className="muted small" style={{ fontWeight: 400 }}>{r.permissions.length} {t('permissions')} · {r.assignments} {t('assignments')}</div>
                </button>
              ))}
            </div>
          </Card>
          {role && (
            <Card title={roleLabel(role, locale)} actions={editable && (
              <div className="row">
                {can('roles.delete') && <Button variant="danger" className="btn-sm" onClick={remove}>{t('delete')}</Button>}
                <Button className="btn-sm" disabled={!dirty} onClick={save}>{t('save')}</Button>
              </div>)}>
              <Alert tone="success">{msg}</Alert>
              <div className="table-wrap" tabIndex={0}>
                <table className="table matrix">
                  <thead><tr><th>{t('module')}</th>{ACTIONS.map((a) => <th key={a}>{t(`act_${a}` as TKey)}</th>)}</tr></thead>
                  <tbody>
                    {modules.map((m) => (
                      <tr key={m}>
                        <td>{moduleLabels[m]?.[locale === 'ar' ? 0 : 1] ?? m}</td>
                        {ACTIONS.map((a) => {
                          const key = `${m}.${a}`;
                          return (
                            <td key={a}>
                              <input type="checkbox" checked={draft.has(key)} disabled={!editable} onChange={() => toggle(key)}
                                aria-label={`${moduleLabels[m]?.[locale === 'ar' ? 0 : 1] ?? m} — ${t(`act_${a}` as TKey)}`} />
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </div>
      )}

      <Modal open={creating} title={t('new_role')} onClose={() => setCreating(false)}>
        <form className="form" onSubmit={create}>
          <Alert>{formError}</Alert>
          <Field label={t('name_ar')}>{(id) => <Input id={id} dir="rtl" required value={form.nameAr} onChange={(e) => setForm({ ...form, nameAr: e.target.value })} />}</Field>
          <Field label={t('name_en')}>{(id) => <Input id={id} dir="ltr" required value={form.nameEn}
            onChange={(e) => setForm({ ...form, nameEn: e.target.value, key: form.key || '' })} />}</Field>
          <Field label={t('role_key')} hint="curtain_tailor">{(id) => <Input id={id} dir="ltr" required pattern="[a-z][a-z0-9_]{2,40}" value={form.key}
            onChange={(e) => setForm({ ...form, key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} />}</Field>
          <Field label={`${t('permissions')} (${t('optional')})`}>{(id) => (
            <Select id={id} value={form.copyFrom} onChange={(e) => setForm({ ...form, copyFrom: e.target.value })}>
              <option value="">{t('none')}</option>
              {roles?.map((r) => <option key={r.id} value={r.id}>{roleLabel(r, locale)}</option>)}
            </Select>
          )}</Field>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Button variant="secondary" onClick={() => setCreating(false)}>{t('cancel')}</Button>
            <Button type="submit">{t('create')}</Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
