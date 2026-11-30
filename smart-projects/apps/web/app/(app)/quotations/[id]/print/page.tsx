'use client';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { amountInWords } from '@smart-projects/measure';
import QRCode from 'qrcode';
import { Fragment, Suspense, useEffect, useState } from 'react';
import { groupLines, QDetail } from '@/components/quote/types';
import { Alert, Button, Empty } from '@/components/ui';
import { api } from '@/lib/api';
import { dictionaries, errorText, fmtDay, TKey, useI18n } from '@/lib/i18n';
import { PrintBrand } from '@/components/print/Brand';

const ar = dictionaries.ar, en = dictionaries.en;
/** Both languages on one line: Arabic first, English after a separator (the document is bilingual whatever the UI language). */
const Bi = ({ k, inline }: { k: TKey; inline?: boolean }) => <>{ar[k]}<span className={inline ? 'bi-en-inline' : 'bi-en'} lang="en" dir="ltr">{inline ? ` / ${en[k]}` : en[k]}</span></>;
const amount = (v: string | null | undefined) => v == null ? '—' : Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function QuotationPrint() {
  const { id } = useParams<{ id: string }>();
  const params = useSearchParams();
  const { t } = useI18n();
  const [d, setD] = useState<QDetail | null>(null);
  const [qr, setQr] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const v = params.get('version');
    api<QDetail>(`/quotations/${id}${v ? `?version=${v}` : ''}`).then(async (r) => {
      setD(r);
      // The QR carries the key facts as plain text, so anyone can compare the paper with the system's record.
      const text = [`SMART PROJECTS`, `${r.quotation.number} v${r.version.version}`, r.company?.name_ar ?? '', r.company?.vat_number ? `VAT ${r.company.vat_number}` : '',
        `${r.quotation.currency ?? 'SAR'} ${r.version.total}`, `VAT ${r.version.vat}`, `valid ${r.quotation.valid_until ?? ''}`, `status ${r.version.status}`].filter(Boolean).join('\n');
      setQr(await QRCode.toString(text, { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#0B1F3A', light: '#FFFFFF' } }));
    }).catch((e) => setError(errorText(e, t)));
  }, [id, params, t]);
  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;

  const v = d.version;
  const cur = d.quotation.currency ?? 'SAR';
  const official = ['approved', 'sent', 'accepted'].includes(v.status);
  const groups = groupLines(d.lines);
  let n = 0;

  return (
    <div className="sheet quote-sheet" dir="rtl" lang="ar">
      <div className="no-print row" style={{ justifyContent: 'space-between', marginBottom: 16 }}>
        <Link className="btn btn-secondary" href={`/quotations/${id}`}>{t('back')}</Link>
        <Button icon="print" onClick={() => window.print()}>{t('q_print')}</Button>
      </div>
      {!official && <div className="watermark" aria-hidden>{ar.qp_draft_watermark} · {en.qp_draft_watermark}</div>}

      <header className="sheet-head">
        <PrintBrand />
        <div>
          <h1>{ar.qp_title} <span className="bi-en" lang="en" dir="ltr">{en.qp_title_en}</span></h1>
          <div className="small">{d.company?.name_ar}{d.company?.name_en ? <span dir="ltr"> · {d.company.name_en}</span> : null}</div>
          {d.company?.vat_number && <div className="small"><Bi inline k="qp_vat_no" />: <bdi dir="ltr">{d.company.vat_number}</bdi></div>}
        </div>
      </header>

      <dl className="sheet-facts">
        <div><dt><Bi k="q_number" /></dt><dd><bdi dir="ltr">{d.quotation.number}</bdi> · v{v.version}</dd></div>
        <div><dt><Bi k="qp_date" /></dt><dd className="num">{fmtDay((v.approved_at ?? v.created_at).slice(0, 10), 'ar')}</dd></div>
        <div><dt><Bi k="q_valid_until" /></dt><dd className="num">{fmtDay(d.quotation.valid_until, 'ar')}</dd></div>
        <div><dt><Bi k="qp_to" /></dt><dd>{d.project.client_name ?? '—'}{d.project.client_phone && <div className="small" dir="ltr">{d.project.client_phone}</div>}
          {d.project.client_vat && <div className="small"><Bi inline k="qp_vat_no" />: <bdi dir="ltr">{d.project.client_vat}</bdi></div>}</dd></div>
        <div><dt><Bi k="qp_project" /></dt><dd>{d.project.name} · <bdi dir="ltr">{d.project.code}</bdi>{d.project.site_city && <div className="small">{d.project.site_city}</div>}</dd></div>
        <div><dt><Bi k="q_title" /></dt><dd>{d.quotation.title}</dd></div>
      </dl>

      <table className="quote-print-table">
        <thead><tr>
          <th>#</th><th><Bi k="q_line_desc" /></th><th className="num"><Bi k="q_qty" /></th><th><Bi k="unit" /></th>
          <th className="num"><Bi k="q_unit_price" /></th><th className="num"><Bi k="q_line_discount" /></th><th className="num"><Bi k="q_net" /></th>
        </tr></thead>
        <tbody>
          {groups.map((g, gi) => (
            <Fragment key={gi}>
              {g.label && <tr className="quote-group"><td colSpan={7}>{g.label}</td></tr>}
              {g.lines.map((l) => (
                <tr key={l.id}>
                  <td className="num">{++n}</td>
                  <td>{l.description}</td>
                  <td className="num">{Number(l.quantity)}</td>
                  <td>{ar[`u_${l.unit}` as TKey]} <span className="bi-en" lang="en" dir="ltr">{l.unit === 'm2' ? 'm²' : l.unit}</span></td>
                  <td className="num">{amount(l.unit_price)}</td>
                  <td className="num">{Number(l.discount_pct) ? `${Number(l.discount_pct)}%` : '—'}</td>
                  <td className="num">{amount(l.net)}</td>
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>

      <div className="quote-print-foot">
        <div className="quote-qr">
          {qr && <div className="qr" dangerouslySetInnerHTML={{ __html: qr }} />}
          <div className="small"><Bi k="qp_scan" /></div>
        </div>
        <table className="quote-print-totals">
          <tbody>
            <tr><th><Bi k="q_subtotal" /></th><td className="num">{amount(v.subtotal)} {cur}</td></tr>
            {Number(v.discount_amount) > 0 && <tr><th>{ar.q_discount} {Number(v.discount_pct)}%<span className="bi-en" lang="en" dir="ltr">{en.q_discount} {Number(v.discount_pct)}%</span></th><td className="num">− {amount(v.discount_amount)} {cur}</td></tr>}
            <tr><th><Bi k="q_taxable" /></th><td className="num">{amount(v.taxable)} {cur}</td></tr>
            {v.vat_breakdown.map((r) => <tr key={r.rate}><th>{ar.q_vat} {Number(r.rate)}%<span className="bi-en" lang="en" dir="ltr">{en.q_vat} {Number(r.rate)}%</span></th><td className="num">{amount(r.vat)} {cur}</td></tr>)}
            <tr className="grand"><th><Bi k="q_grand_total" /></th><td className="num" data-testid="print-total">{amount(v.total)} {cur}</td></tr>
          </tbody>
        </table>
      </div>

      <div className="amount-words">
        <div><strong>{ar.qp_amount_words}:</strong> <span data-testid="words-ar">{amountInWords(v.total, 'ar')}</span></div>
        <div lang="en" dir="ltr"><strong>{en.qp_amount_words}:</strong> <span data-testid="words-en">{amountInWords(v.total, 'en')}</span></div>
      </div>

      {v.notes && <section className="quote-terms"><h2><Bi k="q_notes" /></h2><p>{v.notes}</p></section>}
      {v.terms && <section className="quote-terms"><h2><Bi k="q_terms" /></h2><p>{v.terms}</p></section>}
      <p className="small muted"><Bi k="qp_not_invoice" /></p>

      <div className="sheet-signatures" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <div><Bi k="qp_company_sign" /><div className="sig-line" />{v.approved_by_name ?? ''}</div>
        <div><Bi k="qp_client_sign" /><div className="sig-line" /></div>
      </div>
    </div>
  );
}

export default function QuotationPrintPage() {
  return <Suspense><QuotationPrint /></Suspense>;
}
