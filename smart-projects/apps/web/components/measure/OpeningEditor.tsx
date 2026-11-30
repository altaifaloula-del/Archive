'use client';
import {
  BlindResult, calculate, CurtainResult, CurtainSettings, DEFAULT_SETTINGS, formatLength, Issue, OpeningInput, parseLength, toMetres, Unit,
} from '@smart-projects/measure';
import { FormEvent, useMemo, useState } from 'react';
import { Alert, Button, Field, Input, Modal, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorText, TKey, useI18n } from '@/lib/i18n';
import { ItemRef } from '@/lib/types';
import { OpeningDiagram } from './OpeningDiagram';

export interface OpeningRow {
  id: string; room_id: string; label: string; kind: string; product: 'curtain' | 'roller_blind'; width_mm: number; height_mm: number;
  mount: 'ceiling' | 'wall' | 'recess'; length_type: 'floor' | 'sill' | 'below_sill' | null; track_height_mm: number | null;
  sill_height_mm: number | null; quantity: number; params: Partial<OpeningInput>; source: string; notes: string | null;
  updated_by_name?: string | null; updated_at?: string;
  fabric_item_id?: string | null; lining_item_id?: string | null; track_item_id?: string | null;
  fabric_item?: ItemRef | null; lining_item?: ItemRef | null; track_item?: ItemRef | null;
  calc: { ok: boolean; result?: CurtainResult | BlindResult; issues: Issue[] };
}

export const UNIT_KEY = 'sp.measure.unit';
export const unitLabel = (u: Unit, l: string) => (l === 'ar' ? { mm: 'مم', cm: 'سم', m: 'م', in: 'إنش' }[u] : { mm: 'mm', cm: 'cm', m: 'm', in: 'in' }[u]);
export function loadUnit(): Unit { try { const u = localStorage.getItem(UNIT_KEY); return (['mm', 'cm', 'm', 'in'] as Unit[]).includes(u as Unit) ? (u as Unit) : 'cm'; } catch { return 'cm'; } }

/** Translated engine issue. */
export const issueText = (i: Issue, t: (k: TKey) => string) => t(`is_${i.code}` as TKey);

/** Formats a length for display in the user's unit with its label. */
export const len = (mm: number | null | undefined, unit: Unit, locale: string) => (mm == null ? '—' : `${formatLength(mm, unit)} ${unitLabel(unit, locale)}`);
export const metres = (mm: number, locale: string) => `${toMetres(mm, 2).toLocaleString(locale === 'ar' ? 'ar-SA-u-nu-latn' : 'en')} ${locale === 'ar' ? 'م' : 'm'}`;

type F = {
  label: string; kind: string; product: 'curtain' | 'roller_blind'; mount: 'ceiling' | 'wall' | 'recess'; lengthType: 'floor' | 'sill' | 'below_sill';
  width: string; height: string; trackHeight: string; sillHeight: string; quantity: string; fullness: string; panels: '' | '1' | '2';
  fabricWidth: string; repeat: string; method: '' | 'drop' | 'railroad'; lining: string; source: string; notes: string;
  fabricItemId: string; liningItemId: string; trackItemId: string;
};

export type CatalogChoices = Record<'fabric' | 'blind_fabric' | 'lining' | 'track', ItemRef[]>;

