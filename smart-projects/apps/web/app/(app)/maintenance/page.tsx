'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { Alert, Badge, Card, Empty, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDate, TKey, useI18n } from '@/lib/i18n';

interface Row { id: string; number: string; title: string; category: string; priority: string; status: string; source: string; under_warranty: boolean; rating: number | null;
  created_at: string; project_id: string; project_name: string; client_name: string | null; visit_at: string | null }
interface Stats { totals: { total: number; open: number; under_warranty: number; avg_rating: string | null; rated: number; avg_days_to_resolve: string | null };
  byCategory: { category: string; n: number }[]; byItem: { sku: string; name_ar: string; supplier_name: string | null; n: number }[] }

function List() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const status = useSearchParams().get('status') ?? '';
  const [rows, setRows] = useState<Row[] | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { setRows(null); api<Row[]>(`/maintenance${status ? `?status=${status}` : ''}`).then(setRows).catch((e) => setError(errorText(e, t))); }, [status, t]);
  useEffect(() => { api<Stats>('/maintenance/stats').then(setStats).catch(() => undefined); }, []);
  return (
    <>
      <PageHeader title={t('mt_title')} hint={t('mt_hint')} />
      <Alert>{error}</Alert>
      {stats && <div className="grid grid-kpi" style={{ marginBottom: 16 }}>
        <div className="kpi"><div><div className="kpi-label">{t('kpi_mr_open')}</div><div className="kpi-value">{stats.totals.open}</div></div></div>
        <div className="kpi"><div><div className="kpi-label">{t('mt_avg_rating')} ({stats.totals.rated})</div><div className="kpi-value">{stats.totals.avg_rating ?? '—'} ★</div></div></div>
        <div className="kpi"><div><div className="kpi-label">{t('mt_avg_days')}</div><div className="kpi-value">{stats.totals.avg_days_to_resolve ?? '—'}</div></div></div>
        <div className="kpi"><div><div className="kpi-label">{t('mt_by_item')}</div><div className="small">{stats.byItem.slice(0, 3).map((i) => `${i.sku} (${i.n})`).join(' · ') || '—'}</div></div></div>
      </div>}
      <Card>
        <div className="toolbar"><Select aria-label={t('status')} value={status} onChange={(e) => router.replace(e.target.value ? `/maintenance?status=${e.target.value}` : '/maintenance')}>
          {['', 'open', 'scheduled', 'resolved', 'closed', 'cancelled'].map((s) => <option key={s} value={s}>{s ? t(`mrs_${s}` as TKey) : t('all')}</option>)}</Select></div>
        {!rows ? <Empty>{t('loading')}</Empty> : !rows.length ? <Empty>—</Empty> : (
          <div className="table-wrap" tabIndex={0}><table className="table">
            <thead><tr><th>{t('po_number')}</th><th>{t('mr_title')}</th><th>{t('project_name')}</th><th>{t('status')}</th><th>{t('mt_visit')}</th><th /></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}><td><Link href={`/maintenance/${r.id}`}><bdi dir="ltr">{r.number}</bdi></Link>{r.source === 'portal' && <div className="small muted">{t('mt_source_portal')}</div>}</td>
                <td>{r.title}<div className="small muted">{t(`mrc_${r.category}` as TKey)}{r.priority === 'urgent' && <> · <Badge tone="danger">{t('mrp_urgent')}</Badge></>}</div></td>
                <td><Link href={`/projects/${r.project_id}`}>{r.project_name}</Link><div className="small muted">{r.client_name}</div></td>
                <td><Badge tone={r.status === 'open' ? 'gold' : r.status === 'resolved' || r.status === 'closed' ? 'success' : 'navy'}>{t(`mrs_${r.status}` as TKey)}</Badge>
                  <div className="small muted">{r.under_warranty ? t('mr_under_warranty') : t('mr_paid')}</div></td>
                <td className="small">{r.visit_at ? fmtDate(r.visit_at, locale) : '—'}</td>
                <td>{r.rating ? '★'.repeat(r.rating) : ''}</td></tr>))}</tbody>
          </table></div>
        )}
      </Card>
    </>
  );
}
export default function Page() { return <Suspense><List /></Suspense>; }
