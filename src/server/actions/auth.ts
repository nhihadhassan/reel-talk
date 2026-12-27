'use server';

import { createHash } from 'node:crypto';

import { and, eq, isNull, sql } from 'drizzle-orm';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { after } from 'next/server';
import { z } from 'zod';
import { safeUsername } from '@/lib/community-safety';

import { track } from '@/server/analytics';
import { fakeVerify, hashPassword, verifyPassword } from '@/server/auth/password';
import { createResetToken, resetTokenUserId, verifyResetToken } from '@/server/auth/reset-token';
import {
  createSession,
  destroyAllSessions,
  destroyCurrentSession,
  requireUser,
} from '@/server/auth/session';
import { db } from '@/server/db';
import { sessions, users } from '@/server/db/schema';
import { passwordResetEmail } from '@/server/email/templates';
import { mailTransport } from '@/server/email/transport';
import { actionGuard, RateLimitError, ValidationError, type ActionResult } from '@/server/errors';
import { clearRateLimit, consumeRateLimit } from '@/server/rate-limit';
import { visitorKey } from '@/server/request-ip';

const RESERVED_USERNAMES = new Set([
  'admin',
  'about',
  'api',
  'clubs',
  'club',
  'explore',
  'film',
  'films',
  'help',
  'home',
  'list',
  'lists',
  'login',
  'logout',
  'me',
  'media',
  'nitrate',
  'notifications',
  'person',
  'privacy',
  'review',
  'search',
  'settings',
  'signup',
  'support',
  'terms',
  'guidelines',
  'watchlist',
  'onboarding',
  'moderation',
  'staff',
]);

const usernameSchema = z
  .string()
  .trim()
  .min(3, 'At least 3 characters.')
  .max(20, 'At most 20 characters.')
  .regex(/^[a-zA-Z0-9_]+$/, 'Letters, numbers and underscores only.')
  .refine((value) => !RESERVED_USERNAMES.has(value.toLowerCase()) && safeUsername(value), 'That username is reserved.');

const passwordSchema = z
  .string()
  .min(10, 'Use at least 10 characters.')
  .max(200, 'That is longer than we can store.');

const signupSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(254),
  username: usernameSchema,
  displayName: z.string().trim().min(1, 'Tell us what to call you.').max(50),
  password: passwordSchema,
  inviteCode: z.string().trim().optional(),
});

function fieldErrors(error: z.ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path[0];
    if (typeof key === 'string' && !fields[key]) fields[key] = issue.message;
  }
  return fields;
}

export async function signupAction(input: unknown): Promise<ActionResult<{ next: string }>> {
  return actionGuard(async () => {
    const parsed = signupSchema.safeParse(input);
    if (!parsed.success) {
      throw new ValidationError('Please fix the highlighted fields.', fieldErrors(parsed.error));
    }
    const { email, username, displayName, password, inviteCode } = parsed.data;

    await consumeRateLimit('signup', visitorKey(await headers()));

    const existing = await db
      .select({ id: users.id, email: users.email, username: users.username })
      .from(users)
      .where(
        sql`lower(${users.email}) = ${email.toLowerCase()} or lower(${users.username}) = ${username.toLowerCase()}`,
      );

    if (existing.some((row) => row.username.toLowerCase() === username.toLowerCase())) {
      throw new ValidationError('That username is taken.', { username: 'Already taken.' });
    }
    if (existing.some((row) => row.email.toLowerCase() === email.toLowerCase())) {
      throw new ValidationError('An account already uses that email.', {
        email: 'Already registered — try signing in.',
      });
    }

    const passwordHash = await hashPassword(password);
    const [user] = await db
      .insert(users)
      .values({ email, username, displayName, passwordHash })
      .returning();

    await createSession(user.id, (await headers()).get('user-agent'));
    await track('signup', user.id, { hasInvite: Boolean(inviteCode) });

    // Invited members land in the club they were invited to right after setup.
    const next = inviteCode ? `/onboarding?invite=${encodeURIComponent(inviteCode)}` : '/onboarding';
    return { next };
  });
}

const loginSchema = z.object({
  identifier: z.string().trim().min(1, 'Enter your email or username.'),
  password: z.string().min(1, 'Enter your password.'),
});

export async function loginAction(input: unknown): Promise<ActionResult<{ next: string }>> {
  return actionGuard(async () => {
    const parsed = loginSchema.safeParse(input);
    if (!parsed.success) {
      throw new ValidationError('Please fix the highlighted fields.', fieldErrors(parsed.error));
    }
    const { identifier, password } = parsed.data;
    await consumeRateLimit('login', visitorKey(await headers()));

    const [user] = await db
      .select()
      .from(users)
      .where(
        sql`lower(${users.email}) = ${identifier.toLowerCase()} or lower(${users.username}) = ${identifier.toLowerCase()}`,
      )
      .limit(1);

    // Counted per account as well, so guesses spread over many addresses still
    // run out. Names that match nobody are counted too, or the limit would say
    // which accounts exist.
    const account = user?.id ?? unknownAccountKey(identifier);
    await consumeRateLimit('login_account', account);

    if (!user) {
      // Spend the same CPU as a real verify so timing reveals nothing.
      await fakeVerify();
      throw new ValidationError('Those details did not match an account.', {
        password: 'Incorrect email/username or password.',
      });
    }
    if (user.deletedAt) {
      throw new ValidationError('That account has been deleted.', {});
    }

    const valid = await verifyPassword(password, user.passwordHash);
    if (!valid) {
      throw new ValidationError('Those details did not match an account.', {
        password: 'Incorrect email/username or password.',
      });
    }

    await clearRateLimit('login_account', account);
    await createSession(user.id, (await headers()).get('user-agent'));
    return { next: user.onboardingCompletedAt ? '/' : '/onboarding' };
  });
}

