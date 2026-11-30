'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Empty, Input, Modal, PageHeader, Select, Tabs } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fill, fmtDate, TKey, useI18n } from '@/lib/i18n';

interface Doc { id: string; entity: string; project_id: string | null; project_code: string | null; project_name: string | null; category: string; title: string; filename: string;
  content_type: string; size_bytes: number; visible_to_portal: boolean; uploaded_via: string; version: number; versions: number; created_at: string; uploaded_by_name: string | null }
interface Hist { versions: { id: string; version: number; filename: string; size_bytes: number; sha256: string; created_at: string; uploaded_by_name: string | null; uploaded_via: string }[];
  events: { occurred_at: string; action: string; actor: string | null; title_before: string | null; title_after: string | null; shared_before: boolean | null; shared_after: boolean | null; version: string | null }[] }
type Cat = '' | 'contract' | 'design' | 'drawing' | 'photo' | 'invoice' | 'warranty' | 'other';
const CATS: Cat[] = ['', 'contract', 'design', 'drawing', 'photo', 'invoice', 'warranty', 'other'];

export default function DocumentsPage() {
  const { t, locale } = useI18n();
  const [cat, setCat] = useState<Cat>('');
  const [q, setQ] = useState('');
  const [projectId, setProjectId] = useState('');
  const [projects, setProjects] = useState<{ id: string; code: string; name: string }[]>([]);
  const [rows, setRows] = useState<Doc[] | null>(null);
  const [hist, setHist] = useState<{ doc: Doc; h: Hist } | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    const p = new URLSearchParams(Object.fromEntries(Object.entries({ category: cat, q, projectId }).filter(([, v]) => v)));
    return api<Doc[]>(`/documents?${p}`).then(setRows).catch((e) => setError(errorText(e, t)));
  }, [cat, q, projectId, t]);
  useEffect(() => { const h = setTimeout(() => void load(), 250); return () => clearTimeout(h); }, [load]);
  useEffect(() => { api<{ id: string; code: string; name: string }[]>('/projects').then(setProjects).catch(() => undefined); }, []);
  const openHistory = async (doc: Doc) => { try { setHist({ doc, h: await api<Hist>(`/files/${doc.id}/history`) }); } catch (e) { setError(errorText(e, t)); } };
  const describe = (e: Hist['events'][number]) => {
    const parts = [t(`ev_${e.action}` as TKey)];
    if (e.action === 'update' && e.shared_before !== e.shared_after) parts.push(e.shared_after ? t('ev_shared') : t('ev_unshared'));
    if (e.action === 'update' && e.title_before !== e.title_after) parts.push(`${t('ev_renamed')}: «${e.title_before}» → «${e.title_after}»`);
    if (e.version) parts.push(`v${e.version}`);
    return parts.join(' — ');
  };
  return (
    <>
      <PageHeader title={t('dc_title')} hint={t('dc_hint')} />
      <Alert>{error}</Alert>
      <Tabs<Cat> value={cat} onChange={setCat} tabs={CATS.map((c) => ({ key: c, label: c === '' ? t('dc_all') : c === 'contract' ? t('dc_contracts') : t(`dc_${c}` as TKey) }))} />
      <Card>
        <div className="toolbar">
          <Input aria-label={t('dc_search')} placeholder={t('dc_search')} value={q} onChange={(e) => setQ(e.target.value)} />
          <Select aria-label={t('rp_project')} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">{t('rp_project')}: {t('all')}</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.code} — {p.name}</option>)}</Select>
        </div>
        {!rows ? <Empty>{t('loading')}</Empty> : !rows.length ? <Empty>{t('doc_none')}</Empty> : <div className="table-wrap" tabIndex={0}><table className="table">
          <thead><tr><th>{t('doc_name')}</th><th>{t('rp_project')}</th><th>{t('doc_category')}</th><th>{t('doc_version')}</th><th>{t('status')}</th><th>{t('created_at')}</th><th /></tr></thead>
          <tbody>{rows.map((d) => <tr key={d.id} data-doc={d.title}>
            <td><a href={`/api/files/${d.id}`} target="_blank" rel="noreferrer">{d.title}</a><div className="small muted"><bdi dir="ltr">{d.filename}</bdi> · {Math.ceil(d.size_bytes / 1024)} KB</div></td>
            <td>{d.project_id ? <Link href={`/projects/${d.project_id}`}><bdi dir="ltr">{d.project_code}</bdi> · {d.project_name}</Link> : '—'}</td>
            <td>{t(`dc_${d.category}` as TKey)}</td>
            <td className="num">v{d.version}{d.versions > 1 && <div className="small muted">{fill(t('dc_versions'), { n: d.versions })}</div>}</td>
            <td><Badge tone={d.visible_to_portal ? 'gold' : 'neutral'}>{d.visible_to_portal ? t('doc_visible') : t('doc_hidden')}</Badge></td>
            <td className="small">{fmtDate(d.created_at, locale)}<div className="muted">{d.uploaded_via === 'portal' ? t('mt_source_portal') : d.uploaded_by_name}</div></td>
            <td><Button className="btn-sm" variant="secondary" icon="history" onClick={() => openHistory(d)}>{t('dc_history')}</Button></td>
          </tr>)}</tbody></table></div>}
      </Card>
      <Modal open={!!hist} title={hist ? `${t('dc_history')} — ${hist.doc.title}` : ''} onClose={() => setHist(null)}>
        {hist && <>
          <h3 className="small">{t('dc_all_versions')}</h3>
          <ul className="history-list">{hist.h.versions.map((v) => <li key={v.id}><a href={`/api/files/${v.id}`} target="_blank" rel="noreferrer">v{v.version} · <bdi dir="ltr">{v.filename}</bdi></a>
            <span className="small muted"> — {fmtDate(v.created_at, locale)} · {v.uploaded_by_name ?? t('mt_source_portal')} · SHA-256 <bdi dir="ltr" className="mono">{v.sha256.slice(0, 12)}…</bdi></span></li>)}</ul>
          <h3 className="small" style={{ marginTop: 14 }}>{t('dc_events')}</h3>
          <ul className="history-list" data-testid="doc-events">{hist.h.events.map((e, i) => <li key={i}>{describe(e)} <span className="small muted">— {e.actor ?? '—'} · {fmtDate(e.occurred_at, locale)}</span></li>)}</ul>
        </>}
      </Modal>
    </>
  );
}
