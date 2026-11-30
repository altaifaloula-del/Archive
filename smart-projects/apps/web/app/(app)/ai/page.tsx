'use client';
import { useCallback, useEffect, useState } from 'react';
import { AgentInfo, Finding, FindingList, RunResult, RunSummary } from '@/components/ai/Findings';
import { Alert, Badge, Button, Card, Empty, Input, PageHeader, Select, Tabs } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDate, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

interface Agent extends AgentInfo { roleAr: string; roleEn: string; skillsAr: string[]; skillsEn: string[]; tools: string[]; proposes: string[];
  rules: { key: string; perm: string }[]; enabled: boolean; config: Record<string, number>; available: boolean }
interface Registry { engine: string; provider: string; proposable: { key: string; ar: string; en: string; permission: string }[]; forbidden: string[]; agents: Agent[] }
interface Run { id: string; scope: string; project_code: string | null; agents: string[]; findings: number; summary: RunResult['summary']; finished_at: string; requested_by_name: string; skipped: RunResult['skipped'] }
type Tab = 'findings' | 'agents' | 'runs';

export default function CouncilPage() {
  const { t, locale } = useI18n();
  const { canAny, can } = useSession();
  const [tab, setTab] = useState<Tab>('findings');
  const [reg, setReg] = useState<Registry | null>(null);
  const [items, setItems] = useState<Finding[] | null>(null);
  const [runs, setRuns] = useState<Run[]>([]);
  const [last, setLast] = useState<RunResult | null>(null);
  const [filter, setFilter] = useState({ severity: '', agent: '', status: 'open' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const loadFindings = useCallback(() => {
    const q = new URLSearchParams({ status: filter.status, ...(filter.severity ? { severity: filter.severity } : {}), ...(filter.agent ? { agent: filter.agent } : {}) });
    return api<Finding[]>(`/ai/findings?${q}`).then(setItems).catch((e) => setError(errorText(e, t)));
  }, [filter, t]);
  const loadRuns = useCallback(() => api<Run[]>('/ai/runs').then((r) => { setRuns(r); setLast((x) => x ?? (r[0] ? { id: r[0].id, agents: r[0].agents, skipped: r[0].skipped, summary: r[0].summary } : null)); }).catch(() => undefined), []);
  useEffect(() => { api<Registry>('/ai/agents').then(setReg).catch((e) => setError(errorText(e, t))); void loadRuns(); }, [loadRuns, t]);
  useEffect(() => { void loadFindings(); }, [loadFindings]);
  const consult = async () => {
    setBusy(true); setError('');
    try { setLast(await api<RunResult>('/ai/runs', { method: 'POST', body: {} })); await Promise.all([loadFindings(), loadRuns()]); }
    catch (e) { setError(errorText(e, t)); } finally { setBusy(false); }
  };
  const saveAgent = async (key: string, body: object) => {
    try { await api(`/ai/agents/${key}`, { method: 'PATCH', body }); setReg(await api<Registry>('/ai/agents')); } catch (e) { setError(errorText(e, t)); }
  };
  const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  return (
    <>
      <PageHeader title={t('ai_title')} hint={t('ai_hint')} actions={canAny('ai_council.create') &&
        <Button icon="spark" onClick={consult} disabled={busy}>{busy ? t('ai_running') : t('ai_run')}</Button>} />
      <Alert>{error}</Alert>
      <Card title={t('ai_last_run')}>{last ? <RunSummary run={last} agents={reg?.agents ?? []} /> : <Empty>{t('ai_never')}</Empty>}</Card>
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ key: 'findings', label: t('ai_findings') }, { key: 'agents', label: t('ai_agents') }, { key: 'runs', label: t('ai_runs') }]} />
      {tab === 'findings' && <Card>
        <div className="toolbar">
          <Select aria-label={t('status')} value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })}>
            {['open', 'accepted', 'dismissed', 'superseded', 'all'].map((s) => <option key={s} value={s}>{s === 'all' ? t('all') : t(`fst_${s}` as TKey)}</option>)}</Select>
          <Select aria-label={t('ai_severity')} value={filter.severity} onChange={(e) => setFilter({ ...filter, severity: e.target.value })}>
            <option value="">{t('ai_severity')}: {t('all')}</option>{['critical', 'warning', 'info'].map((s) => <option key={s} value={s}>{t(`sev_${s}` as TKey)}</option>)}</Select>
          <Select aria-label={t('ai_agent')} value={filter.agent} onChange={(e) => setFilter({ ...filter, agent: e.target.value })}>
            <option value="">{t('ai_agent')}: {t('all')}</option>{reg?.agents.map((a) => <option key={a.key} value={a.key}>{L(a.nameAr, a.nameEn)}</option>)}</Select>
        </div>
        {!items ? <Empty>{t('loading')}</Empty> : <FindingList items={items} agents={reg?.agents ?? []} canDecide={canAny('ai_council.create')} onChanged={loadFindings} />}
      </Card>}
      {tab === 'agents' && reg && <>
        <Alert tone="info">{t('ai_engine')}</Alert>
        <div className="grid grid-2" style={{ marginBottom: 16 }}>
          <Card title={t('ai_can_propose')}><ul className="small">{reg.proposable.map((p) => <li key={p.key}>{L(p.ar, p.en)} <span className="muted" dir="ltr">({p.permission})</span></li>)}</ul></Card>
          <Card title={t('ai_forbidden')}><ul className="small">{reg.forbidden.map((f) => <li key={f} dir="ltr">{f}</li>)}</ul></Card>
        </div>
        <div className="agents">{reg.agents.map((a, i) => (
          <Card key={a.key} className={`agent ${a.available ? '' : 'agent-off'}`}>
            <div className="spread"><h3 className="agent-name"><span className="agent-no">{i + 1}</span>{L(a.nameAr, a.nameEn)}</h3>
              {a.key !== 'orchestrator' && (can('settings.edit')
                ? <label className="row small"><input type="checkbox" checked={a.enabled} onChange={(e) => saveAgent(a.key, { enabled: e.target.checked })} aria-label={`${t('ai_enabled')} ${L(a.nameAr, a.nameEn)}`} />{t('ai_enabled')}</label>
                : <Badge tone={a.enabled ? 'success' : 'neutral'}>{a.enabled ? t('ai_enabled') : t('inactive')}</Badge>)}</div>
            <p className="small">{L(a.roleAr, a.roleEn)}</p>
            {!a.available && <p className="small muted">{t('ai_unavailable')}</p>}
            <div className="small"><strong>{t('ai_skills')}:</strong> {(locale === 'ar' ? a.skillsAr : a.skillsEn).join('، ')}</div>
            <div className="small"><strong>{t('ai_tools')}:</strong> <bdi dir="ltr">{a.tools.join(', ')}</bdi></div>
            {a.rules.length > 0 && <div className="small"><strong>{t('ai_rules')}:</strong> <bdi dir="ltr">{a.rules.map((r) => r.key).join(', ')}</bdi></div>}
            {a.proposes.length > 0 && <div className="small"><strong>{t('ai_proposal')}:</strong> {a.proposes.map((p) => t(`act_${p}` as TKey)).join('، ')}</div>}
            {Object.keys(a.config).length > 0 && <div className="small thresholds"><strong>{t('ai_thresholds')}:</strong>
              {Object.entries(a.config).map(([k, v]) => <label key={k} className="row"><bdi dir="ltr">{k}</bdi>
                {can('settings.edit') ? <Input className="num-input narrow" type="number" min={0} defaultValue={v} aria-label={k}
                  onBlur={(e) => { const n = Number(e.target.value); if (n !== v) void saveAgent(a.key, { config: { [k]: n } }); }} /> : <b>{v}</b>}</label>)}</div>}
          </Card>))}</div>
      </>}
      {tab === 'runs' && <Card>{!runs.length ? <Empty>{t('ai_never')}</Empty> : <div className="table-wrap" tabIndex={0}><table className="table">
        <thead><tr><th>{t('created_at')}</th><th>{t('ai_by')}</th><th>{t('project_name')}</th><th className="num">{t('ai_findings')}</th><th>{t('ai_agents')}</th></tr></thead>
        <tbody>{runs.map((r) => <tr key={r.id}><td className="small">{fmtDate(r.finished_at, locale)}</td><td>{r.requested_by_name}</td><td>{r.project_code ? <bdi dir="ltr">{r.project_code}</bdi> : '—'}</td>
          <td className="num">{r.findings}</td><td className="small">{r.agents.length - 1}</td></tr>)}</tbody></table></div>}</Card>}
    </>
  );
}
