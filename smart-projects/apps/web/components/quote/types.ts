import { QStatus } from './QuotationsTab';

export type LineKind = 'material' | 'service' | 'installation' | 'transport' | 'other';
export interface QLine {
  id: string; sort: number; group_label: string | null; kind: LineKind; item_id: string | null; sku: string | null; opening_ref: string | null;
  description: string; quantity: string; unit: string; unit_price: string; discount_pct: string; vat_rate: string; unit_cost?: string | null; net: string;
}
export interface QVersion {
  id: string; version: number; status: QStatus; discount_pct: string; notes: string | null; terms: string | null;
  subtotal: string; discount_amount: string; taxable: string; vat: string; total: string; vat_breakdown: { rate: string; taxable: string; vat: string }[];
  cost?: string | null; cost_complete?: boolean; margin_pct?: string | null;
  created_at: string; submitted_at: string | null; approved_at: string | null; sent_at: string | null; decided_at: string | null; decision_note: string | null;
  submitted_by_name: string | null; approved_by_name: string | null; created_by_name: string | null;
}
export interface QDetail {
  quotation: { id: string; number: string; title: string; valid_until: string | null; measurement_version: number | null; expired: boolean; created_at: string; currency: string };
  project: { id: string; code: string; name: string; site_city: string | null; site_address: string | null; client_name: string | null; client_phone: string | null; client_email: string | null; client_vat: string | null };
  company: { name_ar: string; name_en: string | null; vat_number: string | null; currency: string } | null;
  costVisible: boolean; minMarginPct: number; warnings: ('unpriced_material' | 'low_margin' | 'cost_incomplete')[];
  versions: { id: string; version: number; status: QStatus; total: string; created_at: string }[];
  version: QVersion; lines: QLine[];
  rights: { edit: boolean; approve: boolean; delete: boolean; create: boolean };
}
export const UNITS = ['m', 'm2', 'each', 'set', 'roll'] as const;
export const KINDS: LineKind[] = ['material', 'service', 'installation', 'transport', 'other'];

/** Groups lines by their group label in order of first appearance (a line added later joins its room). */
export function groupLines<L extends { group_label: string | null }>(lines: L[]): { label: string; lines: L[] }[] {
  const map = new Map<string, L[]>();
  for (const l of lines) { const k = l.group_label ?? ''; if (!map.has(k)) map.set(k, []); map.get(k)!.push(l); }
  return [...map].map(([label, ls]) => ({ label, lines: ls }));
}
