import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base32Decode, base32Encode, hotp, newTotpSecret, totp, verifyTotp } from './totp';

test('base32 matches RFC 4648 test vectors', () => {
  const vectors: [string, string][] = [['', ''], ['f', 'MY'], ['fo', 'MZXQ'], ['foo', 'MZXW6'], ['foob', 'MZXW6YQ'],
    ['fooba', 'MZXW6YTB'], ['foobar', 'MZXW6YTBOI']];
  for (const [plain, enc] of vectors) {
    assert.equal(base32Encode(Buffer.from(plain)), enc);
    assert.equal(base32Decode(enc).toString(), plain);
    assert.equal(base32Decode(enc + '======'.slice(0, (8 - (enc.length % 8)) % 8)).toString(), plain, 'padding accepted');
  }
  assert.throws(() => base32Decode('MZ1W'), /invalid base32/);
});

test('HOTP matches RFC 4226 appendix D', () => {
  const key = Buffer.from('12345678901234567890');
  const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
  expected.forEach((code, i) => assert.equal(hotp(key, i), code));
});

test('TOTP (SHA-1) matches RFC 6238 appendix B', () => {
  const key = Buffer.from('12345678901234567890');
  const vectors: [number, string][] = [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'],
    [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']];
  for (const [t, code] of vectors) assert.equal(totp(key, t * 1000, 8), code);
});

test('verifyTotp accepts ±1 step and rejects others', () => {
  const secret = newTotpSecret();
  const now = 1_800_000_000_000;
  const key = base32Decode(secret);
  assert.equal(verifyTotp(secret, totp(key, now), now), true);
  assert.equal(verifyTotp(secret, totp(key, now - 30_000), now), true);
  assert.equal(verifyTotp(secret, totp(key, now + 30_000), now), true);
  assert.equal(verifyTotp(secret, totp(key, now - 90_000), now), false);
  assert.equal(verifyTotp(secret, '12345', now), false);
  assert.equal(verifyTotp(secret, 'abcdef', now), false);
});
