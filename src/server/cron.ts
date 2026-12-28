import 'server-only';

import { NextResponse } from 'next/server';

import { env } from '@/env';

/** Why this request may not run a scheduled job, or null when it may. */
export function refuseCron(request: Request): NextResponse | null {
  const secret = env.cronSecret;
  if (secret) {
    return request.headers.get('authorization') === `Bearer ${secret}`
      ? null
      : NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  // Refuse to run unauthenticated in production rather than exposing a job.
  return env.isProduction
    ? NextResponse.json({ error: 'CRON_SECRET is not configured' }, { status: 503 })
    : null;
}
