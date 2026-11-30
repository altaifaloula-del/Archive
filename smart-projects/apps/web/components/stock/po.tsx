'use client';
import { Badge } from '@/components/ui';
import { TKey, useI18n } from '@/lib/i18n';

export const poTone = (s: string): 'neutral' | 'gold' | 'success' | 'danger' | 'navy' =>
  s === 'received' ? 'success' : s === 'cancelled' ? 'danger' : s === 'pending_approval' ? 'gold' : s === 'draft' || s === 'closed' ? 'neutral' : 'navy';

export function POStatusBadge({ status, overdue }: { status: string; overdue?: boolean }) {
  const { t } = useI18n();
  return <>
    <Badge tone={poTone(status)}>{t(`pos_${status}` as TKey)}</Badge>
    {overdue && <Badge tone="danger">{t('po_overdue')}</Badge>}
  </>;
}

export interface PoLine { id: string; item_id: string; sku: string; item_name_ar: string; item_name_en: string | null; supplier_sku: string | null; description: string;
  quantity: string; unit: string; unit_cost: string; vat_rate: string; received_qty: string; net: string }
export interface PoDetail {
  po: { id: string; number: string; status: string; subtotal: string; vat: string; total: string; currency: string; expected_date: string | null; notes: string | null;
    created_at: string; submitted_at: string | null; approved_at: string | null; sent_at: string | null; status_note: string | null; overdue: boolean;
    created_by_name: string | null; submitted_by_name: string | null; approved_by_name: string | null };
  lines: PoLine[];
  supplier: { id: string; name: string; company_name: string | null; phone: string | null; email: string | null; vat_number: string | null; address: string | null };
  warehouse: { id: string; code: string; name: string; address: string | null };
  project: { id: string; code: string; name: string } | null;
  company: { name_ar: string; name_en: string | null; vat_number: string | null } | null;
  receipts: { id: string; number: string; created_at: string; note: string | null; created_by_name: string | null; lines: { item_id: string; quantity: string }[] }[];
  rights: { edit: boolean; approve: boolean; delete: boolean; receive: boolean };
}
