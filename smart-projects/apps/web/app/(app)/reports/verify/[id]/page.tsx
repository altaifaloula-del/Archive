'use client';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Alert, Card, Empty, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fill, fmtDate, TKey, useI18n } from '@/lib/i18n';

interface V { export: { number: string; format: string; row_count: number; sha256: string; exported_at: string; exported_by_name: string; params: Record<string, string | null> };
  report: { ar: string; en: string }; current: { sha256: string; row_count: number }; unchanged: boolean }

/** Where the QR of a printed report leads: the export record and whether the data is still the same. */
export default function VerifyPage() {
  const { id } = useParams<{ id: string }>();
  const { t, locale } = useI18n();
  const [v, setV] = useState<V | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api<V>(`/reports/exports/${id}/verify`).then(setV).catch((e) => setError(errorText(e, t))); }, [id, t]);
  if (!v) return <><PageHeader title={t('rp_verify_title')} /><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  return (
    <>
      <PageHeader title={t('rp_verify_title')} hint={locale === 'ar' ? v.report.ar : v.report.en} />
      <Card>
        <p className={v.unchanged ? 'verify-ok' : 'verify-bad'} data-testid="verify-result"><strong>{v.unchanged ? `✓ ${t('rp_unchanged')}` : `✗ ${t('rp_changed')}`}</strong></p>
        <dl className="facts small">
          <dt>{t('rp_export_no')}</dt><dd><bdi dir="ltr">{v.export.number}</bdi> · {t(`fmt_${v.export.format}` as TKey)}</dd>
          <dt>{t('created_at')}</dt><dd>{fmtDate(v.export.exported_at, locale)} · {v.export.exported_by_name}</dd>
          <dt>{t('rp_from')} / {t('rp_to')}</dt><dd>{v.export.params.from ?? '—'} / {v.export.params.to ?? '—'}</dd>
          <dt>SHA-256</dt><dd><bdi dir="ltr" className="mono">{v.export.sha256}</bdi></dd>
          <dt /><dd>{fill(t('rp_rows_then_now'), { then: v.export.row_count, now: v.current.row_count })}</dd>
        </dl>
      </Card>
    </>
  );
}
