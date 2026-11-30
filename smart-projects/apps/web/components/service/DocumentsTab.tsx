'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { uploadPhoto } from '@/lib/image';
import { errorText, fmtDate, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

interface F { id: string; entity: string; category: string; title: string; filename: string; content_type: string; size_bytes: number; visible_to_portal: boolean;
  uploaded_via: string; document_key: string; version: number; latest: boolean; created_at: string; uploaded_by_name: string | null }
const CATS = ['contract', 'design', 'drawing', 'photo', 'quotation', 'invoice', 'warranty', 'other'] as const;

export function DocumentsTab({ projectId }: { projectId: string }) {
  const { t, locale } = useI18n();
  const { canAny } = useSession();
  const [rows, setRows] = useState<F[] | null>(null);
  const [error, setError] = useState('');
  const [up, setUp] = useState<{ title: string; category: string; visible: boolean; replaces: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const load = useCallback(() => api<F[]>(`/projects/${projectId}/files`).then(setRows).catch((e) => setError(errorText(e, t))), [projectId, t]);
  useEffect(() => { void load(); }, [load]);
  const upload = async () => {
    const file = fileRef.current?.files?.[0]; if (!file || !up) return;
    setBusy(true); setError('');
    try {
      await uploadPhoto(`/projects/${projectId}/files`, file, { title: up.title || file.name, category: up.category, visibleToPortal: String(up.visible), ...(up.replaces ? { replaces: up.replaces } : {}) });
      setUp(null); await load();
    } catch (e) { setError(errorText(e, t)); setUp(null); } finally { setBusy(false); }
  };
  const patch = async (id: string, body: object) => { try { await api(`/files/${id}`, { method: 'PATCH', body }); await load(); } catch (e) { setError(errorText(e, t)); } };
  const del = async (id: string) => { if (!confirm(t('confirm_delete'))) return; try { await api(`/files/${id}`, { method: 'DELETE' }); await load(); } catch (e) { setError(errorText(e, t)); } };
  const latest = rows?.filter((r) => r.latest) ?? [];
  const older = (key: string) => rows?.filter((r) => r.document_key === key && !r.latest) ?? [];
  return (
    <Card title={t('doc_title')} actions={canAny('documents.create') && <Button className="btn-sm" icon="plus" onClick={() => setUp({ title: '', category: 'contract', visible: false, replaces: null })}>{t('doc_upload')}</Button>}>
      <p className="small muted">{t('doc_hint')}</p>
      <Alert>{error}</Alert>
      {!rows ? <Empty>{t('loading')}</Empty> : !latest.length ? <Empty>{t('doc_none')}</Empty> : (
        <div className="table-wrap" tabIndex={0}><table className="table">
          <thead><tr><th>{t('doc_name')}</th><th>{t('doc_category')}</th><th>{t('doc_version')}</th><th>{t('status')}</th><th>{t('created_at')}</th><th /></tr></thead>
          <tbody>{latest.map((f) => (
            <tr key={f.id}>
              <td><a href={`/api/files/${f.id}`} target="_blank" rel="noreferrer">{f.title}</a><div className="small muted"><bdi dir="ltr">{f.filename}</bdi> · {Math.ceil(f.size_bytes / 1024)} KB</div>
                {older(f.document_key).map((o) => <div key={o.id} className="small"><a href={`/api/files/${o.id}`} target="_blank" rel="noreferrer">v{o.version}</a> · {fmtDate(o.created_at, locale)}</div>)}</td>
              <td>{t(`dc_${f.category}` as TKey)}</td>
              <td className="num">v{f.version}</td>
              <td>{canAny('documents.edit') && f.entity === 'project'
                ? <label className="row small"><input type="checkbox" checked={f.visible_to_portal} onChange={(e) => patch(f.id, { visibleToPortal: e.target.checked })} /> {t('doc_visible')}</label>
                : <Badge tone={f.visible_to_portal ? 'gold' : 'neutral'}>{f.visible_to_portal ? t('doc_visible') : t('doc_hidden')}</Badge>}</td>
              <td className="small">{fmtDate(f.created_at, locale)}<div className="muted">{f.uploaded_via === 'portal' ? t('mt_source_portal') : f.uploaded_by_name}</div></td>
              <td className="row-actions">
                {f.entity === 'project' && canAny('documents.create') && <Button className="btn-sm" variant="secondary" onClick={() => setUp({ title: f.title, category: f.category, visible: f.visible_to_portal, replaces: f.id })}>{t('doc_new_version')}</Button>}
                {f.entity === 'project' && canAny('documents.delete') && <Button className="btn-sm" variant="danger" onClick={() => del(f.id)}>{t('delete')}</Button>}
              </td>
            </tr>))}</tbody>
        </table></div>)}
      <Modal open={!!up} title={up?.replaces ? t('doc_new_version') : t('doc_upload')} onClose={() => setUp(null)}
        footer={<><Button variant="secondary" onClick={() => setUp(null)}>{t('cancel')}</Button><Button onClick={upload} disabled={busy}>{t('doc_upload')}</Button></>}>
        {up && <>
          <Field label={t('doc_file')}>{(id) => <input id={id} ref={fileRef} type="file" accept="application/pdf,image/jpeg,image/png,image/webp" />}</Field>
          <Field label={t('doc_name')}>{(id) => <Input id={id} value={up.title} onChange={(e) => setUp({ ...up, title: e.target.value })} />}</Field>
          <Field label={t('doc_category')}>{(id) => <Select id={id} value={up.category} onChange={(e) => setUp({ ...up, category: e.target.value })}>
            {CATS.map((c) => <option key={c} value={c}>{t(`dc_${c}` as TKey)}</option>)}</Select>}</Field>
          <label className="row small"><input type="checkbox" checked={up.visible} onChange={(e) => setUp({ ...up, visible: e.target.checked })} /> {t('doc_visible')}</label>
        </>}
      </Modal>
    </Card>
  );
}
