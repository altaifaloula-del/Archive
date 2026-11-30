'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { amountInWords } from '@smart-projects/measure';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { Alert, Button, Empty } from '@/components/ui';
import { api } from '@/lib/api';
import { dictionaries, errorText, fmtDay, useI18n } from '@/lib/i18n';

interface I { invoice: { number: string; kind: string; invoice_type: string; title: string; issued_at: string; due_date: string | null; subtotal: string; vat: string; total: string;
  vat_breakdown: { rate: string; vat: string }[]; qr_tlv: string; seller: any; buyer: any; project_id: string }; lines: { description: string; quantity: string; unit_price: string; vat_rate: string; net: string }[]; paid: string; balance: string | null }
const ar = dictionaries.ar, en = dictionaries.en;
const amount = (v: string) => Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The client's copy of an issued tax invoice, printable, with the same QR code. */
export default function PortalInvoice() {
  const { id } = useParams<{ id: string }>();
  const { t } = useI18n();
  const [d, setD] = useState<I | null>(null);
  const [qr, setQr] = useState('');
  const [error, setError] = useState('');
  useEffect(() => { api<I>(`/portal/invoices/${id}`).then(async (r) => { setD(r); setQr(await QRCode.toString(r.invoice.qr_tlv, { type: 'svg', margin: 0 })); }).catch((e) => setError(errorText(e, t))); }, [id, t]);
  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const i = d.invoice;
  const title = i.kind === 'credit_note' ? [ar.inv_credit, en.inv_credit_en] : i.invoice_type === 'standard' ? [ar.inv_title, en.inv_title_en] : [ar.inv_simplified, en.inv_simplified_en];
  return (
    <div className="sheet quote-sheet invoice-sheet" dir="rtl" lang="ar">
      <div className="no-print row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <Link className="btn btn-secondary btn-sm" href={`/portal/projects/${i.project_id}`}>{t('back')}</Link>
        <Button className="btn-sm" icon="print" onClick={() => window.print()}>{t('q_print')}</Button>
      </div>
      <header className="sheet-head"><img src="/logo-horizontal.svg" alt="SMART PROJECTS" />
        <div><h1>{title[0]} <span className="bi-en" lang="en" dir="ltr">{title[1]}</span></h1><bdi dir="ltr">{i.number}</bdi></div></header>
      <div className="parties">
        <section><h3>{ar.inv_seller}</h3><strong>{i.seller.name_ar}</strong><div className="small">{ar.inv_vat_no}: <bdi dir="ltr">{i.seller.vat_number}</bdi></div><div className="small">{i.seller.address}</div></section>
        <section><h3>{ar.inv_buyer}</h3><strong>{i.buyer.name}</strong>{i.buyer.vat_number && <div className="small">{ar.inv_vat_no}: <bdi dir="ltr">{i.buyer.vat_number}</bdi></div>}</section>
        <section className="dates"><div><span className="muted small">{ar.inv_issue_date}</span><div>{fmtDay(i.issued_at.slice(0, 10), 'ar')}</div></div>
          {i.due_date && <div><span className="muted small">{ar.inv_due}</span><div>{fmtDay(i.due_date, 'ar')}</div></div>}</section>
      </div>
      <p><strong>{i.title}</strong></p>
      <table className="quote-print-table"><tbody>{d.lines.map((l, k) => <tr key={k}><td>{l.description}</td><td className="num">{Number(l.quantity)}</td><td className="num">{amount(l.unit_price)}</td><td className="num">{Number(l.vat_rate)}%</td><td className="num">{amount(l.net)}</td></tr>)}</tbody></table>
      <div className="quote-print-foot">
        <div className="quote-qr">{qr && <div className="qr" dangerouslySetInnerHTML={{ __html: qr }} />}</div>
        <table className="quote-print-totals"><tbody>
          <tr><th>{ar.q_taxable}</th><td className="num">{amount(i.subtotal)} SAR</td></tr>
          {i.vat_breakdown.map((r) => <tr key={r.rate}><th>{ar.q_vat} {Number(r.rate)}%</th><td className="num">{amount(r.vat)} SAR</td></tr>)}
          <tr className="grand"><th>{ar.q_grand_total}</th><td className="num">{amount(i.total)} SAR</td></tr>
          {d.balance != null && <tr><th>{ar.inv_balance}</th><td className="num" data-testid="portal-balance">{amount(d.balance)} SAR</td></tr>}
        </tbody></table>
      </div>
      <div className="amount-words"><div>{amountInWords(i.total, 'ar')}</div><div dir="ltr" lang="en">{amountInWords(i.total, 'en')}</div></div>
    </div>
  );
}
