'use client';
import { useState } from 'react';
import { Alert, Badge, Button, Field, Modal, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fill, useI18n } from '@/lib/i18n';

interface Result { dryRun: boolean; created: number; updated: number; failed: number; results: { line: number; sku: string; action: 'create' | 'update' | 'error'; errors: string[] }[] }

export function ImportDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const [csv, setCsv] = useState('');
  const [res, setRes] = useState<Result | null>(null);
  const [err, setErr] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (dryRun: boolean) => {
    setErr(''); setBusy(true);
    try {
      const r = await api<Result>('/items/import', { method: 'POST', body: { csv, dryRun } });
      setRes(r);
      if (!dryRun) { setDone(fill(t('import_done'), { created: r.created, updated: r.updated })); onDone(); }
    } catch (e: any) {
      if (e?.body?.results) setRes({ dryRun, created: 0, updated: 0, failed: e.body.failed, results: e.body.results });
      setErr(e?.body?.columns ? `${errorText(e, t)}: ${e.body.columns.join(', ')}` : errorText(e, t));
    } finally { setBusy(false); }
  };
  const readFile = async (file: File | undefined) => { if (file) { setCsv(await file.text()); setRes(null); setDone(''); } };
  const tone = (a: string) => (a === 'error' ? 'danger' : a === 'create' ? 'success' : 'neutral') as 'danger' | 'success' | 'neutral';

  return (
    <Modal open title={t('import_title')} onClose={onClose}>
      <div className="form">
        <p className="muted small" style={{ margin: 0 }}>{t('import_hint')}</p>
        <Alert>{err}</Alert><Alert tone="success">{done}</Alert>
        <Field label={t('import_file')}>{(id) => <input id={id} type="file" accept=".csv,text/csv,text/plain" onChange={(e) => readFile(e.target.files?.[0])} />}</Field>
        <Field label={t('import_paste')}>{(id) => (
          <Textarea id={id} dir="ltr" rows={6} className="mono" value={csv} onChange={(e) => { setCsv(e.target.value); setRes(null); setDone(''); }}
            placeholder={'sku,category,name_ar,unit,sale_price,fabric_width_cm\nVEL-001,curtain_fabric,مخمل ملكي,m,95,140'} />
        )}</Field>
        {res && (
          <>
            <div className="row">
              <Badge tone="success">{t('will_create')}: {res.created}</Badge><Badge>{t('will_update')}: {res.updated}</Badge>
              <Badge tone={res.failed ? 'danger' : 'neutral'}>{t('has_error')}: {res.failed}</Badge>
            </div>
            {res.failed > 0 && <Alert>{t('import_fix')}</Alert>}
            <div className="table-wrap" style={{ maxHeight: 260, overflowY: 'auto' }}>
              <table className="table">
                <thead><tr><th>{t('line')}</th><th>{t('sku')}</th><th>{t('status')}</th><th>{t('details')}</th></tr></thead>
                <tbody>{res.results.map((r) => (
                  <tr key={r.line} data-line={r.line}><td className="num">{r.line}</td><td dir="ltr">{r.sku}</td>
                    <td><Badge tone={tone(r.action)}>{t(r.action === 'create' ? 'will_create' : r.action === 'update' ? 'will_update' : 'has_error')}</Badge></td>
                    <td className="small" dir="ltr">{r.errors.join(' · ')}</td></tr>
                ))}</tbody>
              </table>
            </div>
          </>
        )}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <Button variant="secondary" onClick={onClose}>{t('close')}</Button>
          <Button variant="secondary" disabled={!csv.trim() || busy} onClick={() => run(true)}>{t('validate')}</Button>
          <Button disabled={!res || !res.dryRun || res.failed > 0 || busy || !!done} onClick={() => run(false)}>{t('import_now')}</Button>
        </div>
      </div>
    </Modal>
  );
}
