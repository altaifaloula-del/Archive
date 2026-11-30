'use client';
import { Fragment, useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Empty, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { actionLabels, errorText, fmtDate, moduleLabels, useI18n } from '@/lib/i18n';

interface Entry { id: number; occurred_at: string; actor_kind: string; actor_name: string | null; action: string; entity: string; entity_id: string | null; before: unknown; after: unknown }
const ENTITIES = ['users', 'memberships', 'role_assignments', 'roles', 'role_permissions', 'companies', 'branches', 'project_types', 'projects', 'tenants'];

export default function AuditPage() {
  const { t, locale } = useI18n();
  const [items, setItems] = useState<Entry[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [entity, setEntity] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const [error, setError] = useState('');
  const L = (pair: [string, string] | undefined, fb: string) => (pair ? pair[locale === 'ar' ? 0 : 1] : fb);

  const fetchPage = useCallback(async (before?: number) => {
    const qs = new URLSearchParams({ limit: '50', ...(entity ? { entity } : {}), ...(before ? { before: String(before) } : {}) });
    const r = await api<{ items: Entry[]; next: number | null }>(`/audit-log?${qs}`);
    setItems((prev) => (before && prev ? [...prev, ...r.items] : r.items));
    setNext(r.next);
  }, [entity]);
  useEffect(() => { fetchPage().catch((e) => setError(errorText(e, t))); }, [fetchPage, t]);

  return (
    <>
      <PageHeader title={t('audit_title')} hint={t('audit_hint')} actions={
        <Select aria-label={t('entity')} value={entity} onChange={(e) => setEntity(e.target.value)} style={{ minWidth: 200 }}>
          <option value="">{t('all_entities')}</option>
          {ENTITIES.map((e) => <option key={e} value={e}>{L(moduleLabels[e], e)}</option>)}
        </Select>} />
      <Alert>{error}</Alert>
      <Card>
        {!items ? <Empty>{t('loading')}</Empty> : items.length === 0 ? <Empty>{t('none')}</Empty> : (
          <div className="table-wrap" tabIndex={0}>
            <table className="table">
              <thead><tr><th>{t('when')}</th><th>{t('actor')}</th><th>{t('action')}</th><th>{t('entity')}</th><th /></tr></thead>
              <tbody>
                {items.map((a) => (
                  <Fragment key={a.id}>
                    <tr>
                      <td className="small num">{fmtDate(a.occurred_at, locale)}</td>
                      <td>{a.actor_name ?? <Badge>{a.actor_kind === 'system' ? t('system') : a.actor_kind}</Badge>}</td>
                      <td><Badge tone={a.action === 'delete' ? 'danger' : a.action === 'insert' ? 'success' : 'neutral'}>{L(actionLabels[a.action], a.action)}</Badge></td>
                      <td>{L(moduleLabels[a.entity], a.entity)}</td>
                      <td className="actions-cell">{(a.before != null || a.after != null) && (
                        <Button variant="ghost" className="btn-sm" aria-expanded={open === a.id} onClick={() => setOpen(open === a.id ? null : a.id)}>{t('details')}</Button>)}</td>
                    </tr>
                    {open === a.id && (
                      <tr><td colSpan={5}>
                        <pre className="secret" style={{ fontSize: 12, whiteSpace: 'pre-wrap', margin: 0 }}>{JSON.stringify({ before: a.before, after: a.after }, null, 2)}</pre>
                      </td></tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {next && <div className="row" style={{ justifyContent: 'center', marginTop: 12 }}>
          <Button variant="secondary" onClick={() => fetchPage(next).catch((e) => setError(errorText(e, t)))}>{t('load_more')}</Button></div>}
      </Card>
    </>
  );
}
