'use client';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Empty, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

interface Stage { key: string; name_ar: string; name_en: string }
interface Schema { properties?: Record<string, { title?: string; 'x-title-ar'?: string; type?: string; enum?: string[]; items?: { enum?: string[] } }> }
interface Template { key: string; name_ar: string; name_en: string; description_ar: string | null; description_en: string | null; default_stages: Stage[]; custom_fields_schema: Schema; enabled: boolean }
interface ProjectType { id: string; key: string; name_ar: string; name_en: string; default_stages: Stage[]; projects: number }

function Fields({ schema }: { schema: Schema }) {
  const { locale } = useI18n();
  const entries = Object.entries(schema.properties ?? {});
  if (!entries.length) return null;
  return (
    <ul className="fields-list">
      {entries.map(([k, f]) => {
        const options = f.enum ?? f.items?.enum;
        return (
          <li key={k}>{locale === 'ar' ? f['x-title-ar'] ?? f.title : f.title ?? k}
            <small dir="ltr">{options ? options.slice(0, 4).join(', ') + (options.length > 4 ? '…' : '') : f.type}</small></li>
        );
      })}
    </ul>
  );
}

export default function SectorsPage() {
  const { t, locale } = useI18n();
  const { can } = useSession();
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [types, setTypes] = useState<ProjectType[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const L = (ar: string | null, en: string | null) => (locale === 'ar' ? ar : en) ?? '';

  const load = useCallback(async () => {
    try {
      const [tp, pt] = await Promise.all([api<Template[]>('/sector-templates'), api<ProjectType[]>('/project-types')]);
      setTemplates(tp); setTypes(pt);
    } catch (e) { setError(errorText(e, t)); }
  }, [t]);
  useEffect(() => { void load(); }, [load]);

  const enable = async (key: string) => {
    setBusy(key); setError('');
    try { await api('/project-types/from-template', { method: 'POST', body: { templateKey: key } }); await load(); }
    catch (e) { setError(errorText(e, t)); } finally { setBusy(''); }
  };

  return (
    <>
      <PageHeader title={t('sectors_title')} hint={t('sectors_hint')} />
      <Alert>{error}</Alert>
      {!templates ? <Card><Empty>{t('loading')}</Empty></Card> : (
        <div className="stack">
          {templates.map((s) => (
            <Card key={s.key} className="sector">
              <div className="sector-head">
                <div>
                  <h3>{L(s.name_ar, s.name_en)}</h3>
                  <p className="muted" style={{ margin: '4px 0 0' }}>{L(s.description_ar, s.description_en)}</p>
                </div>
                {s.enabled ? <Badge tone="success">{t('enabled')}</Badge>
                  : can('settings.create') && <Button variant="primary" icon="check" disabled={busy === s.key} onClick={() => enable(s.key)}>{t('enable_sector')}</Button>}
              </div>
              <div>
                <h4 className="small muted" style={{ margin: '0 0 8px' }}>{t('stages')}</h4>
                <ol className="stages">{s.default_stages.map((st) => <li key={st.key}>{L(st.name_ar, st.name_en)}</li>)}</ol>
              </div>
              {Object.keys(s.custom_fields_schema.properties ?? {}).length > 0 && (
                <div>
                  <h4 className="small muted" style={{ margin: '0 0 8px' }}>{t('custom_fields')}</h4>
                  <Fields schema={s.custom_fields_schema} />
                </div>
              )}
            </Card>
          ))}
          <Card title={t('project_types')}>
            <div className="table-wrap" tabIndex={0}>
              <table className="table">
                <thead><tr><th>{t('name_ar')}</th><th>{t('name_en')}</th><th>{t('stages')}</th><th>{t('projects_count')}</th></tr></thead>
                <tbody>{types.map((p) => (
                  <tr key={p.id}><td><strong>{p.name_ar}</strong></td><td dir="ltr" className="ltr">{p.name_en}</td>
                    <td className="num">{p.default_stages.length}</td><td className="num">{p.projects}</td></tr>
                ))}</tbody>
              </table>
            </div>
          </Card>
        </div>
      )}
    </>
  );
}
