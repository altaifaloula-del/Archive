import { createHash } from 'node:crypto';
import { PoolClient } from 'pg';
import { config } from '../config';
import { AGENTS, Agent, Cfg, Finding, ORCHESTRATOR, PROPOSABLE, Rule, Severity } from './registry';

export const ENGINE = 'rules-v1';
const RANK: Record<Severity, number> = { critical: 3, warning: 2, info: 1 };

/**
 * Writes the executive summary. The template narrator uses only the counted facts.
 * An external language model would implement this same interface; it is deliberately not wired:
 * the owner deferred external integrations, and any provider must receive only what the requester may see.
 */
export interface Narrator { summarize(s: SummaryInput): { ar: string; en: string } }
export interface SummaryInput { total: number; bySeverity: Record<Severity, number>; agents: number; projectsAtRisk: number; top: { titleAr: string; titleEn: string }[] }
export const templateNarrator: Narrator = {
  summarize: (s) => ({
    ar: s.total === 0
      ? `راجع ${s.agents} مستشارين البيانات المتاحة لك ولم يجدوا ما يستدعي التدخل.`
      : `راجع ${s.agents} مستشارين البيانات المتاحة لك فوجدوا ${s.total} ملاحظة: ${s.bySeverity.critical} حرجة، و${s.bySeverity.warning} تحذيرية، و${s.bySeverity.info} للعلم.`
        + (s.projectsAtRisk ? ` ${s.projectsAtRisk} مشاريع تجتمع عليها مؤشرات من عدة مستشارين.` : '')
        + (s.top.length ? ` الأولوية: ${s.top.map((x) => x.titleAr).join('؛ ')}.` : ''),
    en: s.total === 0
      ? `${s.agents} advisors reviewed the data you can access and found nothing that needs action.`
      : `${s.agents} advisors reviewed the data you can access and raised ${s.total} findings: ${s.bySeverity.critical} critical, ${s.bySeverity.warning} warnings, ${s.bySeverity.info} for information.`
        + (s.projectsAtRisk ? ` ${s.projectsAtRisk} projects have signals from several advisors.` : '')
        + (s.top.length ? ` First: ${s.top.map((x) => x.titleEn).join('; ')}.` : ''),
  }),
};
export function narrator(): Narrator {
  if (config.aiProvider !== 'none') console.warn(`SP_AI_PROVIDER=${config.aiProvider} is not supported yet (deferred); using the template narrator.`);
  return templateNarrator;
}

/** Rule key → the permission needed to see its findings (for listing and superseding). */
export const RULE_PERM: Record<string, string> = Object.fromEntries(AGENTS.flatMap((a) => a.rules.map((r) => [r.key, r.perm])));
RULE_PERM.orc_project_at_risk = 'projects.view';

/** Which of the given (permission, project) pairs the current user may see. Project ones on the project, others tenant-wide. */
export async function visible(c: PoolClient, items: { perm: string; projectId?: string | null }[]): Promise<boolean[]> {
  if (!items.length) return [];
  const rows = (await c.query(
    `SELECT CASE WHEN p IS NULL THEN sp.has_permission(sp.current_user_id(), k) ELSE sp.can_project(k, p) END AS ok
     FROM unnest($1::text[], $2::uuid[]) WITH ORDINALITY AS x(k, p, i) ORDER BY i`,
    [items.map((x) => x.perm), items.map((x) => x.projectId ?? null)])).rows;
  return rows.map((r) => r.ok as boolean);
}

async function holdsAny(c: PoolClient, membershipId: string, keys: string[]) {
  return (await c.query(
    `SELECT EXISTS (SELECT 1 FROM sp.role_assignments ra JOIN sp.role_permissions rp ON rp.role_id = ra.role_id
                    WHERE ra.membership_id = $1 AND rp.permission_key = ANY($2)) ok`, [membershipId, keys])).rows[0].ok as boolean;
}

export const fingerprint = (agent: string, rule: string, f: Finding) =>
  createHash('sha256').update(JSON.stringify([agent, rule, f.entity ?? null, f.entityId ?? null, f.projectId ?? null, f.facts])).digest('hex');

interface Raised extends Finding { agent: string; rule: string; fp: string }

export async function agentConfigs(c: PoolClient) {
  const rows = (await c.query('SELECT agent_key, enabled, config FROM sp.ai_agent_settings')).rows;
  return new Map(rows.map((r) => [r.agent_key as string, { enabled: r.enabled as boolean, config: r.config as Cfg }]));
}

