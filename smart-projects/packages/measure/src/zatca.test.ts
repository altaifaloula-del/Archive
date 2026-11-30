import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSaudiVatNumber, parseZatcaQr, zatcaQr } from './zatca';

test('matches the published ZATCA example byte for byte', () => {
  assert.equal(zatcaQr({ sellerName: 'Bobs Records', vatNumber: '310122393500003', timestamp: '2022-04-25T15:30:00Z', total: '1000.00', vat: '150.00' }),
    'AQxCb2JzIFJlY29yZHMCDzMxMDEyMjM5MzUwMDAwMwMUMjAyMi0wNC0yNVQxNTozMDowMFoEBzEwMDAuMDAFBjE1MC4wMA==');
});

test('Arabic seller names: lengths are counted in UTF-8 bytes', () => {
  const qr = zatcaQr({ sellerName: 'مؤسسة ستائر الجزيرة', vatNumber: '300000000000003', timestamp: '2026-11-30T09:15:00Z', total: '2064.83', vat: '269.33' });
  const f = parseZatcaQr(qr);
  assert.deepEqual(f, { 1: 'مؤسسة ستائر الجزيرة', 2: '300000000000003', 3: '2026-11-30T09:15:00Z', 4: '2064.83', 5: '269.33' });
  const raw = Buffer.from(qr, 'base64');
  assert.equal(raw[1], Buffer.byteLength('مؤسسة ستائر الجزيرة'), 'length byte = UTF-8 bytes, not characters');
});

test('refuses incomplete or malformed data instead of printing a wrong code', () => {
  const ok = { sellerName: 'x', vatNumber: '300000000000003', timestamp: '2026-11-30T09:15:00Z', total: '1.00', vat: '0.15' };
  assert.throws(() => zatcaQr({ ...ok, vatNumber: '123' }), /15 digits/);
  assert.throws(() => zatcaQr({ ...ok, sellerName: ' ' }), /seller name/);
  assert.throws(() => zatcaQr({ ...ok, total: '1' }), /two decimals/);
  assert.throws(() => zatcaQr({ ...ok, timestamp: '30/11/2026' }), /ISO 8601/);
  assert.equal(isSaudiVatNumber('310122393500003'), true);
  assert.equal(isSaudiVatNumber('410122393500003'), false);
});
