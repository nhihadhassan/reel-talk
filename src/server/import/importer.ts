import 'server-only';

import { createHash } from 'node:crypto';

import { and, eq, inArray, isNull, like, sql } from 'drizzle-orm';

import { db } from '@/server/db';
import {
  importBatches,
  diaryEntries,
  importRows,
  lists,
  movies,
  userMovieState,
  users,
  type ImportBatch,
} from '@/server/db/schema';
import { NotFoundError, PermissionError, ValidationError } from '@/server/errors';
import { IMPORT_SOURCES, type ImportRowInput, type ImportSource } from '@/lib/import/types';
import type { Visibility } from '@/lib/types';
import { ensureMovieByProviderId } from '@/server/movies/catalog';
import { withProvider } from '@/server/movies/provider';
import { logFilm, updateFilmState } from '@/server/services/films';
import { addListItem, createList } from '@/server/services/lists';

export async function createImportBatch(
  userId: string,
  { source, fileNames, rows: staged }: { source: ImportSource; fileNames: string[]; rows: ImportRowInput[] },
): Promise<{ batch: ImportBatch; staged: number }> {
  if (!staged.length) throw new ValidationError('We could not find any films in those files.');
  if (staged.length > 10_000) {
    throw new ValidationError('That export is unusually large. Split it and try again.');
  }

  const [batch] = await db
    .insert(importBatches)
    .values({
      userId,
      source,
      fileNames,
      status: 'matching',
      totals: { staged: staged.length },
    })
    .returning();

  // One statement can carry 65,534 values, and a row uses up to eleven.
  for (let start = 0; start < staged.length; start += 2_000) {
    await db
      .insert(importRows)
      .values(
        staged.slice(start, start + 2_000).map(({ key, ...row }) => ({
          ...row,
          batchId: batch.id,
          dedupeKey: createHash('sha1').update(key).digest('hex').slice(0, 24),
        })),
      )
      .onConflictDoNothing();
  }

  return { batch, staged: staged.length };
}

