'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Alert, Badge, Card, Empty, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDay, fmtMoney, TKey, useI18n } from '@/lib/i18n';

interface AR { items: { id: string; number: string; total: string; balance: string; due_date: string; project_id: string; project_name: string; project_code: string;
  client_name: string | null; days_overdue: number; bucket: string }[]; aging: Record<string, string>; total: string }
const BUCKETS = ['current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus'] as const;

export default function ReceivablesPage() {
  const { t, locale } = useI18n();
  const [d, setD] = useState<AR | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api<AR>('/receivables').then(setD).catch((e) => setError(errorText(e, t))); }, [t]);
  const money = (v: string) => fmtMoney(v, locale);
  return (
    <>
      <PageHeader title={t('ar_title')} hint={t('ar_hint')} />
      <Alert>{error}</Alert>
      {!d ? <Empty>{t('loading')}</Empty> : <>
        <div className="grid grid-kpi aging" style={{ marginBottom: 16 }}>
          {BUCKETS.map((b) => <div key={b} className={`kpi ${b !== 'current' && Number(d.aging[b]) > 0 ? 'kpi-alert' : ''}`}><div>
            <div className="kpi-label">{t(`ar_${b}` as TKey)}</div><div className="kpi-value num fin-kpi" data-bucket={b}>{money(d.aging[b])}</div></div></div>)}
        </div>
        <Card title={`${t('ar_total')}: ${money(d.total)}`}>
          {!d.items.length ? <Empty>{t('ar_none')}</Empty> : (
            <div className="table-wrap" tabIndex={0}><table className="table">
              <thead><tr><th>{t('inv_number')}</th><th>{t('client')}</th><th>{t('project_name')}</th><th>{t('inv_due')}</th><th className="num">{t('ar_days')}</th>
                <th className="num">{t('q_total')}</th><th className="num">{t('inv_balance')}</th></tr></thead>
              <tbody>{d.items.map((i) => (
                <tr key={i.id}><td><Link href={`/invoices/${i.id}`}><bdi dir="ltr">{i.number}</bdi></Link></td><td>{i.client_name ?? '—'}</td>
                  <td><Link href={`/projects/${i.project_id}`}>{i.project_name}</Link></td><td className="num">{fmtDay(i.due_date, locale)}</td>
                  <td className="num">{i.days_overdue > 0 ? <Badge tone={i.days_overdue > 60 ? 'danger' : 'gold'}>{i.days_overdue}</Badge> : '—'}</td>
                  <td className="num">{money(i.total)}</td><td className="num"><strong>{money(i.balance)}</strong></td></tr>))}</tbody>
            </table></div>
          )}
        </Card>
      </>}
    </>
  );
}
