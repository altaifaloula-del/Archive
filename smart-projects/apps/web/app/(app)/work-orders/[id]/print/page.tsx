'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Spec, WoDetail } from '@/components/exec/wo';
import { Alert, Button, Empty } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fill, fmtDate, fmtDay, TKey, useI18n } from '@/lib/i18n';
import { PrintBrand } from '@/components/print/Brand';

/** Cutting sheet for the workshop: one block per opening with its frozen dimensions. */
export default function CuttingSheet() {
  const { id } = useParams<{ id: string }>();
  const { t, locale } = useI18n();
  const [d, setD] = useState<WoDetail | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api<WoDetail>(`/work-orders/${id}`).then(setD).catch((e) => setError(errorText(e, t))); }, [id, t]);
  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const w = d.workOrder;
  return (
    <div className="sheet">
      <div className="no-print row" style={{ justifyContent: 'space-between', marginBottom: 16 }}>
        <Link className="btn btn-secondary" href={`/work-orders/${id}`}>{t('back')}</Link>
        <Button icon="print" onClick={() => window.print()}>{t('wo_print')}</Button>
      </div>
      <header className="sheet-head">
        <PrintBrand />
        <div><h1>{t('wo_sheet_title')} <bdi dir="ltr">{w.number}</bdi></h1><div className="small">{fmtDate(new Date(), locale)}</div></div>
      </header>
      <dl className="sheet-facts">
        <div><dt>{t('project_name')}</dt><dd>{d.project.name} · <bdi dir="ltr">{d.project.code}</bdi></dd></div>
        <div><dt>{t('client')}</dt><dd>{d.project.client_name ?? '—'}</dd></div>
        <div><dt>{t('wo_team')}</dt><dd>{d.team?.name ?? '—'}</dd></div>
        <div><dt>{t('wo_due')}</dt><dd>{fmtDay(w.due_date, locale)}</dd></div>
        <div><dt>{t('tab_measurements')}</dt><dd>{fill(t('wo_measure_ref'), { v: w.measurement_version })}</dd></div>
        <div><dt>{t('status')}</dt><dd>{t(`wos_${w.status}` as TKey)}</dd></div>
      </dl>
      {w.notes && <p className="small"><strong>{t('q_notes')}:</strong> {w.notes}</p>}
      <div className="cut-grid">
        {d.lines.map((l, i) => (
          <article key={l.id} className="cut-block">
            <h3><span className="num">{i + 1}.</span> {l.label}{l.quantity > 1 ? ` × ${l.quantity}` : ''}</h3>
            <div className="small muted">{l.location} · {t(`mp_${l.product}` as TKey)}</div>
            <Spec line={l} />
            <div className="cut-check">☐ {t('wl_done')}</div>
          </article>
        ))}
      </div>
    </div>
  );
}
