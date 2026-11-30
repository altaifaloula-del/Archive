'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Alert, Badge, Button, Empty, Field, Modal, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDate, TKey, useI18n } from '@/lib/i18n';

export interface Finding { id: string; agent_key: string; rule: string; severity: 'critical' | 'warning' | 'info'; project_id: string | null; project_code: string | null;
  project_name: string | null; title_ar: string; title_en: string; detail_ar: string; detail_en: string; evidence: Record<string, unknown>; status: string;
  decided_at: string | null; decision_note: string | null; decided_by_name: string | null; created_at: string;
  approval: { id: string; number: string; action: string; status: string } | null }
export interface AgentInfo { key: string; nameAr: string; nameEn: string }
export const SEV_TONE = { critical: 'danger', warning: 'gold', info: 'navy' } as const;

const val = (v: unknown) => (Array.isArray(v) ? v.join('، ') : typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(v ?? '—'));

/** A list of findings with their evidence, and the person's decision on each (accept / dismiss, with memory). */
export function FindingList({ items, agents, canDecide, onChanged, showProject = true }:
  { items: Finding[]; agents: AgentInfo[]; canDecide: boolean; onChanged: () => void; showProject?: boolean }) {
  const { t, locale } = useI18n();
  const [dismiss, setDismiss] = useState<{ id: string; note: string; remember: boolean } | null>(null);
  const [error, setError] = useState('');
  const name = (k: string) => { const a = agents.find((x) => x.key === k); return a ? (locale === 'ar' ? a.nameAr : a.nameEn) : k; };
  const accept = async (id: string) => { setError(''); try { await api(`/ai/findings/${id}/accept`, { method: 'POST', body: {} }); onChanged(); } catch (e) { setError(errorText(e, t)); } };
  const doDismiss = async () => {
    if (!dismiss) return;
    try { await api(`/ai/findings/${dismiss.id}/dismiss`, { method: 'POST', body: { note: dismiss.note || null, remember: dismiss.remember } }); setDismiss(null); onChanged(); }
    catch (e) { setError(errorText(e, t)); setDismiss(null); }
  };
  if (!items.length) return <Empty>{t('ai_none')}</Empty>;
  return (
    <>
      <Alert>{error}</Alert>
      <ul className="findings">{items.map((f) => (
        <li key={f.id} className={`finding sev-${f.severity}`} data-rule={f.rule}>
          <div className="spread">
            <div className="row"><Badge tone={SEV_TONE[f.severity]}>{t(`sev_${f.severity}` as TKey)}</Badge>
              <span className="small muted">{name(f.agent_key)}</span>
              {showProject && f.project_id && <Link className="small" href={`/projects/${f.project_id}`}><bdi dir="ltr">{f.project_code}</bdi> · {f.project_name}</Link>}</div>
            <span className="small muted">{fmtDate(f.created_at, locale)}</span>
          </div>
          <h3 className="finding-title">{locale === 'ar' ? f.title_ar : f.title_en}</h3>
          <p className="finding-detail">{locale === 'ar' ? f.detail_ar : f.detail_en}</p>
          {Object.keys(f.evidence).length > 0 && <details className="evidence"><summary className="small">{t('ai_evidence')}</summary>
            <dl dir="ltr">{Object.entries(f.evidence).map(([k, v]) => <div key={k}><dt>{k.replace(/_/g, ' ')}</dt><dd>{val(v)}</dd></div>)}</dl></details>}
          <div className="spread finding-foot">
            <div className="row small">
              {f.approval && <>{t('ai_proposal')}: <strong>{t(`act_${f.approval.action}` as TKey)}</strong>
                <Badge tone={f.approval.status === 'executed' ? 'success' : f.approval.status === 'pending' ? 'gold' : 'neutral'}>{t(`aps_${f.approval.status}` as TKey)}</Badge>
                {f.approval.status === 'pending' && <Link href={`/approvals#${f.approval.id}`}>{t('ai_go_approval')}</Link>}</>}
              {f.status !== 'open' && <span className="muted">{t(`fst_${f.status}` as TKey)}{f.decided_by_name ? ` · ${f.decided_by_name}` : ''}{f.decision_note ? ` — ${f.decision_note}` : ''}</span>}
            </div>
            {f.status === 'open' && canDecide && <div className="row">
              <Button className="btn-sm" variant="secondary" onClick={() => accept(f.id)}>{t('ai_accept')}</Button>
              <Button className="btn-sm" variant="ghost" onClick={() => setDismiss({ id: f.id, note: '', remember: true })}>{t('ai_dismiss')}</Button></div>}
          </div>
        </li>))}</ul>
      <Modal open={!!dismiss} title={t('ai_dismiss')} onClose={() => setDismiss(null)}
        footer={<><Button variant="secondary" onClick={() => setDismiss(null)}>{t('cancel')}</Button><Button onClick={doDismiss}>{t('ai_dismiss')}</Button></>}>
        {dismiss && <>
          <Field label={t('ai_dismiss_note')}>{(id) => <Textarea id={id} rows={2} value={dismiss.note} onChange={(e) => setDismiss({ ...dismiss, note: e.target.value })} />}</Field>
          <label className="row small"><input type="checkbox" checked={dismiss.remember} onChange={(e) => setDismiss({ ...dismiss, remember: e.target.checked })} />{t('ai_remember')}</label>
        </>}
      </Modal>
    </>
  );
}

export interface RunResult { id: string; agents: string[]; skipped: { agent: string; reason: string; rule?: string }[];
  summary: { total: number; new: number; proposals?: number; superseded?: number; bySeverity: Record<string, number>; text: { ar: string; en: string } } }

/** The executive summary of the latest consultation. */
export function RunSummary({ run, agents }: { run: RunResult; agents: AgentInfo[] }) {
  const { t, locale } = useI18n();
  const name = (k: string) => { const a = agents.find((x) => x.key === k); return a ? (locale === 'ar' ? a.nameAr : a.nameEn) : k; };
  const skipped = [...new Map(run.skipped.filter((s) => !s.rule).map((s) => [s.agent, s])).values()];
  const failed = run.skipped.filter((s) => s.reason.startsWith('error'));
  return (
    <div className="run-summary" data-testid="run-summary">
      <p>{locale === 'ar' ? run.summary.text.ar : run.summary.text.en}</p>
      <div className="row small">
        <Badge tone="danger">{t('sev_critical')}: {run.summary.bySeverity.critical}</Badge>
        <Badge tone="gold">{t('sev_warning')}: {run.summary.bySeverity.warning}</Badge>
        <Badge tone="navy">{t('sev_info')}: {run.summary.bySeverity.info}</Badge>
        {run.summary.new > 0 && <span className="muted">{run.summary.new} {t('ai_new')}</span>}
        {!!run.summary.superseded && <span className="muted">{run.summary.superseded} {t('ai_superseded_n')}</span>}
      </div>
      {skipped.length > 0 && <p className="small muted">{t('ai_skipped')}: {skipped.map((s) => `${name(s.agent)} (${t(`ai_skip_${s.reason}` as TKey)})`).join('، ')}</p>}
      {failed.length > 0 && <Alert>{failed.map((s) => `${s.rule}: ${s.reason}`).join(' · ')}</Alert>}
    </div>
  );
}
