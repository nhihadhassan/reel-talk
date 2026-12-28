import 'server-only';

import { createClerkClient, verifyToken } from '@clerk/backend';

import { env } from '@/env';
import { AuthError, ConflictError } from '@/server/errors';

/**
 * Clerk decides who is signing in. Reel Talk then swaps Clerk's proof for its
 * own session, so no page or action needs to know which of the two is in use.
 */

export type ClerkPerson = {
  clerkUserId: string;
  sessionId: string;
  sessionExpiresAt: Date;
  /** The primary address, and only if Clerk has confirmed it. */
  email: string;
  /** Reel Talk's own member ID, on accounts copied into Clerk. Only the server can set it. */
  memberId: string | null;
  /** Minutes since they last typed their password or a code. */
  provedMinutesAgo: number;
};

const CHECK_TIMEOUT_MS = 3000;

function client() {
  const clerk = env.clerk;
  if (!clerk) throw new ConflictError('This way of signing in is switched off.');
  return createClerkClient({ secretKey: clerk.secretKey, telemetry: { disabled: true } });
}

export function isClerkSignIn(): boolean {
  return env.clerk !== null;
}

function confirmedEmail(user: {
  primaryEmailAddressId: string | null;
  emailAddresses: { id: string; emailAddress: string; verification: { status: string } | null }[];
}): string | null {
  const primary = user.emailAddresses.find((row) => row.id === user.primaryEmailAddressId);
  return primary?.verification?.status === 'verified' ? primary.emailAddress : null;
}

/** Checks a token from the browser and asks Clerk who it belongs to. */
export async function readClerkToken(token: unknown): Promise<ClerkPerson> {
  const clerk = env.clerk;
  if (!clerk) throw new ConflictError('This way of signing in is switched off.');
  const expired = () => new AuthError('Your sign-in ran out. Please sign in again.');
  if (typeof token !== 'string' || !token || token.length > 8000) throw expired();

  let claims;
  try {
    // Naming the site refuses tokens issued to any other site using this Clerk app.
    claims = await verifyToken(token, { secretKey: clerk.secretKey, authorizedParties: clerk.origins });
  } catch (error) {
    console.warn('[auth] Clerk token refused', (error as { reason?: string }).reason ?? 'unknown');
    throw expired();
  }
  // Without this an address allowed by omission would pass: the claim is optional.
  if (!claims.azp || !claims.sid || !claims.sub) throw expired();

  const [session, user] = await Promise.all([
    client().sessions.getSession(claims.sid),
    client().users.getUser(claims.sub),
  ]);
  if (session.status !== 'active' || session.userId !== user.id) throw expired();
  const email = confirmedEmail(user);
  if (!email) throw new AuthError('Confirm your email address first, then sign in again.');

  const age = Array.isArray(claims.fva) ? Number(claims.fva[0]) : -1;
  return {
    clerkUserId: user.id,
    sessionId: session.id,
    sessionExpiresAt: new Date(session.expireAt),
    email,
    memberId: user.externalId,
    provedMinutesAgo: age >= 0 ? age : Number.POSITIVE_INFINITY,
  };
}

/**
 * Whether Clerk still honours a session. `unknown` means Clerk did not answer:
 * the member stays signed in, because their session ends within a week anyway.
 */
export async function checkClerkSession(
  sessionId: string,
): Promise<{ state: 'active'; email: string | null } | { state: 'ended' } | { state: 'unknown' }> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), CHECK_TIMEOUT_MS);
  });
  try {
    return await Promise.race([late, askClerk(sessionId)]);
  } catch (error) {
    if ((error as { status?: number }).status === 404) return { state: 'ended' };
    console.warn('[auth] Clerk session check failed');
    return { state: 'unknown' };
  } finally {
    clearTimeout(timer);
  }
}

async function askClerk(sessionId: string) {
  const session = await client().sessions.getSession(sessionId);
  if (session.status !== 'active') return { state: 'ended' as const };
  const user = await client().users.getUser(session.userId);
  return { state: 'active' as const, email: confirmedEmail(user) };
}

/** Best effort: Reel Talk's own session is already gone when this runs. */
export async function endClerkSession(sessionId: string): Promise<void> {
  if (!isClerkSignIn()) return;
  try {
    await client().sessions.revokeSession(sessionId);
  } catch (error) {
    if ((error as { status?: number }).status !== 404) console.warn('[auth] could not end a Clerk session');
  }
}

export async function endAllClerkSessions(clerkUserId: string): Promise<void> {
  if (!isClerkSignIn()) return;
  const { data } = await client().sessions.getSessionList({ userId: clerkUserId, status: 'active', limit: 500 });
  await Promise.all(data.map((session) => endClerkSession(session.id)));
}

export async function deleteClerkUser(clerkUserId: string): Promise<void> {
  if (!isClerkSignIn()) return;
  try {
    await client().users.deleteUser(clerkUserId);
  } catch (error) {
    if ((error as { status?: number }).status === 404) return;
    console.error('[auth] could not remove a Clerk account', clerkUserId);
  }
}
