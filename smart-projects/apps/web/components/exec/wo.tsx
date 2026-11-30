'use client';
import { Fragment } from 'react';
import { TKey, useI18n } from '@/lib/i18n';
import { mm } from './common';

export interface WoLine { id: string; sort: number; opening_ref: string; location: string; label: string; product: 'curtain' | 'roller_blind'; quantity: number;
  status: 'pending' | 'in_progress' | 'done'; done_at: string | null; done_by_name: string | null; spec: any }
export interface WoDetail {
  workOrder: { id: string; number: string; status: string; project_id: string; measurement_version: number; due_date: string | null; notes: string | null;
    status_note: string | null; team_id: string | null; created_at: string; released_at: string | null; completed_at: string | null };
  lines: WoLine[];
  project: { id: string; code: string; name: string; site_city: string | null; site_address: string | null; client_name: string | null };
  team: { id: string; name: string; color: string } | null;
  issued: { id: string; number: string; created_at: string; warehouse_name: string; lines: { sku: string; name_ar: string; unit: string; quantity: string }[] }[];
  materials: { itemId: string; sku: string; name_ar: string; name_en: string | null; unit: string; quantity: number; issued: number }[];
  rights: { edit: boolean; delete: boolean; issue: boolean };
}

/** The workshop facts of one opening, in centimetres (what the tailor works with). */
export function Spec({ line }: { line: WoLine }) {
  const { t, locale } = useI18n();
  const r = line.spec?.result ?? {};
  const fabric = line.spec?.items?.fabric;
  const cm = locale === 'ar' ? 'سم' : 'cm';
  const rows: [TKey, string][] = line.product === 'curtain' ? [
    ['wo_spec_track', `${mm(r.trackWidthMm)} ${cm}`],
    ['wo_spec_finished', `${mm(r.finishedDropMm)} ${cm}`],
    ['wo_spec_cut', `${mm(r.cutLengthMm)} ${cm}`],
    ['wo_spec_widths', r.totalWidths != null ? `${r.totalWidths} (${r.widthsPerPanel} × ${r.panels})` : t('mt_railroad')],
    ['wo_spec_panels', String(r.panels ?? '—')],
    ['wo_spec_hooks', String(r.hooksPerOpening ?? '—')],
    ['wo_spec_order', `${(r.fabricOrderMm / 1000).toFixed(2)} ${locale === 'ar' ? 'م' : 'm'}`],
  ] : [
    ['wo_spec_blind', `${mm(r.blindWidthMm)} × ${mm(r.blindDropMm)} ${cm}`],
    ['wo_spec_order', `${(r.fabricOrderMm / 1000).toFixed(2)} ${locale === 'ar' ? 'م' : 'm'}`],
  ];
  return (
    <dl className="spec">
      {fabric && <><dt>{t('wo_spec_fabric')}</dt><dd><bdi dir="ltr">{fabric.sku}</bdi> {locale === 'ar' ? fabric.name_ar : fabric.name_en ?? fabric.name_ar}
        {fabric.color_hex && <span className="swatch" style={{ background: fabric.color_hex }} />}</dd></>}
      {rows.map(([k, v]) => <Fragment key={k}><dt>{t(k)}</dt><dd className="num">{v}</dd></Fragment>)}
    </dl>
  );
}
