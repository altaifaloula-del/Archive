'use client';
import { useState } from 'react';
import { Alert, Button, Field, Input, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, useI18n } from '@/lib/i18n';
import { SectorSchema } from '@/lib/types';

/** Form generated from the sector's field schema (enum → select, list → chips, number, yes/no). */
export function SectorFields({ projectId, schema, values, editable, onSaved }:
  { projectId: string; schema: SectorSchema; values: Record<string, unknown>; editable: boolean; onSaved: () => void }) {
  const { t, locale } = useI18n();
  const [draft, setDraft] = useState<Record<string, unknown>>(values);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const [issues, setIssues] = useState<Record<string, string>>({});
  const props = Object.entries(schema.properties ?? {});
  if (!props.length) return null;

  const labels = schema['x-option-labels'] ?? {};
  const opt = (v: string) => labels[v]?.[locale === 'ar' ? 0 : 1] ?? v;
  const title = (f: { title?: string; 'x-title-ar'?: string }, k: string) => (locale === 'ar' ? f['x-title-ar'] ?? f.title : f.title) ?? k;
  const set = (k: string, v: unknown) => setDraft({ ...draft, [k]: v });
  const dirty = JSON.stringify(draft) !== JSON.stringify(values);

  const save = async () => {
    setMsg({}); setIssues({});
    // Drop empty values so optional fields stay unset rather than stored as "".
    const clean = Object.fromEntries(Object.entries(draft).filter(([, v]) => v !== '' && v !== undefined && !(Array.isArray(v) && !v.length)));
    try { await api(`/projects/${projectId}`, { method: 'PATCH', body: { customFields: clean } }); setMsg({ ok: t('saved') }); onSaved(); }
    catch (e: any) {
      setMsg({ err: errorText(e, t) });
      setIssues(Object.fromEntries((e.body?.issues ?? []).map((i: any) => [String(i.path).replace('customFields.', ''), i.message])));
    }
  };

  return (
    <div className="form">
      <Alert>{msg.err}</Alert><Alert tone="success">{msg.ok}</Alert>
      <div className="form form-2">
        {props.map(([k, f]) => {
          const v = draft[k];
          if (f.type === 'array' && f.items?.enum) {
            const list = Array.isArray(v) ? (v as string[]) : [];
            return (
              <fieldset key={k} className="field chip-field" disabled={!editable} style={{ gridColumn: '1 / -1' }}>
                <legend>{title(f, k)}</legend>
                <div className="chips">
                  {f.items.enum.map((o) => (
                    <label key={o} className={`chip-toggle ${list.includes(o) ? 'on' : ''}`}>
                      <input type="checkbox" checked={list.includes(o)} onChange={(e) => set(k, e.target.checked ? [...list, o] : list.filter((x) => x !== o))} />
                      {opt(o)}
                    </label>
                  ))}
                </div>
              </fieldset>
            );
          }
          return (
            <Field key={k} label={title(f, k)} error={issues[k]}>{(id) =>
              f.type === 'boolean' ? (
                <Select id={id} disabled={!editable} value={v === true ? 'yes' : v === false ? 'no' : ''}
                  onChange={(e) => set(k, e.target.value === '' ? undefined : e.target.value === 'yes')}>
                  <option value="">—</option><option value="yes">{t('yes')}</option><option value="no">{t('no')}</option>
                </Select>
              ) : f.enum ? (
                <Select id={id} disabled={!editable} value={(v as string) ?? ''} onChange={(e) => set(k, e.target.value || undefined)}>
                  <option value="">—</option>{f.enum.map((o) => <option key={o} value={o}>{opt(o)}</option>)}
                </Select>
              ) : (
                <Input id={id} disabled={!editable} type="number" dir="ltr" min={f.minimum} max={f.maximum} step={f.type === 'integer' ? 1 : 0.1}
                  placeholder={f.default !== undefined ? String(f.default) : undefined}
                  value={v === undefined || v === null ? '' : String(v)} onChange={(e) => set(k, e.target.value === '' ? undefined : Number(e.target.value))} />
              )}
            </Field>
          );
        })}
      </div>
      {editable && <div><Button disabled={!dirty} onClick={save}>{t('save')}</Button></div>}
    </div>
  );
}
