'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { cell, isNum, query, ReportData } from '@/components/print/report';
import { Alert, Button, Card, Empty, Field, Input, PageHeader, Select, Tabs } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fill, fmtDate, TKey, useI18n } from '@/lib/i18n';

interface Item { key: string; group: string; ar: string; en: string; descAr: string; descEn: string; hasPeriod: boolean }
interface Exp { id: string; number: string; report_key: string; format: string; row_count: number; exported_at: string; exported_by_name: string; params: Record<string, string | null> }

function Reports() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const sp = useSearchParams();
  const key = sp.get('r') ?? '';
  const [tab, setTab] = useState<'reports' | 'log'>('reports');
  const [list, setList] = useState<{ reports: Item[]; canExport: boolean } | null>(null);
  const [projects, setProjects] = useState<{ id: string; code: string; name: string }[]>([]);
  const [f, setF] = useState({ from: sp.get('from') ?? '', to: sp.get('to') ?? '', projectId: sp.get('projectId') ?? '' });
  const [d, setD] = useState<ReportData | null>(null);
  const [log, setLog] = useState<Exp[]>([]);
  const [error, setError] = useState('');
  const L = (o: { ar: string; en: string }) => (locale === 'ar' ? o.ar : o.en);
  useEffect(() => {
    api<{ reports: Item[]; canExport: boolean }>('/reports').then(setList).catch((e) => setError(errorText(e, t)));
    api<{ id: string; code: string; name: string }[]>('/projects').then(setProjects).catch(() => undefined);
  }, [t]);
  useEffect(() => {
    if (!key) { setD(null); return; }
    setError(''); setD(null);
    api<ReportData>(`/reports/${key}?${query({ from: sp.get('from') ?? '', to: sp.get('to') ?? '', projectId: sp.get('projectId') ?? '' })}&locale=${locale}`).then(setD).catch((e) => setError(errorText(e, t)));
  }, [key, sp, t, locale]);
  useEffect(() => { if (tab === 'log') api<Exp[]>('/reports/exports').then(setLog).catch((e) => setError(errorText(e, t))); }, [tab, t]);
  const go = (k: string, p = f) => router.replace(`/reports?${new URLSearchParams({ r: k, ...Object.fromEntries(Object.entries(p).filter(([, v]) => v)) })}`);
  const qs = `${query(f)}${f.from || f.to || f.projectId ? '&' : ''}locale=${locale}`;
  const groups = [...new Set(list?.reports.map((r) => r.group) ?? [])];
  const current = list?.reports.find((r) => r.key === key);
  return (
    <>
      <PageHeader title={t('rp_title')} hint={t('rp_hint')} />
      <Alert>{error}</Alert>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'reports', label: t('rp_title') }, { key: 'log', label: t('rp_log') }]} />
      {tab === 'reports' && <>
        {!list ? <Empty>{t('loading')}</Empty> : groups.map((g) => (
          <section key={g} style={{ marginBottom: 14 }}>
            <h2 className="small muted" style={{ margin: '0 0 6px' }}>{t(`rpg_${g}` as TKey)}</h2>
            <div className="report-list">{list.reports.filter((r) => r.group === g).map((r) => (
              <button key={r.key} type="button" className={`report-tile ${r.key === key ? 'active' : ''}`} onClick={() => go(r.key)} data-report={r.key}>
                <strong>{L(r)}</strong><span className="small muted">{locale === 'ar' ? r.descAr : r.descEn}</span></button>))}</div>
          </section>))}
        {current && <Card title={L(current)}>
          <form className="toolbar" onSubmit={(e) => { e.preventDefault(); go(key); }}>
            {current.hasPeriod && <>
              <Field label={t('rp_from')}>{(id) => <Input id={id} type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />}</Field>
              <Field label={t('rp_to')}>{(id) => <Input id={id} type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />}</Field></>}
            <Field label={t('rp_project')}>{(id) => <Select id={id} value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })}>
              <option value="">{t('all')}</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.code} — {p.name}</option>)}</Select>}</Field>
            <Button type="submit">{t('rp_run')}</Button>
            {list?.canExport && <div className="row" style={{ marginInlineStart: 'auto' }}>
              <a className="btn btn-secondary btn-sm" href={`/api/reports/${key}/export?format=csv&${qs}`} download>{t('rp_csv')}</a>
              <a className="btn btn-secondary btn-sm" href={`/api/reports/${key}/export?format=xlsx&${qs}`} download>{t('rp_xlsx')}</a>
              <Link className="btn btn-sm" href={`/reports/${key}/print?${qs}`}>{t('rp_print')}</Link></div>}
          </form>
          {!d ? (!error && <Empty>{t('loading')}</Empty>) : !d.rows.length ? <Empty>{t('rp_no_rows')}</Empty> : <>
            <p className="small muted">{fill(t('rp_rows'), { n: d.rows.length })}</p>
            <div className="table-wrap" tabIndex={0}><table className="table" data-testid="report-table">
              <thead><tr>{d.cols.map((c) => <th key={c.key} className={isNum(c) ? 'num' : ''}>{L(c)}</th>)}</tr></thead>
              <tbody>{d.rows.map((r, i) => <tr key={i}>{d.cols.map((c) => <td key={c.key} className={isNum(c) ? 'num' : ''}>{cell(c, r[c.key])}</td>)}</tr>)}</tbody>
              {Object.keys(d.totals).length > 0 && <tfoot><tr>{d.cols.map((c, i) => <th key={c.key} className={isNum(c) ? 'num' : ''}>{i === 0 ? t('rp_total') : cell(c, d.totals[c.key])}</th>)}</tr></tfoot>}
            </table></div></>}
        </Card>}
        {!current && !!list && <Empty>{t('rp_pick')}</Empty>}
      </>}
      {tab === 'log' && <Card>{!log.length ? <Empty>—</Empty> : <div className="table-wrap" tabIndex={0}><table className="table">
        <thead><tr><th>{t('rp_export_no')}</th><th>{t('rp_title')}</th><th>{t('rp_format')}</th><th className="num">{fill(t('rp_rows'), { n: '' })}</th><th>{t('created_at')}</th><th>{t('rp_by')}</th></tr></thead>
        <tbody>{log.map((e) => <tr key={e.id}><td><Link href={`/reports/verify/${e.id}`}><bdi dir="ltr">{e.number}</bdi></Link></td>
          <td>{L(list?.reports.find((r) => r.key === e.report_key) ?? { ar: e.report_key, en: e.report_key })}</td><td>{t(`fmt_${e.format}` as TKey)}</td>
          <td className="num">{e.row_count}</td><td className="small">{fmtDate(e.exported_at, locale)}</td><td>{e.exported_by_name}</td></tr>)}</tbody></table></div>}</Card>}
    </>
  );
}
export default function Page() { return <Suspense><Reports /></Suspense>; }
