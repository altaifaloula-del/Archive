export interface Col { key: string; ar: string; en: string; type: 'text' | 'int' | 'number' | 'money' | 'pct' | 'date'; total?: boolean }
export interface ReportData {
  report: { key: string; ar: string; en: string; descAr: string; descEn: string; dateLabelAr: string | null; dateLabelEn: string | null; landscape: boolean };
  params: { from: string | null; to: string | null; projectId: string | null; project: { code: string; name: string } | null };
  company: { name_ar: string; name_en: string | null; vat_number: string | null } | null;
  cols: Col[]; rows: Record<string, string | number | null>[]; totals: Record<string, string>; generatedAt: string;
}
const NUM = new Set(['int', 'number', 'money', 'pct']);
export const isNum = (c: Col) => NUM.has(c.type);
/** Formats one cell the same way on screen and on paper (Latin digits, two decimals for money). */
export function cell(c: Col, v: unknown): string {
  if (v == null || v === '') return '';
  if (c.type === 'money') return Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (c.type === 'pct') return `${Number(v).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
  if (c.type === 'number') return Number(v).toLocaleString('en-US', { maximumFractionDigits: 3 });
  if (c.type === 'int') return String(v);
  return String(v);
}
export const query = (p: { from?: string; to?: string; projectId?: string }) =>
  new URLSearchParams(Object.fromEntries(Object.entries(p).filter(([, v]) => v))).toString();
