import 'server-only';

import { and, count, gte, isNull, sql } from 'drizzle-orm';

import { env } from '@/env';
import { db, type DbOrTx } from '@/server/db';
import { users } from '@/server/db/schema';
import { ConflictError } from '@/server/errors';

/**
 * Accounts from before this moment are the original members: they do not count
 * towards the sign-up limit, and keep getting club mail while they confirm
 * their address.
 */
export const NEW_ACCOUNTS_FROM = new Date('2026-12-27T00:00:00Z');

export type SignUpState = { open: true } | { open: false; message: string };

export async function getSignUpState(tx: DbOrTx = db): Promise<SignUpState> {
  if (env.signUpsClosed) {
    return { open: false, message: 'New accounts are closed for now. Please check back later.' };
  }
  const [row] = await tx
    .select({ value: count() })
    .from(users)
    .where(and(gte(users.createdAt, NEW_ACCOUNTS_FROM), isNull(users.deletedAt)));
  return (row?.value ?? 0) < env.signUpLimit
    ? { open: true }
    : { open: false, message: 'Every place is taken for now. Please check back later.' };
}

/** Run inside the transaction that adds the account, so two people cannot share the last place. */
export async function claimSignUpPlace(tx: DbOrTx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('nitrate-sign-up'))`);
  const state = await getSignUpState(tx);
  if (!state.open) throw new ConflictError(state.message);
}
