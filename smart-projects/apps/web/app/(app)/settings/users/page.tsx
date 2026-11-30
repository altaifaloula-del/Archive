'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Icon } from '@/components/icons';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, roleLabel, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

interface Assignment { id: string; roleId: string; roleKey: string; nameAr: string; nameEn: string; scopeType: string; scopeId: string | null }
interface Member { membership_id: string; user_id: string; email: string; full_name: string; mfa_enabled: boolean; kind: string; is_active: boolean; roles: Assignment[] }
interface Role { id: string; key: string; name_ar: string; name_en: string; is_system: boolean }
interface Named { id: string; name_ar: string; name_en: string | null; code?: string }
type ScopeType = 'tenant' | 'company' | 'branch';

function ScopePicker({ value, onChange, companies, branches }:
  { value: { scopeType: ScopeType; scopeId: string }; onChange: (v: { scopeType: ScopeType; scopeId: string }) => void; companies: Named[]; branches: Named[] }) {
  const { t, locale } = useI18n();
  const targets = value.scopeType === 'company' ? companies : value.scopeType === 'branch' ? branches : [];
  const label = (x: Named) => `${x.code ? x.code + ' · ' : ''}${locale === 'ar' ? x.name_ar : x.name_en ?? x.name_ar}`;
  return (
    <div className="form form-2">
      <Field label={t('scope')}>{(id) => (
        <Select id={id} value={value.scopeType} onChange={(e) => {
          const st = e.target.value as ScopeType;
          const first = st === 'company' ? companies[0]?.id : st === 'branch' ? branches[0]?.id : '';
          onChange({ scopeType: st, scopeId: first ?? '' });
        }}>
          <option value="tenant">{t('scope_tenant')}</option>
          <option value="company">{t('scope_company')}</option>
          <option value="branch">{t('scope_branch')}</option>
        </Select>
      )}</Field>
      {value.scopeType !== 'tenant' && (
        <Field label={t('scope_target')}>{(id) => (
          <Select id={id} value={value.scopeId} onChange={(e) => onChange({ ...value, scopeId: e.target.value })}>
            {targets.map((x) => <option key={x.id} value={x.id}>{label(x)}</option>)}
          </Select>
        )}</Field>
      )}
    </div>
  );
}

