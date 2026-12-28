import 'server-only';

import { createHash, randomBytes } from 'node:crypto';

import { eq, inArray, lt } from 'drizzle-orm';
import { cookies } from 'next/headers';
import { cache } from 'react';

import { checkClerkSession, endClerkSession, isClerkSignIn } from '@/server/auth/clerk';
import { db, type DbOrTx } from '@/server/db';
import { pushSubscriptions, sessions, users, type User } from '@/server/db/schema';
import { syncEmail } from '@/server/services/clerk-accounts';

export const SESSION_COOKIE = 'nitrate_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days
const CLERK_SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // never longer than Clerk's own
const CLERK_CHECK_MS = 1000 * 60 * 60; // ask Clerk once an hour whether it still stands
const RENEW_AFTER_MS = 1000 * 60 * 60 * 24; // refresh sliding expiry once a day

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function createSession(
  userId: string,
  userAgent?: string | null,
  clerk?: { sessionId: string; expiresAt: Date },
): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = clerk
    ? new Date(Math.min(clerk.expiresAt.getTime(), Date.now() + CLERK_SESSION_TTL_MS))
    : new Date(Date.now() + SESSION_TTL_MS);
  await db.insert(sessions).values({
    userId,
    tokenHash: hashToken(token),
    expiresAt,
    userAgent: userAgent?.slice(0, 300) ?? null,
    clerkSessionId: clerk?.sessionId ?? null,
  });

  const store = await cookies();
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    expires: expiresAt,
  });
  return token;
}

export async function destroyCurrentSession(): Promise<void> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token) {
    const [ended] = await db
      .delete(sessions)
      .where(eq(sessions.tokenHash, hashToken(token)))
      .returning({ clerkSessionId: sessions.clerkSessionId });
    if (ended?.clerkSessionId) await endClerkSession(ended.clerkSessionId);
  }
  store.delete(SESSION_COOKIE);
}

/** Ends every sign-in, and reminders on every device with it. */
export async function destroyAllSessions(userId: string, tx: DbOrTx = db): Promise<void> {
  await tx.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
  await tx.delete(sessions).where(eq(sessions.userId, userId));
}

/** The sign-in behind this request, so a device can be tied to it. */
export async function getCurrentSessionId(): Promise<string | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const [row] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(eq(sessions.tokenHash, hashToken(token)))
    .limit(1);
  return row?.id ?? null;
}

/**
 * Resolves the signed-in user for this request. Memoised per request so that
 * dozens of server components can call it without hammering Postgres.
 */
export const getCurrentUser = cache(async (): Promise<User | null> => {
  if (!process.env.DATABASE_URL) return null;
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;

  const tokenHash = hashToken(token);
  const rows = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.tokenHash, tokenHash))
    .limit(1);

  const row = rows[0];
  if (!row) return null;

  if (row.session.expiresAt.getTime() < Date.now()) {
    await pruneExpiredSessions();
    return null;
  }
  if (row.user.deletedAt) return null;

  if (row.session.clerkSessionId) return clerkSessionUser(row.session, row.user);
  // Everyone signs in once more after the switch. The row stays, so switching
  // back within its 30 days restores the old sign-in.
  if (isClerkSignIn()) return null;

  // Sliding expiry, written at most once a day per session.
  if (Date.now() - row.session.lastSeenAt.getTime() > RENEW_AFTER_MS) {
    await db
      .update(sessions)
      .set({ lastSeenAt: new Date(), expiresAt: new Date(Date.now() + SESSION_TTL_MS) })
      .where(eq(sessions.id, row.session.id));
  }

  return row.user;
});

/** Sign-outs and address changes made at Clerk reach Reel Talk within the hour. */
async function clerkSessionUser(session: typeof sessions.$inferSelect, user: User): Promise<User | null> {
  if (!isClerkSignIn() || Date.now() - session.lastSeenAt.getTime() < CLERK_CHECK_MS) return user;
  const check = await checkClerkSession(session.clerkSessionId!);
  if (check.state === 'ended') {
    await db.delete(sessions).where(eq(sessions.id, session.id));
    return null;
  }
  if (check.state === 'unknown') return user;
  await db.update(sessions).set({ lastSeenAt: new Date() }).where(eq(sessions.id, session.id));
  return syncEmail(user, check.email);
}

export async function requireUser(): Promise<User> {
  const user = await getCurrentUser();
  if (!user) {
    const { AuthError } = await import('@/server/errors');
    throw new AuthError('You need to be signed in to do that.');
  }
  if (user.suspendedAt) {
    const { PermissionError } = await import('@/server/errors');
    throw new PermissionError('Your account is suspended.');
  }
  return user;
}

export async function requireAdmin(): Promise<User> {
  const user = await requireUser();
  if (user.role !== 'admin' && user.role !== 'moderator') {
    const { PermissionError } = await import('@/server/errors');
    throw new PermissionError('Moderator access required.');
  }
  return user;
}

/**
 * Housekeeping run by the daily Movie Club cron. Nobody chose to sign out here,
 * so their devices keep getting reminders.
 */
export async function pruneExpiredSessions(): Promise<void> {
  const expired = lt(sessions.expiresAt, new Date());
  await db.transaction(async (tx) => {
    await tx
      .update(pushSubscriptions)
      .set({ sessionId: null })
      .where(inArray(pushSubscriptions.sessionId, tx.select({ id: sessions.id }).from(sessions).where(expired)));
    await tx.delete(sessions).where(expired);
  });
}
