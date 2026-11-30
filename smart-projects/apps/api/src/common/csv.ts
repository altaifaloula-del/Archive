// RFC 4180 CSV: quoted fields, escaped quotes, embedded commas and newlines, CRLF or LF.
// Accepts a UTF-8 BOM and semicolon- or tab-separated files (Excel in Arabic locales often saves with ';').

export class CsvError extends Error {
  constructor(public readonly line: number, message: string) { super(`line ${line}: ${message}`); }
}

function detectDelimiter(firstLine: string): string {
  const [best] = [',', ';', '\t'].map((d) => ({ d, n: firstLine.split(d).length - 1 })).sort((a, b) => b.n - a.n);
  return best.n > 0 ? best.d : ',';
}

export function parseCsv(text: string, delimiter?: string): string[][] {
  const s = text.replace(/^﻿/, '');
  const d = delimiter ?? detectDelimiter(s.split(/\r?\n/, 1)[0] ?? '');
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false, line = 1, i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++;
        if (i < s.length && s[i] !== d && s[i] !== '\n' && s[i] !== '\r') throw new CsvError(line, 'unexpected character after closing quote');
        continue;
      }
      if (ch === '\n') line++;
      field += ch; i++; continue;
    }
    if (ch === '"' && field === '') { quoted = true; i++; continue; }
    if (ch === d) { row.push(field); field = ''; i++; continue; }
    if (ch === '\r' || ch === '\n') {
      row.push(field); rows.push(row); row = []; field = '';
      if (ch === '\r' && s[i + 1] === '\n') i++;
      i++; line++; continue;
    }
    field += ch; i++;
  }
  if (quoted) throw new CsvError(line, 'unterminated quoted field');
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ''));
}

/** Rows (first = header) → objects keyed by trimmed, lower-cased header names. */
export function csvToObjects(text: string): { line: number; values: Record<string, string> }[] {
  const rows = parseCsv(text);
  if (!rows.length) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase());
  return rows.slice(1).map((r, i) => ({
    line: i + 2,
    values: Object.fromEntries(header.map((h, k) => [h, (r[k] ?? '').trim()])),
  }));
}

const needsQuotes = (v: string) => /[",\r\n;]/.test(v) || /^\s|\s$/.test(v);
/** Formulas are neutralised so a spreadsheet never executes a cell (CSV injection). */
const safe = (v: string) => (/^[=+\-@\t\r]/.test(v) && !/^-?\d+(\.\d+)?$/.test(v) ? `'${v}` : v);

export function toCsv(rows: (string | number | boolean | null | undefined)[][]): string {
  const body = rows.map((r) => r.map((c) => {
    const v = safe(c == null ? '' : String(c));
    return needsQuotes(v) ? `"${v.replace(/"/g, '""')}"` : v;
  }).join(',')).join('\r\n');
  return `﻿${body}\r\n`; // BOM so Excel opens Arabic text as UTF-8
}
