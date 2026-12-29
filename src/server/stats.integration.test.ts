import { randomUUID } from 'node:crypto';

import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/server/db';
import { credits, diaryEntries, follows, genres, movieGenres, movies, people, userMovieState, users, type Movie } from '@/server/db/schema';
import type { ProviderMovieDetail } from '@/server/movies/provider';
import { fillLibraryDetails, refreshOldFilms } from '@/server/movies/refresh';
import type { Viewer } from '@/server/privacy';
import { logFilm, updateFilmState } from '@/server/services/films';
import { getDetailedStats, getPersonalRecap, getPersonalStats } from '@/server/services/stats';

const suite = process.env.TEST_DATABASE_URL ? describe : describe.skip;
const tag = randomUUID().slice(0, 8);
const number = Math.floor(Math.random() * 90_000_000) + 10_000_000;
const ALL = { kind: 'all-time' } as const;

suite('detailed statistics', () => {
  let owner: { id: string; username: string };
  let as: Record<'owner' | 'follower' | 'stranger', NonNullable<Viewer>>;
  let films: Movie[];
  let directorId: string;

  const log = (film: number, watchedDate: string, rating: number | null, visibility: 'public' | 'followers' | 'private' = 'public', rewatch = false) =>
    logFilm({
      userId: owner.id, movieId: films[film].id, watchedDate, rating, liked: false, reviewText: null,
      containsSpoilers: false, isRewatch: rewatch, visibility, tags: [], viewingContext: 'cinema',
    });

  beforeAll(async () => {
    const rows = await db
      .insert(users)
      .values(['owner', 'follower', 'stranger'].map((n) => ({
        email: `stats-${n}-${tag}@example.test`, username: `stats_${n}_${tag}`, displayName: n, passwordHash: 'x',
      })))
      .returning({ id: users.id, username: users.username });
    owner = rows[0];
    const viewer = (n: number) => ({ id: rows[n].id, role: 'member' as const });
    as = { owner: viewer(0), follower: viewer(1), stranger: viewer(2) };
    await db.insert(follows).values({ followerId: rows[1].id, followingId: owner.id });
    films = await db
      .insert(movies)
      .values(['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'].map((name, n) => ({
        provider: 'tmdb', providerId: String(number + n), slug: `stats-${tag}-${n}`, title: `${name} ${tag}`,
        year: 1990 + n * 10, runtime: 100 + n * 10, originalLanguage: 'fr',
      })))
      .returning();
    const [genre] = await db.insert(genres).values({ providerId: `g-${tag}`, name: `Genre ${tag}`, slug: `g-${tag}` }).returning();
    await db.insert(movieGenres).values(films.slice(0, 4).map((film) => ({ movieId: film.id, genreId: genre.id })));
    const [person] = await db.insert(people)
      .values({ provider: 'tmdb', providerId: `d-${tag}`, name: `Director ${tag}`, slug: 'd' }).returning();
    directorId = person.id;
    await db.insert(credits).values(films.slice(0, 4).flatMap((film) => [
      { movieId: film.id, personId: person.id, kind: 'crew' as const, job: 'Director', sortOrder: 0 },
      { movieId: film.id, personId: person.id, kind: 'crew' as const, job: 'Writer', sortOrder: 1 },
      { movieId: film.id, personId: person.id, kind: 'crew' as const, job: 'Screenplay', sortOrder: 2 },
    ]));

    await log(0, '2023-05-01', 6);
    await log(0, '2024-05-02', 10, 'public', true);
    await log(1, '2024-06-03', 8, 'followers');
    await log(2, '2024-12-31', 2, 'private');
    // Rated without a date, as most imported ratings are.
    await updateFilmState(owner.id, films[3].id, { watched: true, rating: 7 });
  });

  afterAll(async () => {
    if (owner) await db.delete(users).where(inArray(users.id, Object.values(as).map(({ id }) => id)));
    if (films) await db.delete(movies).where(inArray(movies.id, films.map(({ id }) => id)));
    await db.delete(people).where(inArray(people.id, [directorId]));
    await db.delete(genres).where(eq(genres.providerId, `g-${tag}`));
  });

  it('counts a film once, a viewing every time, and films without a date in all time', async () => {
    const stats = await getDetailedStats(owner, as.owner, ALL);
    expect(stats).toMatchObject({
      uniqueFilms: 4, viewingCount: 4, undatedFilms: 1, rewatches: 1, newToYou: 3, ratedCount: 4,
      averageRating: (10 + 8 + 2 + 7) / 4, runtimeMinutes: 200 + 110 + 120 + 130, availableYears: [2024, 2023],
    });
    expect(stats.genres).toEqual([{ label: `Genre ${tag}`, count: 4, average: 6.75 }]);
    expect(stats.languages).toEqual([{ label: 'French', count: 4, average: 6.75 }]);
    // Two writing credits on one film are still one film.
    expect(stats.mostWatched.writer).toEqual([{ label: `Director ${tag}`, providerId: `d-${tag}`, count: 4, average: 6.75 }]);
    expect(stats.highestRated.director).toHaveLength(1);
    expect(stats.mostRewatched.map(({ movieId, viewings }) => [movieId, viewings])).toEqual([[films[0].id, 2]]);
    expect(stats.contexts).toEqual([{ label: 'Cinema', count: 4, average: 6.5 }]);
    expect(stats.records.map(({ label, film }) => [label, film.movieId])).toEqual([
      ['First logged', films[0].id], ['Longest', films[3].id], ['Shortest', films[0].id], ['Oldest', films[0].id],
    ]);
  });

  it('keeps a year to its own dates and the ratings given in it', async () => {
    const year = await getDetailedStats(owner, as.owner, { kind: 'year', year: 2023 });
    expect(year).toMatchObject({ uniqueFilms: 1, viewingCount: 1, averageRating: 6, undatedFilms: 0 });
    expect(year.highestRated.director).toEqual([]);
    const december = await getDetailedStats(owner, as.owner, { kind: 'month', year: 2024, month: 12 });
    expect(december.viewingCount).toBe(1);
    expect(december.timeline[30].count).toBe(1);
  });

  it('shows other people only what they may see', async () => {
    const seenBy = async (viewer: Viewer) => {
      const stats = await getDetailedStats(owner, viewer, ALL);
      expect(stats.genres[0].count).toBe(stats.uniqueFilms);
      expect(stats.mostWatched.director[0].count).toBe(stats.uniqueFilms);
      expect(JSON.stringify(stats)).not.toContain(films[2].title);
      return [stats.uniqueFilms, stats.viewingCount];
    };
    expect(await seenBy(as.follower)).toEqual([3, 3]);
    expect(await seenBy(as.stranger)).toEqual([2, 2]);
    expect(await seenBy(null)).toEqual([2, 2]);
    const year = await getDetailedStats(owner, null, { kind: 'year', year: 2024 });
    expect(year).toMatchObject({ uniqueFilms: 1, viewingCount: 1 });
  });

  it('opens a recap with the first film of the year and ranks all of it', async () => {
    const recap = await getPersonalRecap(owner.id, 2024);
    expect(recap.openingFilm).toMatchObject({ movieId: films[0].id, watchedDate: '2024-05-02' });
    expect(recap.highestRated.map(({ movieId }) => movieId)).toEqual([films[0].id, films[1].id, films[2].id]);
    expect(await getPersonalStats(owner.id, { kind: 'month', year: 2024, month: 6 })).toMatchObject({ viewingCount: 1, averageRating: 8 });
  });

  it('adds only the credits statistics need, once', async () => {
    const film = films[4];
    await updateFilmState(owner.id, film.id, { watched: true });
    expect((await getDetailedStats(owner, as.owner, ALL)).missingDetails).toBe(1);
    const person = (n: number, kind: 'cast' | 'crew', job: string | null) => ({
      personProviderId: `s-${tag}-${n}`, name: `Person ${n}`, profilePath: null, knownForDepartment: null, kind, character: null, department: null, job, order: n,
    });
    const detail = {
      providerId: film.providerId, title: film.title, originalTitle: null, releaseDate: '2030-01-01', year: 2030, overview: null,
      posterPath: null, backdropPath: null, popularity: 1, voteAverage: 5, voteCount: 5, adult: false, genreIds: [], runtime: 99,
      tagline: null, imdbId: null, originalLanguage: 'en', status: 'Released', genres: [], similar: [],
      credits: [
        ...Array.from({ length: 12 }, (_, n) => person(n, 'cast', null)),
        person(20, 'crew', 'Director'),
        person(21, 'crew', 'Costume Design'),
      ],
    } as unknown as ProviderMovieDetail;
    const asked: string[] = [];
    const provider = { id: 'tmdb', getMovie: async (id: string) => { asked.push(id); return detail; } };
    const stored = async () => (await db.select().from(credits).where(eq(credits.movieId, film.id))).length;

    expect(await fillLibraryDetails({ provider, userId: as.stranger.id })).toMatchObject({ refreshed: 0, finished: true });
    expect(await fillLibraryDetails({ provider, userId: owner.id })).toEqual({ refreshed: 1, failed: 0, finished: true });
    expect(await fillLibraryDetails({ provider, userId: owner.id })).toMatchObject({ refreshed: 0 });
    expect(asked).toEqual([film.providerId]);
    expect(await stored()).toBe(9);
    const stats = await getDetailedStats(owner, as.owner, ALL);
    expect(stats.missingDetails).toBe(0);
    expect(stats.mostWatched.director.map(({ label }) => label)).toContain('Person 20');

    // The routine refresh must not grow it back to a full cast.
    await db.update(movies).set({ detailsFetchedAt: new Date('2020-01-01') }).where(eq(movies.id, film.id));
    await refreshOldFilms({ provider: { ...provider, getMovie: async (id) => (id === film.providerId ? detail : null) } });
    expect(await stored()).toBe(9);
    await db.delete(people).where(inArray(people.providerId, detail.credits.map((c) => c.personProviderId)));
  });

  it('asks about a film with no credits only once a month', async () => {
    await db.delete(credits).where(eq(credits.movieId, films[4].id));
    await db.update(movies).set({ detailsFetchedAt: null }).where(eq(movies.id, films[4].id));
    const provider = { id: 'tmdb', getMovie: async () => null };
    expect(await fillLibraryDetails({ provider, userId: owner.id })).toMatchObject({ refreshed: 1 });
    expect(await fillLibraryDetails({ provider, userId: owner.id })).toMatchObject({ refreshed: 0 });
    const [state] = await db.select().from(userMovieState).where(eq(userMovieState.movieId, films[4].id));
    expect(state.watched).toBe(true);
    expect(await db.select().from(diaryEntries).where(eq(diaryEntries.movieId, films[4].id))).toEqual([]);
  });
});
