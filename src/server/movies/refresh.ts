import 'server-only';

import { and, asc, eq, inArray, lt, sql } from 'drizzle-orm';

import { db } from '@/server/db';
import { movies, userMovieState, type Movie } from '@/server/db/schema';

import { needsBriefDetails, replaceStoredFilm, saveBriefDetails } from './catalog';
import { primaryProvider, providerIsConfigured, type ProviderMovieDetail } from './provider';

/**
 * TMDB lets us keep a copy of its data for six months. Starting at four leaves
 * two months to catch up after a large import or an outage.
 */
export const FILM_REFRESH = {
  afterDays: 120,
  maxPerRun: 300,
  /** The database pool holds three connections. */
  atOnce: 3,
  budgetMs: 30_000,
};

type Options = Partial<typeof FILM_REFRESH> & {
  provider?: { id: string; getMovie: (id: string) => Promise<ProviderMovieDetail | null> };
};

export type FilmRefresh = { refreshed: number; failed: number; finished: boolean };

export async function refreshOldFilms(overrides: Options = {}): Promise<FilmRefresh> {
  const options = { ...FILM_REFRESH, ...overrides };
  const provider = options.provider ?? (providerIsConfigured() ? primaryProvider() : null);
  if (!provider) return { refreshed: 0, failed: 0, finished: false };

  const fetchedAt = sql`coalesce(${movies.detailsFetchedAt}, ${movies.createdAt})`;
  const cutoff = new Date(Date.now() - options.afterDays * 86_400_000).toISOString();
  const due = await db
    .select()
    .from(movies)
    .where(and(eq(movies.provider, provider.id), lt(fetchedAt, sql`${cutoff}::timestamptz`)))
    .orderBy(asc(fetchedAt))
    .limit(options.maxPerRun);

  return fetchEach(due, provider, options, replaceStoredFilm);
}

async function fetchEach(
  due: Movie[],
  provider: NonNullable<Options['provider']>,
  options: { atOnce: number; budgetMs: number },
  save: (movie: Movie, detail: ProviderMovieDetail | null) => Promise<void>,
): Promise<FilmRefresh> {
  const deadline = Date.now() + options.budgetMs;
  const result: FilmRefresh = { refreshed: 0, failed: 0, finished: false };
  while (due.length && Date.now() < deadline) {
    const batch = due.splice(0, options.atOnce);
    const outcomes = await Promise.allSettled(
      // A film TMDB no longer lists comes back empty and keeps its name here.
      batch.map(async (movie) => save(movie, await provider.getMovie(movie.providerId))),
    );
    const failed = outcomes.filter((outcome) => outcome.status === 'rejected').length;
    result.refreshed += batch.length - failed;
    result.failed += failed;
    // Everything failing means TMDB or the database is down; try again later.
    if (failed === batch.length) return result;
  }

  result.finished = due.length === 0;
  return result;
}

/**
 * Imported and quickly logged films arrive with a name and a poster only. This
 * adds the genres, length and main credits that statistics are made of, for
 * one member or, from the daily job, for everybody.
 */
export async function fillLibraryDetails(
  overrides: Options & { userId?: string } = {},
): Promise<FilmRefresh> {
  const options = { ...FILM_REFRESH, ...overrides };
  const provider = options.provider ?? (providerIsConfigured() ? primaryProvider() : null);
  if (!provider) return { refreshed: 0, failed: 0, finished: false };

  const watched = db
    .select({ id: userMovieState.movieId })
    .from(userMovieState)
    .where(
      and(
        eq(userMovieState.watched, true),
        options.userId ? eq(userMovieState.userId, options.userId) : undefined,
      ),
    );
  const due = await db
    .select()
    .from(movies)
    .where(and(eq(movies.provider, provider.id), inArray(movies.id, watched), needsBriefDetails()))
    .orderBy(asc(movies.createdAt))
    .limit(options.maxPerRun);
  return fetchEach(due, provider, options, saveBriefDetails);
}
