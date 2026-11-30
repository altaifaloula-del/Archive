'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { formatLength, Unit } from '@smart-projects/measure';
import { useEffect, useState } from 'react';
import { MeasureData } from '@/components/measure/MeasurementsTab';
import { issueText, len, loadUnit, metres, unitLabel } from '@/components/measure/OpeningEditor';
import { OpeningDiagram } from '@/components/measure/OpeningDiagram';
import { Alert, Button, Empty } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDate, fmtDay, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { ProjectDetail } from '@/lib/types';
import { PrintBrand } from '@/components/print/Brand';

/** Printable measurement sheet (A4). The browser's "Save as PDF" produces the PDF. */
export default function MeasurementSheet() {
  const { id } = useParams<{ id: string }>();
  const { t, locale } = useI18n();
  const { me } = useSession();
  const [p, setP] = useState<ProjectDetail | null>(null);
  const [d, setD] = useState<MeasureData | null>(null);
  const [unit, setUnit] = useState<Unit>('cm');
  const [error, setError] = useState('');

  useEffect(() => {
    setUnit(loadUnit());
    Promise.all([api<ProjectDetail>(`/projects/${id}`), api<MeasureData>(`/projects/${id}/measurements`)])
      .then(([a, b]) => { setP(a); setD(b); }).catch((e) => setError(errorText(e, t)));
  }, [id, t]);
  if (!p || !d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;

  const u = unitLabel(unit, locale);
  const labels = { width: t('m_width'), height: t('m_height'), track: t('m_dg_track'), drop: t('m_dg_drop'), floor: locale === 'ar' ? 'الأرض' : 'Floor' };
  let n = 0;

  return (
    <div className="sheet">
      <div className="no-print row" style={{ justifyContent: 'space-between', marginBottom: 16 }}>
        <Link className="btn btn-secondary" href={`/projects/${id}`}>{t('back')}</Link>
        <Button icon="ruler" onClick={() => window.print()}>{t('m_print_now')}</Button>
      </div>

      <header className="sheet-head">
        <PrintBrand />
        <div>
          <h1>{t('m_print')}</h1>
          <div className="small">{me.tenant.name}</div>
        </div>
      </header>

      <dl className="sheet-facts">
        <div><dt>{t('code')}</dt><dd><bdi dir="ltr">{p.code}</bdi></dd></div>
        <div><dt>{t('project_name')}</dt><dd>{p.name}</dd></div>
        <div><dt>{t('client')}</dt><dd>{p.client?.name ?? '—'}</dd></div>
        <div><dt>{t('status')}</dt><dd>{t(`m_status_${d.set.status}` as TKey)} · {t('m_version')} {d.set.version}</dd></div>
        {d.set.approved_by_name && <div><dt>{t('m_approved_by')}</dt><dd>{d.set.approved_by_name} · {fmtDay(d.set.approved_at, locale)}</dd></div>}
        <div><dt>{t('m_printed')}</dt><dd>{fmtDate(new Date(), locale)}</dd></div>
      </dl>

      {d.sites.flatMap((s) => s.floors.flatMap((f) => f.rooms.map((r) => (
        <section key={r.id} className="sheet-room">
          <h2>{s.name} · {f.name} · {r.name}
            {r.geometry && <small> — {t('m_area')} {(r.geometry.areaMm2 / 1e6).toFixed(2)} {locale === 'ar' ? 'م٢' : 'm²'}</small>}</h2>
          {r.openings.map((o) => {
            const res = o.calc.ok ? o.calc.result! : null;
            n++;
            return (
              <article key={o.id} className="sheet-opening">
                <div className="sheet-diagram">
                  <OpeningDiagram compact product={o.product} widthMm={o.width_mm} heightMm={o.height_mm} mount={o.mount} lengthType={o.length_type}
                    trackHeightMm={o.track_height_mm} sillHeightMm={o.sill_height_mm} panels={o.params.panels}
                    trackWidthMm={res ? (res.product === 'curtain' ? res.trackWidthMm : res.blindWidthMm) : null}
                    dropMm={res ? (res.product === 'curtain' ? res.finishedDropMm : res.blindDropMm) : null} unit={unit} unitLabel={u} labels={labels} />
                </div>
                <div>
                  <h3><span className="num">{n}.</span> {o.label}{o.quantity > 1 ? ` (× ${o.quantity})` : ''}</h3>
                  <table className="sheet-table">
                    <tbody>
                      <tr><th>{t('m_product')}</th><td>{t(`mp_${o.product}` as TKey)} · {t(`mm_${o.mount}` as TKey)}{o.length_type ? ` · ${t(`ml_${o.length_type}` as TKey)}` : ''}</td></tr>
                      <tr><th>{t('m_width')} × {t('m_height')}</th><td className="num"><bdi dir="ltr">{formatLength(o.width_mm, unit)} × {formatLength(o.height_mm, unit)}</bdi> {u}</td></tr>
                      {o.track_height_mm != null && <tr><th>{t('m_track_height')}</th><td className="num">{len(o.track_height_mm, unit, locale)}</td></tr>}
                      {res?.product === 'curtain' && <>
                        <tr><th>{t('m_track_width')} / {t('m_drop')}</th><td className="num">{len(res.trackWidthMm, unit, locale)} / {len(res.finishedDropMm, unit, locale)}</td></tr>
                        <tr><th>{t('m_fullness')} · {t('m_panels')}</th><td className="num">{res.fullness} · {res.panels}</td></tr>
                        <tr><th>{t('m_widths')} · {t('m_cut_length')}</th><td className="num">{res.totalWidths ?? t('mt_railroad')} · {len(res.cutLengthMm, unit, locale)}</td></tr>
                        <tr><th>{t('m_fabric_order')}</th><td className="num"><strong>{metres(res.fabricOrderMm, locale)}</strong>{res.liningOrderMm ? ` · ${t('m_lining_order')} ${metres(res.liningOrderMm, locale)}` : ''}</td></tr>
                      </>}
                      {res?.product === 'roller_blind' && <>
                        <tr><th>{t('m_blind_size')}</th><td className="num">{len(res.blindWidthMm, unit, locale)} × {len(res.blindDropMm, unit, locale)}</td></tr>
                        <tr><th>{t('m_fabric_order')}</th><td className="num"><strong>{metres(res.fabricOrderMm, locale)}</strong></td></tr>
                      </>}
                      {o.calc.issues.length > 0 && <tr><th>!</th><td>{o.calc.issues.map((i) => issueText(i, t)).join(' · ')}</td></tr>}
                      {o.notes && <tr><th>{t('notes')}</th><td>{o.notes}</td></tr>}
                    </tbody>
                  </table>
                </div>
              </article>
            );
          })}
        </section>
      ))))}

      <section className="sheet-totals">
        <h2>{t('m_totals')}</h2>
        <table className="sheet-table">
          <tbody>
            <tr><th>{t('m_curtain_openings')}</th><td className="num">{d.totals.curtains.openings}</td><th>{t('m_total_fabric')}</th><td className="num"><strong>{metres(d.totals.curtains.fabricOrderMm, locale)}</strong></td></tr>
            <tr><th>{t('m_total_track')}</th><td className="num">{metres(d.totals.curtains.trackOrderMm, locale)}</td><th>{t('m_total_lining')}</th><td className="num">{metres(d.totals.curtains.liningOrderMm, locale)}</td></tr>
            <tr><th>{t('m_blind_openings')}</th><td className="num">{d.totals.blinds.openings}</td><th>{t('m_total_blind_area')}</th><td className="num">{(d.totals.blinds.areaMm2 / 1e6).toFixed(2)} {locale === 'ar' ? 'م٢' : 'm²'}</td></tr>
          </tbody>
        </table>
      </section>

      <footer className="sheet-signatures">
        {(['m_surveyor', 'm_approved_by', 'm_client_sign'] as TKey[]).map((k) => (
          <div key={k}><span>{t(k)}</span><div className="sig-line" /><small>{t('m_signature')}</small></div>
        ))}
      </footer>
    </div>
  );
}
