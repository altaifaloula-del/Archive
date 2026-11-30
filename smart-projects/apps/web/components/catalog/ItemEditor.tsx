'use client';
import QRCode from 'qrcode';
import { FormEvent, useEffect, useState } from 'react';
import { issuesToMap } from '@/components/ContactFields';
import { Alert, Badge, Button, Field, Input, Modal, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, fmtDate, fmtMoney, TKey, useI18n } from '@/lib/i18n';
import { Category, Item, UNITS } from '@/lib/types';

const FABRIC_KINDS = ['fabric', 'lining', 'blind_fabric'];
const cm = (mm: number | null | undefined) => (mm == null ? '' : String(mm / 10));
const toMm = (s: string) => (s.trim() === '' ? null : Math.round(Number(s.replace(',', '.').replace('٫', '.').replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))) * 10));

export function ItemEditor({ item, categories, costVisible, canEdit, onClose, onSaved }: {
  item: Item | null; categories: Category[]; costVisible: boolean; canEdit: boolean; onClose: () => void; onSaved: () => void;
}) {
  const { t, locale } = useI18n();
  const L = (ar: string | null, en: string | null) => (locale === 'ar' ? ar : en ?? ar) ?? '';
  const [f, setF] = useState(() => ({
    categoryId: item?.category_id ?? categories[0]?.id ?? '', sku: item?.sku ?? '', nameAr: item?.name_ar ?? '', nameEn: item?.name_en ?? '',
    unit: item?.unit ?? 'm', salePrice: item?.sale_price ?? '', costPrice: item?.cost_price ?? '', vatRate: item?.vat_rate ?? '15',
    fabricWidth: cm(item?.fabric_width_mm), patternRepeat: cm(item?.pattern_repeat_mm), liningType: item?.lining_type ?? '',
    colorName: item?.color_name ?? '', colorHex: item?.color_hex ?? '', composition: item?.composition ?? '', barcode: item?.barcode ?? '',
    supplierContactId: item?.supplier_contact_id ?? '', supplierSku: item?.supplier_sku ?? '', leadTimeDays: item?.lead_time_days?.toString() ?? '',
    blackout: item?.blackout ?? false, fireRetardant: item?.fire_retardant ?? false, isActive: item?.is_active ?? true, description: item?.description ?? '',
  }));
  const [suppliers, setSuppliers] = useState<{ id: string; name: string }[]>([]);
  const [history, setHistory] = useState<{ sale_price: string; cost_price?: string; changed_at: string; changed_by_name: string | null }[]>([]);
  const [qr, setQr] = useState('');
  const [err, setErr] = useState('');
  const [issues, setIssues] = useState<Record<string, string>>({});
  const kind = categories.find((c) => c.id === f.categoryId)?.kind ?? 'other';
  const fabric = FABRIC_KINDS.includes(kind);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => { const v = e.target.value; setF((p) => ({ ...p, [k]: v })); };

  useEffect(() => {
    api<{ items: { id: string; name: string }[] }>('/contacts?kind=supplier&limit=200').then((r) => setSuppliers(r.items)).catch(() => undefined);
    if (item) {
      api<{ priceHistory: typeof history }>(`/items/${item.id}`).then((r) => setHistory(r.priceHistory)).catch(() => undefined);
      QRCode.toString(item.barcode ?? item.sku, { type: 'svg', margin: 1, color: { dark: '#0B1F3A', light: '#FFFFFF' } }).then(setQr).catch(() => undefined);
    }
  }, [item]);

  const save = async (e: FormEvent) => {
    e.preventDefault(); setErr(''); setIssues({});
    const num = (s: string) => (s === '' ? null : Number(String(s).replace(',', '.')));
    const body = {
      categoryId: f.categoryId, sku: f.sku, nameAr: f.nameAr, nameEn: f.nameEn || null, unit: f.unit, description: f.description || null,
      salePrice: num(f.salePrice) ?? 0, ...(costVisible ? { costPrice: num(f.costPrice) } : {}), vatRate: num(f.vatRate) ?? 15,
      fabricWidthMm: fabric ? toMm(f.fabricWidth) : null, patternRepeatMm: fabric ? toMm(f.patternRepeat) : null,
      liningType: kind === 'lining' ? f.liningType || null : null, colorName: f.colorName || null, colorHex: f.colorHex || null,
      composition: f.composition || null, barcode: f.barcode || null, supplierContactId: f.supplierContactId || null,
      supplierSku: f.supplierSku || null, leadTimeDays: num(f.leadTimeDays), blackout: f.blackout, fireRetardant: f.fireRetardant, isActive: f.isActive,
    };
    try {
      if (item) await api(`/items/${item.id}`, { method: 'PATCH', body });
      else await api('/items', { method: 'POST', body });
      onSaved(); onClose();
    } catch (e2) { setErr(errorText(e2, t)); setIssues(issuesToMap(e2)); }
  };

  return (
    <Modal open title={item ? `${item.sku} — ${L(item.name_ar, item.name_en)}` : t('add_item')} onClose={onClose}>
      <form className="form item-form" onSubmit={save}>
        <Alert>{err}</Alert>
        <fieldset className="plain-fieldset" disabled={!canEdit}>
          <div className="form form-2">
            <Field label={t('category')}>{(id) => (
              <Select id={id} value={f.categoryId} onChange={set('categoryId')} disabled={!!item && item.samples > 0}>
                {categories.map((c) => <option key={c.id} value={c.id}>{L(c.name_ar, c.name_en)} ({t(`ik_${c.kind}` as TKey)})</option>)}
              </Select>
            )}</Field>
            <Field label={t('sku')} error={issues.sku}>{(id) => <Input id={id} dir="ltr" required value={f.sku} onChange={set('sku')} />}</Field>
            <Field label={t('name_ar')} error={issues.nameAr}>{(id) => <Input id={id} required value={f.nameAr} onChange={set('nameAr')} />}</Field>
            <Field label={`${t('name_en')} (${t('optional')})`}>{(id) => <Input id={id} dir="ltr" value={f.nameEn} onChange={set('nameEn')} />}</Field>
            <Field label={t('unit')}>{(id) => (
              <Select id={id} value={f.unit} onChange={set('unit')}>{UNITS.map((u) => <option key={u} value={u}>{t(`u_${u}` as TKey)}</option>)}</Select>
            )}</Field>
            <Field label={`${t('sale_price')} (SAR)`} error={issues.salePrice}>{(id) => <Input id={id} dir="ltr" inputMode="decimal" required value={f.salePrice} onChange={set('salePrice')} />}</Field>
            {costVisible
              ? <Field label={`${t('cost_price')} (SAR)`} hint={item?.margin_pct != null ? `${t('margin')}: ${item.margin_pct}%` : undefined}>{(id) => <Input id={id} dir="ltr" inputMode="decimal" value={f.costPrice} onChange={set('costPrice')} />}</Field>
              : <p className="muted small" style={{ alignSelf: 'end' }}>{t('cost_hidden')}</p>}
            <Field label={t('vat_rate')}>{(id) => <Input id={id} dir="ltr" inputMode="decimal" value={f.vatRate} onChange={set('vatRate')} />}</Field>
            {fabric && <>
              <Field label={`${t('fabric_width')} (${locale === 'ar' ? 'سم' : 'cm'})`} error={issues.fabricWidthMm}>{(id) => <Input id={id} dir="ltr" inputMode="decimal" required value={f.fabricWidth} onChange={set('fabricWidth')} placeholder="280" />}</Field>
              {kind !== 'lining' && <Field label={`${t('pattern_repeat')} (${locale === 'ar' ? 'سم' : 'cm'})`}>{(id) => <Input id={id} dir="ltr" inputMode="decimal" value={f.patternRepeat} onChange={set('patternRepeat')} placeholder="0" />}</Field>}
            </>}
            {kind === 'lining' && <Field label={t('lining_type')}>{(id) => (
              <Select id={id} required value={f.liningType} onChange={set('liningType')}>
                <option value="">—</option>{['standard', 'blackout', 'thermal'].map((x) => <option key={x} value={x}>{t(`ln_${x}` as TKey)}</option>)}
              </Select>
            )}</Field>}
            <Field label={t('color_name')}>{(id) => <Input id={id} value={f.colorName} onChange={set('colorName')} />}</Field>
            <Field label={t('color')}>{(id) => (
              <div className="row"><input id={id} type="color" className="color-input" value={f.colorHex || '#ffffff'} onChange={set('colorHex')} />
                <Input dir="ltr" aria-label={t('color')} value={f.colorHex} onChange={set('colorHex')} placeholder="#0B1F3A" style={{ flex: 1 }} /></div>
            )}</Field>
            {fabric && <Field label={t('composition')}>{(id) => <Input id={id} value={f.composition} onChange={set('composition')} />}</Field>}
            <Field label={t('barcode')} error={issues.barcode}>{(id) => <Input id={id} dir="ltr" value={f.barcode} onChange={set('barcode')} />}</Field>
            <Field label={t('supplier')}>{(id) => (
              <Select id={id} value={f.supplierContactId} onChange={set('supplierContactId')}>
                <option value="">—</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
            )}</Field>
            <Field label={t('supplier_sku')}>{(id) => <Input id={id} dir="ltr" value={f.supplierSku} onChange={set('supplierSku')} />}</Field>
            <Field label={t('lead_time')}>{(id) => <Input id={id} type="number" min={0} max={365} dir="ltr" value={f.leadTimeDays} onChange={set('leadTimeDays')} />}</Field>
          </div>
          {fabric && <div className="row">
            <label className="row small"><input type="checkbox" checked={f.blackout} onChange={(e) => setF((p) => ({ ...p, blackout: e.target.checked }))} />{t('blackout_flag')}</label>
            <label className="row small"><input type="checkbox" checked={f.fireRetardant} onChange={(e) => setF((p) => ({ ...p, fireRetardant: e.target.checked }))} />{t('fire_retardant')}</label>
          </div>}
          <label className="row small"><input type="checkbox" checked={f.isActive} onChange={(e) => setF((p) => ({ ...p, isActive: e.target.checked }))} />{t('active_item')}</label>
          <Field label={`${t('description')} (${t('optional')})`}>{(id) => <Textarea id={id} rows={2} value={f.description} onChange={set('description')} />}</Field>
        </fieldset>

        {item && (
          <div className="item-extra">
            {qr && <div className="qr" aria-label={item.barcode ?? item.sku} role="img" dangerouslySetInnerHTML={{ __html: qr }} />}
            <div style={{ flex: 1, minWidth: 0 }}>
              <h3 className="small muted" style={{ margin: '0 0 6px' }}>{t('price_history')}</h3>
              <ul className="checklist small">{history.map((h, i) => (
                <li key={i} className="spread"><span className="num">{fmtMoney(h.sale_price, locale)}{h.cost_price != null && <span className="muted"> · {t('cost_price')} {fmtMoney(h.cost_price, locale)}</span>}</span>
                  <span className="muted">{fmtDate(h.changed_at, locale)} · {h.changed_by_name ?? '—'}</span></li>
              ))}</ul>
              {item.samples > 0 && <Badge tone="gold">{item.samples} {t('nav_samples')}</Badge>}
            </div>
          </div>
        )}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <Button variant="secondary" onClick={onClose}>{t('cancel')}</Button>
          {canEdit && <Button type="submit">{t('save')}</Button>}
        </div>
      </form>
    </Modal>
  );
}
