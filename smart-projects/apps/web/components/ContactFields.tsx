'use client';
import { Field, Input, Select, Textarea } from '@/components/ui';
import { TKey, useI18n } from '@/lib/i18n';
import { CONTACT_KINDS } from '@/lib/types';

export const blankContact = { kind: 'customer', name: '', companyName: '', phone: '', email: '', vatNumber: '', crNumber: '', city: '', address: '', notes: '' };
export type ContactForm = typeof blankContact;

export function ContactFields({ form, setForm, errors }: { form: ContactForm; setForm: (f: ContactForm) => void; errors: Record<string, string> }) {
  const { t } = useI18n();
  const set = (k: keyof ContactForm) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  return (
    <>
      <div className="form form-2">
        <Field label={t('kind')}>{(id) => (
          <Select id={id} value={form.kind} onChange={set('kind')}>{CONTACT_KINDS.map((k) => <option key={k} value={k}>{t(`kind_${k}` as TKey)}</option>)}</Select>
        )}</Field>
        <Field label={t('name')} error={errors.name}>{(id) => <Input id={id} required value={form.name} onChange={set('name')} />}</Field>
        <Field label={`${t('company_name')} (${t('optional')})`}>{(id) => <Input id={id} value={form.companyName} onChange={set('companyName')} />}</Field>
        <Field label={t('phone')} error={errors.phone}>{(id) => <Input id={id} dir="ltr" type="tel" value={form.phone} onChange={set('phone')} />}</Field>
        <Field label={t('email')} error={errors.email}>{(id) => <Input id={id} dir="ltr" type="email" value={form.email} onChange={set('email')} />}</Field>
        <Field label={t('city')}>{(id) => <Input id={id} value={form.city} onChange={set('city')} />}</Field>
        <Field label={t('vat_number')} hint={t('vat_hint')} error={errors.vatNumber}>{(id) => <Input id={id} dir="ltr" inputMode="numeric" maxLength={15} value={form.vatNumber} onChange={set('vatNumber')} />}</Field>
        <Field label={t('cr_number')}>{(id) => <Input id={id} dir="ltr" value={form.crNumber} onChange={set('crNumber')} />}</Field>
      </div>
      <Field label={t('address')}>{(id) => <Input id={id} value={form.address} onChange={set('address')} />}</Field>
      <Field label={t('notes')}>{(id) => <Textarea id={id} value={form.notes} onChange={set('notes')} />}</Field>
    </>
  );
}

export const issuesToMap = (err: any): Record<string, string> => Object.fromEntries((err?.body?.issues ?? []).map((i: any) => [i.path, i.message]));

