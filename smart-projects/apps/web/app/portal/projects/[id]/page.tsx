'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fill, fmtDate, fmtDay, fmtMoney, TKey, useI18n } from '@/lib/i18n';
import { downscale } from '@/lib/image';

interface D {
  project: { id: string; code: string; name: string; status: string; stage_key: string; site_address: string | null };
  stages: { key: string; name_ar: string; name_en: string }[];
  measurements: { version: number; approved_at: string; openings: { location: string; label: string; product: string; quantity: number; width_mm: number; height_mm: number;
    fabric: { sku: string; name_ar: string; color_hex: string | null } | null }[] } | null;
  approvals: { subject: string; ref_id: string | null; ref_version: number | null; decision: string; note: string | null; decided_at: string }[];
  quotations: { version_id: string; number: string; title: string; version: number; status: string; subtotal: string; discount_amount: string; vat: string; total: string; valid_until: string | null }[];
  invoices: { id: string; number: string; kind: string; title: string; total: string; issued_at: string; due_date: string | null; balance: string | null }[];
  receipts: { id: string; number: string; amount: string; method: string; received_on: string }[];
  visits: { number: string; status: string; starts_at: string; ends_at: string; team_name: string }[];
  handovers: { id: string; number: string; signed_at: string }[];
  warranty: { starts_on: string; ends_on: string; terms: string | null; active: boolean } | null;
  maintenance: { id: string; number: string; title: string; status: string; under_warranty: boolean; rating: number | null; created_at: string; resolution: string | null }[];
  files: { id: string; title: string; category: string; content_type: string; created_at: string }[];
}
type Q = { version: { number: string; title: string; version: number; subtotal: string; discount_amount: string; vat: string; total: string; valid_until: string | null };
  lines: { group_label: string | null; description: string; quantity: string; unit: string; unit_price: string; net: string }[] };

