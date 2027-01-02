import { NextResponse } from 'next/server';

import { pruneExpiredSessions } from '@/server/auth/session';
import { refuseCron } from '@/server/cron';
import { flushEmailQueue } from '@/server/email/queue';
import { prunePictures } from '@/server/media-cleanup';
import { CATALOGUE_LIMITS, pruneCatalogue } from '@/server/movies/cleanup';
import { FILM_REFRESH, refreshOldFilms } from '@/server/movies/refresh';
import { pruneRateLimits } from '@/server/rate-limit';
import { dispatchScreeningReminders, openDueWeeklyRounds } from '@/server/services/clubs';
import { dispatchDeadlineReminders } from '@/server/services/deadline-reminders';
import { flushPushQueue, pruneDevices } from '@/server/services/push';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Cleanup must be done by this point, leaving room for a last slow batch. */
const CLEANUP_ENDS_MS = 45_000;
/** Refreshing films gets what is left, and stops in time to answer. */
const REFRESH_ENDS_MS = 50_000;

/**
 * Daily job behind the weekly ritual on Vercel Hobby.
 *
 * `openDueWeeklyRounds` decides what is actually due by local weekday and is
 * safe to call repeatedly. The stored hour remains reserved for an hourly
 * schedule on Vercel Pro. This job also drains the outbox, the retry path
 * for anything a previous run could not deliver, and prunes expired operational
 * records so housekeeping does not depend on user traffic. Picture and catalogue cleanup
 * and film refreshes run last and cannot fail the job: rounds and emails matter
 * more.
 */
export async function GET(request: Request) {
  const refused = refuseCron(request);
  if (refused) return refused;

  const started = Date.now();
  try {
    const opened = await openDueWeeklyRounds();
    const reminders = await dispatchScreeningReminders();
    const deadlines = await dispatchDeadlineReminders();
    const push = await flushPushQueue();
    const mail = await flushEmailQueue(60);
    await Promise.all([pruneExpiredSessions(), pruneRateLimits(), pruneDevices()]);
    const pictures = await prunePictures().catch((error) => {
      console.error('[cron] picture cleanup failed', error);
      return null;
    });
    const budgetMs = Math.min(
      CATALOGUE_LIMITS.budgetMs,
      CLEANUP_ENDS_MS - (Date.now() - started),
    );
    const catalogue = await pruneCatalogue({ budgetMs }).catch((error) => {
      console.error('[cron] catalogue cleanup failed', error);
      return null;
    });
    const refresh = await refreshOldFilms({
      budgetMs: Math.min(FILM_REFRESH.budgetMs, REFRESH_ENDS_MS - (Date.now() - started)),
    }).catch((error) => {
      console.error('[cron] film refresh failed', error);
      return null;
    });

    return NextResponse.json({
      ok: true,
      openedRounds: opened.length,
      clubs: opened.map((o) => o.clubName),
      reminders,
      deadlines,
      push,
      email: mail,
      housekeeping: true,
      pictures,
      catalogue,
      refresh,
      ms: Date.now() - started,
    });
  } catch (error) {
    console.error('[cron] weekly-picks failed', error);
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 },
    );
  }
}
