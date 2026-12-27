import { scryptSync } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { hashPassword, hasOldPasswordFormat, verifyPassword } from './password';

const PASSWORD = 'correct horse battery';

describe('stored passwords', () => {
  it('uses the layout Clerk can import', async () => {
    const stored = await hashPassword(PASSWORD);
    const [method, salt, hash] = stored.split('$');
    expect(method).toBe('scrypt:32768:8:1');
    // Recomputed the way Werkzeug does it: the salt is text, not decoded bytes.
    const expected = scryptSync(PASSWORD, salt!, 64, { N: 32768, r: 8, p: 1, maxmem: 2 ** 27 });
    expect(hash).toBe(expected.toString('hex'));
    expect(hasOldPasswordFormat(stored)).toBe(false);
    expect(await verifyPassword(PASSWORD, stored)).toBe(true);
    expect(await verifyPassword(`${PASSWORD}!`, stored)).toBe(false);
  });

  it('still accepts the older layout', async () => {
    const salt = Buffer.from('0123456789abcdef');
    const hash = scryptSync(PASSWORD, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 2 ** 27 });
    const stored = `scrypt$32768$8$1$${salt.toString('base64')}$${hash.toString('base64')}`;
    expect(hasOldPasswordFormat(stored)).toBe(true);
    expect(await verifyPassword(PASSWORD, stored)).toBe(true);
    expect(await verifyPassword('wrong', stored)).toBe(false);
  });

  it('refuses anything else', async () => {
    for (const stored of ['', 'deleted', 'scrypt$', 'scrypt:1:1:1$a$', 'bcrypt$1$1$1$YQ==$YQ==']) {
      expect(await verifyPassword(PASSWORD, stored)).toBe(false);
    }
  });
});
