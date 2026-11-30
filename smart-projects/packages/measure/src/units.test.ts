import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatLength, LengthParseError, normaliseDigits, parseLength, roundMm, toMetres } from './units';

test('parses plain numbers in the default unit', () => {
  assert.equal(parseLength('245'), 2450, 'default unit is cm');
  assert.equal(parseLength('245', 'mm'), 245);
  assert.equal(parseLength('2.455', 'm'), 2455);
  assert.equal(parseLength('245.5'), 2455);
  assert.equal(parseLength('245,5'), 2455, 'decimal comma');
  assert.equal(parseLength('  245.5  cm '), 2455);
});

test('understands Arabic digits, separators and unit names', () => {
  assert.equal(normaliseDigits('١٢٣٤٥٦٧٨٩٠'), '1234567890');
  assert.equal(normaliseDigits('۱۲۳'), '123');
  assert.equal(parseLength('١٢٠ سم'), 1200);
  assert.equal(parseLength('١٢٠٫٥'), 1205);
  assert.equal(parseLength('2.455م'), 2455);
  assert.equal(parseLength('1200مم'), 1200);
  assert.equal(parseLength('1200 ملم'), 1200);
  assert.equal(parseLength('٤٨ ٣/٨ انش'), 1229);
});

test('parses inches with fractions, and feet-inches', () => {
  assert.equal(parseLength('48 3/8"'), 1229, '48.375 in = 1228.725 mm');
  assert.equal(parseLength('48 3/8 in'), 1229);
  assert.equal(parseLength('48-3/8"'), 1229);
  assert.equal(parseLength('3/4 in'), 19, '19.05 mm');
  assert.equal(parseLength('11/16 in'), 17, '17.4625 mm — not 1 + 1/16');
  assert.equal(parseLength('12 11/16"'), 322, '12.6875 in = 322.26 mm');
  assert.equal(parseLength('36"'), 914, '914.4 mm');
  assert.equal(parseLength("4' 2 1/2\""), 1283, '50.5 in = 1282.7 mm');
  assert.equal(parseLength("8'"), 2438, '96 in = 2438.4 mm');
  assert.equal(parseLength('10', 'in'), 254);
});

test('rejects what cannot be a length', () => {
  for (const bad of ['', '   ', 'abc', '-5', '5/0 in', '12 ft', '1.5 1/2 in', '12 cm cm', '3..5']) {
    assert.throws(() => parseLength(bad), LengthParseError, bad);
  }
});

test('rounds half up to the millimetre without float artefacts', () => {
  assert.equal(roundMm(1228.5), 1229);
  assert.equal(roundMm(1228.4999), 1228);
  assert.equal(roundMm(1.005 * 1000), 1005);
  assert.equal(parseLength('0.05', 'cm'), 1, '0.5 mm rounds up');
});

test('formats in each unit', () => {
  assert.equal(formatLength(2455, 'cm'), '245.5');
  assert.equal(formatLength(2450, 'cm'), '245');
  assert.equal(formatLength(2455, 'mm'), '2455');
  assert.equal(formatLength(2455, 'm'), '2.455');
  assert.equal(formatLength(1000, 'm'), '1');
  assert.equal(formatLength(2450, 'm', { decimals: 2 }), '2.45');
  assert.equal(formatLength(1229, 'in'), '48 3/8');
  assert.equal(formatLength(1229, 'in', { fraction: 16 }), '48 3/8');
  assert.equal(formatLength(914, 'in'), '36');
  assert.equal(formatLength(13, 'in'), '1/2');
  assert.equal(toMetres(6384), 6.38);
  assert.equal(toMetres(6385, 1), 6.4);
});

test('round trip: every millimetre value survives format → parse in mm and cm', () => {
  for (let mm = 1; mm <= 30000; mm += 7) {
    assert.equal(parseLength(formatLength(mm, 'cm'), 'cm'), mm);
    assert.equal(parseLength(formatLength(mm, 'mm'), 'mm'), mm);
    assert.equal(parseLength(formatLength(mm, 'm') + ' m'), mm);
  }
});

test('round trip in inches (1/16") stays within 1 mm', () => {
  for (let mm = 5; mm <= 10000; mm += 13) {
    const back = parseLength(formatLength(mm, 'in', { fraction: 16 }) + ' in');
    assert.ok(Math.abs(back - mm) <= 1, `${mm} → ${back}`);
  }
});
