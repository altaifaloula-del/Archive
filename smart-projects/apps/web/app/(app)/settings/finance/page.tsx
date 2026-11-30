'use client';
import { FormEvent, useEffect, useState } from 'react';
import { Alert, Button, Card, Empty, Field, Input, PageHeader, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

interface S { paymentTermsDays: number; sellerAddress: string; crNumber: string; bankDetails: string; invoiceNotes: string }

export default function FinanceSettingsPage() {
  const { t } = useI18n();
  const { can } = useSession();
  const [s, setS] = useState<S | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  useEffect(() => { api<S>('/finance-settings').then(setS).catch((e) => setError(errorText(e, t))); }, [t]);
  if (!s) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const edit = can('settings.edit');
  const save = async (e: FormEvent) => {
    e.preventDefault(); setError(''); setMsg('');
    try { setS(await api<S>('/finance-settings', { method: 'PUT', body: s })); setMsg(t('q_saved')); } catch (err) { setError(errorText(err, t)); }
  };
  return (
    <form onSubmit={save}>
      <PageHeader title={t('fs_title')} hint={t('fs_hint')} actions={edit && <Button type="submit">{t('save')}</Button>} />
      <Alert>{error}</Alert>{msg && <Alert tone="success">{msg}</Alert>}
      <Card>
        <Field label={t('fs_address')}>{(id) => <Input id={id} disabled={!edit} value={s.sellerAddress} onChange={(e) => setS({ ...s, sellerAddress: e.target.value })} />}</Field>
        <div className="grid grid-2">
          <Field label={t('fs_cr')}>{(id) => <Input id={id} dir="ltr" disabled={!edit} value={s.crNumber} onChange={(e) => setS({ ...s, crNumber: e.target.value })} />}</Field>
          <Field label={t('fs_terms')}>{(id) => <Input id={id} inputMode="numeric" disabled={!edit} value={String(s.paymentTermsDays)} onChange={(e) => setS({ ...s, paymentTermsDays: Number(e.target.value) || 0 })} />}</Field>
        </div>
        <Field label={t('fs_bank')}>{(id) => <Input id={id} dir="ltr" disabled={!edit} value={s.bankDetails} onChange={(e) => setS({ ...s, bankDetails: e.target.value })} />}</Field>
        <Field label={t('fs_notes')}>{(id) => <Textarea id={id} rows={2} disabled={!edit} value={s.invoiceNotes} onChange={(e) => setS({ ...s, invoiceNotes: e.target.value })} />}</Field>
      </Card>
    </form>
  );
}
