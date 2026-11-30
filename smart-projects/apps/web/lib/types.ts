export interface Stage { key: string; name_ar: string; name_en: string }
export type ProjectStatus = 'active' | 'on_hold' | 'closed' | 'cancelled';
export type TaskStatus = 'todo' | 'in_progress' | 'review' | 'done' | 'blocked';
export const TASK_STATUSES: TaskStatus[] = ['todo', 'in_progress', 'review', 'done', 'blocked'];
export const CONTACT_KINDS = ['customer', 'supplier', 'contractor', 'engineer', 'designer', 'consultant', 'employee', 'other'] as const;
export const INTERACTION_KINDS = ['call', 'visit', 'whatsapp', 'email', 'meeting', 'note'] as const;

export interface Task {
  id: string; project_id: string; stage_key: string | null; title: string; description: string | null;
  status: TaskStatus; priority: 'low' | 'normal' | 'high' | 'urgent'; assignee_membership_id: string | null; assignee_name: string | null;
  start_date: string | null; due_date: string | null; estimated_hours: string | null; progress: number; sort_order: number;
  depends_on: string[]; overdue: boolean; project_code?: string; project_name?: string;
}

export interface ProjectDetail {
  id: string; code: string; name: string; status: ProjectStatus; stage_key: string; description: string | null;
  start_date: string | null; due_date: string | null; budget: string | null; site_city: string | null; site_address: string | null;
  custom_fields: Record<string, unknown>; progress: number; late: boolean; closed_at: string | null;
  type: { id: string; key: string; name_ar: string; name_en: string; stages: Stage[]; schema: SectorSchema };
  branch: { id: string; code: string; name_ar: string; name_en: string | null };
  client: { id: string; name: string; phone: string | null; email: string | null } | null;
  manager: { membership_id: string; full_name: string } | null;
  history: { id: number; from_stage: string | null; to_stage: string | null; from_status: string | null; to_status: string | null;
    note: string | null; changed_at: string; changed_by_name: string | null }[];
  taskStats: { total: number; done: number; overdue: number; blocked: number };
  rights: { editProject: boolean; approve: boolean; createTask: boolean; editTask: boolean; deleteTask: boolean; viewMeasurements: boolean; viewQuotations: boolean; viewProcurement: boolean; viewCosts: boolean; viewExecution: boolean; viewFinance: boolean; viewService: boolean; viewDocuments: boolean };
}

export interface SectorSchema {
  'x-option-labels'?: Record<string, [string, string]>;
  properties?: Record<string, { type?: string; title?: string; 'x-title-ar'?: string; enum?: string[]; items?: { enum?: string[] };
    minimum?: number; maximum?: number; default?: unknown }>;
}

export interface Member { membership_id: string; full_name: string }

export const statusTone = (s: string) => (s === 'active' ? 'success' : s === 'on_hold' ? 'gold' : s === 'cancelled' ? 'danger' : 'neutral') as 'success' | 'gold' | 'danger' | 'neutral';

export const ITEM_KINDS = ['fabric', 'lining', 'track', 'motor', 'blind_fabric', 'accessory', 'service', 'other'] as const;
export type ItemKind = typeof ITEM_KINDS[number];
export const UNITS = ['m', 'm2', 'each', 'set', 'roll'] as const;
export interface Category { id: string; key: string; name_ar: string; name_en: string; kind: ItemKind; sort: number; items: number }
export interface Item {
  id: string; category_id: string; kind: ItemKind; sku: string; name_ar: string; name_en: string | null; description: string | null;
  unit: typeof UNITS[number]; sale_price: string; cost_price?: string | null; margin_pct?: number | null; vat_rate: string;
  fabric_width_mm: number | null; pattern_repeat_mm: number | null; lining_type: 'standard' | 'blackout' | 'thermal' | null;
  color_name: string | null; color_hex: string | null; composition: string | null; weight_gsm: number | null; blackout: boolean;
  fire_retardant: boolean; barcode: string | null; supplier_contact_id: string | null; supplier_name: string | null; supplier_sku: string | null;
  lead_time_days: number | null; min_order_qty: string | null; is_active: boolean; category_name_ar: string; category_name_en: string;
  samples: number;
}
/** Catalogue reference attached to a measured opening (no cost). */
export interface ItemRef { id: string; sku: string; name_ar: string; name_en: string | null; kind: ItemKind; unit: string; fabric_width_mm: number | null; pattern_repeat_mm: number | null; lining_type: string | null; color_name: string | null; color_hex: string | null; sale_price: string; is_active: boolean }
