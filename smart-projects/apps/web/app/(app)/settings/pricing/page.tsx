'use client';
import { FormEvent, useEffect, useState } from 'react';
import { Alert, Button, Card, Empty, Field, Input, PageHeader, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, TKey, useI18n } from '@/lib/i18n';
import { useSession } from '@/lib/session';

interface Settings {
  tailoringPricePerMetre: number; tailoringCostPerMetre: number; blindMakingPricePerM2: number; blindMakingCostPerM2: number;
  installationPricePerOpening: number; installationCostPerOpening: number; transportPrice: number; transportCost: number;
  vatRate: number; validityDays: number; minMarginPct: number; requireSeparateApprover: boolean; termsAr: string; termsEn: string;
}
const SERVICES: [TKey, keyof Settings, keyof Settings][] = [
  ['ps_tailoring', 'tailoringPricePerMetre', 'tailoringCostPerMetre'], ['ps_blind', 'blindMakingPricePerM2', 'blindMakingCostPerM2'],
  ['ps_installation', 'installationPricePerOpening', 'installationCostPerOpening'], ['ps_transport', 'transportPrice', 'transportCost'],
];

export default function PricingSettingsPage() {
  const { t } = useI18n();
  const { can } = useSession();
  const [s, setS] = useState<Settings | null>(null);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  useEffect(() => { api<Settings>('/pricing-settings').then(setS).catch((e) => setError(errorText(e, t))); }, [t]);
  if (!s) return <><Alert>{error}</Alert>{!error && <Empty>{t('loading')}</Empty>}</>;
  const editable = can('settings.edit');
  const num = (k: keyof Settings) => ({
    value: String(s[k]), disabled: !editable, inputMode: 'decimal' as const,
    onChange: (e: { target: { value: string } }) => setS({ ...s, [k]: e.target.value === '' ? 0 : Number(e.target.value) }),
  });
  const save = async (e: FormEvent) => {
    e.preventDefault(); setError(''); setDone('');
    try { setS(await api<Settings>('/pricing-settings', { method: 'PUT', body: s })); setDone(t('q_saved')); } catch (err) { setError(errorText(err, t)); }
  };

  return (
    <form onSubmit={save}>
      <PageHeader title={t('ps_title')} hint={t('ps_hint')} actions={editable && <Button type="submit">{t('save')}</Button>} />
      <Alert>{error}</Alert>
      {done && <Alert tone="success">{done}</Alert>}
      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <Card title={t('ps_services')}>
          <table className="table">
            <thead><tr><th /><th className="num">{t('ps_price')}</th><th className="num">{t('ps_cost')}</th></tr></thead>
            <tbody>
              {SERVICES.map(([label, price, cost]) => (
                <tr key={price}>
                  <td>{t(label)}</td>
                  <td><Input className="num-input" aria-label={`${t(label)} — ${t('ps_price')}`} {...num(price)} /></td>
                  <td><Input className="num-input" aria-label={`${t(label)} — ${t('ps_cost')}`} {...num(cost)} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card title={t('ps_rules')}>
          <div className="grid grid-3">
            <Field label={t('ps_vat')}>{(id) => <Input id={id} {...num('vatRate')} />}</Field>
            <Field label={t('ps_validity')}>{(id) => <Input id={id} {...num('validityDays')} />}</Field>
            <Field label={t('ps_min_margin')}>{(id) => <Input id={id} {...num('minMarginPct')} />}</Field>
          </div>
          <label className="row" style={{ margin: "4px 0 12px" }}><input type="checkbox" checked={s.requireSeparateApprover} disabled={!editable}
            onChange={(e) => setS({ ...s, requireSeparateApprover: e.target.checked })} /> {t('ps_separate')}</label>
          <Field label={t('ps_terms_ar')}>{(id) => <Textarea id={id} rows={4} value={s.termsAr} disabled={!editable} onChange={(e) => setS({ ...s, termsAr: e.target.value })} />}</Field>
          <Field label={t('ps_terms_en')}>{(id) => <Textarea id={id} rows={4} dir="ltr" value={s.termsEn} disabled={!editable} onChange={(e) => setS({ ...s, termsEn: e.target.value })} />}</Field>
        </Card>
      </div>
    </form>
  );
}
