'use client';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { amountInWords, quoteTotals } from '@smart-projects/measure';
import QRCode from 'qrcode';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { ReceiptDialog } from '@/components/fin/ReceiptDialog';
import { Alert, Badge, Button, Empty, Field, Input, Modal, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { dictionaries, errorText, fmtDay, TKey, useI18n } from '@/lib/i18n';
import { PrintBrand } from '@/components/print/Brand';

interface Line { id: string; description: string; quantity: string; unit: string; unit_price: string; discount_pct: string; vat_rate: string; net: string }
interface Inv {
  invoice: { id: string; number: string | null; kind: 'invoice' | 'credit_note'; status: 'draft' | 'issued'; invoice_type: 'standard' | 'simplified' | null; title: string;
    project_id: string; supply_date: string | null; due_date: string | null; notes: string | null; reason: string | null; milestone_pct: string | null;
    subtotal: string; vat: string; total: string; vat_breakdown: { rate: string; taxable: string; vat: string }[]; qr_tlv: string | null; issued_at: string | null;
    buyer: { name?: string; contact?: string; vat_number?: string | null; phone?: string | null; address?: string | null };
    seller: { name_ar?: string; name_en?: string | null; vat_number?: string; address?: string; cr_number?: string | null; bank?: string | null };
    created_by_name: string | null; issued_by_name: string | null };
  lines: Line[];
  project: { id: string; code: string; name: string; client_name: string | null; client_vat: string | null };
  original: { id: string; number: string; issued_at: string; total: string } | null;
  credits: { id: string; number: string | null; status: string; total: string }[];
  receipts: { id: string; number: string; amount: string; status: string; received_on: string }[];
  annex: { description: string; quantity: string; unit: string; unit_price: string; net: string; group_label: string | null }[];
  balance: string | null;
  rights: { edit: boolean; approve: boolean; receive: boolean };
}
const ar = dictionaries.ar, en = dictionaries.en;
const Bi = ({ k }: { k: TKey }) => <>{ar[k]}<span className="bi-en" lang="en" dir="ltr">{en[k]}</span></>;
const amount = (v: string) => Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const blank = { description: '', quantity: '1', unit: 'each', unitPrice: '', vatRate: '15' };

export default function InvoicePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { t, locale } = useI18n();
  const [d, setD] = useState<Inv | null>(null);
  const [error, setError] = useState('');
  const [qr, setQr] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [credit, setCredit] = useState<string | null>(null);
  const [add, setAdd] = useState<typeof blank | null>(null);
  const [edits, setEdits] = useState<Record<string, Partial<Line>>>({});
  const [head, setHead] = useState({ title: '', dueDate: '', supplyDate: '', notes: '' });
  const [receipt, setReceipt] = useState(false);
  const [formErr, setFormErr] = useState('');

  const load = useCallback(() => api<Inv>(`/invoices/${id}`).then(async (r) => {
    setD(r); setEdits({});
    setHead({ title: r.invoice.title, dueDate: r.invoice.due_date ?? '', supplyDate: r.invoice.supply_date ?? '', notes: r.invoice.notes ?? '' });
    setQr(r.invoice.qr_tlv ? await QRCode.toString(r.invoice.qr_tlv, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' }) : '');
  }).catch((e) => setError(errorText(e, t))), [id, t]);
  useEffect(() => { void load(); }, [load]);
  const live = useMemo(() => {
    if (!d) return null;
    try { return quoteTotals(d.lines.map((l) => { const e = { ...l, ...edits[l.id] }; return { quantity: e.quantity, unitPrice: e.unit_price, discountPct: e.discount_pct, vatRate: e.vat_rate }; })); }
    catch { return null; }
  }, [d, edits]);
  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const i = d.invoice;
  const draft = i.status === 'draft';
  const editable = draft && d.rights.edit;
  const cn = i.kind === 'credit_note';

  const saveLine = async (l: Line) => {
    const e = edits[l.id]; if (!e) return;
    const map: Record<string, string> = { description: 'description', quantity: 'quantity', unit_price: 'unitPrice', vat_rate: 'vatRate' };
    const body = Object.fromEntries(Object.entries(e).filter(([k, v]) => map[k] && v !== (l as any)[k]).map(([k, v]) => [map[k], v]));
    if (!Object.keys(body).length) return;
    try { await api(`/invoice-lines/${l.id}`, { method: 'PATCH', body }); await load(); } catch (err) { setError(errorText(err, t)); }
  };
  const saveHead = async () => {
    try { await api(`/invoices/${id}`, { method: 'PATCH', body: { title: head.title, dueDate: head.dueDate || null, supplyDate: head.supplyDate || null, notes: head.notes || null } }); await load(); }
    catch (err) { setError(errorText(err, t)); }
  };
  const addLine = async (e: FormEvent) => {
    e.preventDefault(); if (!add) return; setFormErr('');
    try { await api(`/invoices/${id}/lines`, { method: 'POST', body: add }); setAdd(null); await load(); } catch (err) { setFormErr(errorText(err, t)); }
  };
  const issue = async () => {
    setFormErr('');
    try { await api(`/invoices/${id}/issue`, { method: 'POST', body: {} }); setConfirm(false); await load(); } catch (err) { setFormErr(errorText(err, t)); }
  };
  const makeCredit = async () => {
    setFormErr('');
    try { const r = await api<{ id: string }>(`/invoices/${id}/credit-note`, { method: 'POST', body: { reason: credit } }); router.push(`/invoices/${r.id}`); }
    catch (err) { setFormErr(errorText(err, t)); }
  };
  const titleKey: [TKey, TKey] = cn ? ['inv_credit', 'inv_credit_en'] : i.invoice_type === 'standard' ? ['inv_title', 'inv_title_en'] : ['inv_simplified', 'inv_simplified_en'];
  const totals = draft && live ? { subtotal: live.subtotal, vat: live.vat, total: live.total, vat_breakdown: live.vatByRate } : { subtotal: i.subtotal, vat: i.vat, total: i.total, vat_breakdown: i.vat_breakdown };

  return (
    <div className="sheet quote-sheet invoice-sheet" dir="rtl" lang="ar">
      <div className="no-print row" style={{ justifyContent: 'space-between', marginBottom: 12, flexWrap: 'wrap' }}>
        <Link className="btn btn-secondary btn-sm" href={`/projects/${i.project_id}`}>{t('back')}</Link>
        <div className="row">
          {editable && <Button className="btn-sm" variant="secondary" icon="plus" onClick={() => { setFormErr(''); setAdd({ ...blank }); }}>{t('inv_add_line')}</Button>}
          {draft && (cn ? d.rights.approve : d.rights.edit) && <Button className="btn-sm" onClick={() => { setFormErr(''); setConfirm(true); }}>{cn ? t('inv_issue_cn') : t('inv_issue')}</Button>}
          {!draft && !cn && d.rights.receive && Number(d.balance) > 0 && <Button className="btn-sm" icon="coins" onClick={() => setReceipt(true)}>{t('rc_new')}</Button>}
          {!draft && !cn && d.rights.edit && <Button className="btn-sm" variant="secondary" onClick={() => { setFormErr(''); setCredit(''); }}>{t('inv_credit_new')}</Button>}
          {!draft && <Button className="btn-sm" icon="print" onClick={() => window.print()}>{t('q_print')}</Button>}
        </div>
      </div>
      <Alert>{error}</Alert>
      {draft && <div className="watermark" aria-hidden>{ar.qp_draft_watermark} · {en.qp_draft_watermark}</div>}

      <header className="sheet-head">
        <PrintBrand />
        <div><h1 data-testid="invoice-title">{ar[titleKey[0]]} <span className="bi-en" lang="en" dir="ltr">{en[titleKey[1]]}</span></h1>
          {i.number && <div className="num"><bdi dir="ltr" data-testid="invoice-number">{i.number}</bdi></div>}</div>
      </header>

      <div className="parties">
        <section><h3><Bi k="inv_seller" /></h3>
          {draft ? <p className="small muted">—</p> : <>
            <strong>{i.seller.name_ar}</strong>{i.seller.name_en && <div dir="ltr" className="small">{i.seller.name_en}</div>}
            <div className="small">{ar.inv_vat_no}: <bdi dir="ltr">{i.seller.vat_number}</bdi></div>
            {i.seller.cr_number && <div className="small">{ar.inv_cr}: <bdi dir="ltr">{i.seller.cr_number}</bdi></div>}
            <div className="small">{i.seller.address}</div></>}
        </section>
        <section><h3><Bi k="inv_buyer" /></h3>
          {draft ? <><strong>{d.project.client_name ?? '—'}</strong>{d.project.client_vat && <div className="small">{ar.inv_vat_no}: <bdi dir="ltr">{d.project.client_vat}</bdi></div>}</> : <>
            <strong>{i.buyer.name}</strong>{i.buyer.vat_number && <div className="small">{ar.inv_vat_no}: <bdi dir="ltr" data-testid="buyer-vat">{i.buyer.vat_number}</bdi></div>}
            {i.buyer.address && <div className="small">{i.buyer.address}</div>}{i.buyer.phone && <div className="small" dir="ltr">{i.buyer.phone}</div>}</>}
        </section>
        <section className="dates">
          <div><span className="muted small"><Bi k="inv_issue_date" /></span><div>{i.issued_at ? new Intl.DateTimeFormat('ar-SA-u-nu-latn-ca-gregory', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Riyadh' }).format(new Date(i.issued_at)) : '—'}</div></div>
          {editable ? <>
            <Field label={t('inv_supply_date')}>{(fid) => <Input id={fid} type="date" value={head.supplyDate} onChange={(e) => setHead({ ...head, supplyDate: e.target.value })} onBlur={saveHead} />}</Field>
            {!cn && <Field label={t('inv_due')}>{(fid) => <Input id={fid} type="date" value={head.dueDate} onChange={(e) => setHead({ ...head, dueDate: e.target.value })} onBlur={saveHead} />}</Field>}
          </> : <>
            <div><span className="muted small"><Bi k="inv_supply_date" /></span><div>{fmtDay(i.supply_date, 'ar')}</div></div>
            {!cn && <div><span className="muted small"><Bi k="inv_due" /></span><div>{fmtDay(i.due_date, 'ar')}</div></div>}</>}
        </section>
      </div>
      {cn && <p className="small"><strong>{ar.inv_original}:</strong> <Link href={`/invoices/${d.original!.id}`}><bdi dir="ltr">{d.original!.number}</bdi></Link> · {i.reason}</p>}
      {editable ? <Field label={t('q_title')}>{(fid) => <Input id={fid} value={head.title} onChange={(e) => setHead({ ...head, title: e.target.value })} onBlur={saveHead} />}</Field>
        : <p><strong>{i.title}</strong> · {d.project.name} <bdi dir="ltr">({d.project.code})</bdi></p>}

      <table className="quote-print-table">
        <thead><tr><th>#</th><th><Bi k="q_line_desc" /></th><th className="num"><Bi k="q_qty" /></th><th className="num"><Bi k="q_unit_price" /></th>
          <th className="num"><Bi k="vat_rate" /></th><th className="num"><Bi k="q_net" /></th>{editable && <th className="no-print" />}</tr></thead>
        <tbody>{d.lines.map((l, k) => (
          <tr key={l.id} data-desc={l.description}>
            <td className="num">{k + 1}</td>
            <td>{editable ? <Input aria-label={t('q_line_desc')} value={edits[l.id]?.description ?? l.description} onChange={(e) => setEdits({ ...edits, [l.id]: { ...edits[l.id], description: e.target.value } })} onBlur={() => saveLine(l)} /> : l.description}</td>
            <td className="num">{editable ? <Input className="num-input narrow" aria-label={t('q_qty')} value={edits[l.id]?.quantity ?? l.quantity} onChange={(e) => setEdits({ ...edits, [l.id]: { ...edits[l.id], quantity: e.target.value } })} onBlur={() => saveLine(l)} /> : Number(l.quantity)}</td>
            <td className="num">{editable ? <Input className="num-input" aria-label={t('q_unit_price')} value={edits[l.id]?.unit_price ?? l.unit_price} onChange={(e) => setEdits({ ...edits, [l.id]: { ...edits[l.id], unit_price: e.target.value } })} onBlur={() => saveLine(l)} /> : amount(l.unit_price)}</td>
            <td className="num">{Number(l.vat_rate)}%</td>
            <td className="num">{amount(l.net)}</td>
            {editable && <td className="no-print"><Button className="btn-sm" variant="ghost" onClick={async () => { try { await api(`/invoice-lines/${l.id}`, { method: 'DELETE' }); await load(); } catch (e) { setError(errorText(e, t)); } }}>{t('delete')}</Button></td>}
          </tr>))}</tbody>
      </table>

      <div className="quote-print-foot">
        <div className="quote-qr">{qr ? <><div className="qr" dangerouslySetInnerHTML={{ __html: qr }} data-testid="zatca-qr" /><div className="small">{ar.inv_qr_note}</div></> : null}</div>
        <table className="quote-print-totals"><tbody>
          <tr><th><Bi k="q_taxable" /></th><td className="num">{amount(totals.subtotal)} SAR</td></tr>
          {totals.vat_breakdown.map((r) => <tr key={r.rate}><th>{ar.q_vat} {Number(r.rate)}%<span className="bi-en" lang="en" dir="ltr">{en.q_vat} {Number(r.rate)}%</span></th><td className="num">{amount(r.vat)} SAR</td></tr>)}
          <tr className="grand"><th><Bi k="q_grand_total" /></th><td className="num" data-testid="invoice-total">{amount(totals.total)} SAR</td></tr>
        </tbody></table>
      </div>
      <div className="amount-words">
        <div><strong>{ar.qp_amount_words}:</strong> {amountInWords(totals.total, 'ar')}</div>
        <div lang="en" dir="ltr"><strong>{en.qp_amount_words}:</strong> {amountInWords(totals.total, 'en')}</div>
      </div>
      {!draft && i.seller.bank && <p className="small"><strong>{ar.inv_bank}:</strong> <bdi dir="ltr">{i.seller.bank}</bdi></p>}
      {editable ? <Field label={t('q_notes')}>{(fid) => <Textarea id={fid} rows={2} value={head.notes} onChange={(e) => setHead({ ...head, notes: e.target.value })} onBlur={saveHead} />}</Field>
        : i.notes && <p className="small">{i.notes}</p>}

      {d.annex.length > 0 && <section className="annex"><h2 className="sheet-section"><Bi k="inv_annex" /></h2>
        <table className="quote-print-table"><tbody>{d.annex.map((a, k) => (
          <tr key={k}><td>{a.group_label ? `${a.group_label} · ` : ''}{a.description}</td><td className="num">{Number(a.quantity)} {ar[`u_${a.unit}` as TKey] ?? a.unit}</td><td className="num">{amount(a.net)}</td></tr>))}</tbody></table>
        {i.milestone_pct && Number(i.milestone_pct) < 100 && <p className="small muted">{ar.inv_milestone}: {Number(i.milestone_pct)}%</p>}</section>}

      {!draft && <div className="no-print fin-side">
        {!cn && <p><strong>{t('inv_balance')}:</strong> <span className="num" data-testid="invoice-balance">{amount(d.balance ?? "0")}</span> SAR</p>}
        {d.receipts.length > 0 && <ul className="small">{d.receipts.map((r) => <li key={r.id}><Link href={`/receipts/${r.id}`}>{r.number}</Link> · {amount(r.amount)} · {fmtDay(r.received_on, locale)} {r.status === 'voided' && <Badge tone="danger">{t('rc_voided')}</Badge>}</li>)}</ul>}
        {d.credits.length > 0 && <ul className="small">{d.credits.map((c) => <li key={c.id}><Link href={`/invoices/${c.id}`}>{c.number ?? t('inv_draft')}</Link> · − {amount(c.total)}</li>)}</ul>}
        <p className="small muted">{t('inv_final')}</p>
      </div>}

      <Modal open={confirm} title={cn ? t('inv_issue_cn') : t('inv_issue')} onClose={() => setConfirm(false)}
        footer={<><Button variant="secondary" onClick={() => setConfirm(false)}>{t('cancel')}</Button><Button onClick={issue}>{cn ? t('inv_issue_cn') : t('inv_issue')}</Button></>}>
        <Alert>{formErr}</Alert><p>{t('inv_issue_confirm')}</p><p><strong className="num">{amount(totals.total)} SAR</strong></p>
      </Modal>
      <Modal open={credit !== null} title={t('inv_credit_new')} onClose={() => setCredit(null)}
        footer={<><Button variant="secondary" onClick={() => setCredit(null)}>{t('cancel')}</Button><Button onClick={makeCredit} disabled={(credit ?? '').trim().length < 3}>{t('create')}</Button></>}>
        <Alert>{formErr}</Alert>
        <Field label={t('inv_credit_reason')}>{(fid) => <Textarea id={fid} rows={2} value={credit ?? ''} onChange={(e) => setCredit(e.target.value)} />}</Field>
      </Modal>
      <Modal open={!!add} title={t('inv_add_line')} onClose={() => setAdd(null)}
        footer={<><Button variant="secondary" onClick={() => setAdd(null)}>{t('cancel')}</Button><Button type="submit" form="inv-line">{t('create')}</Button></>}>
        {add && <form id="inv-line" onSubmit={addLine}>
          <Alert>{formErr}</Alert>
          <Field label={t('q_line_desc')}>{(fid) => <Input id={fid} required value={add.description} onChange={(e) => setAdd({ ...add, description: e.target.value })} />}</Field>
          <div className="grid grid-3">
            <Field label={t('q_qty')}>{(fid) => <Input id={fid} required inputMode="decimal" value={add.quantity} onChange={(e) => setAdd({ ...add, quantity: e.target.value })} />}</Field>
            <Field label={t('q_unit_price')}>{(fid) => <Input id={fid} required inputMode="decimal" value={add.unitPrice} onChange={(e) => setAdd({ ...add, unitPrice: e.target.value })} />}</Field>
            <Field label={t('vat_rate')}>{(fid) => <Input id={fid} inputMode="decimal" value={add.vatRate} onChange={(e) => setAdd({ ...add, vatRate: e.target.value })} />}</Field>
          </div>
        </form>}
      </Modal>
      {!draft && !cn && <ReceiptDialog projectId={i.project_id} invoices={[{ id: i.id, number: i.number!, balance: d.balance }]} invoiceId={i.id}
        open={receipt} onClose={() => setReceipt(false)} onDone={(rid) => { setReceipt(false); router.push(`/receipts/${rid}`); }} />}
    </div>
  );
}
