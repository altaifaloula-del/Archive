import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { PasswordPolicy } from './policy';
import { decryptSecret, encryptSecret, hashPassword, temporaryPassword, verifyPassword } from './crypto';

test('password hashing: verifies the right password only, salts each hash', async () => {
  const h1 = await hashPassword('كلمة-سر-قوية-2026');
  const h2 = await hashPassword('كلمة-سر-قوية-2026');
  assert.notEqual(h1, h2);
  assert.match(h1, /^scrypt\$16384\$8\$1\$/);
  assert.equal(await verifyPassword('كلمة-سر-قوية-2026', h1), true);
  assert.equal(await verifyPassword('كلمة-سر-قوية-2027', h1), false);
  assert.equal(await verifyPassword('anything', null), false);
  assert.equal(await verifyPassword('anything', 'garbage'), false);
});

test('secret encryption round-trips and detects tampering', () => {
  const key = randomBytes(32);
  const enc = encryptSecret('JBSWY3DPEHPK3PXP', key);
  assert.equal(decryptSecret(enc, key), 'JBSWY3DPEHPK3PXP');
  assert.notEqual(encryptSecret('JBSWY3DPEHPK3PXP', key), enc, 'random IV');
  const parts = enc.split('.');
  const ct = Buffer.from(parts[3], 'base64url'); ct[0] ^= 1;
  assert.throws(() => decryptSecret([parts[0], parts[1], parts[2], ct.toString('base64url')].join('.'), key));
  assert.throws(() => decryptSecret(enc, randomBytes(32)), 'wrong key');
});

test('temporary passwords satisfy the password policy', () => {
  for (let i = 0; i < 200; i++) assert.equal(PasswordPolicy.safeParse(temporaryPassword()).success, true);
});

test('password policy rejects weak passwords', () => {
  for (const p of ['short1', 'onlyletterslong', '1234567890123']) assert.equal(PasswordPolicy.safeParse(p).success, false);
  assert.equal(PasswordPolicy.safeParse('ستائر-الرياض-2026').success, true);
});
