// Amounts in words for commercial documents (تفقيط). Saudi riyals and halalas, Arabic and English.
// Arabic follows common commercial usage: numbers in the masculine form, the counted noun after
// thousands/millions inflected by count (ألف / ألفان / آلاف / ألفاً), and the currency name invariant.

const ONES = ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة'];
const TEENS = ['عشرة', 'أحد عشر', 'اثنا عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر', 'ستة عشر', 'سبعة عشر', 'ثمانية عشر', 'تسعة عشر'];
const TENS = ['', '', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون'];
const HUNDREDS = ['', 'مائة', 'مائتان', 'ثلاثمائة', 'أربعمائة', 'خمسمائة', 'ستمائة', 'سبعمائة', 'ثمانمائة', 'تسعمائة'];

/** 0 < n < 1000 */
function arBelowThousand(n: number): string {
  const parts: string[] = [];
  const h = Math.floor(n / 100), r = n % 100;
  if (h) parts.push(HUNDREDS[h]);
  if (r) {
    if (r < 10) parts.push(ONES[r]);
    else if (r < 20) parts.push(TEENS[r - 10]);
    else parts.push(r % 10 ? `${ONES[r % 10]} و${TENS[Math.floor(r / 10)]}` : TENS[Math.floor(r / 10)]);
  }
  return parts.join(' و');
}

/** The counted scale noun: [singular, dual, plural 3–10, accusative 11–99]. */
const SCALES: [number, [string, string, string, string]][] = [
  [1e9, ['مليار', 'ملياران', 'مليارات', 'ملياراً']],
  [1e6, ['مليون', 'مليونان', 'ملايين', 'مليوناً']],
  [1e3, ['ألف', 'ألفان', 'آلاف', 'ألفاً']],
];

function arScaled(count: number, [one, two, few, many]: [string, string, string, string]): string {
  if (count === 1) return one;
  if (count === 2) return two;
  const r = count % 100;
  const noun = r >= 3 && r <= 10 ? few : r >= 11 && r <= 99 ? many : one;
  return `${arBelowThousand(count)} ${noun}`;
}

export function arabicNumberWords(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n >= 1e12) throw new RangeError('0 ≤ n < 10^12, integer');
  if (n === 0) return 'صفر';
  const parts: string[] = [];
  let rest = n;
  for (const [size, nouns] of SCALES) {
    const count = Math.floor(rest / size);
    if (count) parts.push(arScaled(count, nouns));
    rest %= size;
  }
  if (rest) parts.push(arBelowThousand(rest));
  return parts.join(' و');
}

const EN_ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen',
  'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
function enBelowThousand(n: number): string {
  const h = Math.floor(n / 100), r = n % 100;
  const tail = r < 20 ? EN_ONES[r] : EN_TENS[Math.floor(r / 10)] + (r % 10 ? `-${EN_ONES[r % 10]}` : '');
  return [h ? `${EN_ONES[h]} hundred` : '', tail].filter(Boolean).join(' and ');
}
export function englishNumberWords(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n >= 1e12) throw new RangeError('0 ≤ n < 10^12, integer');
  if (n === 0) return 'zero';
  const parts: string[] = [];
  let rest = n;
  for (const [size, name] of [[1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']] as const) {
    const c = Math.floor(rest / size);
    if (c) parts.push(`${enBelowThousand(c)} ${name}`);
    rest %= size;
  }
  if (rest) parts.push(enBelowThousand(rest));
  return parts.join(' ');
}

/** "1235.50" → "فقط ألف ومائتان وخمسة وثلاثون ريال سعودي وخمسون هللة لا غير" */
export function amountInWords(amount: string, lang: 'ar' | 'en'): string {
  const m = amount.match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!m) throw new RangeError(`invalid amount: ${amount}`);
  const riyals = Number(m[1]), halalas = Number((m[2] ?? '0').padEnd(2, '0'));
  if (lang === 'ar') {
    const r = `${arabicNumberWords(riyals)} ريال سعودي`;
    return `فقط ${r}${halalas ? ` و${arabicNumberWords(halalas)} هللة` : ''} لا غير`;
  }
  const words = `${englishNumberWords(riyals)} Saudi riyal${riyals === 1 ? '' : 's'}${halalas ? ` and ${englishNumberWords(halalas)} halala${halalas === 1 ? '' : 's'}` : ''} only`;
  return words.charAt(0).toUpperCase() + words.slice(1);
}
