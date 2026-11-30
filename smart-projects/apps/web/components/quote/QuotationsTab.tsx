'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Empty } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDay, fmtMoney, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

export interface QuoteRow {
  id: string; number: string; title: string; valid_until: string | null; created_at: string; version: number; status: QStatus;
  total: string; margin_pct?: string | null; expired: boolean; project_id?: string; project_code?: string; project_name?: string; client_name?: string | null;
}
export type QStatus = 'draft' | 'pending_approval' | 'approved' | 'sent' | 'accepted' | 'rejected' | 'superseded';

export const qTone = (s: QStatus, expired = false): 'neutral' | 'gold' | 'success' | 'danger' | 'navy' =>
  expired ? 'danger' : s === 'accepted' ? 'success' : s === 'rejected' ? 'danger' : s === 'pending_approval' ? 'gold' : s === 'sent' || s === 'approved' ? 'navy' : 'neutral';

export function QStatusBadge({ status, expired }: { status: QStatus; expired?: boolean }) {
  const { t } = useI18n();
  return <Badge tone={qTone(status, expired)}>{t(`qs_${expired ? 'expired' : status}` as TKey)}</Badge>;
}

/** Quotations of one project, with creation from the approved measurements. */
export function QuotationsTab({ projectId }: { projectId: string }) {
  const { t, locale } = useI18n();
  const { canAny } = useSession();
  const router = useRouter();
  const [rows, setRows] = useState<QuoteRow[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api<QuoteRow[]>(`/projects/${projectId}/quotations`).then(setRows).catch((e) => setError(errorText(e, t))), [projectId, t]);
  // null = unknown (no right to view measurements): the API still decides when the button is used.
  const [hasApprovedMeasurements, setHasApproved] = useState<boolean | null>(null);
  useEffect(() => {
    void load();
    api<{ approvals: unknown[] }>(`/projects/${projectId}/measurements`).then((m) => setHasApproved(m.approvals.length > 0)).catch(() => setHasApproved(null));
  }, [load, projectId]);

  const create = async (fromMeasurements: boolean) => {
    setBusy(true); setError('');
    try {
      const r = await api<{ id: string }>(`/projects/${projectId}/quotations${fromMeasurements ? '/from-measurements' : ''}`, { method: 'POST', body: {} });
      router.push(`/quotations/${r.id}`);
    } catch (e) { setError(errorText(e, t)); setBusy(false); }
  };
  const canCreate = canAny('quotations.create');

  return (
    <Card title={t('tab_quotations')} actions={canCreate && <>
      <Button className="btn-sm" icon="ruler" disabled={busy || hasApprovedMeasurements === false} onClick={() => create(true)}>{t('q_from_measurements')}</Button>
      <Button className="btn-sm" variant="secondary" icon="plus" disabled={busy} onClick={() => create(false)}>{t('q_blank')}</Button>
    </>}>
      <Alert>{error}</Alert>
      {canCreate && hasApprovedMeasurements === false && <Alert tone="info">{t('q_need_measurements')}</Alert>}
      {!rows ? <Empty>{t('loading')}</Empty> : !rows.length ? <Empty>{t('q_none')}</Empty> : (
        <div className="table-wrap" tabIndex={0}>
          <table className="table">
            <thead><tr><th>{t('q_number')}</th><th>{t('q_title')}</th><th>{t('q_version')}</th><th>{t('status')}</th><th>{t('q_valid_until')}</th><th className="num">{t('q_total')}</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/quotations/${r.id}`}><bdi dir="ltr">{r.number}</bdi></Link></td>
                  <td>{r.title}</td>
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
  );
}