/**
 * One consultation. Runs every enabled agent the requester may use, each rule the requester may see,
 * keeps only findings on records the requester can see, and records the run, the findings and the proposals.
 * Findings already open with the same facts are kept (with their decisions) rather than duplicated;
 * open findings that no longer hold are marked superseded.
 */
export async function runCouncil(c: PoolClient, membershipId: string, opts: { projectId?: string; agents?: string[] }) {
  const started = new Date();
  const settings = await agentConfigs(c);
  const ran: string[] = [];
  const skipped: { agent: string; reason: string; rule?: string }[] = [];
  const raised: Raised[] = [];
  const rulesRun: Rule[] = [];

  for (const agent of AGENTS) {
    if (opts.agents && !opts.agents.includes(agent.key)) continue;
    const s = settings.get(agent.key);
    if (s && !s.enabled) { skipped.push({ agent: agent.key, reason: 'disabled' }); continue; }
    if (!(await holdsAny(c, membershipId, agent.tools))) { skipped.push({ agent: agent.key, reason: 'no_permission' }); continue; }
    ran.push(agent.key);
    const cfg: Cfg = { ...agent.defaults, ...(s?.config ?? {}) };
    for (const rule of agent.rules) {
      if (!(await holdsAny(c, membershipId, [rule.perm]))) { skipped.push({ agent: agent.key, rule: rule.key, reason: 'no_permission' }); continue; }
      await c.query('SAVEPOINT rule');
      let rows: any[];
      try { rows = (await c.query(rule.sql, rule.params?.(cfg) ?? [])).rows; await c.query('RELEASE SAVEPOINT rule'); }
      catch (e: any) {
        // A failing rule is reported, never hidden, and does not stop the other agents.
        await c.query('ROLLBACK TO SAVEPOINT rule');
        skipped.push({ agent: agent.key, rule: rule.key, reason: `error: ${String(e?.message ?? e).slice(0, 200)}` });
        continue;
      }
      rulesRun.push(rule);
      const made = rows.map((r) => rule.make(r, cfg)).filter((f): f is Finding => !!f)
        .filter((f) => !opts.projectId || f.projectId === opts.projectId);
      const ok = await visible(c, made.map((f) => ({ perm: rule.perm, projectId: f.projectId })));
      made.forEach((f, i) => { if (ok[i]) raised.push({ ...f, agent: agent.key, rule: rule.key, fp: fingerprint(agent.key, rule.key, f) }); });
    }
  }

  // The orchestrator links signals: a project flagged by three or more advisors is at risk as a whole.
  const byProject = new Map<string, Raised[]>();
  for (const f of raised) if (f.projectId) byProject.set(f.projectId, [...(byProject.get(f.projectId) ?? []), f]);
  const codes = byProject.size ? new Map((await c.query('SELECT id, code FROM sp.projects WHERE id = ANY($1)', [[...byProject.keys()]])).rows.map((r) => [r.id, r.code])) : new Map();
  for (const [pid, list] of byProject) {
    const agents = [...new Set(list.map((f) => f.agent))].sort();
    if (agents.length < 3) continue;
    const names = agents.map((k) => AGENTS.find((a) => a.key === k)!);
    const f: Finding = {
      severity: list.some((x) => x.severity === 'critical') ? 'critical' : 'warning', projectId: pid, entity: 'projects', entityId: pid, facts: agents,
      titleAr: `المشروع ${codes.get(pid)} معرّض للخطر من عدة جوانب`, titleEn: `Project ${codes.get(pid)} is at risk on several fronts`,
      detailAr: `${agents.length} مستشارين رصدوا ${list.length} ملاحظات عليه: ${names.map((a) => a.nameAr).join('، ')}. يُنصح بمراجعة شاملة مع مدير المشروع.`,
      detailEn: `${agents.length} advisors raised ${list.length} findings on it: ${names.map((a) => a.nameEn).join(', ')}. A full review with the project manager is advised.`,
      evidence: { advisors: agents, findings: list.length, critical: list.filter((x) => x.severity === 'critical').length },
    };
    raised.push({ ...f, agent: ORCHESTRATOR.key, rule: 'orc_project_at_risk', fp: fingerprint(ORCHESTRATOR.key, 'orc_project_at_risk', f) });
  }

  // Memory: dismissed findings stay dismissed while their facts are the same.
  const dismissed = new Set((await c.query("SELECT key FROM sp.ai_memory WHERE kind = 'dismissal' AND key = ANY($1)", [raised.map((f) => f.fp)])).rows.map((r) => r.key));
  const fresh = raised.filter((f) => !dismissed.has(f.fp));
  const stillOpen = new Set((await c.query("SELECT fingerprint FROM sp.ai_findings WHERE status = 'open' AND fingerprint = ANY($1)", [fresh.map((f) => f.fp)])).rows.map((r) => r.fingerprint));
  const toInsert = fresh.filter((f) => !stillOpen.has(f.fp));

  const bySeverity: Record<Severity, number> = { critical: 0, warning: 0, info: 0 };
  for (const f of fresh) bySeverity[f.severity]++;
  const top = [...fresh].sort((a, b) => RANK[b.severity] - RANK[a.severity]).slice(0, 3);
  const text = narrator().summarize({ total: fresh.length, bySeverity, agents: ran.length, projectsAtRisk: fresh.filter((f) => f.rule === 'orc_project_at_risk').length, top });
  const summary = { bySeverity, total: fresh.length, new: toInsert.length, dismissedByMemory: raised.length - fresh.length, text };

  const run = (await c.query(
    `INSERT INTO sp.ai_runs (scope, project_id, engine, agents, skipped, status, findings, summary, started_at)
     VALUES ($1,$2,$3,$4,$5,'completed',$6,$7,$8) RETURNING id, finished_at`,
    [opts.projectId ? 'project' : 'tenant', opts.projectId ?? null, ENGINE, [ORCHESTRATOR.key, ...ran], JSON.stringify(skipped), fresh.length, summary, started])).rows[0];

  // Supersede open findings of the rules that ran, on records this person can see, that no longer hold.
  const rules = [...rulesRun.map((r) => r.key), ...(ran.length ? ['orc_project_at_risk'] : [])];
  const open = (await c.query(
    `SELECT id, rule, project_id, fingerprint FROM sp.ai_findings WHERE status = 'open' AND rule = ANY($1) AND ($2::uuid IS NULL OR project_id = $2)`,
    [rules, opts.projectId ?? null])).rows.filter((r) => !fresh.some((f) => f.fp === r.fingerprint));
  const canSee = await visible(c, open.map((r) => ({ perm: RULE_PERM[r.rule], projectId: r.project_id })));
  const gone = open.filter((_, i) => canSee[i]).map((r) => r.id);
  if (gone.length) {
    await c.query("UPDATE sp.ai_findings SET status = 'superseded', decision_note = 'لم تعد قائمة في آخر استشارة / no longer holds' WHERE id = ANY($1)", [gone]);
    await c.query("UPDATE sp.approval_requests SET status = 'cancelled', decision_note = 'الملاحظة لم تعد قائمة / finding no longer holds' WHERE status = 'pending' AND finding_id = ANY($1)", [gone]);
  }

  let proposals = 0;
  for (const f of toInsert) {
    const row = (await c.query(
      `INSERT INTO sp.ai_findings (run_id, agent_key, rule, severity, project_id, entity, entity_id, fingerprint, title_ar, title_en, detail_ar, detail_en, evidence)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [run.id, f.agent, f.rule, f.severity, f.projectId ?? null, f.entity ?? null, f.entityId ?? null, f.fp, f.titleAr, f.titleEn, f.detailAr, f.detailEn, f.evidence])).rows[0];
    if (f.proposal) {
      const number = (await c.query("SELECT sp.next_number('approval_request', 'APR') n")).rows[0].n;
      await c.query(
        `INSERT INTO sp.approval_requests (number, agent_key, finding_id, run_id, action, required_permission, project_id, payload)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [number, f.agent, row.id, run.id, f.proposal.action, PROPOSABLE[f.proposal.action].permission, (f.proposal.payload.projectId as string) ?? f.projectId ?? null, f.proposal.payload]);
      proposals++;
    }
  }
  return { id: run.id, agents: ran, skipped, summary: { ...summary, proposals, superseded: gone.length } };
}

export const agentPublic = (a: Agent | typeof ORCHESTRATOR) => ({
  key: a.key, nameAr: a.nameAr, nameEn: a.nameEn, roleAr: a.roleAr, roleEn: a.roleEn, skillsAr: a.skillsAr, skillsEn: a.skillsEn,
  tools: a.tools, proposes: a.proposes, rules: 'rules' in a ? a.rules.map((r) => ({ key: r.key, perm: r.perm })) : [],
  defaults: 'defaults' in a ? a.defaults : {},
});
