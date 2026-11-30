'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { amountInWords } from '@smart-projects/measure';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Empty, Field, Modal, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { dictionaries, errorText, fmtDate, fmtDay, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { PrintBrand } from '@/components/print/Brand';

interface R { receipt: { id: string; number: string; project_id: string; amount: string; method: string; reference: string | null; received_on: string; notes: string | null;
  status: string; void_reason: string | null; voided_by_name: string | null; voided_at: string | null; invoice_number: string | null; created_by_name: string | null };
  project: { code: string; name: string; client_name: string | null; company_name_ar: string; company_name_en: string | null; company_vat: string | null } }
const ar = dictionaries.ar, en = dictionaries.en;
const Bi = ({ k }: { k: TKey }) => <>{ar[k]}<span className="bi-en" lang="en" dir="ltr">{en[k]}</span></>;

export default function ReceiptPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useI18n();
  const { canAny } = useSession();
  const [d, setD] = useState<R | null>(null);
  const [error, setError] = useState('');
  const [reason, setReason] = useState<string | null>(null);
  const load = useCallback(() => api<R>(`/receipts/${id}`).then(setD).catch((e) => setError(errorText(e, t))), [id, t]);
  useEffect(() => { void load(); }, [load]);
  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const r = d.receipt;
  const doVoid = async () => {
    try { await api(`/receipts/${id}/void`, { method: 'POST', body: { reason } }); setReason(null); await load(); } catch (e) { setError(errorText(e, t)); }
  };
  return (
    <div className="sheet quote-sheet receipt-sheet" dir="rtl" lang="ar">
      <div className="no-print row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <Link className="btn btn-secondary btn-sm" href={`/projects/${r.project_id}`}>{t('back')}</Link>
        <div className="row">
          {r.status === 'posted' && canAny('payments.approve') && <Button className="btn-sm" variant="danger" onClick={() => setReason('')}>{t('rc_void')}</Button>}
          <Button className="btn-sm" icon="print" onClick={() => window.print()}>{t('q_print')}</Button>
        </div>
      </div>
      <Alert>{error}</Alert>
      {r.status === 'voided' && <div className="watermark" aria-hidden>{ar.rc_voided} · VOID</div>}
      <header className="sheet-head">
        <PrintBrand />
        <div><h1>{ar.rc_title} <span className="bi-en" lang="en" dir="ltr">{en.rc_title_en}</span></h1><div className="num"><bdi dir="ltr">{r.number}</bdi></div>
          <div className="small">{d.project.company_name_ar}{d.project.company_vat && <> · {ar.inv_vat_no} <bdi dir="ltr">{d.project.company_vat}</bdi></>}</div></div>
      </header>
      <dl className="receipt-body">
        <dt><Bi k="rc_received_from" /></dt><dd>{d.project.client_name ?? '—'}</dd>
        <dt><Bi k="rc_sum_of" /></dt><dd><strong className="num" data-testid="receipt-amount">{Number(r.amount).toLocaleString('en-US', { minimumFractionDigits: 2 })} SAR</strong>
          <div>{amountInWords(r.amount, 'ar')}</div><div dir="ltr" className="small">{amountInWords(r.amount, 'en')}</div></dd>
        <dt><Bi k="rc_for" /></dt><dd>{r.invoice_number ? <>{ar.rc_invoice} <bdi dir="ltr">{r.invoice_number}</bdi></> : ar.rc_on_account} · {d.project.name} <bdi dir="ltr">({d.project.code})</bdi>{r.notes && <div className="small">{r.notes}</div>}</dd>
        <dt><Bi k="rc_method" /></dt><dd>{ar[`pm_${r.method}` as TKey]}{r.reference && <> · <bdi dir="ltr">{r.reference}</bdi></>}</dd>
        <dt><Bi k="rc_date" /></dt><dd>{fmtDay(r.received_on, 'ar')}</dd>
      </dl>
      {r.status === 'voided' && <Alert tone="info"><Badge tone="danger">{t('rc_voided')}</Badge> {r.void_reason} · <bdi>{r.voided_by_name}</bdi> · {fmtDate(r.voided_at!, 'ar')}</Alert>}
      <div className="sheet-signatures" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <div><Bi k="qp_company_sign" /><div className="sig-line" />{r.created_by_name}</div>
        <div><Bi k="ho_sign_here" /><div className="sig-line" /></div>
      </div>
      <Modal open={reason !== null} title={t('rc_void')} onClose={() => setReason(null)}
        footer={<><Button variant="secondary" onClick={() => setReason(null)}>{t('cancel')}</Button><Button variant="danger" onClick={doVoid} disabled={(reason ?? '').trim().length < 3}>{t('rc_void')}</Button></>}>
        <Field label={t('rc_void_reason')}>{(fid) => <Textarea id={fid} rows={2} value={reason ?? ''} onChange={(e) => setReason(e.target.value)} />}</Field>
      </Modal>
    </div>
  );
}