function normalise(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

type PendingRow = {
  id: string;
  rawTitle: string;
  rawYear: number | null;
  payload: ImportRowInput['payload'];
};

/** The film an id in the export points at. Services list both, and either can be out of date. */
async function findById({ tmdbId, imdbId }: ImportRowInput['payload']) {
  const byTmdb = tmdbId ? await ensureMovieByProviderId(tmdbId).catch(() => null) : null;
  if (byTmdb || !imdbId) return byTmdb;
  const { data } = await withProvider((provider) => provider.findByImdbId(imdbId));
  return data ? ensureMovieByProviderId(data).catch(() => null) : null;
}

/**
 * Matches one staged row to a canonical film.
 *
 * An id from the export settles it. Without one, exact title+year is treated as confident; a title-only match, or a match with
 * a nearby year, is flagged ambiguous for the user to resolve. Nothing is ever
 * silently dropped — unmatched rows stay in the batch with candidates attached.
 */
async function matchRow(row: PendingRow): Promise<void> {
  try {
    const known = await findById(row.payload);
    if (known) {
      await db
        .update(importRows)
        .set({ matchedMovieId: known.id, matchStatus: 'matched', matchConfidence: 1 })
        .where(eq(importRows.id, row.id));
      return;
    }

    const search = async (query: string) => {
      const { data } = await withProvider((provider) => provider.searchMovies(query, 1));
      const found = data.results.slice(0, 6);
      const target = normalise(query);
      // A title in another alphabet normalises to nothing, which would match any other.
      return { results: found, exact: target ? found.filter((r) => normalise(r.title) === target) : [] };
    };
    let { results, exact } = await search(row.rawTitle);
    if (!exact.length && row.payload.altTitle) {
      const other = await search(row.payload.altTitle);
      if (other.exact.length || !results.length) ({ results, exact } = other);
    }
    const withYear = row.rawYear ? exact.filter((r) => r.year === row.rawYear) : [];
    const nearYear = row.rawYear
      ? exact.filter((r) => r.year !== null && Math.abs(r.year - row.rawYear!) <= 1)
      : [];

    const candidates = results.map((r) => ({
      providerId: r.providerId,
      title: r.title,
      year: r.year,
      posterPath: r.posterPath,
    }));

    if (withYear.length === 1) {
      await resolveRow(row.id, withYear[0].providerId, 'matched', 1, candidates);
    } else if (!row.rawYear && exact.length === 1) {
      await resolveRow(row.id, exact[0].providerId, 'matched', 0.85, candidates);
    } else if (withYear.length > 1 || nearYear.length >= 1 || exact.length > 1) {
      const best = (withYear[0] ?? nearYear[0] ?? exact[0])!;
      await resolveRow(row.id, best.providerId, 'ambiguous', 0.6, candidates);
    } else if (results.length) {
      await resolveRow(row.id, results[0].providerId, 'ambiguous', 0.4, candidates);
    } else {
      await db
        .update(importRows)
        .set({ matchStatus: 'unmatched', candidates: [] })
        .where(eq(importRows.id, row.id));
    }
  } catch (error) {
    await db
      .update(importRows)
      .set({
        matchStatus: 'unmatched',
        error: error instanceof Error ? error.message.slice(0, 200) : 'Match failed',
      })
      .where(eq(importRows.id, row.id));
  }
}

/**
 * A slice is deliberately small and runs a handful of rows at a time.
 *
 * Each row costs a provider round trip, so a large sequential slice can outlive
 * a serverless invocation — and a slice that dies takes its whole request with
 * it. Small slices also mean the progress bar actually moves. Concurrency is
 * kept low to stay well inside TMDB's rate limit.
 */
const SLICE_CONCURRENCY = 8;

export async function matchBatch(
  userId: string,
  batchId: string,
  limit = 24,
): Promise<{ remaining: number }> {
  const [batch] = await db
    .select({ userId: importBatches.userId })
    .from(importBatches)
    .where(eq(importBatches.id, batchId))
    .limit(1);
  if (!batch) throw new NotFoundError('That import no longer exists.');
  if (batch.userId !== userId) throw new PermissionError('That is not your import.');

  const pending = await db
    .select({ id: importRows.id, rawTitle: importRows.rawTitle, rawYear: importRows.rawYear, payload: importRows.payload })
    .from(importRows)
    .where(and(eq(importRows.batchId, batchId), eq(importRows.matchStatus, 'pending')))
    .limit(limit);

  const queue = [...pending];
  await Promise.all(
    Array.from({ length: Math.min(SLICE_CONCURRENCY, queue.length) }, async () => {
      for (;;) {
        const row = queue.shift();
        if (!row) return;
        await matchRow(row);
      }
    }),
  );

  const [{ value: remaining }] = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(importRows)
    .where(and(eq(importRows.batchId, batchId), eq(importRows.matchStatus, 'pending')));

  if (remaining === 0) {
    await db
      .update(importBatches)
      .set({ status: 'preview', updatedAt: new Date() })
      .where(eq(importBatches.id, batchId));
  }

  return { remaining };
}

async function resolveRow(
  rowId: string,
  providerId: string,
  status: 'matched' | 'ambiguous',
  confidence: number,
  candidates: unknown[],
): Promise<void> {
  // The film is persisted now so the preview can show real posters.
  const movie = await ensureMovieByProviderId(providerId).catch(() => null);
  await db
    .update(importRows)
    .set({
      matchedMovieId: movie?.id ?? null,
      matchStatus: movie ? status : 'unmatched',
      matchConfidence: confidence,
      candidates,
    })
    .where(eq(importRows.id, rowId));
}

export async function setRowMatch(
  userId: string,
  rowId: string,
  providerId: string | null,
): Promise<void> {
  const [row] = await db
    .select({ row: importRows, batch: importBatches })
    .from(importRows)
    .innerJoin(importBatches, eq(importBatches.id, importRows.batchId))
    .where(eq(importRows.id, rowId))
    .limit(1);
  if (!row) throw new NotFoundError('That row no longer exists.');
  if (row.batch.userId !== userId) throw new PermissionError('That is not your import.');

  if (!providerId) {
    await db
      .update(importRows)
      .set({ matchStatus: 'skipped', matchedMovieId: null })
      .where(eq(importRows.id, rowId));
    return;
  }

  const movie = await ensureMovieByProviderId(providerId);
  await db
    .update(importRows)
    .set({ matchedMovieId: movie.id, matchStatus: 'matched', matchConfidence: 1 })
    .where(eq(importRows.id, rowId));
}

export type ImportSummary = {
  imported: number;
  skipped: number;
  failed: number;
  watchlist: number;
  diary: number;
  lists: number;
};

/** A slice reports enough for the client to keep going and show progress. */
export type ImportProgress = { remaining: number; done: boolean; summary: ImportSummary };

const VISIBILITIES: readonly Visibility[] = ['public', 'followers', 'private'];

/** The audience saved on a batch, if the member has already picked one. */
export function batchVisibility(batch: Pick<ImportBatch, 'options'>): Visibility | null {
  const saved = batch.options?.visibility;
  return VISIBILITIES.find((option) => option === saved) ?? null;
}

/**
 * Applies part of a matched batch, and finishes the batch off once the last row
 * lands.
 *
 * Sliced for the same reason matching is: applying ~300 rows in one request took
 * longer than a serverless invocation is allowed to live, and Vercel killed it
 * with a 504 mid-import. Idempotency meant pressing the button again resumed
 * correctly — every diary entry carries a deterministic `externalKey` and every
 * row is marked `imported` as it lands — but relying on the user to retry a
 * silent failure is not a design.
 *
 * Running totals live on the batch row rather than in memory, so they survive
 * across slices. So does the chosen audience: an import resumed later must not
 * publish the second half of a diary the member asked to keep private.
 */
export async function runImport(
  userId: string,
  batchId: string,
  { visibility: chosen, limit = 60 }: { visibility?: Visibility; limit?: number } = {},
): Promise<ImportProgress> {
  const [batch] = await db.select().from(importBatches).where(eq(importBatches.id, batchId)).limit(1);
  if (!batch) throw new NotFoundError('That import no longer exists.');
  if (batch.userId !== userId) throw new PermissionError('That is not your import.');

  const visibility = chosen ?? batchVisibility(batch) ?? (await defaultVisibility(userId));

  await db
    .update(importBatches)
    .set({ status: 'importing', options: { ...batch.options, visibility }, updatedAt: new Date() })
    .where(eq(importBatches.id, batchId));

  // List items are held back for the final step: a list has to be created once,
  // with all of its films, and that cannot be spread across slices.
  const rows = await db
    .select()
    .from(importRows)
    .where(
      and(
        eq(importRows.batchId, batchId),
        inArray(importRows.matchStatus, ['matched', 'ambiguous']),
        sql`${importRows.kind} <> 'list_item'`,
      ),
    )
    // The first rating in becomes the film's current one, so a rating file comes
    // first and then the newest viewing. The watchlist waits for what was watched.
    .orderBy(
      sql`case ${importRows.kind} when 'rating' then 0 when 'watched' then 1 when 'watchlist' then 3 else 2 end`,
      sql`${importRows.payload}->>'watchedDate' desc nulls last`,
      importRows.id,
    )
    .limit(limit);

  const summary: ImportSummary = {
    imported: 0,
    skipped: 0,
    failed: 0,
    watchlist: 0,
    diary: 0,
    lists: 0,
  };

  for (const row of rows) {
    if (!row.matchedMovieId) {
      summary.skipped += 1;
      // Must leave the 'matched'/'ambiguous' set, or it would be handed back on
      // every slice and the loop would never finish.
      await db
        .update(importRows)
        .set({ matchStatus: 'skipped' })
        .where(eq(importRows.id, row.id));
      continue;
    }

    try {
      const payload = row.payload as ImportRowInput['payload'];
      const [state] = await db
        .select({ watched: userMovieState.watched, rating: userMovieState.rating })
        .from(userMovieState)
        .where(and(eq(userMovieState.userId, userId), eq(userMovieState.movieId, row.matchedMovieId)))
        .limit(1);

      switch (row.kind) {
        case 'watchlist':
          // Letterboxd takes a film off the watchlist once it is watched. Others leave it there.
          if (batch.source !== 'letterboxd' && state?.watched) break;
          await updateFilmState(
            userId,
            row.matchedMovieId,
            { inWatchlist: true },
            { emitActivity: false },
          );
          summary.watchlist += 1;
          break;

        case 'watched':
        case 'rating':
          await updateFilmState(
            userId,
            row.matchedMovieId,
            {
              watched: true,
              // What the member has already said here wins over the file.
              rating: state?.rating ? undefined : (payload.rating ?? undefined),
              liked: payload.liked || undefined,
              importedFor: visibility,
            },
            { emitActivity: false },
          );
          break;

        case 'diary':
        case 'review':
          if (payload.watchedDate) {
            const entry = await findEntry(userId, row.matchedMovieId, payload.watchedDate);
            if (entry) {
              if (payload.review && !entry.reviewText) {
                await addReview(entry, payload.review, payload.containsSpoilers ?? false, visibility);
              }
              break;
            }
            await logFilm({
              userId,
              movieId: row.matchedMovieId,
              watchedDate: payload.watchedDate,
              rating: payload.rating ?? null,
              liked: payload.liked ?? false,
              reviewText: payload.review ?? null,
              containsSpoilers: payload.containsSpoilers ?? false,
              visibility,
              tags: payload.tags ?? [],
              isRewatch: payload.rewatch ?? false,
              source: 'import',
              importBatchId: batchId,
              externalKey: `${batch.source}:${row.dedupeKey}`,
            });
            summary.diary += 1;
          }
          break;

        case 'list_item':
          // Excluded from this query; handled once, in the final step.
          break;
      }

      summary.imported += 1;
      await db
        .update(importRows)
        .set({ matchStatus: 'imported' })
        .where(eq(importRows.id, row.id));
    } catch (error) {
      summary.failed += 1;
      await db
        .update(importRows)
        .set({
          matchStatus: 'failed',
          error: error instanceof Error ? error.message.slice(0, 300) : 'Import failed',
        })
        .where(eq(importRows.id, row.id));
    }
  }

  // Fold this slice's counts into the running totals held on the batch.
  const previous = (batch.totals ?? {}) as Partial<ImportSummary>;
  const running: ImportSummary = {
    imported: (previous.imported ?? 0) + summary.imported,
    skipped: (previous.skipped ?? 0) + summary.skipped,
    failed: (previous.failed ?? 0) + summary.failed,
    watchlist: (previous.watchlist ?? 0) + summary.watchlist,
    diary: (previous.diary ?? 0) + summary.diary,
    lists: previous.lists ?? 0,
  };

  const [{ value: remaining }] = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(importRows)
    .where(
      and(
        eq(importRows.batchId, batchId),
        inArray(importRows.matchStatus, ['matched', 'ambiguous']),
        sql`${importRows.kind} <> 'list_item'`,
      ),
    );

  if (remaining > 0) {
    await db
      .update(importBatches)
      .set({ totals: running, updatedAt: new Date() })
      .where(eq(importBatches.id, batchId));
    return { remaining, done: false, summary: running };
  }

  // Last slice: build the lists, then close the batch out.
  const listRows = await db
    .select()
    .from(importRows)
    .where(
      and(
        eq(importRows.batchId, batchId),
        inArray(importRows.matchStatus, ['matched', 'ambiguous']),
        eq(importRows.kind, 'list_item'),
      ),
    );

  const listBuckets = new Map<string, { movieId: string; position: number | null; note: string | null }[]>();
  for (const row of listRows) {
    if (!row.matchedMovieId) continue;
    const payload = row.payload as { listName?: string; position?: number | null; note?: string | null };
    const listName = payload.listName ?? 'Imported list';
    const bucket = listBuckets.get(listName) ?? [];
    bucket.push({
      movieId: row.matchedMovieId,
      position: payload.position ?? null,
      note: payload.note ?? null,
    });
    listBuckets.set(listName, bucket);
  }

  for (const [listName, items] of listBuckets) {
    try {
      const ordered = [...items].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
      const description = `Imported from ${IMPORT_SOURCES[batch.source as ImportSource] ?? 'another service'}.`;
      // The same list brought in again gains only what is new.
      const [earlier] = await db
        .select({ id: lists.id })
        .from(lists)
        .where(
          and(
            eq(lists.userId, userId),
            eq(lists.title, listName.trim()),
            like(lists.description, `${description}%`),
            isNull(lists.deletedAt),
          ),
        )
        .limit(1);
      const list =
        earlier ??
        (await createList({
          userId,
          title: listName,
          description,
          visibility: 'private',
          isRanked: ordered.some((i) => i.position !== null),
          movieIds: [],
        }));
      for (const item of ordered) {
        await addListItem(list.id, userId, item.movieId, item.note);
      }
      running.lists += 1;
      running.imported += ordered.length;
    } catch {
      running.failed += 1;
    }
  }

  if (listRows.length) {
    await db
      .update(importRows)
      .set({ matchStatus: 'imported' })
      .where(
        and(
          eq(importRows.batchId, batchId),
          inArray(importRows.matchStatus, ['matched', 'ambiguous']),
          eq(importRows.kind, 'list_item'),
        ),
      );
  }

  const [{ value: unresolved }] = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(importRows)
    .where(
      and(
        eq(importRows.batchId, batchId),
        inArray(importRows.matchStatus, ['unmatched', 'skipped', 'failed']),
      ),
    );

  await db
    .update(importBatches)
    .set({
      status: 'completed',
      completedAt: new Date(),
      updatedAt: new Date(),
      totals: { ...running, unresolved },
    })
    .where(eq(importBatches.id, batchId));

  return { remaining: 0, done: true, summary: running };
}

/** The diary's own entry for this viewing, from here or from another service. */
async function findEntry(userId: string, movieId: string, watchedDate: string) {
  const [entry] = await db
    .select({ id: diaryEntries.id, reviewText: diaryEntries.reviewText, visibility: diaryEntries.visibility })
    .from(diaryEntries)
    .where(
      and(
        eq(diaryEntries.userId, userId),
        eq(diaryEntries.movieId, movieId),
        eq(diaryEntries.watchedDate, watchedDate),
        isNull(diaryEntries.deletedAt),
      ),
    )
    .limit(1);
  return entry ?? null;
}

const AUDIENCE: Record<Visibility, number> = { private: 0, followers: 1, public: 2 };

/** Adds a review to a viewing that came without one, unless more people would see it than the member chose. */
async function addReview(
  entry: NonNullable<Awaited<ReturnType<typeof findEntry>>>,
  review: string,
  containsSpoilers: boolean,
  visibility: Visibility,
): Promise<void> {
  if (AUDIENCE[entry.visibility] > AUDIENCE[visibility]) {
    throw new ValidationError('This viewing is already in your diary, where more people can see it. Its review was not added.');
  }
  await db
    .update(diaryEntries)
    .set({ reviewText: review, containsSpoilers, updatedAt: new Date() })
    .where(eq(diaryEntries.id, entry.id));
}

/** What the member chose in Settings for new diary entries. */
async function defaultVisibility(userId: string): Promise<Visibility> {
  const [user] = await db
    .select({ visibility: users.defaultEntryVisibility })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  // An unknown member should never end up with a public diary.
  return user?.visibility ?? 'private';
}

export async function getBatch(userId: string, batchId: string) {
  const [batch] = await db.select().from(importBatches).where(eq(importBatches.id, batchId)).limit(1);
  if (!batch) throw new NotFoundError('That import no longer exists.');
  if (batch.userId !== userId) throw new PermissionError('That is not your import.');

  const rows = await db
    .select({ row: importRows, movie: movies })
    .from(importRows)
    .leftJoin(movies, eq(movies.id, importRows.matchedMovieId))
    .where(eq(importRows.batchId, batchId))
    .orderBy(importRows.matchStatus, importRows.rawTitle)
    .limit(2000);

  const counts = await db
    .select({ status: importRows.matchStatus, value: sql<number>`count(*)::int` })
    .from(importRows)
    .where(eq(importRows.batchId, batchId))
    .groupBy(importRows.matchStatus);

  return {
    batch,
    rows,
    counts: Object.fromEntries(counts.map((c) => [c.status, c.value])) as Record<string, number>,
  };
}

export async function getLatestBatch(userId: string) {
  const [batch] = await db
    .select()
    .from(importBatches)
    .where(eq(importBatches.userId, userId))
    .orderBy(sql`${importBatches.createdAt} desc`)
    .limit(1);
  return batch ?? null;
}
