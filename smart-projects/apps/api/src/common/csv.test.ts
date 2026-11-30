import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvToObjects, CsvError, parseCsv, toCsv } from './csv';

test('parses quoted fields with commas, quotes and newlines (RFC 4180)', () => {
  const rows = parseCsv('sku,name_ar,notes\r\nVEL-1,"مخمل، فاخر","قال ""ممتاز""\nسطر ثان"\r\nVEL-2,شيفون,\n');
  assert.deepEqual(rows, [['sku', 'name_ar', 'notes'], ['VEL-1', 'مخمل، فاخر', 'قال "ممتاز"\nسطر ثان'], ['VEL-2', 'شيفون', '']]);
});

test('strips the BOM and detects semicolon and tab separators', () => {
  assert.deepEqual(parseCsv('﻿a;b\n1;2'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCsv('a\tb\n1\t2'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCsv('a,b\n1,2'), [['a', 'b'], ['1', '2']]);
});

test('skips blank lines; maps rows to objects with line numbers', () => {
  const o = csvToObjects('SKU , Name_AR\n\nX1, أ \n\nX2,ب\n');
  assert.deepEqual(o, [{ line: 2, values: { sku: 'X1', name_ar: 'أ' } }, { line: 3, values: { sku: 'X2', name_ar: 'ب' } }]);
});

test('reports malformed quoting with the line number', () => {
  assert.throws(() => parseCsv('a,b\n"x,y\n'), (e: unknown) => e instanceof CsvError && /unterminated/.test(e.message));
  assert.throws(() => parseCsv('a\n"x"y\n'), (e: unknown) => e instanceof CsvError && e.line === 2);
});

test('writes CSV with BOM, quoting and formula neutralisation; round-trips', () => {
  const out = toCsv([['sku', 'name'], ['A,1', 'قال "نعم"'], ['=HYPERLINK("x")', '-12.5'], [null, true]]);
  assert.ok(out.startsWith('﻿'));
  assert.ok(out.includes(`"'=HYPERLINK(""x"")"`), 'formula prefixed with an apostrophe');
  assert.ok(out.includes(',-12.5'), 'negative numbers stay numbers');
  assert.deepEqual(parseCsv(out), [['sku', 'name'], ['A,1', 'قال "نعم"'], [`'=HYPERLINK("x")`, '-12.5'], ['', 'true']]);
});