export function OpeningEditor({ roomId, opening, settings, onClose, onSaved, readOnly = false, catalog }: {
  roomId: string; opening: OpeningRow | null; settings: Partial<CurtainSettings>; onClose: () => void; onSaved: () => void; readOnly?: boolean;
  catalog?: CatalogChoices | null;
}) {
  const { t, locale } = useI18n();
  const [unit, setUnit] = useState<Unit>(loadUnit);
  const fmt = (mm: number | null | undefined, u = unit) => (mm == null ? '' : formatLength(mm, u));
  const [f, setF] = useState<F>(() => ({
    label: opening?.label ?? '', kind: opening?.kind ?? 'window', product: opening?.product ?? 'curtain', mount: opening?.mount ?? 'wall',
    lengthType: opening?.length_type ?? 'floor', width: fmt(opening?.width_mm), height: fmt(opening?.height_mm),
    trackHeight: fmt(opening?.track_height_mm), sillHeight: fmt(opening?.sill_height_mm), quantity: String(opening?.quantity ?? 1),
    fullness: opening?.params.fullness != null ? String(opening.params.fullness) : '', panels: opening?.params.panels ? (String(opening.params.panels) as '1' | '2') : '',
    fabricWidth: fmt(opening?.params.fabricWidthMm), repeat: fmt(opening?.params.patternRepeatMm), method: opening?.params.method ?? '',
    lining: opening?.params.lining ?? 'none', source: opening?.source ?? 'manual', notes: opening?.notes ?? '',
    fabricItemId: opening?.fabric_item_id ?? '', liningItemId: opening?.lining_item_id ?? '', trackItemId: opening?.track_item_id ?? '',
  }));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof F) => (e: { target: { value: string } }) => { const v = e.target.value; setF((p) => ({ ...p, [k]: v })); };

  const changeUnit = (u: Unit) => {
    // Re-express what was typed in the new unit so nothing is lost.
    const conv = (s: string) => { try { return s.trim() ? formatLength(parseLength(s, unit), u) : ''; } catch { return s; } };
    setF((p) => ({ ...p, width: conv(p.width), height: conv(p.height), trackHeight: conv(p.trackHeight), sillHeight: conv(p.sillHeight), fabricWidth: conv(p.fabricWidth), repeat: conv(p.repeat) }));
    setUnit(u);
    try { localStorage.setItem(UNIT_KEY, u); } catch { /* storage unavailable */ }
  };

  /** Parsed millimetres (or a parse error) for each length field. */
  const parsed = useMemo(() => {
    const p = (s: string): { mm: number | null; bad: boolean } => {
      if (!s.trim()) return { mm: null, bad: false };
      try { return { mm: parseLength(s, unit), bad: false }; } catch { return { mm: null, bad: true }; }
    };
    return { width: p(f.width), height: p(f.height), trackHeight: p(f.trackHeight), sillHeight: p(f.sillHeight), fabricWidth: p(f.fabricWidth), repeat: p(f.repeat) };
  }, [f, unit]);

  const fabricKind = f.product === 'roller_blind' ? 'blind_fabric' : 'fabric';
  const fabricItem = catalog?.[fabricKind].find((x) => x.id === f.fabricItemId) ?? null;
  const liningItem = catalog?.lining.find((x) => x.id === f.liningItemId) ?? null;
  /** What the catalogue items supply (the server applies the same rule; typed values override). */
  const fromItems = useMemo(() => {
    const out: Partial<OpeningInput> = {};
    if (fabricItem?.fabric_width_mm) out.fabricWidthMm = fabricItem.fabric_width_mm;
    if (f.product === 'curtain' && fabricItem?.pattern_repeat_mm != null) out.patternRepeatMm = fabricItem.pattern_repeat_mm;
    if (f.product === 'curtain' && liningItem?.lining_type) out.lining = liningItem.lining_type as OpeningInput['lining'];
    return out;
  }, [fabricItem, liningItem, f.product]);
  const params = useMemo(() => {
    const out: Partial<OpeningInput> = {};
    if (f.product === 'curtain') {
      if (f.fullness.trim()) out.fullness = Number(f.fullness.replace(',', '.').replace('٫', '.'));
      if (f.panels) out.panels = Number(f.panels) as 1 | 2;
      if (f.method) out.method = f.method;
      if (f.lining !== 'none' && !f.liningItemId) out.lining = f.lining as OpeningInput['lining'];
      if (parsed.repeat.mm != null) out.patternRepeatMm = parsed.repeat.mm;
    }
    if (parsed.fabricWidth.mm != null) out.fabricWidthMm = parsed.fabricWidth.mm;
    return out;
  }, [f, parsed]);

  const input: OpeningInput | null = parsed.width.mm && parsed.height.mm ? {
    product: f.product, widthMm: parsed.width.mm, heightMm: parsed.height.mm, mount: f.mount,
    lengthType: f.product === 'curtain' ? f.lengthType : undefined, trackHeightMm: parsed.trackHeight.mm, sillHeightMm: parsed.sillHeight.mm,
    quantity: Number(f.quantity) || 1, ...fromItems, ...params,
  } : null;
  const calc = input ? calculate(input, settings) : null;
  const r = calc?.ok ? calc.result : null;
  const anyBad = Object.values(parsed).some((x) => x.bad);
  const needsTrack = f.product === 'curtain' && (f.lengthType === 'floor' || f.mount === 'ceiling');
  const needsSill = f.product === 'curtain' && f.mount === 'ceiling' && f.lengthType !== 'floor';

  const save = async (e: FormEvent) => {
    e.preventDefault(); setErr('');
    if (!input || anyBad) return;
    setBusy(true);
    const body = {
      label: f.label, kind: f.kind, product: f.product, widthMm: input.widthMm, heightMm: input.heightMm, mount: f.mount,
      lengthType: f.product === 'curtain' ? f.lengthType : null, trackHeightMm: parsed.trackHeight.mm, sillHeightMm: parsed.sillHeight.mm,
      quantity: Number(f.quantity) || 1, params, source: f.source, notes: f.notes || null,
      ...(catalog ? {
        fabricItemId: f.fabricItemId || null,
        liningItemId: f.product === 'curtain' ? f.liningItemId || null : null,
        trackItemId: f.product === 'curtain' ? f.trackItemId || null : null,
      } : {}),
    };
    try {
      if (opening) await api(`/openings/${opening.id}`, { method: 'PATCH', body });
      else await api(`/rooms/${roomId}/openings`, { method: 'POST', body });
      onSaved(); onClose();
    } catch (e2: any) {
      setErr(e2?.body?.issues?.length && e2.body.error === 'measurement_invalid'
        ? e2.body.issues.map((i: Issue) => issueText(i, t)).join(' · ') : errorText(e2, t));
    } finally { setBusy(false); }
  };

  const u = unitLabel(unit, locale);
  const lenField = (k: 'width' | 'height' | 'trackHeight' | 'sillHeight' | 'fabricWidth' | 'repeat', label: TKey, opts: { required?: boolean; placeholder?: string } = {}) => (
    <Field label={`${t(label)} (${u})`} error={parsed[k].bad ? t('err_validation_failed') : undefined}
      hint={parsed[k].mm != null && unit !== 'mm' ? `= ${parsed[k].mm} ${unitLabel('mm', locale)}` : undefined}>
      {(id) => <Input id={id} dir="ltr" inputMode="decimal" required={opts.required} placeholder={opts.placeholder} value={f[k]} onChange={set(k)} />}
    </Field>
  );
  const def = (v: number | undefined, isLen = true) => (v == null ? undefined : `${t('m_default')}: ${isLen ? formatLength(v, unit) : v}`);

  return (
    <Modal open title={opening ? `${t('m_opening')}: ${opening.label}` : t('m_add_opening')} onClose={onClose}>
      <form className="form opening-form" onSubmit={save}>
        <Alert>{err}</Alert>
        <div className="opening-layout">
        <fieldset className="plain-fieldset" disabled={readOnly}>
        <div className="form form-2">
          <Field label={t('m_label')}>{(id) => <Input id={id} required value={f.label} onChange={set('label')} placeholder={locale === 'ar' ? 'نافذة المجلس ١' : 'Living room window 1'} />}</Field>
          <Field label={t('m_unit')} hint={t('m_unit_hint')}>{(id) => (
            <Select id={id} value={unit} onChange={(e) => changeUnit(e.target.value as Unit)}>
              {(['cm', 'mm', 'm', 'in'] as Unit[]).map((x) => <option key={x} value={x}>{unitLabel(x, locale)}</option>)}
            </Select>
          )}</Field>
          <Field label={t('m_product')}>{(id) => (
            <Select id={id} value={f.product} onChange={set('product')}>
              <option value="curtain">{t('mp_curtain')}</option><option value="roller_blind">{t('mp_roller_blind')}</option>
            </Select>
          )}</Field>
          <Field label={t('m_kind')}>{(id) => (
            <Select id={id} value={f.kind} onChange={set('kind')}>{['window', 'door', 'wall', 'other'].map((k) => <option key={k} value={k}>{t(`mk_${k}` as TKey)}</option>)}</Select>
          )}</Field>
          {lenField('width', 'm_width', { required: true })}
          {lenField('height', 'm_height', { required: true })}
          <Field label={t('m_mount')}>{(id) => (
            <Select id={id} value={f.mount} onChange={set('mount')}>{['wall', 'ceiling', 'recess'].map((k) => <option key={k} value={k}>{t(`mm_${k}` as TKey)}</option>)}</Select>
          )}</Field>
          {f.product === 'curtain' && <Field label={t('m_length_type')}>{(id) => (
            <Select id={id} value={f.lengthType} onChange={set('lengthType')}>{['floor', 'sill', 'below_sill'].map((k) => <option key={k} value={k}>{t(`ml_${k}` as TKey)}</option>)}</Select>
          )}</Field>}
          {needsTrack && lenField('trackHeight', 'm_track_height', { required: true })}
          {needsSill && lenField('sillHeight', 'm_sill_height', { required: true })}
          <Field label={t('m_quantity')}>{(id) => <Input id={id} type="number" min={1} max={500} dir="ltr" value={f.quantity} onChange={set('quantity')} />}</Field>
          <Field label={t('m_source')}>{(id) => (
            <Select id={id} value={f.source} onChange={set('source')}>{['manual', 'laser', 'camera', 'ar', 'lidar'].map((k) => <option key={k} value={k}>{t(`ms_${k}` as TKey)}</option>)}</Select>
          )}</Field>
        </div>

        {catalog && (
          <div className="form form-2 catalog-pickers">
              <Field label={t('m_fabric_item')}>{(id) => (
                <Select id={id} value={f.fabricItemId} onChange={(e) => { const v = e.target.value; setF((p) => ({ ...p, fabricItemId: v, fabricWidth: '', repeat: '' })); }}>
                  <option value="">{t('m_no_item')}</option>
                  {catalog[fabricKind].map((x) => <option key={x.id} value={x.id}>{x.sku} · {locale === 'ar' ? x.name_ar : x.name_en ?? x.name_ar}{x.color_name ? ` · ${x.color_name}` : ''}</option>)}
                </Select>
              )}</Field>
              {f.product === 'curtain' && <Field label={t('m_lining_item')}>{(id) => (
                <Select id={id} value={f.liningItemId} onChange={set('liningItemId')}>
                  <option value="">{t('m_no_item')}</option>
                  {catalog.lining.map((x) => <option key={x.id} value={x.id}>{x.sku} · {locale === 'ar' ? x.name_ar : x.name_en ?? x.name_ar}</option>)}
                </Select>
              )}</Field>}
              {f.product === 'curtain' && <Field label={t('m_track_item')}>{(id) => (
                <Select id={id} value={f.trackItemId} onChange={set('trackItemId')}>
                  <option value="">{t('m_no_item')}</option>
                  {catalog.track.map((x) => <option key={x.id} value={x.id}>{x.sku} · {locale === 'ar' ? x.name_ar : x.name_en ?? x.name_ar}</option>)}
                </Select>
              )}</Field>}
              {fabricItem && <div className="item-chip" data-testid="fabric-chip"><span className="swatch" style={{ background: fabricItem.color_hex ?? 'transparent' }} />
                <span><strong>{fabricItem.sku}</strong> · {t('fabric_width')} {formatLength(fabricItem.fabric_width_mm ?? 0, unit)} {u}
                  {fabricItem.pattern_repeat_mm ? ` · ${t('pattern_repeat')} ${formatLength(fabricItem.pattern_repeat_mm, unit)} ${u}` : ''}</span></div>}
          </div>
        )}
        <details className="advanced" open={!!(f.fullness || f.panels || f.fabricWidth || f.repeat || f.method || f.lining !== 'none')}>
          <summary>{t('m_advanced')}</summary>
          <div className="form form-2" style={{ marginTop: 12 }}>
            {f.product === 'curtain' && <>
              <Field label={t('m_fullness')} hint={def(settings.fullness ?? DEFAULT_SETTINGS.fullness, false)}>{(id) => (
                <Input id={id} dir="ltr" inputMode="decimal" placeholder={String(settings.fullness ?? DEFAULT_SETTINGS.fullness)} value={f.fullness} onChange={set('fullness')} />
              )}</Field>
              <Field label={t('m_panels')}>{(id) => (
                <Select id={id} value={f.panels} onChange={set('panels')}>
                  <option value="">{t('m_default')} ({t('m_panels_2')})</option><option value="2">{t('m_panels_2')}</option><option value="1">{t('m_panels_1')}</option>
                </Select>
              )}</Field>
            </>}
            {lenField('fabricWidth', 'm_fabric_width', { placeholder: formatLength(fromItems.fabricWidthMm ?? (f.product === 'curtain' ? DEFAULT_SETTINGS.fabricWidthMm : DEFAULT_SETTINGS.blindFabricWidthMm), unit) })}
            {f.product === 'curtain' && <>
              {lenField('repeat', 'm_repeat', { placeholder: formatLength(fromItems.patternRepeatMm ?? 0, unit) })}
              <Field label={t('m_method')}>{(id) => (
                <Select id={id} value={f.method} onChange={set('method')}>
                  <option value="">{t('m_default')} ({t('mt_drop')})</option><option value="drop">{t('mt_drop')}</option><option value="railroad">{t('mt_railroad')}</option>
                </Select>
              )}</Field>
              <Field label={t('m_lining')}>{(id) => (
                <Select id={id} value={f.lining} onChange={set('lining')}>{['none', 'standard', 'blackout', 'thermal'].map((k) => <option key={k} value={k}>{t(`ln_${k}` as TKey)}</option>)}</Select>
              )}</Field>
            </>}
          </div>
        </details>
        <Field label={`${t('notes')} (${t('optional')})`}>{(id) => <Textarea id={id} rows={2} value={f.notes} onChange={set('notes')} />}</Field>
        </fieldset>

        <aside className="calc-col" aria-live="polite">
        {!input && <p className="muted small" style={{ margin: 0 }}>{t('m_results')}: {t('m_width')} × {t('m_height')}</p>}
        {input && (
          <div className="calc-panel">
            <OpeningDiagram product={f.product} widthMm={input.widthMm} heightMm={input.heightMm} mount={f.mount} lengthType={input.lengthType}
              trackHeightMm={input.trackHeightMm} sillHeightMm={input.sillHeightMm} panels={input.panels}
              trackWidthMm={r?.product === 'curtain' ? r.trackWidthMm : r?.product === 'roller_blind' ? r.blindWidthMm : null}
              dropMm={r?.product === 'curtain' ? r.finishedDropMm : r?.product === 'roller_blind' ? r.blindDropMm : null}
              unit={unit} unitLabel={u} labels={{ width: t('m_width'), height: t('m_height'), track: t('m_dg_track'), drop: t('m_dg_drop'), floor: locale === 'ar' ? 'الأرض' : 'Floor' }} />
            <div>
              {calc?.issues.map((i) => (
                <div key={i.code} className={`alert ${i.severity === 'error' ? 'alert-danger' : 'alert-info'}`} data-issue={i.code}>{issueText(i, t)}</div>
              ))}
              {r && <ResultList result={r} unit={unit} />}
            </div>
          </div>
        )}
        </aside>
        </div>

        {calc && (
          <div className={`calc-sticky ${calc.ok ? '' : 'is-error'}`} aria-hidden="true" data-testid="calc-sticky">
            {calc.ok && r
              ? <><span>{t('m_fabric_order')}</span><strong className="num">{metres(r.fabricOrderMm, locale)}</strong>
                {r.product === 'curtain' && <span className="num">{t('m_track_width')} {len(r.trackWidthMm, unit, locale)}</span>}</>
              : <span>{calc.issues[0] ? issueText(calc.issues[0], t) : ''}</span>}
          </div>
        )}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <Button variant="secondary" onClick={onClose}>{t('cancel')}</Button>
          {!readOnly && <Button type="submit" disabled={busy || !input || anyBad || !calc?.ok || !f.label.trim()}>{t('save')}</Button>}
        </div>
      </form>
    </Modal>
  );
}

