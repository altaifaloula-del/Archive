'use client';
import { FormEvent, useEffect, useState } from 'react';
import { Alert, Button, Field, Input, Modal, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, todayIso, useI18n } from '@/lib/i18n';

export const METHODS = ['bank_transfer', 'cash', 'card', 'cheque'] as const;

/** Records money received from the client, against one of the open invoices or on account. */
export function ReceiptDialog({ projectId, invoices, invoiceId, open, onClose, onDone }: {
  projectId: string; invoices: { id: string; number: string; balance: string | null }[]; invoiceId?: string;
  open: boolean; onClose: () => void; onDone: (id: string) => void;
}) {
  const { t } = useI18n();
  const [f, setF] = useState({ invoiceId: '', amount: '', method: 'bank_transfer', reference: '', receivedOn: todayIso(), notes: '' });
  const [error, setError] = useState('');
  const openOnes = invoices.filter((i) => i.balance != null && Number(i.balance) > 0);
  useEffect(() => {
    if (!open) return;
    const first = invoiceId ? invoices.find((i) => i.id === invoiceId) : openOnes[0];
    setError('');
    setF({ invoiceId: first?.id ?? '', amount: first?.balance ?? '', method: 'bank_transfer', reference: '', receivedOn: todayIso(), notes: '' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const save = async (e: FormEvent) => {
    e.preventDefault(); setError('');
    try {
      const r = await api<{ id: string }>(`/projects/${projectId}/receipts`, { method: 'POST', body: { ...f, invoiceId: f.invoiceId || null, reference: f.reference || null, notes: f.notes || null } });
      onDone(r.id);
    } catch (err) { setError(errorText(err, t)); }
  };
  return (
    <Modal open={open} title={t('rc_new')} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>{t('cancel')}</Button><Button type="submit" form="rc-form">{t('save')}</Button></>}>
      <form id="rc-form" onSubmit={save}>
        <Alert>{error}</Alert>
        <Field label={t('rc_invoice')}>{(id) => <Select id={id} value={f.invoiceId} onChange={(e) => {
          const inv = invoices.find((i) => i.id === e.target.value); setF({ ...f, invoiceId: e.target.value, amount: inv?.balance ?? f.amount }); }}>
          {openOnes.map((i) => <option key={i.id} value={i.id}>{i.number} — {t('inv_balance')} {i.balance}</option>)}
          <option value="">{t('rc_on_account')}</option></Select>}</Field>
        <div className="grid grid-2">
          <Field label={t('rc_amount')}>{(id) => <Input id={id} required inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />}</Field>
          <Field label={t('rc_date')}>{(id) => <Input id={id} type="date" required value={f.receivedOn} onChange={(e) => setF({ ...f, receivedOn: e.target.value })} />}</Field>
          <Field label={t('rc_method')}>{(id) => <Select id={id} value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>
            {METHODS.map((m) => <option key={m} value={m}>{t(`pm_${m}`)}</option>)}</Select>}</Field>
          <Field label={t('rc_reference')}>{(id) => <Input id={id} dir="ltr" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} />}</Field>
        </div>
        <Field label={t('q_notes')}>{(id) => <Textarea id={id} rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />}</Field>
      </form>
    </Modal>
  );
}
