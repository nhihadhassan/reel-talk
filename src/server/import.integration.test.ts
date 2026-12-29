import { randomUUID } from 'node:crypto';

import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { readExport, type ImportFile } from '@/lib/import';
import { db } from '@/server/db';
import { activityEvents, diaryEntries, follows, importRows, listItems, lists, movies, userMovieState, users } from '@/server/db/schema';
import { createImportBatch, matchBatch, runImport } from '@/server/import/importer';
import type { Viewer } from '@/server/privacy';
import { logFilm, updateFilmState } from '@/server/services/films';
import { getWatchedFilms } from '@/server/services/profile';
import { notOnlyPrivate } from '@/server/shown-films';

const suite = process.env.TEST_DATABASE_URL ? describe : describe.skip;
const tag = randomUUID().slice(0, 8);
const number = Math.floor(Math.random() * 90_000_000) + 10_000_000;

suite('imports from other services', () => {
  let ids: string[];
  let films: { id: string; title: string; providerId: string; imdbId: string | null }[];

  beforeAll(async () => {
    ids = (
      await db
        .insert(users)
        .values(['a', 'b', 'c', 'd', 'e'].map((n) => ({ email: `import-${n}-${tag}@example.test`, username: `import_${n}_${tag}`, displayName: n, passwordHash: 'x' })))
        .returning({ id: users.id })
    ).map(({ id }) => id);
    films = await db
      .insert(movies)
      .values(
        ['Alpha', 'Beta', 'Gamma'].map((name, n) => ({
          provider: 'tmdb', providerId: String(number + n), slug: `import-${tag}-${n}`, title: `${name} ${tag}`, year: 2000 + n, imdbId: `tt${number + n}`,
        })),
      )
      .returning({ id: movies.id, title: movies.title, providerId: movies.providerId, imdbId: movies.imdbId });
  });
  afterAll(async () => {
    if (ids) await db.delete(users).where(inArray(users.id, ids));
    if (films) await db.delete(movies).where(inArray(movies.id, films.map(({ id }) => id)));
  });

  const bring = async (person: number, files: ImportFile[], listsAre?: 'list', visibility: 'public' | 'followers' | 'private' = 'private') => {
    const reading = readExport(files, listsAre);
    const { batch } = await createImportBatch(ids[person], { ...reading, fileNames: files.map(({ name }) => name) });
    while ((await matchBatch(ids[person], batch.id)).remaining);
    const { summary } = await runImport(ids[person], batch.id, { visibility });
    return { batch, summary };
  };
  const state = async (person: number, film: number) =>
    (await db.select().from(userMovieState).where(and(eq(userMovieState.userId, ids[person]), eq(userMovieState.movieId, films[film].id))))[0];
  const diary = (person: number) =>
    db.select().from(diaryEntries).where(eq(diaryEntries.userId, ids[person])).orderBy(asc(diaryEntries.watchedDate));
  const trakt = (n: number, title = films[n].title) => ({ title, year: 1950, ids: { tmdb: Number(films[n].providerId) } });
  const history = () => [
    {
      name: 'watched-history.json',
      text: JSON.stringify([
        { watched_at: '2019-06-02T12:00:00Z', movie: trakt(0, 'A title nobody would find') },
        { watched_at: '2021-06-02T12:00:00Z', movie: trakt(0, 'A title nobody would find') },
      ]),
    },
    { name: 'ratings-movies.json', text: JSON.stringify([{ rating: 8, movie: trakt(0) }]) },
    { name: 'lists-watchlist.json', text: JSON.stringify([{ movie: trakt(1) }]) },
  ];

  it('matches by id whatever the title says, and adds nothing the second time', async () => {
    const { summary, batch } = await bring(0, history());
    expect(summary).toMatchObject({ diary: 2, watchlist: 1, failed: 0 });
    expect(batch.source).toBe('trakt');
    expect((await diary(0)).map(({ watchedDate, rating, isRewatch, visibility }) => ({ watchedDate, rating, isRewatch, visibility }))).toEqual([
      { watchedDate: '2019-06-02', rating: null, isRewatch: false, visibility: 'private' },
      { watchedDate: '2021-06-02', rating: 8, isRewatch: true, visibility: 'private' },
    ]);
    expect(await state(0, 0)).toMatchObject({ rating: 8, watched: true, logCount: 2, lastWatchedDate: '2021-06-02' });
    await bring(0, history());
    expect(await diary(0)).toHaveLength(2);
    expect((await state(0, 0)).logCount).toBe(2);
  });

  it('takes the newest viewing as the current rating, whatever order the file is in', async () => {
    const [film] = await db.insert(movies)
      .values({ provider: 'tmdb', providerId: String(number + 9), slug: `import-${tag}-9`, title: `Many ${tag}`, year: 2009 }).returning();
    const years = [2016, 2021, 2014, 2019, 2023, 2015, 2018, 2022];
    await bring(3, [{
      name: 'diary.csv',
      text: ['Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date',
        ...years.map((year) => `${year}-01-02,${film.title},2009,https://boxd.it/n${year},${year === 2023 ? 5 : 2},,,${year}-01-01`)].join('\n'),
    }]);
    const [current] = await db.select().from(userMovieState).where(eq(userMovieState.movieId, film.id));
    expect(current).toMatchObject({ rating: 10, logCount: 8, lastWatchedDate: '2023-01-01' });
    await db.delete(movies).where(eq(movies.id, film.id));
  });

  it('keeps films without a date to the people chosen for the import', async () => {
    const [owner, follower] = [ids[4], ids[0]];
    await db.insert(follows).values({ followerId: follower, followingId: owner });
    const seenBy = async (viewer: Viewer) =>
      Object.fromEntries((await getWatchedFilms(owner, viewer)).map(({ movie, state }) => [films.findIndex(({ id }) => id === movie.id), state.rating]));
    const as = (id: string) => ({ id, role: 'member' as const });
    const rated = (...rows: [number, number][]) => [{
      name: 'ratings-movies.json', text: JSON.stringify(rows.map(([film, rating]) => ({ rating, movie: trakt(film) }))),
    }];

    // Alpha is new, Beta is already here with a rating, Gamma without one.
    await updateFilmState(owner, films[1].id, { watched: true, rating: 4 });
    await updateFilmState(owner, films[2].id, { watched: true });
    expect(await seenBy(null)).toEqual({ 1: 4, 2: null });
    const file = rated([0, 8], [1, 10], [2, 6]);
    await bring(4, file);
    expect(await seenBy(as(owner))).toEqual({ 0: 8, 1: 4, 2: 6 });
    expect(await seenBy(as(follower))).toEqual({ 1: 4 });
    expect(await seenBy(null)).toEqual({ 1: 4 });
    const counted = await db.select({ id: userMovieState.movieId }).from(userMovieState)
      .where(and(eq(userMovieState.userId, owner), notOnlyPrivate(sql`${userMovieState}`)));
    expect(counted).toEqual([{ id: films[1].id }]);

    // Rating it here later does not announce it.
    await updateFilmState(owner, films[0].id, { rating: 9 });
    expect(await db.select().from(activityEvents)
      .where(and(eq(activityEvents.actorId, owner), eq(activityEvents.movieId, films[0].id)))).toEqual([]);

    // The same file again with another choice moves the films it limited.
    await bring(4, file, undefined, 'followers');
    expect(await seenBy(as(follower))).toEqual({ 0: 9, 1: 4, 2: 6 });
    expect(await seenBy(null)).toEqual({ 1: 4 });

    // A public viewing shows the film, with that viewing's rating only.
    await logFilm({ userId: owner, movieId: films[0].id, watchedDate: '2024-01-01', rating: 7, liked: false, reviewText: null, containsSpoilers: false, visibility: 'public', tags: [] });
    expect(await seenBy(null)).toEqual({ 0: 7, 1: 4 });
    await bring(4, file, undefined, 'public');
    expect(await seenBy(null)).toEqual({ 0: 7, 1: 4, 2: 6 });

    // Once open, a file that adds nothing does not close it again.
    await bring(4, file, undefined, 'private');
    expect(await seenBy(null)).toEqual({ 0: 7, 1: 4, 2: 6 });

    // Clearing a film away clears its limit too.
    await updateFilmState(owner, films[2].id, { watched: false, rating: null });
    await bring(4, rated([2, 6]), undefined, 'private');
    expect((await state(4, 2)).visibility).toBe('private');
    await updateFilmState(owner, films[2].id, { watched: false, rating: null });
    await updateFilmState(owner, films[2].id, { watched: true, rating: 5 });
    expect(await seenBy(null)).toEqual({ 0: 7, 1: 4, 2: 5 });
  });

  it('does not log one viewing twice when it comes from two services', async () => {
    await bring(0, [{
      name: 'SimklBackup.json',
      text: JSON.stringify({ movies: [{ status: 'completed', last_watched_at: '2021-06-02T12:00:00Z', movie: { title: 'x', ids: { imdb: films[0].imdbId } } }] }),
    }]);
    expect(await diary(0)).toHaveLength(2);
  });

  it('adds a review to a viewing it already has, but never shows it more widely than asked', async () => {
    const review = (day: string) => [{
      name: 'reviews.csv',
      text: `Date,Name,Year,Letterboxd URI,Rating,Rewatch,Review,Tags,Watched Date\n${day},${films[0].title},2000,,4,,Worth the wait.,,${day}`,
    }];
    await bring(0, review('2021-06-02'));
    expect((await diary(0)).map(({ reviewText }) => reviewText)).toEqual([null, 'Worth the wait.']);
    const [first] = await diary(0);
    await db.update(diaryEntries).set({ visibility: 'public' }).where(eq(diaryEntries.id, first.id));
    expect((await bring(0, review('2019-06-02'))).summary).toMatchObject({ failed: 1 });
    expect((await diary(0))[0]).toMatchObject({ reviewText: null, visibility: 'public' });
  });

  it('leaves what the member already said here alone', async () => {
    await updateFilmState(ids[1], films[0].id, { rating: 3, liked: true });
    await logFilm({
      userId: ids[1], movieId: films[1].id, watchedDate: '2020-01-01', rating: 4, liked: false, reviewText: null, containsSpoilers: false, visibility: 'private', tags: [],
    });
    await bring(1, history());
    expect(await state(1, 0)).toMatchObject({ rating: 3, liked: true });
    // Seen here already, so an old watchlist does not put it back.
    expect(await state(1, 1)).toMatchObject({ rating: 4, inWatchlist: false });
  });

  it('adds to an imported IMDb list instead of making another', async () => {
    const file = (...rows: number[]) => [{
      name: 'abc-123.csv',
      text: ['Position,Const,Created,Description,Title,Title Type,Year', ...rows.map((n, i) => `${i + 1},${films[n].imdbId},2020-01-01,,Wrong name,Movie,1900`)].join('\n'),
    }];
    await bring(2, file(0, 1), 'list');
    await bring(2, file(0, 1, 2), 'list');
    const mine = await db.select().from(lists).where(eq(lists.userId, ids[2]));
    expect(mine).toMatchObject([{ title: 'IMDb abc-123', visibility: 'private', itemCount: 3, description: 'Imported from IMDb.' }]);
    expect(await db.select().from(listItems).where(eq(listItems.listId, mine[0].id))).toHaveLength(3);
  });

  it('falls back to the English title, and keeps what it cannot find', async () => {
    const { batch } = await bring(3, [{
      name: 'tracking-prod-records.csv',
      text: [
        'uuid,type,created_at,movie_name,entity_type,alpha_range_key,release_date',
        `u1,watch,2020-01-02 12:00:00,기생충,movie,watch-alpha-gamma-${tag},2002-01-01 00:00:00`,
        `u2,watch,2020-01-03 12:00:00,Missing ${tag},movie,watch-alpha-missing-${tag},1931-01-01 00:00:00`,
      ].join('\n'),
    }]);
    expect((await diary(3)).map(({ movieId }) => movieId)).toEqual([films[2].id]);
    const rows = await db.select().from(importRows).where(eq(importRows.batchId, batch.id)).orderBy(importRows.matchStatus);
    expect(rows.map(({ matchStatus }) => matchStatus).sort()).toEqual(['imported', 'unmatched']);
  });
});
