import { NextResponse } from 'next/server';

import { refuseCron } from '@/server/cron';
import { flushEmailQueue } from '@/server/email/queue';
import { fillLibraryDetails } from '@/server/movies/refresh';
import { dispatchScreeningReminders } from '@/server/services/clubs';
import { dispatchDeadlineReminders } from '@/server/services/deadline-reminders';
import { flushPushQueue } from '@/server/services/push';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * The early-evening half of the reminders. The daily `weekly-picks` job does
 * the same at midday; this one catches whatever was planned since. Vercel's
 * free plan allows each job once a day, so there are two.
 *
 * What time is left goes on details for imported films, which cannot fail the job.
 */
export async function GET(request: Request) {
  const refused = refuseCron(request);
  if (refused) return refused;

  const started = Date.now();
  try {
    const movieNights = await dispatchScreeningReminders();
    const deadlines = await dispatchDeadlineReminders();
    const push = await flushPushQueue();
    const email = await flushEmailQueue(40);
    const details = await fillLibraryDetails({
      budgetMs: Math.min(30_000, 45_000 - (Date.now() - started)),
    }).catch((error) => {
      console.error('[cron] film details failed', error);
      return null;
    });
    return NextResponse.json({ ok: true, movieNights, deadlines, push, email, details });
  } catch (error) {
    console.error('[cron] reminders failed', error);
    return NextResponse.json({ ok: false, error: 'Reminders failed' }, { status: 500 });
  }
}
