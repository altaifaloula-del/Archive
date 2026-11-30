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
  rights: { editProject: boolean; approve: boolean; createTask: boolean; editTask: boolean; deleteTask: boolean; viewMeasurements: boolean };
}

export interface SectorSchema {
  'x-option-labels'?: Record<string, [string, string]>;
  properties?: Record<string, { type?: string; title?: string; 'x-title-ar'?: string; enum?: string[]; items?: { enum?: string[] };
    minimum?: number; maximum?: number; default?: unknown }>;
}

export interface Member { membership_id: string; full_name: string }

export const statusTone = (s: string) => (s === 'active' ? 'success' : s === 'on_hold' ? 'gold' : s === 'cancelled' ? 'danger' : 'neutral') as 'success' | 'gold' | 'danger' | 'neutral';
