import { randomUUID } from 'node:crypto';

import { eq, inArray, like } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
}));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));

import { db } from '@/server/db';
import { clubMembers, clubs, movies, providerCache, userMovieState, users } from '@/server/db/schema';
import { getAvailabilityForMovies } from '@/server/movies/watch-providers';
import { deleteAccount } from '@/server/services/account-deletion';
import { createClub, joinClubByCode } from '@/server/services/clubs';
import { getTonightRecommendations } from '@/server/services/discovery';
import { getClubStreaming, saveStreamingServices } from '@/server/services/streaming';
import * as provider from '@/server/movies/provider';

const suite = process.env.TEST_DATABASE_URL ? describe : describe.skip;
const tag = randomUUID().slice(0, 8);
const option = (name: string, displayPriority = 1) => ({ providerId: displayPriority, name, logoPath: null, displayPriority });

suite('streaming services', () => {
  let ids: string[];
  let films: { id: string; providerId: string }[];
  let clubId: string;

  const answer = async (key: string, value: unknown) =>
    void (await db
      .insert(providerCache)
      .values({ key, payload: { value }, expiresAt: new Date(Date.now() + 3_600_000) })
      .onConflictDoUpdate({ target: providerCache.key, set: { payload: { value }, expiresAt: new Date(Date.now() + 3_600_000) } }));
  const streamsOn = (film: number, region: string, stream: string[], extra = {}) =>
    answer(`tmdb:watch:${films[film].providerId}:${region}`, {
      region, link: null, stream: stream.map((name) => option(name)), rent: [], buy: [], free: [], ...extra,
    });
  const has = (person: number, region: string, services: string[]) =>
    db.update(users).set({ watchRegion: region, streamingServices: services }).where(eq(users.id, ids[person]));

  beforeAll(async () => {
    const people = await db.insert(users).values(
      ['a', 'b', 'c'].map((name) => ({
        email: `stream-${name}-${tag}@example.test`, username: `stream_${name}_${tag}`, displayName: name, passwordHash: 'x',
      })),
    ).returning();
    ids = people.map(({ id }) => id);
    films = await db.insert(movies).values(
      [0, 1, 2].map((n) => ({ provider: 'tmdb', providerId: `stream-${tag}-${n}`, slug: `stream-${tag}-${n}`, title: `Stream ${n}`, runtime: 100 })),
    ).returning({ id: movies.id, providerId: movies.providerId });
    const club = await createClub({
      ownerId: ids[0], name: `Stream ${tag}`, description: null, visibility: 'private', interests: [], imageAssetId: null,
    });
    clubId = club.id;
    for (const id of ids.slice(1)) await joinClubByCode(club.inviteCode, id);
    await answer('tmdb:watch-regions', [{ code: 'CA', name: 'Canada' }, { code: 'GB', name: 'United Kingdom' }]);
    await answer('tmdb:watch-services:CA', [option('Netflix'), option('Netflix Standard with Ads', 2), option('Crave', 3)]);
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    await db.delete(providerCache).where(like(providerCache.key, `tmdb:watch:stream-${tag}-%`));
    await db.update(users).set({ watchRegion: null, streamingServices: [] }).where(inArray(users.id, ids));
  });

  afterAll(async () => {
    await db.delete(clubs).where(eq(clubs.id, clubId));
    await db.delete(users).where(inArray(users.id, ids));
    await db.delete(movies).where(inArray(movies.id, films.map(({ id }) => id)));
    await db.delete(providerCache).where(like(providerCache.key, `tmdb:watch:stream-${tag}-%`));
  });

  it('saves only services offered in the chosen country', async () => {
    await saveStreamingServices(ids[0], { region: 'ca', services: ['crave', 'netflix', 'made up'] });
    const [saved] = await db.select().from(users).where(eq(users.id, ids[0]));
    expect(saved).toMatchObject({ watchRegion: 'CA', streamingServices: ['netflix', 'crave'] });
    await expect(saveStreamingServices(ids[0], { region: 'ZZ', services: [] })).rejects.toThrow('Choose a country');
    // No list for this country right now: keep what was saved rather than wiping it.
    await expect(saveStreamingServices(ids[0], { region: 'GB', services: ['netflix'] })).rejects.toThrow('could not be loaded');
    const [kept] = await db.select().from(users).where(eq(users.id, ids[0]));
    expect(kept.streamingServices).toEqual(['netflix', 'crave']);
  });

  it('counts each member in their own country and names nobody', async () => {
    await has(0, 'CA', ['netflix']);
    await has(1, 'GB', ['netflix']);
    await streamsOn(0, 'CA', ['Netflix']);
    await streamsOn(0, 'GB', ['Netflix Standard with Ads']);
    await streamsOn(1, 'CA', ['Netflix']);
    await streamsOn(1, 'GB', [], { rent: [option('Netflix')] });
    await streamsOn(2, 'CA', ['Crave']);
    await streamsOn(2, 'GB', []);
    expect(await getClubStreaming(clubId, films)).toEqual({
      members: 3, sharing: 2, films: { [films[0].id]: 2, [films[1].id]: 1, [films[2].id]: 0 },
    });
  });

  it('looks nothing up until someone adds a service, and forgets members who leave', async () => {
    const lookup = vi.spyOn(provider, 'withProvider');
    expect(await getClubStreaming(clubId, films)).toEqual({ members: 3, sharing: 0, films: {} });
    expect(lookup).not.toHaveBeenCalled();

    await has(2, 'CA', ['netflix']);
    await streamsOn(0, 'CA', ['Netflix']);
    await db.update(clubMembers).set({ status: 'left' }).where(eq(clubMembers.userId, ids[2]));
    expect(await getClubStreaming(clubId, [films[0]])).toEqual({ members: 2, sharing: 0, films: {} });
    await db.update(clubMembers).set({ status: 'active' }).where(eq(clubMembers.userId, ids[2]));
  });

  it('leaves a film unchecked when TMDB is down', async () => {
    vi.spyOn(provider, 'withProvider').mockResolvedValue({ data: null, degraded: true } as never);
    await has(0, 'CA', ['netflix']);
    await streamsOn(0, 'CA', ['Netflix']);
    expect((await getClubStreaming(clubId, films)).films).toEqual({ [films[0].id]: 1 });
    expect((await getAvailabilityForMovies(films, 'CA')).size).toBe(1);
  });

  it('narrows Tonight to the services a member has', async () => {
    await db.insert(userMovieState).values(
      films.map(({ id }) => ({ userId: ids[0], movieId: id, inWatchlist: true, watchlistedAt: new Date() })),
    );
    await streamsOn(0, 'CA', ['Netflix']);
    await streamsOn(1, 'CA', ['Crave']);
    await streamsOn(2, 'CA', []);
    const tonight = async (services: string[]) =>
      (await getTonightRecommendations(ids[0], 'CA', { onlyAvailable: true, services })).items.map(({ movie }) => movie.id).sort();
    expect(await tonight([])).toEqual([films[0].id, films[1].id].sort());
    expect(await tonight(['netflix'])).toEqual([films[0].id]);
  });

  it('is erased with the account', async () => {
    await has(1, 'CA', ['netflix']);
    await deleteAccount(ids[1]);
    const [gone] = await db.select().from(users).where(eq(users.id, ids[1]));
    expect(gone).toMatchObject({ watchRegion: null, streamingServices: [] });
  });
});