export default function UsersPage() {
  const { t, locale } = useI18n();
  const { me, can } = useSession();
  const [rows, setRows] = useState<Member[] | null>(null);
  const [roles, setRoles] = useState<Role[]>([]);
  const [companies, setCompanies] = useState<Named[]>([]);
  const [branches, setBranches] = useState<Named[]>([]);
  const [error, setError] = useState('');
  const [inviteOpen, setInviteOpen] = useState(false);
  const [invite, setInvite] = useState({ email: '', fullName: '', roleId: '' });
  const [scope, setScope] = useState<{ scopeType: ScopeType; scopeId: string }>({ scopeType: 'tenant', scopeId: '' });
  const [formError, setFormError] = useState('');
  const [result, setResult] = useState<{ temporaryPassword?: string; existingAccount: boolean; email: string } | null>(null);
  const [roleFor, setRoleFor] = useState<Member | null>(null);
  const [newRole, setNewRole] = useState('');

  const load = useCallback(async () => {
    try {
      const [u, r, c, b] = await Promise.all([api<Member[]>('/users'), api<Role[]>('/roles'),
        api<Named[]>('/companies').catch(() => []), api<Named[]>('/branches').catch(() => [])]);
      setRows(u); setRoles(r); setCompanies(c); setBranches(b);
    } catch (e) { setError(errorText(e, t)); }
  }, [t]);
  useEffect(() => { void load(); }, [load]);

  const scopeBody = () => ({ scopeType: scope.scopeType, scopeId: scope.scopeType === 'tenant' ? null : scope.scopeId });
  const scopeText = (a: Assignment) => {
    if (a.scopeType === 'tenant') return '';
    const pool = a.scopeType === 'company' ? companies : branches;
    const x = pool.find((p) => p.id === a.scopeId);
    return x ? ` · ${locale === 'ar' ? x.name_ar : x.name_en ?? x.name_ar}` : ` · ${t(`scope_${a.scopeType}` as any)}`;
  };

  const doInvite = async (e: FormEvent) => {
    e.preventDefault(); setFormError('');
    try {
      const r = await api('/users', { method: 'POST', body: {
        email: invite.email, fullName: invite.fullName, ...(invite.roleId ? { role: { roleId: invite.roleId, ...scopeBody() } } : {}),
      } });
      setInviteOpen(false); setResult({ ...r, email: invite.email }); await load();
    } catch (err) { setFormError(errorText(err, t)); }
  };
  const addRole = async (e: FormEvent) => {
    e.preventDefault(); setFormError('');
    try {
      await api(`/users/${roleFor!.membership_id}/roles`, { method: 'POST', body: { roleId: newRole, ...scopeBody() } });
      setRoleFor(null); await load();
    } catch (err) { setFormError(errorText(err, t)); }
  };
  const removeRole = async (a: Assignment) => {
    try { await api(`/role-assignments/${a.id}`, { method: 'DELETE' }); await load(); } catch (err) { setError(errorText(err, t)); }
  };
  const setActive = async (m: Member, isActive: boolean) => {
    try { await api(`/users/${m.membership_id}`, { method: 'PATCH', body: { isActive } }); await load(); } catch (err) { setError(errorText(err, t)); }
  };
  const openInvite = () => { setInvite({ email: '', fullName: '', roleId: roles.find((r) => r.key === 'project_manager')?.id ?? '' }); setScope({ scopeType: 'tenant', scopeId: '' }); setFormError(''); setInviteOpen(true); };
  const editable = can('users.edit');

  return (
    <>
      <PageHeader title={t('users_title')} hint={t('users_hint')}
        actions={can('users.create') && <Button icon="plus" onClick={openInvite}>{t('invite_user')}</Button>} />
      <Alert>{error}</Alert>
      <Card>
        {!rows ? <Empty>{t('loading')}</Empty> : (
          <div className="table-wrap" tabIndex={0}>
            <table className="table">
              <thead><tr><th>{t('full_name')}</th><th>{t('email')}</th><th>{t('roles')}</th><th>{t('mfa')}</th><th>{t('status')}</th><th /></tr></thead>
              <tbody>
                {rows.map((m) => (
                  <tr key={m.membership_id}>
                    <td><strong>{m.full_name}</strong>{m.user_id === me.user.id && <span className="muted small"> ({t('you')})</span>}</td>
                    <td dir="ltr" className="ltr small">{m.email}</td>
                    <td>
                      <div className="chips">
                        {m.roles.map((a) => (
                          <span className="chip" key={a.id}>{roleLabel(a, locale)}{scopeText(a)}
                            {editable && <button type="button" aria-label={`${t('remove_role')}: ${roleLabel(a, locale)}`} onClick={() => removeRole(a)}><Icon name="x" size={12} /></button>}
                          </span>
                        ))}
                        {m.roles.length === 0 && <span className="muted small">{t('none')}</span>}
                      </div>
                    </td>
                    <td>{m.mfa_enabled ? <Badge tone="success">{t('yes')}</Badge> : <Badge>{t('no')}</Badge>}</td>
                    <td>{m.is_active ? <Badge tone="success">{t('active')}</Badge> : <Badge tone="danger">{t('inactive')}</Badge>}</td>
                    <td className="actions-cell">
                      {editable && (
                        <div className="row" style={{ justifyContent: 'flex-end' }}>
                          <Button variant="secondary" className="btn-sm" onClick={() => { setRoleFor(m); setNewRole(roles[0]?.id ?? ''); setScope({ scopeType: 'tenant', scopeId: '' }); setFormError(''); }}>{t('add_role')}</Button>
                          {m.user_id !== me.user.id && (m.is_active
                            ? <Button variant="danger" className="btn-sm" onClick={() => setActive(m, false)}>{t('deactivate')}</Button>
                            : <Button variant="secondary" className="btn-sm" onClick={() => setActive(m, true)}>{t('activate')}</Button>)}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal open={inviteOpen} title={t('invite_user')} onClose={() => setInviteOpen(false)}>
        <form className="form" onSubmit={doInvite}>
          <Alert>{formError}</Alert>
          <Field label={t('email')}>{(id) => <Input id={id} type="email" dir="ltr" required value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value.trim() })} />}</Field>
          <Field label={t('full_name')}>{(id) => <Input id={id} required value={invite.fullName} onChange={(e) => setInvite({ ...invite, fullName: e.target.value })} />}</Field>
          <Field label={t('role')}>{(id) => (
            <Select id={id} value={invite.roleId} onChange={(e) => setInvite({ ...invite, roleId: e.target.value })}>
              <option value="">{t('none')}</option>
              {roles.map((r) => <option key={r.id} value={r.id}>{roleLabel(r, locale)}</option>)}
            </Select>
          )}</Field>
          {invite.roleId && <ScopePicker value={scope} onChange={setScope} companies={companies} branches={branches} />}
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Button variant="secondary" onClick={() => setInviteOpen(false)}>{t('cancel')}</Button>
            <Button type="submit">{t('invite_user')}</Button>
          </div>
        </form>
      </Modal>

      <Modal open={!!roleFor} title={`${t('add_role')} — ${roleFor?.full_name ?? ''}`} onClose={() => setRoleFor(null)}>
        <form className="form" onSubmit={addRole}>
          <Alert>{formError}</Alert>
          <Field label={t('role')}>{(id) => (
            <Select id={id} value={newRole} onChange={(e) => setNewRole(e.target.value)}>
              {roles.map((r) => <option key={r.id} value={r.id}>{roleLabel(r, locale)}</option>)}
            </Select>
          )}</Field>
          <ScopePicker value={scope} onChange={setScope} companies={companies} branches={branches} />
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Button variant="secondary" onClick={() => setRoleFor(null)}>{t('cancel')}</Button>
            <Button type="submit">{t('save')}</Button>
          </div>
        </form>
      </Modal>

      <Modal open={!!result} title={result?.temporaryPassword ? t('temp_password_title') : t('saved')} onClose={() => setResult(null)}
        footer={<Button onClick={() => setResult(null)}>{t('close')}</Button>}>
        {result?.temporaryPassword ? (
          <div className="form">
            <p className="muted" style={{ margin: 0 }} dir="ltr">{result.email}</p>
            <div className="secret" data-testid="temp-password">{result.temporaryPassword}</div>
            <Alert tone="info">{t('temp_password_note')}</Alert>
          </div>
        ) : <Alert tone="info">{t('existing_account_note')}</Alert>}
      </Modal>
    </>
  );
}
