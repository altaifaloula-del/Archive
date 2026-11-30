// ZATCA e-invoicing, phase 1 (generation): the QR code of a tax invoice is a Base64 string of TLV fields
//   1 seller name · 2 seller VAT number · 3 invoice timestamp · 4 invoice total with VAT · 5 VAT total.
// Each field: one byte tag, one byte length (of the UTF-8 bytes), then the UTF-8 value.
// Phase 2 (integration with the Fatoora platform: XML, hash chain, cryptographic stamp) is not implemented here.

export interface ZatcaQrFields { sellerName: string; vatNumber: string; timestamp: string; total: string; vat: string }

/** Saudi VAT registration numbers have 15 digits and start and end with 3. */
export const isSaudiVatNumber = (v: string | null | undefined) => !!v && /^3\d{13}3$/.test(v);

function utf8(s: string): number[] { return Array.from(new TextEncoder().encode(s)); }

function toBase64(bytes: number[]): string {
  const g = globalThis as unknown as { Buffer?: { from(b: number[]): { toString(enc: string): string } }; btoa?: (s: string) => string };
  if (g.Buffer) return g.Buffer.from(bytes).toString('base64');
  return g.btoa!(String.fromCharCode(...bytes));
}
function fromBase64(s: string): number[] {
  const g = globalThis as unknown as { Buffer?: { from(s: string, enc: string): Uint8Array }; atob?: (s: string) => string };
  if (g.Buffer) return Array.from(g.Buffer.from(s, 'base64'));
  return Array.from(g.atob!(s), (c) => c.charCodeAt(0));
}

export function zatcaQr(f: ZatcaQrFields): string {
  const values = [f.sellerName, f.vatNumber, f.timestamp, f.total, f.vat];
  if (!f.sellerName.trim()) throw new Error('seller name is required');
  if (!isSaudiVatNumber(f.vatNumber)) throw new Error('seller VAT number must be 15 digits starting and ending with 3');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(f.timestamp)) throw new Error('timestamp must be ISO 8601');
  for (const a of [f.total, f.vat]) if (!/^\d+\.\d{2}$/.test(a)) throw new Error('amounts must have two decimals');
  const out: number[] = [];
  values.forEach((v, i) => {
    const b = utf8(v);
    if (b.length > 255) throw new Error(`field ${i + 1} is longer than 255 bytes`);
    out.push(i + 1, b.length, ...b);
  });
  return toBase64(out);
}

/** Reads the fields back (used by tests and by anyone verifying a printed code). */
export function parseZatcaQr(base64: string): Record<number, string> {
  const b = fromBase64(base64);
  const out: Record<number, string> = {};
  for (let i = 0; i < b.length;) {
    const tag = b[i], len = b[i + 1];
    out[tag] = new TextDecoder().decode(new Uint8Array(b.slice(i + 2, i + 2 + len)));
    i += 2 + len;
  }
  return out;
}
