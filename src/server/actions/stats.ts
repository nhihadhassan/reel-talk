'use server';

import { requireUser } from '@/server/auth/session';
import { actionGuard, type ActionResult } from '@/server/errors';
import { fillLibraryDetails, type FilmRefresh } from '@/server/movies/refresh';
import { consumeRateLimit } from '@/server/rate-limit';

/** Runs in slices driven by the page, like imports, so no request runs long. */
export async function fillFilmDetailsAction(): Promise<ActionResult<FilmRefresh>> {
  return actionGuard(async () => {
    const user = await requireUser();
    await consumeRateLimit('film_details', user.id);
    return fillLibraryDetails({ userId: user.id, maxPerRun: 12, budgetMs: 8_000 });
  });
}