export function ResultList({ result: r, unit }: { result: CurtainResult | BlindResult; unit: Unit }) {
  const { t, locale } = useI18n();
  const rows: [TKey, string][] = r.product === 'curtain' ? [
    ['m_track_width', len(r.trackWidthMm, unit, locale)],
    ['m_drop', len(r.finishedDropMm, unit, locale)],
    ['m_flat_width', len(r.flatWidthMm, unit, locale)],
    ['m_widths', r.totalWidths != null ? `${r.totalWidths} (${r.widthsPerPanel} × ${r.panels})` : t('mt_railroad')],
    ['m_cut_length', len(r.cutLengthMm, unit, locale)],
    ['m_fabric', `${metres(r.fabricTotalMm, locale)}${r.quantity > 1 ? ` (${r.quantity} × ${metres(r.fabricPerOpeningMm, locale)})` : ''}`],
    ['m_fabric_order', metres(r.fabricOrderMm, locale)],
    ...(r.liningOrderMm ? [['m_lining_order', metres(r.liningOrderMm, locale)] as [TKey, string]] : []),
    ['m_track_order', len(r.trackOrderMm, unit, locale)],
    ['m_hooks', String(r.hooksPerOpening * r.quantity)],
    ['m_waste', `${r.wastePct}%`],
  ] : [
    ['m_blind_size', `${len(r.blindWidthMm, unit, locale)} × ${len(r.blindDropMm, unit, locale)}`],
    ['m_area', `${(r.areaMm2 * r.quantity / 1e6).toFixed(2)} ${locale === 'ar' ? 'م٢' : 'm²'}`],
    ['m_fabric_order', metres(r.fabricOrderMm, locale)],
  ];
  return (
    <dl className="facts result-list">
      {rows.map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt>{t(k)}</dt><dd className="num" data-result={k}>{v}</dd></div>)}
    </dl>
  );
}
