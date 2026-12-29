import { randomUUID } from 'node:crypto';

import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/server/db';
import { activityEvents, clubMembers, clubQueueItems, clubs, diaryEntries, follows, movies, users, type Movie } from '@/server/db/schema';
import type { Viewer } from '@/server/privacy';
import { getClubIntelligence, getClubQueue } from '@/server/services/clubs';
import { getMovieRecommendationContext } from '@/server/services/discovery';
import { getFriendsLoved } from '@/server/services/explore';
import { getFriendContext, getViewerClubInterest } from '@/server/services/film-page';
import { deleteDiaryEntry, logFilm, updateFilmState } from '@/server/services/films';
import { countWatchedFilms, getLikedFilms, getProfileStats, getWatchedFilms } from '@/server/services/profile';
import { getDetailedStats, getPersonalRecap, getTasteComparison } from '@/server/services/stats';

const suite = process.env.TEST_DATABASE_URL ? describe : describe.skip;
const tag = randomUUID().slice(0, 8);
const number = Math.floor(Math.random() * 90_000_000) + 10_000_000;

// What each film is for, by position.
const PUBLIC = 0, FOLLOWERS = 1, PRIVATE = 2, UNDATED = 3, MIXED = 4, DELETED = 5;

suite('films logged privately', () => {
  let ids: string[];
  let owner: string;
  let as: Record<'owner' | 'follower' | 'stranger', NonNullable<Viewer>>;
  let films: Movie[];
  let clubId: string;

  const log = (userId: string, film: number, watchedDate: string, rating: number, visibility: 'public' | 'followers' | 'private') =>
    logFilm({
      userId, movieId: films[film].id, watchedDate, rating, liked: true, reviewText: null,
      containsSpoilers: false, visibility, tags: [`tag-${tag}`],
    });
  const numbers = (list: { id: string }[]) => list.map(({ id }) => films.findIndex((film) => film.id === id)).sort();

  beforeAll(async () => {
    const rows = await db.insert(users).values(['owner', 'follower', 'stranger'].map((name) => ({
      email: `private-${name}-${tag}@example.test`, username: `priv_${name}_${tag}`, displayName: name, passwordHash: 'x',
    }))).returning({ id: users.id });
    ids = rows.map(({ id }) => id);
    owner = ids[0];
    const viewer = (n: number) => ({ id: ids[n], role: 'member' as const });
    as = { owner: viewer(0), follower: viewer(1), stranger: viewer(2) };
    await db.insert(follows).values({ followerId: ids[1], followingId: owner });
    films = await db.insert(movies).values(['Public', 'Followers', 'Private', 'Undated', 'Mixed', 'Deleted'].map((name, n) => ({
      provider: 'tmdb', providerId: String(number + n), slug: `private-${tag}-${n}`, title: `${name} ${tag}`, year: 2000 + n, runtime: 100,
    }))).returning();

    await log(owner, PUBLIC, '2024-01-01', 8, 'public');
    await log(owner, FOLLOWERS, '2024-01-02', 8, 'followers');
    await log(owner, PRIVATE, '2024-01-03', 10, 'private');
    await updateFilmState(owner, films[UNDATED].id, { watched: true, rating: 6, liked: true });
    await log(owner, MIXED, '2024-01-04', 4, 'public');
    await log(owner, MIXED, '2024-02-04', 10, 'private');
    const { entry } = await log(owner, DELETED, '2024-01-05', 9, 'private');
    await deleteDiaryEntry(owner, entry.id);
    // The follower has rated everything and seen nothing the owner might be recommended for.
    for (let film = 0; film < films.length; film += 1) await updateFilmState(ids[1], films[film].id, { rating: 10 });

    const [club] = await db.insert(clubs).values({ name: `Club ${tag}`, slug: `private-${tag}`, ownerId: owner, inviteCode: `p${tag}` }).returning();
    clubId = club.id;
    await db.insert(clubMembers).values([owner, ids[2]].map((userId) => ({ clubId, userId, status: 'active' as const })));
    await db.insert(clubQueueItems).values(films.map((film) => ({ clubId, movieId: film.id, addedByUserId: ids[2] })));
  });

  afterAll(async () => {
    if (clubId) await db.delete(clubs).where(eq(clubs.id, clubId));
    if (ids) await db.delete(users).where(inArray(users.id, ids));
    if (films) await db.delete(movies).where(inArray(movies.id, films.map(({ id }) => id)));
  });

  it.each([
    ['owner', [PUBLIC, FOLLOWERS, PRIVATE, UNDATED, MIXED, DELETED]],
    ['follower', [PUBLIC, FOLLOWERS, UNDATED, MIXED]],
    ['stranger', [PUBLIC, UNDATED, MIXED]],
    ['visitor', [PUBLIC, UNDATED, MIXED]],
  ] as const)('shows the %s the right films on the profile', async (who, expected) => {
    const viewer = who === 'visitor' ? null : as[who];
    const watched = await getWatchedFilms(owner, viewer);
    expect(numbers(watched.map(({ movie }) => movie))).toEqual(expected);
    expect(await countWatchedFilms(owner, viewer)).toBe(expected.length);
    expect(numbers(await getLikedFilms(owner, viewer))).toEqual(expected);
    const stats = await getProfileStats(owner, viewer);
    expect(stats.filmCount).toBe(expected.length);
    expect(stats.totalRuntimeMinutes).toBe(expected.length * 100);
    expect(stats.ratingHistogram.reduce((sum, { count }) => sum + count, 0)).toBe(expected.length);
    expect(stats.diaryCount).toBe({ owner: 5, follower: 3, stranger: 2, visitor: 2 }[who]);
    // A film with a public and a private viewing shows only the public rating.
    const mixed = watched.find(({ movie }) => movie.id === films[MIXED].id)!;
    expect(mixed.state.rating).toBe(who === 'owner' ? 10 : 4);
    expect((await getDetailedStats({ id: owner, username: '' }, viewer, { kind: 'all-time' })).uniqueFilms).toBe(expected.length);
  });

  it('does not let a filter find a private viewing', async () => {
    const tagged = (viewer: Viewer) => getWatchedFilms(owner, viewer, { tag: `tag-${tag}`, ratingMin: 9 });
    expect(numbers((await tagged(as.owner)).map(({ movie }) => movie))).toEqual([PRIVATE, MIXED]);
    expect(await tagged(as.follower)).toEqual([]);
  });

  it('keeps them off film pages, suggestions and comparisons', async () => {
    const friends = async (film: number) => (await getFriendContext(ids[1], films[film].id)).friends.map(({ rating }) => rating);
    expect(await friends(FOLLOWERS)).toEqual([8]);
    expect(await friends(MIXED)).toEqual([4]);
    expect(await friends(PRIVATE)).toEqual([]);
    expect(await friends(DELETED)).toEqual([]);

    const context = await getMovieRecommendationContext(ids[1], films.map(({ id }) => id));
    const loved = films.filter(({ id }) => context.get(id)?.some(({ kind }) => kind === 'friend_loved'));
    expect(numbers(loved)).toEqual([PUBLIC, FOLLOWERS, UNDATED, MIXED]);

    await db.insert(follows).values({ followerId: ids[2], followingId: owner });
    expect(numbers(await getFriendsLoved(ids[2], 50))).toEqual([PUBLIC, FOLLOWERS, UNDATED, MIXED]);
    await db.delete(follows).where(and(eq(follows.followerId, ids[2]), eq(follows.followingId, owner)));

    for (const [viewer, shared] of [[as.follower, 4], [as.stranger, 3], [null, 3]] as const) {
      const comparison = await getTasteComparison(owner, ids[1], viewer);
      expect(comparison.sharedRatingCount).toBe(shared);
      expect(numbers([...comparison.agreements, ...comparison.disagreements].map(({ movieId }) => ({ id: movieId }))))
        .not.toContain(PRIVATE);
    }
    const suggested = await getTasteComparison(ids[2], owner, as.stranger);
    expect(JSON.stringify(suggested)).not.toContain(films[PRIVATE].title);
  });

  it('does not tell a club who has seen them', async () => {
    const seen = new Map((await getClubQueue(clubId)).map((item) => [item.movie.id, item.watchedByCount]));
    expect(films.map(({ id }) => seen.get(id))).toEqual([1, 1, 0, 1, 1, 0]);
    expect((await getViewerClubInterest(ids[2], films[PRIVATE].id))[0].seenCount).toBe(0);
    expect(numbers((await getClubIntelligence(clubId)).nobodyHasSeen.map(({ movie }) => movie))).toEqual([PRIVATE, DELETED]);
  });

  it('leaves them out of a recap anyone can open', async () => {
    const recap = JSON.stringify(await getPersonalRecap(owner, 2024, null));
    expect(recap).toContain(films[PUBLIC].title);
    expect(recap).not.toContain(films[PRIVATE].title);
    expect(recap).not.toContain(films[FOLLOWERS].title);
    expect(JSON.stringify(await getPersonalRecap(owner, 2024))).toContain(films[PRIVATE].title);
  });

  it('does not announce a new rating or like for one', async () => {
    const events = (film: number) => db.select({ visibility: activityEvents.visibility }).from(activityEvents)
      .where(and(eq(activityEvents.actorId, owner), eq(activityEvents.movieId, films[film].id), eq(activityEvents.type, 'film_rated')));
    for (const film of [PUBLIC, FOLLOWERS, PRIVATE]) await updateFilmState(owner, films[film].id, { rating: 3 });
    expect(await events(PUBLIC)).toEqual([{ visibility: 'public' }]);
    expect(await events(FOLLOWERS)).toEqual([{ visibility: 'followers' }]);
    expect(await events(PRIVATE)).toEqual([]);
  });

  it('shows a film again once its entry is made public', async () => {
    await db.update(diaryEntries).set({ visibility: 'public' })
      .where(and(eq(diaryEntries.userId, owner), eq(diaryEntries.movieId, films[PRIVATE].id)));
    expect(numbers((await getWatchedFilms(owner, null)).map(({ movie }) => movie))).toContain(PRIVATE);
  });
});
