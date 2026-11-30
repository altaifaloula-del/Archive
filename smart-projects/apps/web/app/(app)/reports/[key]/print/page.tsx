'use client';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import QRCode from 'qrcode';
import { Suspense, useEffect, useRef, useState } from 'react';
import { PaperStyle, PrintBrand, PrintSettings } from '@/components/print/Brand';
import { cell, isNum, ReportData } from '@/components/print/report';
import { Alert, Button, Empty, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fill, fmtDate, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

type Printed = ReportData & { export: { id: string; number: string; sha256: string; exported_at: string }; settings: PrintSettings };

/** One print layout for every report: brand and company logo, filters, table with totals, signature line, export number and verification QR. */
function ReportPrint() {
  const { key } = useParams<{ key: string }>();
  const sp = useSearchParams();
  const { t, locale } = useI18n();
  const { me } = useSession();
  const [d, setD] = useState<Printed | null>(null);
  const [qr, setQr] = useState('');
  const [paper, setPaper] = useState<'A4' | 'A5'>('A4');
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>('portrait');
  const [error, setError] = useState('');
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return; once.current = true;   // one export record per print view
    const body = Object.fromEntries(['from', 'to', 'projectId', 'locale'].map((k) => [k, sp.get(k) || undefined]).filter(([, v]) => v));
    api<Printed>(`/reports/${key}/print`, { method: 'POST', body }).then(async (r) => {
      setD(r); setPaper(r.settings.paper); setOrientation(r.report.landscape ? 'landscape' : r.settings.orientation);
      if (r.settings.show_qr) setQr(await QRCode.toString(`${window.location.origin}/reports/verify/${r.export.id}`, { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#0B1F3A', light: '#FFFFFF' } }));
    }).catch((e) => setError(errorText(e, t)));
  }, [key, sp, t]);
  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const L = (o: { ar: string; en: string }) => (locale === 'ar' ? o.ar : o.en);
  const period = [d.params.from && `${t('rp_from')} ${d.params.from}`, d.params.to && `${t('rp_to')} ${d.params.to}`].filter(Boolean).join(' — ') || t('rp_period_all');
  return (
    <div className={`sheet report-sheet ${paper.toLowerCase()} ${orientation}`} data-paper={paper}>
      <PaperStyle paper={paper} orientation={orientation} />
      <div className="no-print row" style={{ justifyContent: 'space-between', marginBottom: 16, flexWrap: 'wrap' }}>
        <Link className="btn btn-secondary" href={`/reports?r=${key}`}>{t('back')}</Link>
        <div className="row">
          <Select aria-label={t('rp_paper')} value={paper} onChange={(e) => setPaper(e.target.value as 'A4' | 'A5')}><option>A4</option><option>A5</option></Select>
          <Select aria-label={t('rp_orientation')} value={orientation} onChange={(e) => setOrientation(e.target.value as 'portrait' | 'landscape')}>
            <option value="portrait">{t('or_portrait')}</option><option value="landscape">{t('or_landscape')}</option></Select>
          <Button icon="print" onClick={() => window.print()}>{t('rp_print')}</Button>
        </div>
      </div>
      <header className="sheet-head">
        <PrintBrand settings={d.settings} />
        <div>
          <h1>{L(d.report)}</h1>
          <div className="small">{locale === 'ar' ? d.company?.name_ar : d.company?.name_en ?? d.company?.name_ar}</div>
          {d.settings.header_note && <div className="small muted">{d.settings.header_note}</div>}
        </div>
      </header>
      <div className="report-meta">
        <span>{period}{d.params.project && <> · <bdi dir="ltr">{d.params.project.code}</bdi> {d.params.project.name}</>}</span>
        <span>{fill(t('rp_rows'), { n: d.rows.length })}</span>
      </div>
      {!d.rows.length ? <p>{t('rp_no_rows')}</p> : <table>
        <thead><tr>{d.cols.map((c) => <th key={c.key} className={isNum(c) ? 'num' : ''}>{L(c)}</th>)}</tr></thead>
        <tbody>{d.rows.map((r, i) => <tr key={i}>{d.cols.map((c) => <td key={c.key} className={isNum(c) ? 'num' : ''}>{cell(c, r[c.key])}</td>)}</tr>)}</tbody>
        {Object.keys(d.totals).length > 0 && <tfoot><tr>{d.cols.map((c, i) => <td key={c.key} className={isNum(c) ? 'num' : ''}>{i === 0 ? t('rp_total') : cell(c, d.totals[c.key])}</td>)}</tr></tfoot>}
      </table>}
      <footer className="report-foot">
        <div>
          <div>{fill(t('rp_generated'), { date: fmtDate(d.export.exported_at, locale), name: me.user.full_name })}</div>
          <div>{t('rp_export_no')}: <bdi dir="ltr" data-testid="export-number">{d.export.number}</bdi> · SHA-256 <bdi dir="ltr">{d.export.sha256.slice(0, 16)}…</bdi></div>
          {d.settings.footer_note && <div>{d.settings.footer_note}</div>}
          {qr && <div>{t('rp_verify_hint')}</div>}
        </div>
        {qr && <div className="qr" data-testid="report-qr" dangerouslySetInnerHTML={{ __html: qr }} />}
      </footer>
    </div>
  );
}
export default function Page() { return <Suspense><ReportPrint /></Suspense>; }
