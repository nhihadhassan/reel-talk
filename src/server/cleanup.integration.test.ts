import { randomUUID } from 'node:crypto';

import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/server/db';
import { clubDiscussionPosts, clubs, credits, mediaAssets, movies, people, reports, users } from '@/server/db/schema';
import { prunePictures } from '@/server/media-cleanup';
import { hasStoredCredits } from '@/server/movies/catalog';
import { pruneCatalogue } from '@/server/movies/cleanup';
import { createClub } from '@/server/services/clubs';
import { updateFilmState } from '@/server/services/films';

const suite = process.env.TEST_DATABASE_URL ? describe : describe.skip;
const tag = randomUUID().slice(0, 8);
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

suite('daily cleanup', () => {
  let ids: string[] = [];
  let clubId = '';
  const pictures: string[] = [];
  const films: string[] = [];

  beforeAll(async () => {
    ids = (
      await db
        .insert(users)
        .values(['a', 'b'].map((n) => ({ email: `clean-${n}-${tag}@example.test`, username: `clean_${n}_${tag}`, displayName: n, passwordHash: 'x' })))
        .returning({ id: users.id })
    ).map(({ id }) => id);
    const made = await createClub({
      ownerId: ids[0]!, name: `Clean ${tag}`, description: null, visibility: 'private', imageAssetId: null,
    } as Parameters<typeof createClub>[0]);
    clubId = made.id;
  });
  afterAll(async () => {
    if (films.length) await db.delete(movies).where(inArray(movies.id, films));
    await db.delete(people).where(eq(people.provider, `clean-${tag}`));
    if (clubId) await db.delete(clubs).where(eq(clubs.id, clubId));
    if (ids.length) await db.delete(users).where(inArray(users.id, ids));
    if (pictures.length) await db.delete(mediaAssets).where(inArray(mediaAssets.id, pictures));
  });

  const picture = async (age = 8) => {
    const [row] = await db
      .insert(mediaAssets)
      .values({
        ownerUserId: ids[0], kind: 'avatar', mime: 'image/png', width: 1, height: 1, byteSize: 1,
        checksum: 'x', data: Buffer.from([1]), createdAt: daysAgo(age),
      })
      .returning({ id: mediaAssets.id });
    pictures.push(row!.id);
    return row!.id;
  };
  const left = async () =>
    new Set((await db.select({ id: mediaAssets.id }).from(mediaAssets).where(inArray(mediaAssets.id, pictures))).map(({ id }) => id));

  it('deletes only old pictures that nothing shows', async () => {
    const [unused, fresh, avatar, cover, posted, removedPost, reported] = [
      await picture(), await picture(6), await picture(), await picture(), await picture(), await picture(), await picture(),
    ];
    await db.update(users).set({ avatarAssetId: avatar }).where(eq(users.id, ids[0]!));
    await db.update(clubs).set({ imageAssetId: cover }).where(eq(clubs.id, clubId));
    await db.insert(clubDiscussionPosts).values([
      { clubId, userId: ids[0]!, body: `Look at this\n[[image:${posted.toUpperCase()}]]` },
      { clubId, userId: ids[0]!, body: `[[image:${removedPost}]]`, deletedAt: new Date() },
    ]);
    await db.insert(reports).values({
      reporterId: ids[1]!, subjectType: 'club_post', subjectId: randomUUID(), category: 'other',
      snapshot: { body: `[[image:${reported}]]` },
    });

    await prunePictures();
    expect(await left()).toEqual(new Set([fresh, avatar, cover, posted, removedPost, reported]));

    // Replaced: the old one goes, the new one stays.
    const next = await picture();
    await db.update(users).set({ avatarAssetId: next }).where(eq(users.id, ids[0]!));
    await prunePictures();
    const now = await left();
    expect(now.has(avatar)).toBe(false);
    expect(now.has(next)).toBe(true);
    expect(now.has(unused)).toBe(false);
  });

  it('leaves a picture that is being put to use at the same moment', async () => {
    const id = await picture();
    let cleanup: Promise<unknown> = Promise.resolve();
    await db.transaction(async (tx) => {
      await tx.update(users).set({ avatarAssetId: id }).where(eq(users.id, ids[1]!));
      cleanup = prunePictures();
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    await cleanup;
    expect((await left()).has(id)).toBe(true);
  });

  const film = async (name: string, fetched: number, shown = 0) => {
    const [row] = await db
      .insert(movies)
      .values({
        provider: 'tmdb', providerId: `clean-${tag}-${name}`, slug: `clean-${tag}-${name}`, title: name, year: 1950,
        createdAt: daysAgo(fetched), updatedAt: daysAgo(shown), detailsFetchedAt: daysAgo(fetched),
      })
      .returning({ id: movies.id });
    films.push(row!.id);
    const [person] = await db
      .insert(people)
      .values({ provider: `clean-${tag}`, providerId: name, name, slug: `clean-${tag}-${name}`, createdAt: daysAgo(fetched) })
      .returning({ id: people.id });
    await db.insert(credits).values({ movieId: row!.id, personId: person!.id, kind: 'cast' });
    return row!.id;
  };
  const fetchedDaysAgo = async (id: string) => {
    const [row] = await db.select({ at: movies.detailsFetchedAt }).from(movies).where(eq(movies.id, id));
    return Math.round((Date.now() - row!.at!.getTime()) / 86_400_000);
  };

  it('clears cast and crew only for films no member uses, and has them fetched again', async () => {
    // Shown today, as a search engine would keep it.
    const unused = await film('unused', 8);
    const veryOld = await film('very-old', 100);
    const fresh = await film('fresh', 6);
    const used = await film('used', 100);
    await updateFilmState(ids[0]!, used, { inWatchlist: true });

    const result = await pruneCatalogue();
    expect(result.finished).toBe(true);
    expect(result.trimmed).toBeGreaterThanOrEqual(2);
    expect(await hasStoredCredits(unused)).toBe(false);
    expect(await hasStoredCredits(veryOld)).toBe(false);
    expect(await hasStoredCredits(fresh)).toBe(true);
    expect(await hasStoredCredits(used)).toBe(true);

    // Old enough for the next visit to fetch it, and never made to look newer.
    expect(await fetchedDaysAgo(unused)).toBe(30);
    expect(await fetchedDaysAgo(veryOld)).toBe(100);
    expect(await fetchedDaysAgo(used)).toBe(100);
    const names = await db.select({ name: people.name }).from(people).where(eq(people.provider, `clean-${tag}`));
    expect(names.map(({ name }) => name).sort()).toEqual(['fresh', 'used']);
  }, 60_000);

  it('leaves the cast of a film that is being saved at the same moment', async () => {
    const id = await film('race', 8);
    let cleanup: Promise<unknown> = Promise.resolve();
    await db.transaction(async (tx) => {
      await updateFilmState(ids[0]!, id, { inWatchlist: true }, { tx });
      cleanup = pruneCatalogue();
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    await cleanup;
    expect(await hasStoredCredits(id)).toBe(true);
  }, 60_000);
});
