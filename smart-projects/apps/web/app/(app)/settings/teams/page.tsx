'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Team } from '@/components/exec/common';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

type Form = { id?: string; name: string; kind: 'installation' | 'workshop'; color: string; isActive: boolean; leaderMembershipId: string; memberIds: string[] };
type Item = { label: string; required: boolean };

export default function TeamsPage() {
  const { t } = useI18n();
  const { can } = useSession();
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [members, setMembers] = useState<{ membership_id: string; full_name: string }[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [checklist, setChecklist] = useState<Item[] | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [formErr, setFormErr] = useState('');
  const load = useCallback(() => api<Team[]>('/teams').then(setTeams).catch((e) => setError(errorText(e, t))), [t]);
  useEffect(() => {
    void load();
    api<any[]>('/lookup/members').then(setMembers).catch(() => undefined);
    api<{ checklist: Item[] }>('/execution-settings').then((s) => setChecklist(s.checklist)).catch(() => undefined);
  }, [load]);

  const save = async (e: FormEvent) => {
    e.preventDefault(); if (!form) return; setFormErr('');
    const body = { name: form.name, kind: form.kind, color: form.color, isActive: form.isActive, leaderMembershipId: form.leaderMembershipId || null, memberIds: form.memberIds };
    try { if (form.id) await api(`/teams/${form.id}`, { method: 'PATCH', body }); else await api('/teams', { method: 'POST', body }); setForm(null); await load(); }
    catch (err) { setFormErr(errorText(err, t)); }
  };
  const saveChecklist = async () => {
    setError(''); setMsg('');
    try { await api('/execution-settings', { method: 'PUT', body: { checklist: checklist!.filter((i) => i.label.trim()) } }); setMsg(t('q_saved')); }
    catch (err) { setError(errorText(err, t)); }
  };

  return (
    <>
      <PageHeader title={t('teams_title')} hint={t('teams_hint')}
        actions={can('execution.create') && <Button icon="plus" onClick={() => { setFormErr(''); setForm({ name: '', kind: 'installation', color: '#1C3560', isActive: true, leaderMembershipId: '', memberIds: [] }); }}>{t('team_add')}</Button>} />
      <Alert>{error}</Alert>
      {msg && <Alert tone="success">{msg}</Alert>}
      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <Card>
          {!teams ? <Empty>{t('loading')}</Empty> : !teams.length ? <Empty>{t('teams_hint')}</Empty> : (
            <ul className="team-list">{teams.map((x) => (
              <li key={x.id}>
                <div className="spread"><span><span className="team-dot" style={{ background: x.color }} /><strong>{x.name}</strong> <Badge tone="neutral">{t(`tk_${x.kind}` as TKey)}</Badge>
                  {!x.is_active && <Badge tone="danger">{t('inactive')}</Badge>}</span>
                  {can('execution.edit') && <Button className="btn-sm" variant="ghost" onClick={() => { setFormErr('');
                    setForm({ id: x.id, name: x.name, kind: x.kind, color: x.color, isActive: x.is_active, leaderMembershipId: x.leader_membership_id ?? '', memberIds: x.members.map((m) => m.membership_id) }); }}>{t('edit')}</Button>}</div>
                <div className="small muted">{x.members.map((m) => m.full_name).join('، ') || '—'}</div>
              </li>))}</ul>
          )}
        </Card>
        <Card title={t('checklist_template')}>
          <p className="small muted" style={{ marginTop: 0 }}>{t('checklist_template_hint')}</p>
          {checklist && <>
            <ul className="template-list">{checklist.map((it, i) => (
              <li key={i} className="row">
                <Input aria-label={`${t('checklist_template')} ${i + 1}`} value={it.label} disabled={!can('settings.edit')}
                  onChange={(e) => setChecklist(checklist.map((x, k) => (k === i ? { ...x, label: e.target.value } : x)))} />
                <label className="row small"><input type="checkbox" checked={it.required} disabled={!can('settings.edit')}
                  onChange={(e) => setChecklist(checklist.map((x, k) => (k === i ? { ...x, required: e.target.checked } : x)))} />{t('ins_required')}</label>
                {can('settings.edit') && <Button className="btn-sm" variant="ghost" onClick={() => setChecklist(checklist.filter((_, k) => k !== i))}>{t('delete')}</Button>}
              </li>))}</ul>
            {can('settings.edit') && <div className="row">
              <Button className="btn-sm" variant="secondary" icon="plus" onClick={() => setChecklist([...checklist, { label: '', required: true }])}>{t('checklist_add')}</Button>
              <Button className="btn-sm" onClick={saveChecklist}>{t('save')}</Button></div>}
          </>}
        </Card>
      </div>
      <Modal open={!!form} title={form?.id ? t('edit') : t('team_add')} onClose={() => setForm(null)}
        footer={<><Button variant="secondary" onClick={() => setForm(null)}>{t('cancel')}</Button><Button type="submit" form="team-form">{t('save')}</Button></>}>
        {form && <form id="team-form" onSubmit={save}>
          <Alert>{formErr}</Alert>
          <Field label={t('team_name')}>{(id) => <Input id={id} required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
          <div className="grid grid-3">
            <Field label={t('team_kind')}>{(id) => <Select id={id} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as Form['kind'] })}>
              <option value="installation">{t('tk_installation')}</option><option value="workshop">{t('tk_workshop')}</option></Select>}</Field>
            <Field label={t('team_color')}>{(id) => <Input id={id} type="color" value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })} />}</Field>
            <Field label={t('team_leader')}>{(id) => <Select id={id} value={form.leaderMembershipId} onChange={(e) => setForm({ ...form, leaderMembershipId: e.target.value })}>
              <option value="">—</option>{members.map((m) => <option key={m.membership_id} value={m.membership_id}>{m.full_name}</option>)}</Select>}</Field>
          </div>
          <fieldset className="check-list"><legend>{t('ins_members')}</legend>
            {members.map((m) => <label key={m.membership_id} className="row"><input type="checkbox" checked={form.memberIds.includes(m.membership_id)}
              onChange={(e) => setForm({ ...form, memberIds: e.target.checked ? [...form.memberIds, m.membership_id] : form.memberIds.filter((x) => x !== m.membership_id) })} />{m.full_name}</label>)}
          </fieldset>
          <label className="row"><input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} />{t('active')}</label>
        </form>}
      </Modal>
    </>
  );
}
