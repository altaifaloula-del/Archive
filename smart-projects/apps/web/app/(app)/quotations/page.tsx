'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { QStatusBadge, QuoteRow } from '@/components/quote/QuotationsTab';
import { Alert, Card, Empty, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDay, fmtMoney, TKey, useI18n } from '@/lib/i18n';

const FILTERS = ['', 'draft', 'pending_approval', 'approved', 'sent', 'expired', 'accepted', 'rejected'] as const;

function QuotationsList() {
  const { t, locale } = useI18n();
  const params = useSearchParams();
  const router = useRouter();
  const status = params.get('status') ?? '';
  const [rows, setRows] = useState<QuoteRow[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setRows(null);
    api<QuoteRow[]>(`/quotations${status ? `?status=${status}` : ''}`).then(setRows).catch((e) => setError(errorText(e, t)));
  }, [status, t]);

  return (
    <>
      <PageHeader title={t('quotations_title')} hint={t('quotations_hint')} />
      <Alert>{error}</Alert>
      <Card>
        <div className="toolbar">
          <Select aria-label={t('status')} value={status} onChange={(e) => router.replace(e.target.value ? `/quotations?status=${e.target.value}` : '/quotations')}>
            {FILTERS.map((f) => <option key={f} value={f}>{f ? t(`qs_${f}` as TKey) : t('all')}</option>)}
          </Select>
        </div>
        {!rows ? <Empty>{t('loading')}</Empty> : !rows.length ? <Empty>{t('q_none')}</Empty> : (
          <div className="table-wrap" tabIndex={0}>
            <table className="table">
              <thead><tr><th>{t('q_number')}</th><th>{t('project_name')}</th><th>{t('client')}</th><th>{t('q_version')}</th><th>{t('status')}</th><th>{t('q_valid_until')}</th><th className="num">{t('q_total')}</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td><Link href={`/quotations/${r.id}`}><bdi dir="ltr">{r.number}</bdi></Link><div className="small muted">{r.title}</div></td>
                    <td><Link href={`/projects/${r.project_id}`}>{r.project_name}</Link><div className="small muted"><bdi dir="ltr">{r.project_code}</bdi></div></td>
                    <td>{r.client_name ?? '—'}</td>
                    <td className="num">{r.version}</td>
                    <td><QStatusBadge status={r.status} expired={r.expired} /></td>
                    <td className="num">{fmtDay(r.valid_until, locale)}</td>
                    <td className="num">{fmtMoney(r.total, locale)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

export default function QuotationsPage() {
  return <Suspense><QuotationsList /></Suspense>;
}
