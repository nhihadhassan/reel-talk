import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { assertCanSetRole, assertCanSuspend } from './moderation-rules';

const member = { id: 'member', role: 'member' as const };
const moderator = { id: 'moderator', role: 'moderator' as const };
const admin = { id: 'admin', role: 'admin' as const };

describe('moderation rules', () => {
  it('lets moderators suspend members only', () => {
    expect(() => assertCanSuspend(moderator, member)).not.toThrow();
    expect(() => assertCanSuspend(moderator, admin)).toThrow('Only admins');
    expect(() => assertCanSuspend(moderator, { id: 'other', role: 'moderator' })).toThrow('Only admins');
  });

  it('lets admins suspend anyone but themselves', () => {
    expect(() => assertCanSuspend(admin, moderator)).not.toThrow();
    expect(() => assertCanSuspend(admin, { id: 'other', role: 'admin' })).not.toThrow();
    expect(() => assertCanSuspend(admin, admin)).toThrow('your own account');
  });

  it('keeps role changes to admins, and never their own', () => {
    expect(() => assertCanSetRole(admin, 'member')).not.toThrow();
    expect(() => assertCanSetRole(admin, 'admin')).toThrow('your own role');
    expect(() => assertCanSetRole(moderator, 'member')).toThrow('Only admins');
  });
});
