'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { SEV_TONE } from '@/components/ai/Findings';
import { Alert, Badge, Button, Card, Empty, Field, Modal, PageHeader, Tabs, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDate, TKey, useI18n } from '@/lib/i18n';

interface Req { id: string; number: string; agent_key: string; action: string; required_permission: string; project_id: string | null; project_code: string | null; project_name: string | null;
  payload: Record<string, any>; status: string; requested_at: string; decided_at: string | null; decision_note: string | null; decided_by_name: string | null; result: Record<string, any> | null;
  severity: 'critical' | 'warning' | 'info' | null; title_ar: string | null; title_en: string | null; detail_ar: string | null; detail_en: string | null; can_decide: boolean }
type St = 'pending' | 'executed' | 'rejected' | 'cancelled';

function describe(r: Req, t: (k: TKey) => string) {
  const p = r.payload;
  if (r.action === 'create_task') return `«${p.title}»`;
  if (r.action === 'draft_reorder_po') return `${p.lines?.length ?? 0} × ${t('po_qty')} ${p.lines?.map((l: any) => l.quantity).join(', ')}`;
  return `«${String(p.body ?? '').slice(0, 200)}»`;
}
const link = (r: Req) => r.result?.entity === 'tasks' ? `/projects/${r.result.projectId}` : r.result?.entity === 'purchase_orders' ? `/purchase-orders/${r.result.id}`
  : r.result?.entity === 'portal_messages' ? `/messages?contact=${r.result.contactId}` : null;

export default function ApprovalsPage() {
  const { t, locale } = useI18n();
  const [st, setSt] = useState<St>('pending');
  const [rows, setRows] = useState<Req[] | null>(null);
  const [error, setError] = useState('');
  const [dec, setDec] = useState<{ r: Req; kind: 'approve' | 'reject'; note: string } | null>(null);
  const load = useCallback(() => api<Req[]>(`/approvals?status=${st}`).then(setRows).catch((e) => setError(errorText(e, t))), [st, t]);
  useEffect(() => { setRows(null); void load(); }, [load]);
  const decide = async () => {
    if (!dec) return; setError('');
    try { await api(`/approvals/${dec.r.id}/${dec.kind}`, { method: 'POST', body: { note: dec.note || (dec.kind === 'approve' ? null : '') } }); setDec(null); await load(); }
    catch (e) { setError(errorText(e, t)); setDec(null); }
  };
  return (
    <>
      <PageHeader title={t('ap_title')} hint={t('ap_hint')} />
      <Alert>{error}</Alert>
      <Tabs<St> value={st} onChange={setSt} tabs={(['pending', 'executed', 'rejected', 'cancelled'] as St[]).map((k) => ({ key: k, label: t(`aps_${k}` as TKey) }))} />
      <Card>{!rows ? <Empty>{t('loading')}</Empty> : !rows.length ? <Empty>{t('ap_none')}</Empty> : <ul className="findings">{rows.map((r) => (
        <li key={r.id} id={r.id} className={`finding sev-${r.severity ?? 'info'}`} data-request={r.number}>
          <div className="spread"><div className="row"><bdi dir="ltr" className="small muted">{r.number}</bdi>
            <strong>{t(`act_${r.action}` as TKey)}</strong>{r.severity && <Badge tone={SEV_TONE[r.severity]}>{t(`sev_${r.severity}` as TKey)}</Badge>}
            {r.project_id && <Link className="small" href={`/projects/${r.project_id}`}><bdi dir="ltr">{r.project_code}</bdi> · {r.project_name}</Link>}</div>
            <span className="small muted">{fmtDate(r.requested_at, locale)}</span></div>
          {r.title_ar && <p className="small muted">{locale === 'ar' ? r.title_ar : r.title_en} — {locale === 'ar' ? r.detail_ar : r.detail_en}</p>}
          <p className="finding-detail">{describe(r, t)}</p>
          <div className="spread finding-foot">
            <span className="small muted">{r.status !== 'pending' ? `${t(`aps_${r.status}` as TKey)}${r.decided_by_name ? ` · ${r.decided_by_name}` : ''}${r.decision_note ? ` — ${r.decision_note}` : ''}` : <bdi dir="ltr">{r.required_permission}</bdi>}
              {r.result && link(r) && <> · <Link href={link(r)!}>{t('ap_result')}: {t('ap_open_result')}</Link></>}</span>
            {r.status === 'pending' && (r.can_decide ? <div className="row">
              <Button className="btn-sm" variant="secondary" onClick={() => setDec({ r, kind: 'reject', note: '' })}>{t('ap_reject')}</Button>
              <Button className="btn-sm" onClick={() => setDec({ r, kind: 'approve', note: '' })}>{t('ap_approve')}</Button></div>
              : <span className="small muted">{t('ap_no_right')}</span>)}
          </div>
        </li>))}</ul>}</Card>
      <Modal open={!!dec} title={dec ? `${dec.kind === 'approve' ? t('ap_approve') : t('ap_reject')} — ${dec.r.number}` : ''} onClose={() => setDec(null)}
        footer={<><Button variant="secondary" onClick={() => setDec(null)}>{t('cancel')}</Button>
          <Button variant={dec?.kind === 'reject' ? 'danger' : 'primary'} onClick={decide} disabled={dec?.kind === 'reject' && (dec.note.trim().length < 3)}>{dec?.kind === 'approve' ? t('ap_approve') : t('ap_reject')}</Button></>}>
        {dec && <><p>{t(`act_${dec.r.action}` as TKey)}: {describe(dec.r, t)}</p>
          <Field label={dec.kind === 'reject' ? t('ap_reason') : t('q_note')}>{(id) => <Textarea id={id} rows={2} value={dec.note} onChange={(e) => setDec({ ...dec, note: e.target.value })} />}</Field></>}
      </Modal>
    </>
  );
}
