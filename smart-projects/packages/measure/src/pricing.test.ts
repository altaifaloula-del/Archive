import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DecimalError, fromHalalas, lineNetHalalas, quoteTotals, toScaled } from './pricing';
import { amountInWords, arabicNumberWords, englishNumberWords } from './words';

test('decimals are parsed exactly at a fixed scale', () => {
  assert.equal(toScaled('12.5', 2), 1250n);
  assert.equal(toScaled('12', 3), 12000n);
  assert.equal(toScaled('0.105', 3), 105n);
  assert.equal(toScaled(14.2, 3), 14200n);
  assert.equal(toScaled('1.50', 2), 150n, 'trailing zeros are fine');
  for (const bad of ['-1', '1.234', 'abc', '', '1e3']) assert.throws(() => toScaled(bad, 2), DecimalError, bad);
  assert.equal(fromHalalas(123405n), '1234.05');
});

test('line net rounds half up to the halala', () => {
  assert.equal(lineNetHalalas({ quantity: '14.2', unitPrice: '95' }), 134900n);
  assert.equal(lineNetHalalas({ quantity: '1', unitPrice: '0.05', discountPct: '50' }), 3n, '0.025 → 0.03');
  assert.equal(lineNetHalalas({ quantity: '3', unitPrice: '33.33', discountPct: '10' }), 8999n, '89.991 → 89.99');
  assert.equal(lineNetHalalas({ quantity: '0.333', unitPrice: '0.15' }), 5n, '0.04995 → 0.05');
  assert.throws(() => lineNetHalalas({ quantity: '1', unitPrice: '1', discountPct: '101' }), DecimalError);
});

test('a curtain quotation worked by hand', () => {
  const t = quoteTotals([
    { quantity: '14.2', unitPrice: '95', unitCost: '52' },     // fabric       1349.00 (cost 738.40)
    { quantity: '6.9', unitPrice: '30', unitCost: '14' },      // lining        207.00 (cost  96.60)
    { quantity: '2.3', unitPrice: '45', unitCost: '25' },      // track         103.50 (cost  57.50)
    { quantity: '2.3', unitPrice: '35', unitCost: '20' },      // tailoring      80.50 (cost  46.00)
    { quantity: '1', unitPrice: '150', unitCost: '90' },       // transport     150.00 (cost  90.00)
  ], '5');
  // subtotal 1890.00; discount 94.50; taxable 1795.50; VAT 15% 269.33 (269.325 → .33); total 2064.83
  assert.deepEqual([t.subtotal, t.discount, t.taxable, t.vat, t.total], ['1890.00', '94.50', '1795.50', '269.33', '2064.83']);
  assert.equal(t.cost, '1028.50');
  assert.equal(t.costComplete, true);
  assert.equal(t.marginPct, 42.7, '(1795.50 − 1028.50) / 1795.50 = 42.72 %');
});

test('VAT is summed per rate on the discounted base', () => {
  const t = quoteTotals([
    { quantity: '1', unitPrice: '100', vatRate: '15' },
    { quantity: '1', unitPrice: '100', vatRate: '0' },
  ], '10');
  assert.deepEqual(t.vatByRate, [{ rate: '0.00', taxable: '90.00', vat: '0.00' }, { rate: '15.00', taxable: '90.00', vat: '13.50' }]);
  assert.equal(t.total, '193.50');
});

test('margins: missing costs make it unknown; selling below cost is negative', () => {
  assert.equal(quoteTotals([{ quantity: '1', unitPrice: '100' }]).marginPct, null);
  assert.equal(quoteTotals([{ quantity: '1', unitPrice: '100', unitCost: '120' }]).marginPct, -20);
  assert.equal(quoteTotals([{ quantity: '1', unitPrice: '0' }]).costComplete, true, 'free lines need no cost');
  assert.equal(quoteTotals([]).total, '0.00');
});

test('Arabic numbers in words (commercial usage)', () => {
  const cases: [number, string][] = [
    [0, 'صفر'], [1, 'واحد'], [12, 'اثنا عشر'], [21, 'واحد وعشرون'], [100, 'مائة'], [200, 'مائتان'], [305, 'ثلاثمائة وخمسة'],
    [1000, 'ألف'], [2000, 'ألفان'], [3000, 'ثلاثة آلاف'], [10000, 'عشرة آلاف'], [11000, 'أحد عشر ألفاً'],
    [1235, 'ألف ومائتان وخمسة وثلاثون'], [100000, 'مائة ألف'], [250000, 'مائتان وخمسون ألفاً'],
    [1000000, 'مليون'], [2500000, 'مليونان وخمسمائة ألف'], [48537, 'ثمانية وأربعون ألفاً وخمسمائة وسبعة وثلاثون'],
    [3000000000, 'ثلاثة مليارات'],
  ];
  for (const [n, w] of cases) assert.equal(arabicNumberWords(n), w, String(n));
});

test('English numbers in words', () => {
  assert.equal(englishNumberWords(1235), 'one thousand two hundred and thirty-five');
  assert.equal(englishNumberWords(2500000), 'two million five hundred thousand');
  assert.equal(englishNumberWords(19), 'nineteen');
});

test('amounts in words with riyals and halalas', () => {
  assert.equal(amountInWords('2064.83', 'ar'), 'فقط ألفان وأربعة وستون ريال سعودي وثلاثة وثمانون هللة لا غير');
  assert.equal(amountInWords('1000.00', 'ar'), 'فقط ألف ريال سعودي لا غير');
  assert.equal(amountInWords('2064.83', 'en'), 'Two thousand sixty-four Saudi riyals and eighty-three halalas only');
  assert.equal(amountInWords('1.5', 'en'), 'One Saudi riyal and fifty halalas only');
});
