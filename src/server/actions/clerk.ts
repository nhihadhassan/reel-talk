'use server';

import { sql } from 'drizzle-orm';
import { headers } from 'next/headers';
import { z } from 'zod';

import { displayNameSchema, fieldErrors, usernameSchema } from '@/server/actions/account-input';
import { track } from '@/server/analytics';
import { deleteClerkUser, readClerkToken, type ClerkPerson } from '@/server/auth/clerk';
import { verifyPassword } from '@/server/auth/password';
import { createSession, destroyCurrentSession, getCurrentUser, requireUser } from '@/server/auth/session';
import { db } from '@/server/db';
import { users, type User } from '@/server/db/schema';
import { actionGuard, ConflictError, ValidationError, type ActionResult } from '@/server/errors';
import { clearRateLimit, consumeRateLimit } from '@/server/rate-limit';
import { visitorKey } from '@/server/request-ip';
import { deleteAccount } from '@/server/services/account-deletion';
import { createMember, joinAccounts, matchMember, syncEmail } from '@/server/services/clerk-accounts';
import { getSignUpState } from '@/server/sign-ups';

/** Deleting an account asks again unless they proved who they are this recently. */
const RECENT_PROOF_MINUTES = 10;

export type ClerkSignInStep =
  | { step: 'done'; next: string }
  | { step: 'needs-password'; email: string }
  | { step: 'needs-profile'; email: string }
  | { step: 'closed'; message: string };

async function startSession(user: User, person: ClerkPerson): Promise<ClerkSignInStep> {
  await createSession(user.id, (await headers()).get('user-agent'), {
    sessionId: person.sessionId,
    expiresAt: person.sessionExpiresAt,
  });
  return { step: 'done', next: user.onboardingCompletedAt ? '/' : '/onboarding' };
}

/** Swaps a Clerk sign-in for a Reel Talk session, or says what is still missing. */
export async function clerkSignInAction(token: unknown): Promise<ActionResult<ClerkSignInStep>> {
  return actionGuard<ClerkSignInStep>(async () => {
    await consumeRateLimit('clerk_sign_in', visitorKey(await headers()));
    const person = await readClerkToken(token);
    const match = await matchMember(person);
    if (match.kind === 'member') return startSession(match.user, person);
    if (match.kind === 'needs-password') return { step: 'needs-password', email: person.email };

    const signUps = await getSignUpState();
    if (!signUps.open) {
      // Nothing of theirs was kept here, so do not leave their address at Clerk either.
      await deleteClerkUser(person.clerkUserId);
      return { step: 'closed', message: signUps.message };
    }
    return { step: 'needs-profile', email: person.email };
  });
}

/** For members who never confirmed their address: their old password proves the account is theirs. */
export async function clerkJoinAction(token: unknown, password: unknown): Promise<ActionResult<ClerkSignInStep>> {
  return actionGuard<ClerkSignInStep>(async () => {
    await consumeRateLimit('login', visitorKey(await headers()));
    const person = await readClerkToken(token);
    const match = await matchMember(person);
    if (match.kind === 'member') return startSession(match.user, person);
    if (match.kind === 'new') throw new ConflictError('No account uses that address.');

    await consumeRateLimit('login_account', match.user.id);
    const given = typeof password === 'string' && password.length <= 200 ? password : '';
    if (!given || !(await verifyPassword(given, match.user.passwordHash))) {
      throw new ValidationError('That password is not right.', { password: 'Incorrect password.' });
    }
    await clearRateLimit('login_account', match.user.id);
    return startSession(await joinAccounts(match.user, person), person);
  });
}

const profileSchema = z.object({
  username: usernameSchema,
  displayName: displayNameSchema,
  inviteCode: z.string().trim().max(200).optional(),
});

export async function clerkSignUpAction(token: unknown, input: unknown): Promise<ActionResult<ClerkSignInStep>> {
  return actionGuard<ClerkSignInStep>(async () => {
    const parsed = profileSchema.safeParse(input);
    if (!parsed.success) {
      throw new ValidationError('Please fix the highlighted fields.', fieldErrors(parsed.error));
    }
    const { username, displayName, inviteCode } = parsed.data;
    await consumeRateLimit('signup', visitorKey(await headers()));
    const person = await readClerkToken(token);
    const match = await matchMember(person);
    if (match.kind === 'member') return startSession(match.user, person);
    if (match.kind === 'needs-password') return { step: 'needs-password', email: person.email };

    const [taken] = await db
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.username}) = ${username.toLowerCase()}`)
      .limit(1);
    if (taken) throw new ValidationError('That username is taken.', { username: 'Already taken.' });

    const user = await createMember(person, { username, displayName });
    await startSession(user, person);
    await track('signup', user.id, { hasInvite: Boolean(inviteCode) });
    return {
      step: 'done',
      next: inviteCode ? `/onboarding?invite=${encodeURIComponent(inviteCode)}` : '/onboarding',
    };
  });
}

/** After an address change in Clerk's own window. */
export async function clerkSyncEmailAction(token: unknown): Promise<ActionResult<{ email: string }>> {
  return actionGuard(async () => {
    const user = await getCurrentUser();
    const person = await readClerkToken(token);
    if (!user || user.clerkUserId !== person.clerkUserId) {
      throw new ConflictError('Sign in again to update your email.');
    }
    const { email } = await syncEmail(user, person.email);
    if (email !== person.email) throw new ConflictError('Another member already uses that address.');
    return { email };
  });
}

/** The shape Clerk's `useReverification` looks for before asking them to prove who they are. */
type ProofNeeded = {
  clerk_error: {
    type: 'forbidden';
    reason: 'reverification-error';
    metadata: { reverification: { level: 'first_factor'; afterMinutes: number } };
  };
};

export async function clerkDeleteAccountAction(
  token: unknown,
  confirmation: unknown,
): Promise<ActionResult<null> | ProofNeeded> {
  let proofNeeded = false;
  const result = await actionGuard(async () => {
    const user = await requireUser();
    if (typeof confirmation !== 'string' || confirmation.trim().toLowerCase() !== user.username.toLowerCase()) {
      throw new ValidationError('Type your username exactly to confirm.', {
        confirmation: 'That does not match your username.',
      });
    }
    const person = await readClerkToken(token);
    if (person.clerkUserId !== user.clerkUserId) throw new ConflictError('Sign in again, then try once more.');
    // A signed-in phone left on a table must not be enough to erase an account.
    if (person.provedMinutesAgo >= RECENT_PROOF_MINUTES) {
      proofNeeded = true;
      return null;
    }
    await deleteAccount(user.id);
    await deleteClerkUser(person.clerkUserId);
    await destroyCurrentSession();
    return null;
  });
  if (!proofNeeded) return result;
  return {
    clerk_error: {
      type: 'forbidden',
      reason: 'reverification-error',
      metadata: { reverification: { level: 'first_factor', afterMinutes: RECENT_PROOF_MINUTES } },
    },
  };
}