export default function PortalProject() {
  const { id } = useParams<{ id: string }>();
  const { t, locale } = useI18n();
  const [d, setD] = useState<D | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [quote, setQuote] = useState<{ id: string; data: Q } | null>(null);
  const [decision, setDecision] = useState<{ kind: 'measure-ok' | 'measure-note' | 'accept' | 'reject'; id?: string } | null>(null);
  const [note, setNote] = useState('');
  const [req, setReq] = useState<{ title: string; description: string; category: string; priority: string; photo: File | null } | null>(null);
  const [rate, setRate] = useState<{ id: string; rating: number; comment: string } | null>(null);
  const [formErr, setFormErr] = useState('');
  const load = useCallback(() => api<D>(`/portal/projects/${id}`).then(setD).catch((e) => setError(errorText(e, t))), [id, t]);
  useEffect(() => { void load(); }, [load]);
  if (!d) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const L = (s: { name_ar: string; name_en: string }) => (locale === 'ar' ? s.name_ar : s.name_en);
  const cur = d.stages.findIndex((s) => s.key === d.project.stage_key);
  const money = (v: string | null) => fmtMoney(v, locale);
  const measureApproval = d.measurements && d.approvals.find((a) => a.subject === 'measurements' && a.ref_version === d.measurements!.version);

  const openQuote = async (vid: string) => { try { setQuote({ id: vid, data: await api<Q>(`/portal/quotation-versions/${vid}`) }); } catch (e) { setError(errorText(e, t)); } };
  const decide = async () => {
    if (!decision) return; setFormErr('');
    try {
      if (decision.kind === 'measure-ok' || decision.kind === 'measure-note') {
        await api(`/portal/projects/${id}/measurements/decision`, { method: 'POST', body: { decision: decision.kind === 'measure-ok' ? 'approved' : 'rejected', note: note || undefined } });
      } else await api(`/portal/quotation-versions/${decision.id}/${decision.kind}`, { method: 'POST', body: { note: note || undefined } });
      setDecision(null); setQuote(null); setNote(''); setMsg(t('q_saved')); await load();
    } catch (e) { setFormErr(errorText(e, t)); }
  };
  const sendRequest = async (e: FormEvent) => {
    e.preventDefault(); if (!req) return; setFormErr('');
    try {
      const r = await api<{ id: string; number: string }>(`/portal/projects/${id}/maintenance`, { method: 'POST', body: { title: req.title, description: req.description || null, category: req.category, priority: req.priority } });
      if (req.photo) {
        const blob = await downscale(req.photo);
        const res = await fetch(`/api/portal/maintenance/${r.id}/photos?filename=${encodeURIComponent(req.photo.name)}`, { method: 'POST', credentials: 'same-origin',
          headers: { 'content-type': blob.type || req.photo.type, 'x-sp-csrf': '1' }, body: blob });
        if (!res.ok) setError(errorText({ status: res.status, code: (await res.json()).error }, t));
      }
      setReq(null); setMsg(`${t('q_saved')} — ${r.number}`); await load();
    } catch (err) { setFormErr(errorText(err, t)); }
  };
  const sendRate = async () => {
    if (!rate) return; setFormErr('');
    try { await api(`/portal/maintenance/${rate.id}/rate`, { method: 'POST', body: { rating: rate.rating, comment: rate.comment || undefined } }); setRate(null); await load(); }
    catch (e) { setFormErr(errorText(e, t)); }
  };

  return (
    <div className="portal-project-page">
      <div className="spread"><h1 className="portal-title">{d.project.name}</h1><bdi dir="ltr" className="muted">{d.project.code}</bdi></div>
      <Alert>{error}</Alert>{msg && <Alert tone="success">{msg}</Alert>}

      <Card title={t('portal_progress')}>
        <ol className="portal-stages">{d.stages.map((s, i) => (
          <li key={s.key} className={i < cur ? 'done' : i === cur ? 'current' : ''}><span className="dot">{i < cur ? '✓' : i + 1}</span>{L(s)}</li>))}</ol>
      </Card>

      {d.measurements && <Card title={t('portal_measurements')}>
        <div className="table-wrap" tabIndex={0}><table className="table">
          <tbody>{d.measurements.openings.map((o, i) => (
            <tr key={i}><td><strong>{o.label}</strong>{o.quantity > 1 && ` × ${o.quantity}`}<div className="small muted">{o.location} · {t(`mp_${o.product}` as TKey)}</div></td>
              <td className="num"><bdi dir="ltr">{o.width_mm / 10} × {o.height_mm / 10}</bdi> {locale === 'ar' ? 'سم' : 'cm'}</td>
              <td>{o.fabric ? <>{o.fabric.color_hex && <span className="swatch" style={{ background: o.fabric.color_hex }} />}{o.fabric.name_ar} <bdi dir="ltr" className="small muted">{o.fabric.sku}</bdi></> : '—'}</td></tr>))}</tbody>
        </table></div>
        {measureApproval ? <Alert tone={measureApproval.decision === 'approved' ? 'success' : 'info'}>{measureApproval.decision === 'approved'
          ? fill(t('portal_measure_done'), { date: fmtDay(measureApproval.decided_at, locale) }) : measureApproval.note}</Alert>
          : <div className="row"><Button onClick={() => { setFormErr(''); setNote(''); setDecision({ kind: 'measure-ok' }); }}>{t('portal_measure_ok')}</Button>
            <Button variant="secondary" onClick={() => { setFormErr(''); setNote(''); setDecision({ kind: 'measure-note' }); }}>{t('portal_measure_question')}</Button></div>}
      </Card>}

      {d.quotations.length > 0 && <Card title={t('portal_quotations')}>
        <ul className="work-list">{d.quotations.map((q) => (
          <li key={q.version_id}><button type="button" className="link-card" onClick={() => openQuote(q.version_id)} data-quote={q.number}>
            <div className="spread"><strong>{q.title}</strong><Badge tone={q.status === 'accepted' ? 'success' : q.status === 'rejected' ? 'danger' : 'gold'}>{t(`qs_${q.status}` as TKey)}</Badge></div>
            <div className="small muted"><bdi dir="ltr">{q.number}</bdi> v{q.version} · {money(q.total)}{q.valid_until && ` · ${t('q_valid_until')} ${fmtDay(q.valid_until, locale)}`}</div></button></li>))}</ul>
      </Card>}

      {(d.invoices.length > 0 || d.receipts.length > 0) && <Card title={t('portal_invoices')}>
        <table className="table"><tbody>
          {d.invoices.map((i) => <tr key={i.id}><td><Link href={`/portal/invoices/${i.id}`}><bdi dir="ltr">{i.number}</bdi></Link><div className="small muted">{i.title}</div></td>
            <td className="num">{i.kind === 'credit_note' ? '− ' : ''}{money(i.total)}</td>
            <td className="num">{i.balance == null ? '' : Number(i.balance) === 0 ? <Badge tone="success">{t('inv_paid')}</Badge> : <>{t('inv_balance')}: {money(i.balance)}</>}</td></tr>)}
          {d.receipts.map((r) => <tr key={r.id} className="small"><td><bdi dir="ltr">{r.number}</bdi> · {t(`pm_${r.method}` as TKey)}</td><td className="num">{money(r.amount)}</td><td className="num">{fmtDay(r.received_on, locale)}</td></tr>)}
        </tbody></table>
      </Card>}

      {d.visits.length > 0 && <Card title={t('portal_visits')}>
        <ul className="work-list">{d.visits.map((v) => <li key={v.number}><div className="visit"><strong>{fmtDate(v.starts_at, locale)}</strong> · {v.team_name} <Badge tone={v.status === 'completed' ? 'success' : 'gold'}>{t(`inss_${v.status}` as TKey)}</Badge></div></li>)}</ul>
        {d.handovers.map((h) => <p key={h.id} className="small">{t('portal_handover')}: <bdi dir="ltr">{h.number}</bdi> · {fmtDay(h.signed_at, locale)}</p>)}
      </Card>}

      <Card title={t('portal_warranty')}>
        {d.warranty ? <p data-testid="warranty">{d.warranty.active ? fill(t('portal_warranty_until'), { date: fmtDay(d.warranty.ends_on, locale) }) : fill(t('portal_warranty_expired'), { date: fmtDay(d.warranty.ends_on, locale) })}
          {d.warranty.terms && <span className="small muted"><br />{d.warranty.terms}</span>}</p> : <p className="muted">{t('portal_no_warranty')}</p>}
      </Card>

      <Card title={t('portal_maintenance')} actions={<Button className="btn-sm" icon="plus" onClick={() => { setFormErr(''); setReq({ title: '', description: '', category: 'other', priority: 'normal', photo: null }); }}>{t('portal_new_request')}</Button>}>
        {!d.maintenance.length ? <Empty>—</Empty> : <ul className="work-list">{d.maintenance.map((m) => (
          <li key={m.id}><div className="visit" data-request={m.number}><div className="spread"><strong>{m.title}</strong><Badge tone={m.status === 'resolved' || m.status === 'closed' ? 'success' : 'gold'}>{t(`mrs_${m.status}` as TKey)}</Badge></div>
            <div className="small muted"><bdi dir="ltr">{m.number}</bdi> · {m.under_warranty ? t('mr_under_warranty') : t('mr_paid')} · {fmtDay(m.created_at, locale)}</div>
            {m.resolution && <div className="small">{m.resolution}</div>}
            {m.rating ? <div className="stars" aria-label={`${t('portal_rated')} ${m.rating}`}>{'★'.repeat(m.rating)}{'☆'.repeat(5 - m.rating)}</div>
              : ['resolved', 'closed'].includes(m.status) && <Button className="btn-sm" variant="secondary" onClick={() => { setFormErr(''); setRate({ id: m.id, rating: 5, comment: '' }); }}>{t('portal_rate')}</Button>}
          </div></li>))}</ul>}
      </Card>

      {d.files.length > 0 && <Card title={t('portal_documents')}>
        <ul className="work-list">{d.files.map((f) => <li key={f.id}><a href={`/api/portal/files/${f.id}`} target="_blank" rel="noreferrer" className="visit">
          <strong>{f.title}</strong> <span className="small muted">{t(`dc_${f.category}` as TKey)} · {fmtDay(f.created_at, locale)}</span></a></li>)}</ul>
      </Card>}

      <Modal open={!!quote} title={quote ? `${quote.data.version.number} · ${quote.data.version.title}` : ''} onClose={() => setQuote(null)}
        footer={quote && d.quotations.find((q) => q.version_id === quote.id)?.status === 'sent' ? <>
          <Button variant="secondary" onClick={() => { setFormErr(''); setNote(''); setDecision({ kind: 'reject', id: quote.id }); }}>{t('portal_reject')}</Button>
          <Button onClick={() => { setFormErr(''); setNote(''); setDecision({ kind: 'accept', id: quote.id }); }}>{t('portal_accept')}</Button></> : undefined}>
        {quote && <><table className="table"><tbody>{quote.data.lines.map((l, i) => (
          <tr key={i}><td>{l.group_label && <div className="small muted">{l.group_label}</div>}{l.description}</td><td className="num">{Number(l.quantity)} {t(`u_${l.unit}` as TKey)}</td><td className="num">{money(l.net)}</td></tr>))}</tbody></table>
          <dl className="totals"><dt>{t('q_subtotal')}</dt><dd>{money(quote.data.version.subtotal)}</dd>
            {Number(quote.data.version.discount_amount) > 0 && <><dt>{t('q_discount')}</dt><dd>− {money(quote.data.version.discount_amount)}</dd></>}
            <dt>{t('q_vat')}</dt><dd>{money(quote.data.version.vat)}</dd><dt className="grand">{t('q_grand_total')}</dt><dd className="grand">{money(quote.data.version.total)}</dd></dl></>}
      </Modal>

      <Modal open={!!decision} title={decision ? t(({ 'measure-ok': 'portal_measure_ok', 'measure-note': 'portal_measure_question', accept: 'portal_accept', reject: 'portal_reject' } as const)[decision.kind]) : ''}
        onClose={() => setDecision(null)}
        footer={<><Button variant="secondary" onClick={() => setDecision(null)}>{t('cancel')}</Button><Button onClick={decide}
          disabled={(decision?.kind === 'reject' || decision?.kind === 'measure-note') && note.trim().length < 3}>{t('save')}</Button></>}>
        <Alert>{formErr}</Alert>
        {decision?.kind === 'accept' && <Alert tone="info">{t('portal_accept_confirm')}</Alert>}
        <Field label={decision?.kind === 'reject' || decision?.kind === 'measure-note' ? t('po_reason') : t('q_note')}>{(fid) => <Textarea id={fid} rows={3} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      </Modal>

      <Modal open={!!req} title={t('portal_new_request')} onClose={() => setReq(null)}
        footer={<><Button variant="secondary" onClick={() => setReq(null)}>{t('cancel')}</Button><Button type="submit" form="mr-form">{t('portal_send')}</Button></>}>
        {req && <form id="mr-form" onSubmit={sendRequest}>
          <Alert>{formErr}</Alert>
          <Field label={t('mr_title')}>{(fid) => <Input id={fid} required value={req.title} onChange={(e) => setReq({ ...req, title: e.target.value })} />}</Field>
          <div className="grid grid-2">
            <Field label={t('mr_category')}>{(fid) => <Select id={fid} value={req.category} onChange={(e) => setReq({ ...req, category: e.target.value })}>
              {['motor', 'track', 'fabric', 'installation', 'cleaning', 'other'].map((c) => <option key={c} value={c}>{t(`mrc_${c}` as TKey)}</option>)}</Select>}</Field>
            <Field label={t('mr_priority')}>{(fid) => <Select id={fid} value={req.priority} onChange={(e) => setReq({ ...req, priority: e.target.value })}>
              {['normal', 'urgent', 'low'].map((c) => <option key={c} value={c}>{t(`mrp_${c}` as TKey)}</option>)}</Select>}</Field>
          </div>
          <Field label={t('mr_description')}>{(fid) => <Textarea id={fid} rows={3} value={req.description} onChange={(e) => setReq({ ...req, description: e.target.value })} />}</Field>
          <Field label={t('portal_attach_photo')}>{(fid) => <input id={fid} type="file" accept="image/*" capture="environment" onChange={(e) => setReq({ ...req, photo: e.target.files?.[0] ?? null })} />}</Field>
        </form>}
      </Modal>

      <Modal open={!!rate} title={t('portal_rate')} onClose={() => setRate(null)}
        footer={<><Button variant="secondary" onClick={() => setRate(null)}>{t('cancel')}</Button><Button onClick={sendRate}>{t('save')}</Button></>}>
        <Alert>{formErr}</Alert>
        {rate && <><div className="star-input" role="radiogroup" aria-label={t('portal_rate')}>{[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" role="radio" aria-checked={rate.rating === n} aria-label={String(n)} className={n <= rate.rating ? 'on' : ''} onClick={() => setRate({ ...rate, rating: n })}>★</button>))}</div>
          <Field label={t('q_note')}>{(fid) => <Textarea id={fid} rows={2} value={rate.comment} onChange={(e) => setRate({ ...rate, comment: e.target.value })} />}</Field></>}
      </Modal>
    </div>
  );
}
