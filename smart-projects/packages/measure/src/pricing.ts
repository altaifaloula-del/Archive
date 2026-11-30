// Quotation arithmetic in exact integers (halalas). This mirrors the SQL in migration 008
// (sp.quotation_recalc) — a database test checks both give identical results on random quotations.
//
//   line net      = round(qty × unit price × (1 − line discount %), 2)
//   subtotal      = Σ line net
//   discount      = round(subtotal × header discount %, 2)
//   taxable       = subtotal − discount
//   VAT (per rate)= round(Σ line net at that rate × (1 − header discount %) × rate %, 2)
//   grand total   = taxable + Σ VAT
//   cost          = Σ round(qty × unit cost, 2)       (lines with a known cost)
// Rounding is half-up (amounts are never negative), like PostgreSQL's round() on numeric.

export class DecimalError extends Error {}

/** "12.5" → 1250n at scale 2. Rejects more decimals than the scale allows, negatives and junk. */
export function toScaled(v: string | number, scale: number): bigint {
  const s = typeof v === 'number' ? v.toFixed(scale) : v.trim();
  const m = s.match(/^(\d+)(?:\.(\d*))?$/);
  if (!m) throw new DecimalError(`not a non-negative decimal: ${v}`);
  const frac = (m[2] ?? '');
  if (frac.replace(/0+$/, '').length > scale) throw new DecimalError(`more than ${scale} decimals: ${v}`);
  return BigInt(m[1]) * 10n ** BigInt(scale) + BigInt((frac + '0'.repeat(scale)).slice(0, scale) || '0');
}

/** floor(n / d + 1/2) for n ≥ 0, d > 0 */
const roundDiv = (n: bigint, d: bigint) => (2n * n + d) / (2n * d);

/** Halalas → "1234.50" */
export const fromHalalas = (h: bigint) => `${h / 100n}.${(h % 100n).toString().padStart(2, '0')}`;

export interface PriceLine { quantity: string | number; unitPrice: string | number; discountPct?: string | number; vatRate?: string | number; unitCost?: string | number | null }
export interface QuoteTotals {
  subtotal: string; discount: string; taxable: string; vat: string; total: string;
  vatByRate: { rate: string; taxable: string; vat: string }[];
  cost: string | null; costComplete: boolean; marginPct: number | null;
  halalas: { subtotal: bigint; discount: bigint; taxable: bigint; vat: bigint; total: bigint };
}

/** (taxable − cost) / taxable × 100, one decimal, rounded half away from zero (as PostgreSQL does). */
function marginOf(taxable: bigint, cost: bigint): number {
  const diff = taxable - cost;
  const abs = diff < 0n ? -diff : diff;
  const tenths = Number(roundDiv(abs * 1000n, taxable));
  return (diff < 0n ? -tenths : tenths) / 10;
}

export function lineNetHalalas(l: PriceLine): bigint {
  const q = toScaled(l.quantity, 3), p = toScaled(l.unitPrice, 2), d = toScaled(l.discountPct ?? 0, 2);
  if (d > 10000n) throw new DecimalError('discount above 100%');
  return roundDiv(q * p * (10000n - d), 10_000_000n);
}

export function quoteTotals(lines: PriceLine[], headerDiscountPct: string | number = 0): QuoteTotals {
  const h = toScaled(headerDiscountPct, 2);
  if (h > 10000n) throw new DecimalError('discount above 100%');
  const byRate = new Map<string, bigint>();
  let subtotal = 0n, cost = 0n, costComplete = true;
  for (const l of lines) {
    const net = lineNetHalalas(l);
    subtotal += net;
    const rate = toScaled(l.vatRate ?? 15, 2);
    const key = rate.toString();
    byRate.set(key, (byRate.get(key) ?? 0n) + net);
    if (l.unitCost == null || l.unitCost === '') { if (net > 0n) costComplete = false; }
    else cost += roundDiv(toScaled(l.quantity, 3) * toScaled(l.unitCost, 2), 1000n);
  }
  const discount = roundDiv(subtotal * h, 10000n);
  const taxable = subtotal - discount;
  const vatByRate = [...byRate.entries()].sort((a, b) => Number(BigInt(a[0]) - BigInt(b[0]))).map(([rate, net]) => {
    const r = BigInt(rate);
    return { rate: fromHalalas(r), taxable: fromHalalas(roundDiv(net * (10000n - h), 10000n)), vatH: roundDiv(net * (10000n - h) * r, 100_000_000n) };
  });
  const vat = vatByRate.reduce((s, x) => s + x.vatH, 0n);
  const total = taxable + vat;
  return {
    subtotal: fromHalalas(subtotal), discount: fromHalalas(discount), taxable: fromHalalas(taxable), vat: fromHalalas(vat), total: fromHalalas(total),
    vatByRate: vatByRate.map(({ rate, taxable: tx, vatH }) => ({ rate, taxable: tx, vat: fromHalalas(vatH) })),
    cost: lines.some((l) => l.unitCost != null && l.unitCost !== '') ? fromHalalas(cost) : null, costComplete,
    marginPct: taxable > 0n && costComplete ? marginOf(taxable, cost) : null,
    halalas: { subtotal, discount, taxable, vat, total },
  };
}
