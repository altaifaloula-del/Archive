'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { AgentInfo, Finding, FindingList, RunResult, RunSummary } from '@/components/ai/Findings';
import { Alert, Button, Card, Empty, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDate, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

interface Note { id: string; kind: string; content: string; created_at: string; created_by_name: string }

/** The council on one project: its findings, a consultation limited to the project, and notes left for the council. */
export function AdvisorTab({ projectId }: { projectId: string }) {
  const { t, locale } = useI18n();
  const { canAny } = useSession();
  const [items, setItems] = useState<Finding[] | null>(null);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [run, setRun] = useState<RunResult | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setItems(await api<Finding[]>(`/ai/findings?projectId=${projectId}`));
      setNotes((await api<Note[]>(`/ai/memory?projectId=${projectId}`)).filter((n) => n.kind === 'note'));
    } catch (e) { setError(errorText(e, t)); }
  }, [projectId, t]);
  useEffect(() => { void load(); api<{ agents: AgentInfo[] }>('/ai/agents').then((r) => setAgents(r.agents)).catch(() => undefined); }, [load]);
  const consult = async () => {
    setBusy(true); setError('');
    try { setRun(await api<RunResult>('/ai/runs', { method: 'POST', body: { projectId } })); await load(); } catch (e) { setError(errorText(e, t)); } finally { setBusy(false); }
  };
  const addNote = async (e: FormEvent) => {
    e.preventDefault();
    try { await api('/ai/memory', { method: 'POST', body: { projectId, content: note } }); setNote(''); await load(); } catch (err) { setError(errorText(err, t)); }
  };
  return (
    <div className="stack">
      <Alert>{error}</Alert>
      <Card title={t('ai_findings')} actions={canAny('ai_council.create') && <Button className="btn-sm" icon="spark" onClick={consult} disabled={busy}>{busy ? t('ai_running') : t('ai_run_project')}</Button>}>
        {run && <RunSummary run={run} agents={agents} />}
        {!items ? <Empty>{t('loading')}</Empty> : <FindingList items={items} agents={agents} canDecide={canAny('ai_council.create')} onChanged={load} showProject={false} />}
      </Card>
      <Card title={t('ai_memory')}>
        <p className="small muted">{t('ai_memory_hint')}</p>
        {notes.map((n) => <p key={n.id} className="note small"><span style={{ whiteSpace: 'pre-wrap' }}>{n.content}</span> <span className="muted">— {n.created_by_name}، {fmtDate(n.created_at, locale)}</span></p>)}
        {canAny('ai_council.create') && <form onSubmit={addNote} className="thread-form">
          <Textarea aria-label={t('ai_add_note')} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          <Button type="submit" className="btn-sm" disabled={note.trim().length < 2}>{t('ai_add_note')}</Button></form>}
      </Card>
    </div>
  );
}
