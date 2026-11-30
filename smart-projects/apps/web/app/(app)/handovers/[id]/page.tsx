'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { SignaturePad, SignaturePadHandle } from '@/components/exec/SignaturePad';
import { Alert, Button, Empty, Field, Input, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { dictionaries, errorText, fmtDate, fmtDay, TKey, useI18n } from '@/lib/i18n';
import { PrintBrand } from '@/components/print/Brand';

interface Handover {
  handover: { id: string; number: string; status: string; project_id: string; summary: { location: string; label: string; product: string; quantity: number; fabric: string | null }[];
    remarks: string | null; client_name: string | null; client_mobile: string | null; signed_at: string | null; witnessed_by_name: string | null; created_at: string };
  project: { id: string; code: string; name: string; site_city: string | null; site_address: string | null; company_name_ar: string; company_name_en: string | null; company_vat: string | null };
  photos: { id: string; filename: string; caption: string | null }[];
  signature: string | null;
  rights: { edit: boolean; delete: boolean };
}
const ar = dictionaries.ar, en = dictionaries.en;
const Bi = ({ k }: { k: TKey }) => <>{ar[k]}<span className="bi-en" lang="en" dir="ltr">{en[k]}</span></>;

/** The certificate itself: printable, and signed on the same screen by the client. */
export default function HandoverPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useI18n();
  const [d, setD] = useState<Handover | null>(null);
  const [form, setForm] = useState({ clientName: '', clientMobile: '', remarks: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pad = useRef<SignaturePadHandle>(null);
  const load = useCallback(() => api<Handover>(`/handovers/${id}`).then((r) => {
    setD(r); setForm({ clientName: r.handover.client_name ?? '', clientMobile: r.handover.client_mobile ?? '', remarks: r.handover.remarks ?? '' });
  }).catch((e) => setError(errorText(e, t))), [id, t]);
  useEffect(() => { void load(); }, [load]);
  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const h = d.handover;
  const signed = h.status === 'signed';

  const sign = async () => {
    setError('');
    const signature = pad.current?.toDataUrl();
    if (!signature) { setError(t('ho_need_signature')); return; }
    setBusy(true);
    try {
      await api(`/handovers/${id}/sign`, { method: 'POST', body: { clientName: form.clientName, clientMobile: form.clientMobile || null, remarks: form.remarks || null, signature } });
      await load();
    } catch (e) { setError(errorText(e, t)); }
    setBusy(false);
  };

  return (
    <div className="sheet quote-sheet" dir="rtl" lang="ar">
      <div className="no-print row" style={{ justifyContent: 'space-between', marginBottom: 16 }}>
        <Link className="btn btn-secondary" href={`/projects/${h.project_id}`}>{t('back')}</Link>
        {signed && <Button icon="print" onClick={() => window.print()}>{t('ho_print')}</Button>}
      </div>
      {!signed && <div className="watermark" aria-hidden>{ar.qp_draft_watermark} · {en.qp_draft_watermark}</div>}
      <header className="sheet-head">
        <PrintBrand />
        <div>
          <h1>{ar.ho_title} <span className="bi-en" lang="en" dir="ltr">{en.ho_title_en}</span></h1>
          <div className="small">{d.project.company_name_ar}{d.project.company_name_en && <span dir="ltr"> · {d.project.company_name_en}</span>}</div>
        </div>
      </header>
      <dl className="sheet-facts">
        <div><dt><Bi k="doc_number" /></dt><dd><bdi dir="ltr">{h.number}</bdi></dd></div>
        <div><dt><Bi k="qp_project" /></dt><dd>{d.project.name} · <bdi dir="ltr">{d.project.code}</bdi></dd></div>
        <div><dt><Bi k="ins_address" /></dt><dd>{d.project.site_address ?? d.project.site_city ?? '—'}</dd></div>
        <div><dt><Bi k="qp_date" /></dt><dd>{fmtDay((h.signed_at ?? h.created_at).slice(0, 10), 'ar')}</dd></div>
      </dl>
      <h2 className="sheet-section"><Bi k="ho_delivered" /></h2>
      <table className="quote-print-table">
        <thead><tr><th>#</th><th><Bi k="wo_openings" /></th><th><Bi k="m_product" /></th><th className="num"><Bi k="po_qty" /></th><th><Bi k="wo_spec_fabric" /></th></tr></thead>
        <tbody>{h.summary.map((s, i) => (
          <tr key={i}><td className="num">{i + 1}</td><td>{s.location} · {s.label}</td><td>{ar[`mp_${s.product}` as TKey]}</td><td className="num">{s.quantity}</td><td>{s.fabric ?? '—'}</td></tr>))}</tbody>
      </table>
      {d.photos.length > 0 && <div className="photo-strip">{d.photos.slice(0, 6).map((p) => <img key={p.id} src={`/api/attachments/${p.id}`} alt={p.caption ?? p.filename} />)}</div>}
      <p className="statement">{ar.ho_statement}<span className="bi-en" lang="en" dir="ltr">{en.ho_statement_en}</span></p>

      <Alert>{error}</Alert>
      {signed ? (
        <div className="signed-block">
          <dl className="sheet-facts">
            <div><dt><Bi k="ho_client" /></dt><dd data-testid="signed-name">{h.client_name}</dd></div>
            <div><dt><Bi k="ho_mobile" /></dt><dd dir="ltr">{h.client_mobile ?? '—'}</dd></div>
            <div><dt><Bi k="ho_signed_at" /></dt><dd>{fmtDate(h.signed_at!, 'ar')}</dd></div>
            <div><dt><Bi k="ho_witness" /></dt><dd>{h.witnessed_by_name}</dd></div>
          </dl>
          {h.remarks && <p className="small"><strong>{ar.ho_remarks}:</strong> {h.remarks}</p>}
          <div className="signature-view"><div className="small"><Bi k="ho_sign_here" /></div>{d.signature && <img src={d.signature} alt={ar.ho_sign_here} data-testid="signature-img" />}</div>
          <p className="no-print small muted">{t('ho_final')}</p>
        </div>
      ) : d.rights.edit ? (
        <div className="sign-form">
          <div className="grid grid-2">
            <Field label={t('ho_client')}>{(fid) => <Input id={fid} required value={form.clientName} onChange={(e) => setForm({ ...form, clientName: e.target.value })} />}</Field>
            <Field label={t('ho_mobile')}>{(fid) => <Input id={fid} dir="ltr" value={form.clientMobile} onChange={(e) => setForm({ ...form, clientMobile: e.target.value })} />}</Field>
          </div>
          <Field label={t('ho_remarks')}>{(fid) => <Textarea id={fid} rows={2} value={form.remarks} onChange={(e) => setForm({ ...form, remarks: e.target.value })} />}</Field>
          <SignaturePad ref={pad} label={t('ho_sign_here')} />
          <Button onClick={sign} disabled={busy || form.clientName.trim().length < 2}>{t('ho_sign')}</Button>
        </div>
      ) : null}
    </div>
  );
}
