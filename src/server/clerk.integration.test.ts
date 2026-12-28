import { randomUUID } from 'node:crypto';

import { eq, inArray, like } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** A stand-in for Clerk's servers. The code that talks to them is the real one. */
const clerk = vi.hoisted(() => ({
  people: new Map<string, { id: string; externalId: string | null; email: string; verified: boolean }>(),
  sessions: new Map<string, { id: string; userId: string; status: string; expireAt: number }>(),
  down: false,
  calls: 0,
}));
const request = vi.hoisted(() => ({ cookies: new Map<string, string>() }));

vi.mock('@clerk/backend', () => {
  const found = <T,>(value: T | undefined): T => {
    clerk.calls++;
    if (clerk.down) throw new Error('no answer');
    if (!value) throw Object.assign(new Error('missing'), { status: 404 });
    return value;
  };
  const shape = (p: { id: string; externalId: string | null; email: string; verified: boolean }) => ({
    id: p.id,
    externalId: p.externalId,
    primaryEmailAddressId: 'e1',
    emailAddresses: [{ id: 'e1', emailAddress: p.email, verification: { status: p.verified ? 'verified' : 'unverified' } }],
  });
  return {
    verifyToken: async (token: string, options: { authorizedParties: string[] }) => {
      const claims = JSON.parse(token);
      if (claims.azp && !options.authorizedParties.includes(claims.azp)) throw new Error('wrong site');
      return claims;
    },
    createClerkClient: () => ({
      sessions: {
        getSession: async (id: string) => found(clerk.sessions.get(id)),
        revokeSession: async (id: string) => void (found(clerk.sessions.get(id)).status = 'revoked'),
        getSessionList: async ({ userId }: { userId: string }) => ({
          data: [...clerk.sessions.values()].filter((s) => s.userId === userId && s.status === 'active'),
        }),
      },
      users: {
        getUser: async (id: string) => shape(found(clerk.people.get(id))),
        deleteUser: async (id: string) => void (found(clerk.people.get(id)) && clerk.people.delete(id)),
      },
    }),
  };
});
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.19', 'user-agent': 'test' }),
  cookies: async () => ({
    get: (name: string) => (request.cookies.has(name) ? { value: request.cookies.get(name)! } : undefined),
    set: (name: string, value: string) => void request.cookies.set(name, value),
    delete: (name: string) => void request.cookies.delete(name),
  }),
}));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: () => {} }));

import { changePasswordAction } from '@/server/actions/account';
import { deleteAccountAction, loginAction, resetPasswordAction, signOutEverywhereAction, signupAction } from '@/server/actions/auth';
import {
  clerkDeleteAccountAction,
  clerkJoinAction,
  clerkSignInAction,
  clerkSignUpAction,
  clerkSyncEmailAction,
} from '@/server/actions/clerk';
import { hashPassword } from '@/server/auth/password';
import { createResetToken } from '@/server/auth/reset-token';
import { createSession, destroyCurrentSession, getCurrentUser } from '@/server/auth/session';
import { db } from '@/server/db';
import { rateLimits, sessions, users, type User } from '@/server/db/schema';

const suite = process.env.TEST_DATABASE_URL ? describe : describe.skip;
const tag = randomUUID().slice(0, 6);
const PASSWORD = 'correct horse battery';
const DAY = 86_400_000;
const site = 'https://reeltalk.example.test';
let passwordHash = '';
let number = 0;
const made: string[] = [];

async function makeUser(values: Partial<typeof users.$inferInsert> = {}): Promise<User> {
  const id = `ck${++number}_${tag}`;
  const [user] = await db
    .insert(users)
    .values({ email: `${id}@example.test`, username: id, displayName: 'M', passwordHash, onboardingCompletedAt: new Date(), ...values })
    .returning();
  made.push(user!.id);
  return user!;
}
function atClerk(email: string, options: { externalId?: string; verified?: boolean; minutes?: number } = {}) {
  const id = `user_${tag}_${++number}`;
  clerk.people.set(id, { id, email, externalId: options.externalId ?? null, verified: options.verified ?? true });
  return { id, ...signIn(id, options.minutes) };
}
function signIn(userId: string, minutes = 0) {
  const sid = `sess_${tag}_${++number}`;
  clerk.sessions.set(sid, { id: sid, userId, status: 'active', expireAt: Date.now() + 30 * DAY });
  return { sid, token: JSON.stringify({ sub: userId, sid, azp: site, fva: [minutes, -1] }) };
}
const reload = async (user: User) => (await db.select().from(users).where(eq(users.id, user.id)))[0]!;
const done = { ok: true, data: { step: 'done', next: '/' } };

