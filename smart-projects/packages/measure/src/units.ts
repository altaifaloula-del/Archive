// Length units. Everything is stored and calculated in whole millimetres; conversion happens only at input/output.

export type Unit = 'mm' | 'cm' | 'm' | 'in';
export const MM_PER: Record<Unit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4 };

export class LengthParseError extends Error {
  constructor(public readonly input: string, message = 'invalid length') { super(`${message}: "${input}"`); }
}

/** Arabic-Indic (٠-٩) and Persian (۰-۹) digits → ASCII; Arabic decimal separator ٫ → '.'; full-width quotes normalised. */
export function normaliseDigits(s: string): string {
  return s
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٫]/g, '.')
    .replace(/[٬]/g, '')
    .replace(/[″”“]/g, '"')
    .replace(/[′’‘]/g, "'");
}

const UNIT_WORDS: [RegExp, Unit][] = [
  [/^(mm|مم|ملم|مليمتر)$/i, 'mm'],
  [/^(cm|سم|سنتيمتر|سنتي)$/i, 'cm'],
  [/^(m|م|متر)$/i, 'm'],
  [/^(in|inch|inches|"|انش|إنش|بوصة)$/i, 'in'],
];

/** "3", "3.5", "3 1/2", "1/2" → number. */
function parseNumberWithFraction(s: string, input: string): number {
  const t = s.trim();
  const frac = (n: string, d: string) => {
    if (+d === 0) throw new LengthParseError(input, 'division by zero');
    return +n / +d;
  };
  let m: RegExpMatchArray | null;
  if ((m = t.match(/^\d+(?:\.\d+)?$/))) return parseFloat(t);                       // 48 | 48.5
  if ((m = t.match(/^(\d+)\/(\d+)$/))) return frac(m[1], m[2]);                     // 3/8 | 11/16
  if ((m = t.match(/^(\d+)(?:\s+|\s*-\s*)(\d+)\/(\d+)$/))) return +m[1] + frac(m[2], m[3]); // 48 3/8 | 48-3/8
  throw new LengthParseError(input);
}

/**
 * Parses what a surveyor types: "245", "245.5 cm", "2.455م", "١٢٠ سم", "48 3/8\"", "48 3/8 in", "4' 2 1/2\"", "3/4 in".
 * A bare number uses defaultUnit. Returns whole millimetres (half-up rounding).
 */
export function parseLength(input: string, defaultUnit: Unit = 'cm'): number {
  let s = normaliseDigits(String(input)).trim().replace(/\s+/g, ' ');
  if (!s) throw new LengthParseError(input, 'empty');
  if (/^-/.test(s)) throw new LengthParseError(input, 'negative');
  // A lone comma used as decimal separator: "245,5" → "245.5"
  if (/^\d+,\d+(\s|$|[a-zA-Z؀-ۿ"])/.test(s) && !s.includes('.')) s = s.replace(',', '.');

  // feet and inches: 4' 2 1/2"  |  4'  |  4' 2"
  const ft = s.match(/^(\d+(?:\.\d+)?)\s*'\s*(.*?)\s*(?:"|in|inch|inches)?\s*$/i);
  if (ft) {
    const inches = ft[2] ? parseNumberWithFraction(ft[2], input) : 0;
    return roundMm((parseFloat(ft[1]) * 12 + inches) * MM_PER.in);
  }

  const m = s.match(/^(.*?)\s*("|[a-zA-Z]+|[؀-ۿ]+)?$/);
  if (!m) throw new LengthParseError(input);
  let unit: Unit = defaultUnit;
  if (m[2]) {
    const found = UNIT_WORDS.find(([re]) => re.test(m[2]));
    if (!found) throw new LengthParseError(input, 'unknown unit');
    unit = found[1];
  }
  const value = parseNumberWithFraction(m[1], input);
  if (!Number.isFinite(value)) throw new LengthParseError(input);
  return roundMm(value * MM_PER[unit]);
}

/** Half-up rounding to whole millimetres, robust against binary float error (e.g. 1.005). */
export function roundMm(x: number): number {
  return Math.floor(x + 0.5 + 1e-9);
}

/** Formats millimetres in a unit. Inches use the nearest 1/denominator fraction ("48 3/8"). */
export function formatLength(mm: number, unit: Unit, opts: { decimals?: number; fraction?: 2 | 4 | 8 | 16 } = {}): string {
  if (unit === 'in') {
    const den = opts.fraction ?? 8;
    const total = Math.round((mm / MM_PER.in) * den);
    const whole = Math.floor(total / den);
    let num = total % den, d = den;
    while (num && num % 2 === 0) { num /= 2; d /= 2; }
    return num ? (whole ? `${whole} ${num}/${d}` : `${num}/${d}`) : String(whole);
  }
  const decimals = opts.decimals ?? (unit === 'mm' ? 0 : unit === 'cm' ? 1 : 3);
  let s = (mm / MM_PER[unit]).toFixed(decimals);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s;
}

/** Metres with fixed decimals, for quantities like fabric (e.g. 12.6). */
export const toMetres = (mm: number, decimals = 2) => Math.round(mm / 10 ** (3 - decimals)) / 10 ** decimals;
