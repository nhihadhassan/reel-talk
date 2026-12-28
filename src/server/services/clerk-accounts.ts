import 'server-only';

import { randomBytes } from 'node:crypto';

import { and, eq, isNull, ne, or, sql } from 'drizzle-orm';

import type { ClerkPerson } from '@/server/auth/clerk';
import { db } from '@/server/db';
import { users, type User } from '@/server/db/schema';
import { ConflictError } from '@/server/errors';
import { claimSignUpPlace } from '@/server/sign-ups';

export type MemberMatch =
  | { kind: 'member'; user: User }
  /** The address belongs to a member who never confirmed it here, so it proves nothing yet. */
  | { kind: 'needs-password'; user: User }
  | { kind: 'new' };

/**
 * Finds the member a Clerk account belongs to, and joins the two the first
 * time. An address nobody confirmed in Reel Talk is never enough: whoever
 * registered it may not be the person who owns it.
 */
export async function matchMember(person: ClerkPerson): Promise<MemberMatch> {
  const [known] = await db.select().from(users).where(eq(users.clerkUserId, person.clerkUserId)).limit(1);
  if (known) {
    if (known.deletedAt) throw new ConflictError('That account has been deleted.');
    return { kind: 'member', user: await syncEmail(known, person.email) };
  }

  if (person.memberId) {
    const [copied] = await db.select().from(users).where(sql`${users.id}::text = ${person.memberId}`).limit(1);
    if (!copied || copied.deletedAt) throw new ConflictError('That account has been deleted.');
    return { kind: 'member', user: await joinAccounts(copied, person) };
  }

  const [same] = await db
    .select()
    .from(users)
    .where(and(sql`lower(${users.email}) = ${person.email.toLowerCase()}`, isNull(users.deletedAt)))
    .limit(1);
  if (!same) return { kind: 'new' };
  if (same.clerkUserId) throw new ConflictError('Another sign-in already uses that account.');
  if (!same.emailVerifiedAt) return { kind: 'needs-password', user: same };
  return { kind: 'member', user: await joinAccounts(same, person) };
}

/** Call only once the person has proved the member account is theirs. */
export async function joinAccounts(user: User, person: ClerkPerson): Promise<User> {
  const [joined] = await db
    .update(users)
    .set({
      clerkUserId: person.clerkUserId,
      emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(users.id, user.id), isNull(users.clerkUserId), isNull(users.deletedAt)))
    .returning();
  if (joined) return syncEmail(joined, person.email);
  // Two tabs finishing together: the other one may have joined the same pair.
  const [now] = await db
    .select()
    .from(users)
    .where(and(eq(users.id, user.id), eq(users.clerkUserId, person.clerkUserId), isNull(users.deletedAt)))
    .limit(1);
  if (!now) throw new ConflictError('Another sign-in already uses that account.');
  return now;
}

/** Clerk is where members change their address, so Reel Talk follows it. */
export async function syncEmail(user: User, email: string | null): Promise<User> {
  if (!email || (email === user.email && user.emailVerifiedAt)) return user;
  const [taken] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(sql`lower(${users.email}) = ${email.toLowerCase()}`, ne(users.id, user.id)))
    .limit(1);
  if (taken) {
    console.warn('[auth] a changed address already belongs to another member', user.id);
    return user;
  }
  const [changed] = await db
    .update(users)
    .set({ email, emailVerifiedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(users.id, user.id), isNull(users.deletedAt)))
    .returning();
  return changed ?? user;
}

export async function createMember(
  person: ClerkPerson,
  input: { username: string; displayName: string },
): Promise<User> {
  return db.transaction(async (tx) => {
    await claimSignUpPlace(tx);
    const [taken] = await tx
      .select({ id: users.id })
      .from(users)
      .where(
        or(
          eq(users.clerkUserId, person.clerkUserId),
          sql`lower(${users.email}) = ${person.email.toLowerCase()}`,
        ),
      )
      .limit(1);
    if (taken) throw new ConflictError('You already have an account. Reload the page to sign in.');
    const [user] = await tx
      .insert(users)
      .values({
        ...input,
        email: person.email,
        emailVerifiedAt: new Date(),
        clerkUserId: person.clerkUserId,
        // Matches no password. Unique, so a reset link still belongs to one account.
        passwordHash: `clerk$${randomBytes(16).toString('hex')}`,
      })
      .returning();
    return user!;
  });
}