suite('signing in with Clerk', () => {
  beforeAll(async () => {
    passwordHash = await hashPassword(PASSWORD);
  });
  beforeEach(async () => {
    vi.unstubAllEnvs();
    vi.stubEnv('SIGNUP_LIMIT', '100000');
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', site);
    vi.stubEnv('CLERK_SIGN_IN', 'true');
    vi.stubEnv('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', `pk_test_${btoa('clerk.example.test$')}`);
    vi.stubEnv('CLERK_SECRET_KEY', 'stand-in');
    request.cookies.clear();
    clerk.down = false;
    await db.delete(rateLimits);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (made.length) await db.delete(users).where(inArray(users.id, made));
    await db.delete(users).where(like(users.username, `%${tag}`));
  });

  it('signs in a copied member by the ID Reel Talk gave Clerk, for at most a week', async () => {
    const member = await makeUser();
    const at = atClerk(`other_${tag}@example.test`, { externalId: member.id });
    expect(await clerkSignInAction(at.token)).toEqual(done);
    expect(await getCurrentUser()).toMatchObject({ id: member.id, clerkUserId: at.id, email: `other_${tag}@example.test` });
    const [row] = await db.select().from(sessions).where(eq(sessions.userId, member.id));
    expect(row!.clerkSessionId).toBe(at.sid);
    expect(row!.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 7 * DAY);
  });

  it('joins a member by an address they confirmed here', async () => {
    const member = await makeUser({ emailVerifiedAt: new Date() });
    const at = atClerk(member.email.toUpperCase());
    expect(await clerkSignInAction(at.token)).toEqual(done);
    expect((await reload(member)).clerkUserId).toBe(at.id);
  });

  it('asks for the old password when the address was never confirmed here', async () => {
    const member = await makeUser();
    const at = atClerk(member.email);
    expect(await clerkSignInAction(at.token)).toEqual({ ok: true, data: { step: 'needs-password', email: member.email } });
    expect(await clerkJoinAction(at.token, 'wrong password')).toMatchObject({ ok: false });
    expect(await clerkSignUpAction(at.token, { username: `new_${tag}`, displayName: 'N' })).toMatchObject({ data: { step: 'needs-password' } });
    expect((await reload(member)).clerkUserId).toBeNull();
    expect(await getCurrentUser()).toBeNull();

    expect(await clerkJoinAction(at.token, PASSWORD)).toEqual(done);
    const joined = await reload(member);
    expect(joined.clerkUserId).toBe(at.id);
    expect(joined.emailVerifiedAt).not.toBeNull();
  });

  it('accepts a reset link instead of a forgotten old password', async () => {
    const member = await makeUser();
    const at = atClerk(member.email);
    expect(await resetPasswordAction({ token: createResetToken(member), password: 'another long phrase' })).toEqual({ ok: true, data: { next: '/login' } });
    expect(await getCurrentUser()).toBeNull();
    expect(await clerkSignInAction(at.token)).toEqual(done);
  });

  it('refuses tokens for another site, ended sessions and unconfirmed addresses', async () => {
    const member = await makeUser({ emailVerifiedAt: new Date() });
    const at = atClerk(member.email);
    const claims = JSON.parse(at.token);
    expect(await clerkSignInAction(JSON.stringify({ ...claims, azp: 'https://evil.test' }))).toMatchObject({ ok: false });
    expect(await clerkSignInAction(JSON.stringify({ ...claims, azp: undefined }))).toMatchObject({ ok: false });
    const stranger = atClerk(`stranger_${tag}@example.test`);
    expect(await clerkSignInAction(JSON.stringify({ ...claims, sid: stranger.sid }))).toMatchObject({ ok: false });
    clerk.sessions.get(at.sid)!.status = 'revoked';
    expect(await clerkSignInAction(at.token)).toMatchObject({ ok: false });
    expect(await clerkSignInAction(atClerk(member.email, { verified: false }).token)).toMatchObject({ ok: false });
    expect((await reload(member)).clerkUserId).toBeNull();
  });

  it('never hands a joined or deleted member to a second Clerk account', async () => {
    const member = await makeUser({ emailVerifiedAt: new Date() });
    await clerkSignInAction(atClerk(member.email).token);
    expect(await clerkSignInAction(atClerk(member.email).token)).toMatchObject({ ok: false });
    expect(await clerkSignInAction(atClerk('x@example.test', { externalId: member.id }).token)).toMatchObject({ ok: false });
    const gone = await makeUser({ deletedAt: new Date() });
    expect(await clerkSignInAction(atClerk(gone.email, { externalId: gone.id }).token)).toMatchObject({ ok: false });
  });

  it('creates a new member once they choose a username', async () => {
    const at = atClerk(`new_${tag}@example.test`);
    expect(await clerkSignInAction(at.token)).toMatchObject({ data: { step: 'needs-profile' } });
    const taken = await makeUser();
    expect(await clerkSignUpAction(at.token, { username: taken.username, displayName: 'N' })).toMatchObject({ ok: false, fields: { username: 'Already taken.' } });
    expect(await clerkSignUpAction(at.token, { username: 'admin', displayName: 'N' })).toMatchObject({ ok: false });
    expect(await clerkSignUpAction(at.token, { username: `new_${tag}`, displayName: 'N' })).toEqual({ ok: true, data: { step: 'done', next: '/onboarding' } });
    const user = (await getCurrentUser())!;
    expect(user).toMatchObject({ clerkUserId: at.id, email: `new_${tag}@example.test` });
    expect(user.emailVerifiedAt).not.toBeNull();
  });

  it('keeps the sign-up limit, lets members in, and leaves nobody turned away at Clerk', async () => {
    vi.stubEnv('SIGNUPS_CLOSED', 'true');
    const at = atClerk(`late_${tag}@example.test`);
    expect(await clerkSignUpAction(at.token, { username: `late_${tag}`, displayName: 'L' })).toMatchObject({ ok: false });
    expect(await clerkSignInAction(at.token)).toMatchObject({ data: { step: 'closed' } });
    expect(clerk.people.has(at.id)).toBe(false);
    const member = await makeUser({ emailVerifiedAt: new Date() });
    expect(await clerkSignInAction(atClerk(member.email).token)).toEqual(done);
  });

  it('checks with Clerk once an hour, and copes when Clerk is down', async () => {
    const member = await makeUser({ emailVerifiedAt: new Date() });
    const at = atClerk(member.email);
    await clerkSignInAction(at.token);
    clerk.calls = 0;
    expect(await getCurrentUser()).toMatchObject({ id: member.id });
    expect(clerk.calls).toBe(0);

    const age = () => db.update(sessions).set({ lastSeenAt: new Date(Date.now() - 2 * 3_600_000) }).where(eq(sessions.userId, member.id));
    await age();
    clerk.down = true;
    expect(await getCurrentUser()).toMatchObject({ id: member.id });
    clerk.down = false;
    clerk.people.get(at.id)!.email = `moved_${tag}@example.test`;
    expect(await getCurrentUser()).toMatchObject({ email: `moved_${tag}@example.test` });
    await age();
    clerk.sessions.get(at.sid)!.status = 'revoked';
    expect(await getCurrentUser()).toBeNull();
    expect(await db.select().from(sessions).where(eq(sessions.userId, member.id))).toHaveLength(0);
  });

  it('signs out at Clerk too, here or everywhere', async () => {
    const member = await makeUser({ emailVerifiedAt: new Date() });
    const at = atClerk(member.email);
    await clerkSignInAction(at.token);
    await destroyCurrentSession();
    expect(clerk.sessions.get(at.sid)!.status).toBe('revoked');
    const [one, two] = [signIn(at.id), signIn(at.id)];
    await clerkSignInAction(one.token);
    expect(await signOutEverywhereAction()).toMatchObject({ ok: true });
    expect([one, two].map((s) => clerk.sessions.get(s.sid)!.status)).toEqual(['revoked', 'revoked']);
    expect(await getCurrentUser()).toBeNull();
  });

  it('follows an address change, unless another member has it', async () => {
    const [member, other] = [await makeUser({ emailVerifiedAt: new Date() }), await makeUser()];
    const at = atClerk(member.email);
    await clerkSignInAction(at.token);
    clerk.people.get(at.id)!.email = other.email;
    expect(await clerkSyncEmailAction(at.token)).toMatchObject({ ok: false });
    expect((await reload(member)).email).toBe(member.email);
    clerk.people.get(at.id)!.email = `fresh_${tag}@example.test`;
    expect(await clerkSyncEmailAction(at.token)).toEqual({ ok: true, data: { email: `fresh_${tag}@example.test` } });
    expect(await clerkSyncEmailAction(atClerk('z@example.test').token)).toMatchObject({ ok: false });
  });

  it('deletes the account here and at Clerk, after a recent proof of identity', async () => {
    const member = await makeUser({ emailVerifiedAt: new Date() });
    const at = atClerk(member.email, { minutes: 45 });
    await clerkSignInAction(at.token);
    expect(await clerkDeleteAccountAction(at.token, 'somebody else')).toMatchObject({ ok: false });
    expect(await clerkDeleteAccountAction(at.token, member.username)).toMatchObject({ clerk_error: { reason: 'reverification-error' } });
    expect((await reload(member)).deletedAt).toBeNull();
    const proved = signIn(at.id, 0);
    expect(await clerkDeleteAccountAction(atClerk('y@example.test').token, member.username)).toMatchObject({ ok: false });
    expect(await clerkDeleteAccountAction(proved.token, member.username)).toMatchObject({ ok: true });
    expect(await reload(member)).toMatchObject({ clerkUserId: null, displayName: 'Deleted account' });
    expect(clerk.people.has(at.id)).toBe(false);
  });

  it('switches back to the old sign-in with nothing lost', async () => {
    const member = await makeUser({ emailVerifiedAt: new Date() });
    vi.stubEnv('CLERK_SIGN_IN', 'false');
    expect(await loginAction({ identifier: member.username, password: PASSWORD })).toMatchObject({ ok: true });
    const oldCookies = new Map(request.cookies);
    const at = atClerk(member.email);
    expect(await clerkSignInAction(at.token)).toMatchObject({ ok: false });

    vi.stubEnv('CLERK_SIGN_IN', 'true');
    expect(await getCurrentUser()).toBeNull();
    expect(await loginAction({ identifier: member.username, password: PASSWORD })).toMatchObject({ ok: false });
    expect(await signupAction({ email: `q_${tag}@example.test`, username: `q_${tag}`, displayName: 'Q', password: PASSWORD })).toMatchObject({ ok: false });
    await clerkSignInAction(at.token);
    expect(await changePasswordAction({ password: PASSWORD, newPassword: 'another long phrase' })).toMatchObject({ ok: false });
    expect(await deleteAccountAction({ confirmation: member.username, password: PASSWORD })).toMatchObject({ ok: false });

    vi.stubEnv('CLERK_SIGN_IN', 'false');
    clerk.calls = 0;
    expect(await getCurrentUser()).toMatchObject({ id: member.id });
    request.cookies = oldCookies;
    expect(await getCurrentUser()).toMatchObject({ id: member.id });
    request.cookies.clear();
    expect(await loginAction({ identifier: member.email, password: PASSWORD })).toMatchObject({ ok: true });
    expect(clerk.calls).toBe(0);
    await createSession(member.id);
  });
});
