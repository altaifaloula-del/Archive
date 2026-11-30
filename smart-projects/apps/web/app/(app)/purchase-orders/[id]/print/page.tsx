'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { amountInWords } from '@smart-projects/measure';
import { useEffect, useState } from 'react';
import { Alert, Button, Empty } from '@/components/ui';
import { api } from '@/lib/api';
import { dictionaries, errorText, fmtDay, TKey, useI18n } from '@/lib/i18n';
import type { PoDetail } from '@/components/stock/po';
import { PrintBrand } from '@/components/print/Brand';

const ar = dictionaries.ar, en = dictionaries.en;
const Bi = ({ k }: { k: TKey }) => <>{ar[k]}<span className="bi-en" lang="en" dir="ltr">{en[k]}</span></>;
const amount = (v: string) => Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Printable purchase order (A4, Arabic with English labels). Unapproved orders print with a draft mark. */
export default function PurchaseOrderPrint() {
  const { id } = useParams<{ id: string }>();
  const { t } = useI18n();
  const [d, setD] = useState<PoDetail | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api<PoDetail>(`/purchase-orders/${id}`).then(setD).catch((e) => setError(errorText(e, t))); }, [id, t]);
  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const po = d.po;
  const official = !['draft', 'pending_approval', 'cancelled'].includes(po.status);
  return (
    <div className="sheet quote-sheet" dir="rtl" lang="ar">
      <div className="no-print row" style={{ justifyContent: 'space-between', marginBottom: 16 }}>
        <Link className="btn btn-secondary" href={`/purchase-orders/${id}`}>{t('back')}</Link>
        <Button icon="print" onClick={() => window.print()}>{t('po_print')}</Button>
      </div>
      {!official && <div className="watermark" aria-hidden>{ar.qp_draft_watermark} · {en.qp_draft_watermark}</div>}
      <header className="sheet-head">
        <PrintBrand />
        <div>
          <h1>{ar.po_print_title} <span className="bi-en" lang="en" dir="ltr">{en.po_print_title_en}</span></h1>
          <div className="small">{d.company?.name_ar}{d.company?.name_en ? <span dir="ltr"> · {d.company.name_en}</span> : null}</div>
          {d.company?.vat_number && <div className="small">{ar.qp_vat_no} / {en.qp_vat_no}: <bdi dir="ltr">{d.company.vat_number}</bdi></div>}
        </div>
      </header>
      <dl className="sheet-facts">
        <div><dt><Bi k="po_number" /></dt><dd><bdi dir="ltr">{po.number}</bdi></dd></div>
        <div><dt><Bi k="qp_date" /></dt><dd>{fmtDay((po.approved_at ?? po.created_at).slice(0, 10), 'ar')}</dd></div>
        <div><dt><Bi k="po_expected" /></dt><dd>{fmtDay(po.expected_date, 'ar')}</dd></div>
        <div><dt><Bi k="po_supplier" /></dt><dd>{d.supplier.name}{d.supplier.phone && <div className="small" dir="ltr">{d.supplier.phone}</div>}
          {d.supplier.vat_number && <div className="small">{ar.qp_vat_no}: <bdi dir="ltr">{d.supplier.vat_number}</bdi></div>}</dd></div>
        <div><dt><Bi k="po_deliver_to" /></dt><dd>{d.warehouse.name}{d.warehouse.address && <div className="small">{d.warehouse.address}</div>}</dd></div>
        {d.project && <div><dt><Bi k="qp_project" /></dt><dd>{d.project.name} · <bdi dir="ltr">{d.project.code}</bdi></dd></div>}
      </dl>
      <table className="quote-print-table">
        <thead><tr><th>#</th><th><Bi k="item" /></th><th><Bi k="po_supplier_sku" /></th><th className="num"><Bi k="po_qty" /></th><th><Bi k="unit" /></th>
          <th className="num"><Bi k="po_unit_cost" /></th><th className="num"><Bi k="q_net" /></th></tr></thead>
        <tbody>{d.lines.map((l, i) => (
          <tr key={l.id}><td className="num">{i + 1}</td><td>{l.description}</td><td dir="ltr">{l.supplier_sku ?? '—'}</td>
            <td className="num">{Number(l.quantity)}</td><td>{ar[`u_${l.unit}` as TKey]}</td><td className="num">{amount(l.unit_cost)}</td><td className="num">{amount(l.net)}</td></tr>))}</tbody>
      </table>
      <div className="quote-print-foot" style={{ gridTemplateColumns: '1fr' }}>
        <table className="quote-print-totals">
          <tbody>
            <tr><th><Bi k="q_subtotal" /></th><td className="num">{amount(po.subtotal)} {po.currency}</td></tr>
            <tr><th><Bi k="q_vat" /></th><td className="num">{amount(po.vat)} {po.currency}</td></tr>
            <tr className="grand"><th><Bi k="q_grand_total" /></th><td className="num">{amount(po.total)} {po.currency}</td></tr>
          </tbody>
        </table>
      </div>
      <div className="amount-words">
        <div><strong>{ar.qp_amount_words}:</strong> {amountInWords(po.total, 'ar')}</div>
        <div lang="en" dir="ltr"><strong>{en.qp_amount_words}:</strong> {amountInWords(po.total, 'en')}</div>
      </div>
      {po.notes && <section className="quote-terms"><h2><Bi k="q_notes" /></h2><p>{po.notes}</p></section>}
      <div className="sheet-signatures" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <div><Bi k="po_approved_by" /><div className="sig-line" />{po.approved_by_name ?? ''}</div>
        <div><Bi k="qp_company_sign" /><div className="sig-line" /></div>
      </div>
    </div>
  );
}
