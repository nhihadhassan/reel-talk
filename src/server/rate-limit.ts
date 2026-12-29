import 'server-only';

import { eq, lt, sql } from 'drizzle-orm';

import { db } from '@/server/db';
import { rateLimits } from '@/server/db/schema';
import { RateLimitError } from '@/server/errors';

type Bucket = { limit: number; windowSeconds: number };

/**
 * Named buckets keep limits in one place and make it obvious when a new action
 * has been added without one.
 */
export const LIMITS = {
  signup: { limit: 5, windowSeconds: 60 * 60 },
  clerk_sign_in: { limit: 30, windowSeconds: 15 * 60 },
  login: { limit: 10, windowSeconds: 15 * 60 },
  // Twice the per-address limit, so one address cannot lock a member out alone.
  login_account: { limit: 20, windowSeconds: 15 * 60 },
  password_reset: { limit: 5, windowSeconds: 60 * 60 },
  password_reset_account: { limit: 3, windowSeconds: 60 * 60 },
  // Everyone together: keeps abuse from using up the daily email allowance.
  password_reset_total: { limit: 40, windowSeconds: 24 * 60 * 60 },
  password_reset_confirm: { limit: 10, windowSeconds: 15 * 60 },
  email_link: { limit: 5, windowSeconds: 60 * 60 },
  email_link_total: { limit: 40, windowSeconds: 24 * 60 * 60 },
  log_film: { limit: 120, windowSeconds: 60 * 60 },
  review: { limit: 60, windowSeconds: 60 * 60 },
  comment: { limit: 60, windowSeconds: 60 * 60 },
  follow: { limit: 100, windowSeconds: 60 * 60 },
  report: { limit: 20, windowSeconds: 24 * 60 * 60 },
  club_create: { limit: 10, windowSeconds: 24 * 60 * 60 },
  club_post: { limit: 120, windowSeconds: 60 * 60 },
  invite: { limit: 50, windowSeconds: 24 * 60 * 60 },
  club_join_request: { limit: 10, windowSeconds: 24 * 60 * 60 },
  club_open_join: { limit: 10, windowSeconds: 24 * 60 * 60 },
  mention: { limit: 40, windowSeconds: 60 * 60 },
  import: { limit: 5, windowSeconds: 60 * 60 },
  // Twelve films a time, so enough for a library of several thousand.
  film_details: { limit: 400, windowSeconds: 60 * 60 },
  upload: { limit: 30, windowSeconds: 60 * 60 },
  push_device: { limit: 30, windowSeconds: 60 * 60 },
  push_test: { limit: 10, windowSeconds: 60 * 60 },
  search: { limit: 300, windowSeconds: 60 * 60 },
} satisfies Record<string, Bucket>;

export type LimitName = keyof typeof LIMITS;

/**
 * Fixed-window counter kept in Postgres. A single upsert does the whole job,
 * which matters because serverless instances share no memory.
 *
 * Deliberately built with the query builder rather than a raw `db.execute`:
 * raw execution goes through postgres.js `unsafe()`, which does not serialise
 * JS values like `Date`, so a timestamp parameter throws at runtime.
 */
export async function consumeRateLimit(name: LimitName, subject: string): Promise<void> {
  const bucket = LIMITS[name];
  const { key, windowStart } = currentWindow(name, subject);

  const [row] = await db
    .insert(rateLimits)
    .values({ key, windowStart, count: 1 })
    .onConflictDoUpdate({
      target: rateLimits.key,
      set: { count: sql`${rateLimits.count} + 1` },
    })
    .returning({ count: rateLimits.count });

  if ((row?.count ?? 1) > bucket.limit) {
    throw new RateLimitError();
  }
}

/** Starts the count again, for limits on failures once somebody succeeds. */
export async function clearRateLimit(name: LimitName, subject: string): Promise<void> {
  await db.delete(rateLimits).where(eq(rateLimits.key, currentWindow(name, subject).key));
}

function currentWindow(name: LimitName, subject: string): { key: string; windowStart: Date } {
  const windowMs = LIMITS[name].windowSeconds * 1000;
  const windowStart = new Date(Math.floor(Date.now() / windowMs) * windowMs);
  return { key: `${name}:${subject}:${windowStart.getTime()}`, windowStart };
}

/** Best-effort cleanup of counters older than a day. */
export async function pruneRateLimits(): Promise<void> {
  await db.delete(rateLimits).where(lt(rateLimits.windowStart, new Date(Date.now() - 86_400_000)));
}
