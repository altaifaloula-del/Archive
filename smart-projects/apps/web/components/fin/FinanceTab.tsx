'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDate, fmtDay, fmtMoney, TKey, useI18n } from '@/lib/i18n';
import { ReceiptDialog } from './ReceiptDialog';

export interface FinOverview {
  quotations: { version_id: string; number: string; version: number; taxable: string; total: string; invoiced_pct: string }[];
  invoices: { id: string; number: string | null; kind: 'invoice' | 'credit_note'; status: 'draft' | 'issued'; title: string; invoice_type: string | null; total: string;
    issued_at: string | null; due_date: string | null; milestone_pct: string | null; original_number: string | null; balance: string | null }[];
  receipts: { id: string; number: string; amount: string; method: string; reference: string | null; received_on: string; status: string; invoice_number: string | null }[];
  totals: { invoiced: string; credited: string; collected: string; on_account: string; balance: string };
  profit: { revenue: string; materials: string; direct_costs: string; cost: string; gross_profit: string; margin_pct: number | null; quoted_cost: string; contract_value: string } | null;
  rights: { create: boolean; edit: boolean; approve: boolean; receive: boolean; voidReceipt: boolean };
}

export function FinanceTab({ projectId }: { projectId: string }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [d, setD] = useState<FinOverview | null>(null);
  const [error, setError] = useState('');
  const [milestone, setMilestone] = useState<{ versionId: string; pct: string } | null>(null);
  const [formErr, setFormErr] = useState('');
  const [receipt, setReceipt] = useState(false);
  const load = useCallback(() => api<FinOverview>(`/projects/${projectId}/finance`).then(setD).catch((e) => setError(errorText(e, t))), [projectId, t]);
  useEffect(() => { void load(); }, [load]);
  const money = (v: string | null | undefined) => fmtMoney(v, locale);

  const create = async (body: object) => {
    setFormErr(''); setError('');
    try { const r = await api<{ id: string }>(`/projects/${projectId}/invoices`, { method: 'POST', body }); router.push(`/invoices/${r.id}`); }
    catch (e) { setFormErr(errorText(e, t)); setError(errorText(e, t)); }
  };
  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const p = d.profit;

  return (
    <div className="grid" style={{ gap: 16 }}>
      <Alert>{error}</Alert>
      <div className="grid grid-kpi">
        <div className="kpi"><div><div className="kpi-label">{t('fin_invoiced')}</div><div className="kpi-value num fin-kpi">{money(d.totals.invoiced)}</div></div></div>
        <div className="kpi"><div><div className="kpi-label">{t('fin_collected')}{Number(d.totals.on_account) > 0 && ` · ${t('fin_on_account')} ${money(d.totals.on_account)}`}</div>
          <div className="kpi-value num fin-kpi">{money(d.totals.collected)}</div></div></div>
        <div className={`kpi ${Number(d.totals.balance) > 0 ? 'kpi-alert' : ''}`}><div><div className="kpi-label">{t('fin_balance')}</div>
          <div className="kpi-value num fin-kpi" data-testid="fin-balance">{money(d.totals.balance)}</div></div></div>
        {Number(d.totals.credited) > 0 && <div className="kpi"><div><div className="kpi-label">{t('fin_credited')}</div><div className="kpi-value num fin-kpi">{money(d.totals.credited)}</div></div></div>}
      </div>

      <Card title={t('inv_invoices')} actions={<>
        {d.rights.create && d.quotations.filter((q) => Number(q.invoiced_pct) < 100).map((q) => (
          <Button key={q.version_id} className="btn-sm" icon="plus" onClick={() => { setFormErr(''); setMilestone({ versionId: q.version_id, pct: String(100 - Number(q.invoiced_pct)) }); }}>
            {t('inv_from_quote')} {q.number}</Button>))}
        {d.rights.create && <Button className="btn-sm" variant="secondary" onClick={() => create({ mode: 'blank' })}>{t('inv_blank')}</Button>}
        {d.rights.receive && <Button className="btn-sm" variant="secondary" icon="coins" onClick={() => setReceipt(true)}>{t('rc_new')}</Button>}
      </>}>
        {d.quotations.map((q) => <p key={q.version_id} className="small muted" style={{ marginTop: 0 }}>{q.number} v{q.version} · {t('fin_contract')}: {money(q.taxable)} ·
          {' '}{t('inv_invoiced_pct')}: <strong className="num">{Number(q.invoiced_pct)}%</strong></p>)}
        {!d.invoices.length ? <Empty>{t('inv_none')}</Empty> : (
          <div className="table-wrap" tabIndex={0}><table className="table">
            <thead><tr><th>{t('inv_number')}</th><th>{t('inv_subject')}</th><th>{t('status')}</th><th>{t('inv_due')}</th><th className="num">{t('q_total')}</th><th className="num">{t('inv_balance')}</th></tr></thead>
            <tbody>{d.invoices.map((i) => (
              <tr key={i.id}>
                <td><Link href={`/invoices/${i.id}`}>{i.number ? <bdi dir="ltr">{i.number}</bdi> : t('inv_draft')}</Link>
                  <div className="small muted">{t(`ik_${i.kind}` as TKey)}{i.invoice_type ? ` · ${t(`it_${i.invoice_type}` as TKey)}` : ''}{i.original_number ? ` · ${i.original_number}` : ''}</div></td>
                <td>{i.title}</td>
                <td><Badge tone={i.status === 'issued' ? 'navy' : 'neutral'}>{t(`ist_${i.status}` as TKey)}</Badge></td>
                <td className="num">{fmtDay(i.due_date, locale)}</td>
                <td className="num">{i.kind === 'credit_note' ? '− ' : ''}{money(i.total)}</td>
                <td className="num">{i.balance == null ? '—' : Number(i.balance) === 0 ? <Badge tone="success">{t('inv_paid')}</Badge> : money(i.balance)}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>

      <Card title={t('rc_list')}>
        {!d.receipts.length ? <Empty>{t('rc_none')}</Empty> : (
          <div className="table-wrap" tabIndex={0}><table className="table">
            <thead><tr><th>{t('stock_doc')}</th><th>{t('rc_date')}</th><th>{t('rc_method')}</th><th>{t('rc_invoice')}</th><th className="num">{t('rc_amount')}</th></tr></thead>
            <tbody>{d.receipts.map((r) => (
              <tr key={r.id} className={r.status === 'voided' ? 'voided' : ''}>
                <td><Link href={`/receipts/${r.id}`}><bdi dir="ltr">{r.number}</bdi></Link> {r.status === 'voided' && <Badge tone="danger">{t('rc_voided')}</Badge>}</td>
                <td className="num">{fmtDay(r.received_on, locale)}</td><td>{t(`pm_${r.method}` as TKey)}{r.reference && <span className="small muted"> · <bdi dir="ltr">{r.reference}</bdi></span>}</td>
                <td>{r.invoice_number ?? t('rc_on_account')}</td><td className="num">{money(r.amount)}</td></tr>))}</tbody>
          </table></div>
        )}
      </Card>

      {p && <Card title={t('fin_profit')}>
        <dl className="totals profit">
          <dt>{t('fin_revenue')}</dt><dd>{money(p.revenue)}</dd>
          <dt>{t('fin_materials')}</dt><dd>− {money(p.materials)}</dd>
          <dt>{t('fin_direct')}</dt><dd>− {money(p.direct_costs)}</dd>
          <dt className="grand">{t('fin_gross')}</dt><dd className="grand" data-testid="gross-profit">{Number(p.cost) > 0 ? money(p.gross_profit) : '—'}</dd>
          <dt>{t('fin_margin')}</dt><dd>{Number(p.cost) > 0 && p.margin_pct != null ? `${p.margin_pct}%` : '—'}</dd>
          <dt className="muted">{t('fin_quoted_cost')}</dt><dd className="muted">{money(p.quoted_cost)}</dd>
          <dt className="muted">{t('fin_est_margin')}</dt><dd className="muted" data-testid="est-margin">{Number(p.contract_value) > 0
            ? `${Math.round((1 - Number(p.quoted_cost) / Number(p.contract_value)) * 1000) / 10}%` : '—'}</dd>
        </dl>
        {Number(p.cost) === 0 && <p className="small muted" style={{ marginBottom: 0 }}>{t('fin_no_actual')}</p>}
      </Card>}

      <Modal open={!!milestone} title={t('inv_from_quote')} onClose={() => setMilestone(null)}
        footer={<><Button variant="secondary" onClick={() => setMilestone(null)}>{t('cancel')}</Button>
          <Button onClick={() => create({ mode: 'quotation', quotationVersionId: milestone!.versionId, pct: milestone!.pct })}>{t('create')}</Button></>}>
        <Alert>{formErr}</Alert>
        {milestone && <Field label={t('inv_milestone')}>{(id) => <Input id={id} inputMode="decimal" value={milestone.pct} onChange={(e) => setMilestone({ ...milestone, pct: e.target.value })} />}</Field>}
      </Modal>
      <ReceiptDialog projectId={projectId} invoices={d.invoices.filter((i) => i.kind === 'invoice' && i.number).map((i) => ({ id: i.id, number: i.number!, balance: i.balance }))}
        open={receipt} onClose={() => setReceipt(false)} onDone={(id) => { setReceipt(false); router.push(`/receipts/${id}`); }} />
    </div>
  );
}