function unknownAccountKey(identifier: string): string {
  return createHash('sha256').update(identifier.toLowerCase()).digest('hex').slice(0, 32);
}

const resetRequestSchema = z.object({
  identifier: z.string().trim().min(1, 'Enter your email or username.').max(254),
});

/**
 * Always answers the same way, and does the lookup after responding, so neither
 * the reply nor its timing says whether an account exists.
 */
export async function requestPasswordResetAction(input: unknown): Promise<ActionResult<null>> {
  return actionGuard(async () => {
    const parsed = resetRequestSchema.safeParse(input);
    if (!parsed.success) {
      throw new ValidationError('Please fix the highlighted fields.', fieldErrors(parsed.error));
    }
    await consumeRateLimit('password_reset', visitorKey(await headers()));
    after(() => sendPasswordReset(parsed.data.identifier));
    return null;
  });
}

async function sendPasswordReset(identifier: string): Promise<void> {
  try {
    const [user] = await db
      .select()
      .from(users)
      .where(
        and(
          sql`(lower(${users.email}) = ${identifier.toLowerCase()} or lower(${users.username}) = ${identifier.toLowerCase()})`,
          isNull(users.deletedAt),
        ),
      )
      .limit(1);
    if (!user) return;

    await consumeRateLimit('password_reset_account', user.id);
    await consumeRateLimit('password_reset_total', 'all');

    const email = passwordResetEmail({ username: user.username, token: createResetToken(user) });
    const outcome = await mailTransport().send({ ...email, to: user.email });
    if (!outcome.ok) console.error('[auth] password reset email failed', outcome.error);
  } catch (error) {
    if (error instanceof RateLimitError) {
      console.warn('[auth] password reset email held back by a rate limit');
      return;
    }
    console.error('[auth] password reset request failed', error);
  }
}

const resetSchema = z.object({ token: z.string().max(200), password: passwordSchema });

export async function resetPasswordAction(input: unknown): Promise<ActionResult<{ next: string }>> {
  return actionGuard(async () => {
    const parsed = resetSchema.safeParse(input);
    if (!parsed.success) {
      throw new ValidationError('Please fix the highlighted fields.', fieldErrors(parsed.error));
    }
    const { token, password } = parsed.data;
    const requestHeaders = await headers();
    await consumeRateLimit('password_reset_confirm', visitorKey(requestHeaders));

    const expired = () =>
      new ValidationError('This link has expired or was already used. Ask for a new one.');
    const userId = resetTokenUserId(token);
    if (!userId) throw expired();
    const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user || user.deletedAt || !verifyResetToken(token, user)) throw expired();

    const passwordHash = await hashPassword(password);
    const changed = await db.transaction(async (tx) => {
      // Matching the old hash lets only one of two simultaneous uses win.
      const rows = await tx
        .update(users)
        .set({ passwordHash })
        .where(
          and(
            eq(users.id, user.id),
            eq(users.passwordHash, user.passwordHash),
            isNull(users.deletedAt),
          ),
        )
        .returning({ id: users.id });
      if (rows.length) await tx.delete(sessions).where(eq(sessions.userId, user.id));
      return rows.length > 0;
    });
    if (!changed) throw expired();
    await clearRateLimit('login_account', user.id);

    await createSession(user.id, requestHeaders.get('user-agent'));
    return { next: user.onboardingCompletedAt ? '/' : '/onboarding' };
  });
}

export async function logoutAction(): Promise<void> {
  await destroyCurrentSession();
  redirect('/login');
}

export async function signOutEverywhereAction(): Promise<ActionResult<null>> {
  return actionGuard(async () => {
    const user = await requireUser();
    await destroyAllSessions(user.id);
    return null;
  });
}

const deleteAccountSchema = z.object({
  confirmation: z.string().max(100),
  password: z.string().min(1, 'Enter your password.').max(200),
});

/**
 * Soft-deletes the account: the row survives so moderation history, club
 * ownership transfers and shared club records do not collapse, but every piece
 * of identifying data is scrubbed and all sessions die.
 */
export async function deleteAccountAction(input: unknown): Promise<ActionResult<null>> {
  return actionGuard(async () => {
    const user = await requireUser();
    const parsed = deleteAccountSchema.safeParse(input);
    if (!parsed.success) {
      throw new ValidationError('Please fix the highlighted fields.', fieldErrors(parsed.error));
    }
    const { confirmation, password } = parsed.data;
    if (confirmation.trim().toLowerCase() !== user.username.toLowerCase()) {
      throw new ValidationError('Type your username exactly to confirm.', {
        confirmation: 'That does not match your username.',
      });
    }
    // A signed-in phone left on a table must not be enough to erase an account.
    await consumeRateLimit('login_account', user.id);
    if (!(await verifyPassword(password, user.passwordHash))) {
      throw new ValidationError('That password is not right.', { password: 'Incorrect password.' });
    }

    const suffix = user.id.slice(0, 8);
    await db
      .update(users)
      .set({
        deletedAt: new Date(),
        email: `deleted+${suffix}@nitrate.invalid`,
        username: `deleted_${suffix}`,
        displayName: 'Deleted account',
        bio: null,
        location: null,
        websiteUrl: null,
        pronouns: null,
        avatarAssetId: null,
        passwordHash: 'deleted',
        profileVisibility: 'private',
      })
      .where(eq(users.id, user.id));

    await destroyAllSessions(user.id);
    return null;
  });
}
