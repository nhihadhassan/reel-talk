import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createEmailToken, EMAIL_LINK_TTL_MS, readEmailToken } from './email-token';

const user = { id: '3f0c1a52-6d0e-4b57-9c55-0a4f8f3f9d11', email: 'Ada@example.test', passwordHash: 'one' };
const now = 1_790_000_000_000;

describe('email link token', () => {
  beforeEach(() => vi.stubEnv('SESSION_SECRET', 'test-secret-at-least-32-bytes-long-0000'));

  it('gives back the address until it expires', () => {
    const token = createEmailToken(user, 'New@example.test', now);
    expect(readEmailToken(token, user, now)).toBe('New@example.test');
    expect(readEmailToken(token, user, now + EMAIL_LINK_TTL_MS)).toBeNull();
  });

  it('stops working for another account, or after the email or password changes', () => {
    const token = createEmailToken(user, 'new@example.test', now);
    expect(readEmailToken(token, { ...user, id: 'someone-else' }, now)).toBeNull();
    expect(readEmailToken(token, { ...user, email: 'x@example.test' }, now)).toBeNull();
    expect(readEmailToken(token, { ...user, passwordHash: 'two' }, now)).toBeNull();
  });

  it('refuses a swapped address and other text', () => {
    const [expiry, , signature] = createEmailToken(user, 'new@example.test', now).split('.');
    const swapped = Buffer.from('evil@example.test').toString('base64url');
    expect(readEmailToken(`${expiry}.${swapped}.${signature}`, user, now)).toBeNull();
    expect(readEmailToken('', user, now)).toBeNull();
    expect(readEmailToken('nonsense', user, now)).toBeNull();
  });
});
