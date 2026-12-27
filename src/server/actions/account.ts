'use server';

import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { after } from 'next/server';
import { z } from 'zod';

import { fieldErrors, passwordSchema } from '@/server/actions/account-input';
import { isClerkSignIn } from '@/server/auth/clerk';
import { sendEmailLink, type EmailLinkResult } from '@/server/auth/email-link';
import { readEmailToken } from '@/server/auth/email-token';
import { hashPassword, verifyPassword } from '@/server/auth/password';
import { createSession, getCurrentUser, requireUser } from '@/server/auth/session';
import { db } from '@/server/db';
import { sessions, users, type User } from '@/server/db/schema';
import { accountChangedEmail } from '@/server/email/templates';
import { mailTransport } from '@/server/email/transport';
import {
  actionGuard,
  AuthError,
  ConflictError,
  RateLimitError,
  ValidationError,
  type ActionResult,
} from '@/server/errors';
import { clearRateLimit, consumeRateLimit } from '@/server/rate-limit';

async function checkPassword(user: User, password: string): Promise<void> {
  if (isClerkSignIn()) throw new ConflictError('Reload the page to change this.');
  await consumeRateLimit('login_account', user.id);
  if (!(await verifyPassword(password, user.passwordHash))) {
    throw new ValidationError('That password is not right.', { password: 'Incorrect password.' });
  }
  await clearRateLimit('login_account', user.id);
}

function assertSent(result: EmailLinkResult): void {
  if (result === 'limited') throw new RateLimitError();
  if (result === 'failed') throw new ConflictError('We could not send that email. Try again shortly.');
}

/** Tells the previous address, so its owner notices a change they did not make. */
async function sendChangeNotice(to: string, username: string, changed: 'email' | 'password') {
  try {
    const outcome = await mailTransport().send({ ...accountChangedEmail({ username, changed }), to });
    if (!outcome.ok) console.error('[auth] change notice failed', outcome.error);
  } catch (error) {
    console.error('[auth] change notice failed', error);
  }
}

export async function resendEmailLinkAction(): Promise<ActionResult<null>> {
  return actionGuard(async () => {
    const user = await requireUser();
    if (user.emailVerifiedAt) throw new ConflictError('Your email is already confirmed.');
    assertSent(await sendEmailLink(user, user.email));
    return null;
  });
}

const changeEmailSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(254),
  password: z.string().min(1, 'Enter your password.').max(200),
});

/** The address only changes once the link sent to the new one is opened. */
export async function changeEmailAction(input: unknown): Promise<ActionResult<{ email: string }>> {
  return actionGuard(async () => {
    const user = await requireUser();
    const parsed = changeEmailSchema.safeParse(input);
    if (!parsed.success) {
      throw new ValidationError('Please fix the highlighted fields.', fieldErrors(parsed.error));
    }
    const { email, password } = parsed.data;
    await checkPassword(user, password);
    if (email.toLowerCase() === user.email.toLowerCase()) {
      throw new ValidationError('That is already your email.', { email: 'Already your email.' });
    }
    await assertEmailFree(email, user.id);
    assertSent(await sendEmailLink(user, email));
    return { email };
  });
}

async function assertEmailFree(email: string, userId: string): Promise<void> {
  const [taken] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(sql`lower(${users.email}) = ${email.toLowerCase()}`, ne(users.id, userId)))
    .limit(1);
  if (taken) {
    throw new ValidationError('Another account already uses that email.', { email: 'Already in use.' });
  }
}

/**
 * Only works while signed in as the account the link belongs to. Otherwise a
 * stranger who received a mistyped link could confirm, and then take over,
 * somebody else's account.
 */
export async function confirmEmailAction(token: unknown): Promise<ActionResult<{ email: string }>> {
  return actionGuard(async () => {
    const user = await getCurrentUser();
    if (!user) throw new AuthError('Sign in first, then open the link again.');
    const address = typeof token === 'string' ? readEmailToken(token, user) : null;
    if (!address) {
      throw new ValidationError(
        'This link has expired, or belongs to another account. Ask for a new one in settings.',
      );
    }
    await assertEmailFree(address, user.id);

    const [changed] = await db
      .update(users)
      .set({ email: address, emailVerifiedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(users.id, user.id),
          eq(users.email, user.email),
          eq(users.passwordHash, user.passwordHash),
          isNull(users.deletedAt),
        ),
      )
      .returning({ email: users.email });
    if (!changed) throw new ConflictError('Your account just changed. Ask for a new link.');

    if (address.toLowerCase() !== user.email.toLowerCase()) {
      after(() => sendChangeNotice(user.email, user.username, 'email'));
    }
    revalidatePath('/', 'layout');
    return { email: address };
  });
}

const changePasswordSchema = z.object({
  password: z.string().min(1, 'Enter your current password.').max(200),
  newPassword: passwordSchema,
});

/** Signs out every other device, and keeps this one signed in. */
export async function changePasswordAction(input: unknown): Promise<ActionResult<null>> {
  return actionGuard(async () => {
    const user = await requireUser();
    const parsed = changePasswordSchema.safeParse(input);
    if (!parsed.success) {
      throw new ValidationError('Please fix the highlighted fields.', fieldErrors(parsed.error));
    }
    const { password, newPassword } = parsed.data;
    await checkPassword(user, password);

    const passwordHash = await hashPassword(newPassword);
    const changed = await db.transaction(async (tx) => {
      const rows = await tx
        .update(users)
        .set({ passwordHash, updatedAt: new Date() })
        .where(and(eq(users.id, user.id), eq(users.passwordHash, user.passwordHash)))
        .returning({ id: users.id });
      if (rows.length) await tx.delete(sessions).where(eq(sessions.userId, user.id));
      return rows.length > 0;
    });
    if (!changed) throw new ConflictError('Your password was just changed somewhere else.');

    await createSession(user.id, (await headers()).get('user-agent'));
    after(() => sendChangeNotice(user.email, user.username, 'password'));
    return null;
  });
}
