import { randomUUID } from 'node:crypto';

import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const request = vi.hoisted(() => ({
  ip: '203.0.113.1',
  cookies: new Map<string, string>(),
}));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-for': request.ip, 'user-agent': 'test' }),
  cookies: async () => ({
    get: (name: string) =>
      request.cookies.has(name) ? { value: request.cookies.get(name)! } : undefined,
    set: (name: string, value: string) => void request.cookies.set(name, value),
    delete: (name: string) => void request.cookies.delete(name),
  }),
}));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));

import { GET as searchFilms } from '@/app/api/search/films/route';
import {
  resolveReportAction,
  setUserRoleAction,
  toggleSuspensionAction,
} from '@/server/actions/admin';
import { deleteAccountAction, loginAction } from '@/server/actions/auth';
import { uploadImageAction } from '@/server/actions/media';
import { hashPassword } from '@/server/auth/password';
import { createSession } from '@/server/auth/session';
import { db } from '@/server/db';
import {
  clubDiscussionPosts,
  clubs,
  comments,
  credits,
  diaryEntries,
  mediaAssets,
  moderationActions,
  movies,
  people,
  rateLimits,
  reports,
  screenings,
  users,
  type Movie,
  type User,
} from '@/server/db/schema';
import { hasStoredCredits } from '@/server/movies/catalog';
import type { ProviderMovieDetail } from '@/server/movies/provider';
import { refreshOldFilms } from '@/server/movies/refresh';
import { resolveProfileAccess } from '@/server/privacy';
import { LIMITS } from '@/server/rate-limit';
import { resolveProfilePageAccess } from '@/server/reported-access';
import { createClub, getDiscussion } from '@/server/services/clubs';
import { getHomeFeed } from '@/server/services/feed';
import { getFilmReviews } from '@/server/services/film-page';
import { logFilm } from '@/server/services/films';
import { createList, getComments, getListDetail, getPopularLists } from '@/server/services/lists';

const suite = process.env.TEST_DATABASE_URL ? describe : describe.skip;
const tag = randomUUID().slice(0, 8);
const PASSWORD = 'correct horse battery';

const madeUsers: string[] = [];
const madeFilms: string[] = [];
const madeClubs: string[] = [];

let passwordHash = '';

async function makeUser(name: string, role: User['role'] = 'member'): Promise<User> {
  const [user] = await db
    .insert(users)
    .values({
      email: `${name}-${tag}@example.test`,
      username: `${name}_${tag}`,
      displayName: name,
      passwordHash,
      role,
    })
    .returning();
  madeUsers.push(user!.id);
  return user!;
}

async function makeFilm(title: string, values: Partial<typeof movies.$inferInsert> = {}): Promise<Movie> {
  const [film] = await db
    .insert(movies)
    .values({
      provider: 'tmdb',
      providerId: `${title}-${tag}`,
      slug: `${title}-${tag}`,
      title,
      year: 2000,
      ...values,
    })
    .returning();
  madeFilms.push(film!.id);
  return film!;
}

async function signInAs(user: User): Promise<void> {
  request.cookies.clear();
  await createSession(user.id);
}

async function reload(user: User): Promise<User> {
  const [row] = await db.select().from(users).where(eq(users.id, user.id));
  return row!;
}

const setSuspended = (user: User, suspended: boolean) =>
  db.update(users).set({ suspendedAt: suspended ? new Date() : null }).where(eq(users.id, user.id));

suite('safety', () => {
  let author: User;
  let reader: User;
  let moderator: User;
  let admin: User;
  let film: Movie;

  beforeAll(async () => {
    passwordHash = await hashPassword(PASSWORD);
    author = await makeUser('author');
    reader = await makeUser('reader');
    moderator = await makeUser('moderator', 'moderator');
    admin = await makeUser('admin', 'admin');
    film = await makeFilm('safety-film');
  });

  beforeEach(async () => {
    request.cookies.clear();
    await db.delete(rateLimits);
  });

  afterAll(async () => {
    if (madeClubs.length) await db.delete(clubs).where(inArray(clubs.id, madeClubs));
    await db.delete(moderationActions).where(inArray(moderationActions.actorUserId, madeUsers));
    await db.delete(users).where(inArray(users.id, madeUsers));
    await db.delete(movies).where(inArray(movies.id, madeFilms));
    await db.delete(rateLimits);
  });

  describe('sign-in limit', () => {
    const attempt = (identifier: string, password: string, address: number) => {
      request.ip = `198.51.100.${address}`;
      return loginAction({ identifier, password });
    };

    it('stops guesses at one account spread over many addresses', async () => {
      // Email and username count together.
      for (let i = 0; i < LIMITS.login_account.limit; i += 1) {
        const result = await attempt(i % 2 ? reader.email : reader.username, 'wrong password', i);
        expect(result).toMatchObject({ ok: false, code: 'validation_error' });
      }
      expect(await attempt(reader.email, PASSWORD, 200)).toMatchObject({ ok: false, code: 'rate_limited' });
      expect(await attempt(author.email, PASSWORD, 201)).toMatchObject({ ok: true });
    });

    it('treats a name nobody has the same way', async () => {
      const nobody = `nobody_${tag}`;
      for (let i = 0; i < LIMITS.login_account.limit; i += 1) await attempt(nobody, 'wrong password', i);
      expect(await attempt(nobody.toUpperCase(), 'wrong password', 200)).toMatchObject({ code: 'rate_limited' });
    });

    it('starts again after a successful sign-in', async () => {
      for (let i = 0; i < LIMITS.login_account.limit - 1; i += 1) await attempt(reader.email, 'wrong password', i);
      expect(await attempt(reader.email, PASSWORD, 100)).toMatchObject({ ok: true });
      expect(await attempt(reader.email, 'wrong password', 101)).toMatchObject({ code: 'validation_error' });
    });
  });

  it('keeps one visitor from using up search for the rest', async () => {
    const search = (ip: string) =>
      searchFilms(new Request('http://localhost/api/search/films?q=zz', { headers: { 'x-forwarded-for': ip } }));
    const windowMs = LIMITS.search.windowSeconds * 1000;
    const windowStart = new Date(Math.floor(Date.now() / windowMs) * windowMs);
    await db.insert(rateLimits).values({
      key: `search:203.0.113.9:${windowStart.getTime()}`,
      windowStart,
      count: LIMITS.search.limit,
    });
    expect((await search('203.0.113.9')).status).toBe(429);
    expect((await search('203.0.113.10')).status).toBe(200);
  });

  describe('suspending', () => {
    it('is refused to moderators for staff accounts, from both places', async () => {
      await signInAs(moderator);
      expect(await toggleSuspensionAction(admin.id, 'x')).toMatchObject({ ok: false, code: 'forbidden' });
      const [report] = await db
        .insert(reports)
        .values({ reporterId: reader.id, subjectType: 'user', subjectId: admin.id, subjectOwnerId: admin.id, category: 'other' })
        .returning();
      expect(
        await resolveReportAction({ reportId: report!.id, status: 'actioned', action: 'suspend_user' }),
      ).toMatchObject({ ok: false, code: 'forbidden' });
      expect((await reload(admin)).suspendedAt).toBeNull();
      const [after] = await db.select().from(reports).where(eq(reports.id, report!.id));
      expect(after!.status).toBe('open');
    });

    it('still works on members, and for admins on moderators', async () => {
      await signInAs(moderator);
      expect(await toggleSuspensionAction(reader.id, 'x')).toMatchObject({ ok: true, data: { suspended: true } });
      expect(await toggleSuspensionAction(reader.id, null)).toMatchObject({ ok: true, data: { suspended: false } });
      expect(await toggleSuspensionAction(moderator.id, 'x')).toMatchObject({ ok: false });
      await signInAs(admin);
      expect(await toggleSuspensionAction(moderator.id, 'x')).toMatchObject({ ok: true });
      expect(await toggleSuspensionAction(moderator.id, null)).toMatchObject({ ok: true });
      expect(await setUserRoleAction(admin.id, 'member')).toMatchObject({ ok: false });
    });
  });

  it("hides a suspended member's posts everywhere, and brings them back", async () => {
    await logFilm({
      userId: author.id, movieId: film.id, watchedDate: '2026-01-02', rating: 8, liked: true,
      reviewText: 'A review long enough to be listed among the popular ones.', containsSpoilers: false,
      visibility: 'public', tags: [],
    });
    const { id: listId } = await createList({
      userId: author.id, title: 'Public list', description: null, visibility: 'public', isRanked: false,
      movieIds: [film.id],
    });
    await db.insert(comments).values({ userId: author.id, subjectType: 'list', subjectId: listId, body: 'Hello' });
    const club = await createClub({
      ownerId: reader.id, name: `Safety ${tag}`, description: null, visibility: 'private',
      interests: [], imageAssetId: null,
    });
    madeClubs.push(club.id);
    const [screening] = await db.insert(screenings).values({
      clubId: club.id, movieId: film.id, scheduledAt: new Date(), status: 'completed', createdByUserId: reader.id,
    }).returning();
    const screeningId = screening!.id;
    await db.insert(clubDiscussionPosts).values({ clubId: club.id, screeningId, userId: author.id, body: 'In the club' });

    const viewer = { id: reader.id, role: 'member' as const };
    const seen = async (as: typeof viewer | null) => ({
      review: (await getFilmReviews(film.id, as)).length,
      list: await getListDetail(listId, as).then(() => 1, () => 0),
      comment: (await getComments('list', listId, as?.id ?? null)).length,
      feed: (await getHomeFeed(as, { scope: 'everyone' }))
        .filter((item) => item.actor.id === author.id).length > 0 ? 1 : 0,
      profile: Number((await resolveProfileAccess(await reload(author), as)).canView),
    });
    const all = { review: 1, list: 1, comment: 1, feed: 1, profile: 1 };
    const none = { review: 0, list: 0, comment: 0, feed: 0, profile: 0 };

    expect(await seen(viewer)).toEqual(all);
    await setSuspended(author, true);
    expect(await seen(viewer)).toEqual(none);
    expect(await seen(null)).toEqual(none);
    // Their own things stay visible to them.
    expect(await seen({ id: author.id, role: 'member' })).toMatchObject({ review: 1, list: 1, comment: 1, profile: 1 });
    expect((await getDiscussion(screeningId, reader.id))[0]).toMatchObject({ body: '', deletedAt: expect.any(Date) });
    expect((await getDiscussion(screeningId, author.id))[0]).toMatchObject({ body: 'In the club', deletedAt: null });
    expect((await getPopularLists(null, 50)).some((list) => list.id === listId)).toBe(false);

    await setSuspended(author, false);
    expect(await seen(viewer)).toEqual(all);
    expect((await getDiscussion(screeningId, reader.id))[0]!.body).toBe('In the club');
  });

  it('shows staff a private item only while it is reported, and records it', async () => {
    const { id: listId } = await createList({
      userId: author.id, title: 'Private list', description: null, visibility: 'private', isRanked: false,
      movieIds: [film.id],
    });
    const { entry } = await logFilm({
      userId: author.id, movieId: film.id, watchedDate: '2026-02-02', rating: 2, liked: false,
      reviewText: 'Private thoughts', containsSpoilers: false, visibility: 'private', tags: [],
    });
    const staff = { id: admin.id, role: 'admin' as const };
    const open = () => getListDetail(listId, staff).then(() => true, () => false);
    const views = () => db.select().from(moderationActions)
      .where(and(eq(moderationActions.action, 'view_reported'), eq(moderationActions.subjectId, listId)));
    const report = (reporterId: string) => db.insert(reports)
      .values({ reporterId, subjectType: 'list', subjectId: listId, subjectOwnerId: author.id, category: 'other' })
      .returning();

    expect(await open()).toBe(false);
    expect((await getFilmReviews(film.id, staff)).some((review) => review.id === entry.id)).toBe(false);

    // A report they filed themselves does not count.
    await report(admin.id);
    expect(await open()).toBe(false);
    expect(await views()).toHaveLength(0);

    const [real] = await report(reader.id);
    expect(await open()).toBe(true);
    expect(await views()).toEqual([
      expect.objectContaining({ actorUserId: admin.id, subjectType: 'list', reportId: real!.id }),
    ]);
    // The report opens nothing for ordinary members, nor anything else of theirs.
    await expect(getListDetail(listId, { id: reader.id, role: 'member' })).rejects.toThrow('private');
    expect((await getFilmReviews(film.id, staff)).some((review) => review.id === entry.id)).toBe(false);

    await db.update(reports).set({ status: 'dismissed' }).where(eq(reports.id, real!.id));
    expect(await open()).toBe(false);

    const hidden = { ...(await reload(author)), profileVisibility: 'private' as const };
    expect((await resolveProfilePageAccess(hidden, staff)).canView).toBe(false);
    expect((await resolveProfilePageAccess({ ...hidden, profileVisibility: 'public', suspendedAt: new Date() }, staff)).canView).toBe(true);
  });

  it('stores what an upload really is, and refuses files that are not pictures', async () => {
    await signInAs(reader);
    const gif = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([8, 0, 6, 0, 0, 0])]);
    const upload = (mime: string, data: Buffer) =>
      uploadImageAction({ kind: 'avatar', dataUrl: `data:${mime};base64,${data.toString('base64')}` });
    const stored = await upload('image/png', gif);
    if (!stored.ok) throw new Error(stored.error);
    const [asset] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, stored.data.assetId));
    expect(asset).toMatchObject({ mime: 'image/gif', width: 8, height: 6 });
    expect(await upload('image/png', Buffer.from('<html></html>'))).toMatchObject({ ok: false });
  });

  it('needs the password before deleting an account', async () => {
    const leaving = await makeUser('leaving');
    await signInAs(leaving);
    const confirmation = leaving.username;
    expect(await deleteAccountAction({ confirmation, password: '' })).toMatchObject({ ok: false });
    expect(await deleteAccountAction({ confirmation, password: 'wrong password' })).toMatchObject({
      ok: false, fields: { password: 'Incorrect password.' },
    });
    expect(await deleteAccountAction(confirmation)).toMatchObject({ ok: false });
    expect((await reload(leaving)).deletedAt).toBeNull();
    expect(await deleteAccountAction({ confirmation, password: PASSWORD })).toMatchObject({ ok: true });
    expect((await reload(leaving)).deletedAt).not.toBeNull();
  });

  describe('film refresh', () => {
    const old = new Date(Date.now() - 130 * 86_400_000);
    const detail = (film: Movie): ProviderMovieDetail => ({
      providerId: film.providerId, title: `${film.title} new`, originalTitle: null, releaseDate: '2000-01-01',
      year: 2000, overview: 'Fresh', posterPath: '/new.jpg', backdropPath: null, popularity: 1, voteAverage: 5,
      voteCount: 5, adult: false, genreIds: [], runtime: 99, tagline: null, imdbId: null, originalLanguage: 'en',
      status: 'Released', genres: [], similar: [],
      credits: [{ personProviderId: `p-${film.providerId}`, name: 'New Person', profilePath: null,
        knownForDepartment: 'Acting', kind: 'cast', character: 'Lead', department: null, job: null, order: 0 }],
    }) as unknown as ProviderMovieDetail;

    it('replaces old copies without counting that as somebody looking', async () => {
      const opened = await makeFilm('opened', { detailsFetchedAt: old, updatedAt: old, createdAt: old });
      const listed = await makeFilm('listed', { updatedAt: old, createdAt: old });
      const gone = await makeFilm('gone', { updatedAt: old, createdAt: old });
      const recent = await makeFilm('recent', { detailsFetchedAt: new Date(), createdAt: old });
      const [person] = await db.insert(people)
        .values({ provider: 'tmdb', providerId: `old-${tag}`, name: 'Old Person', slug: 'old' }).returning();
      await db.insert(credits).values({ movieId: opened.id, personId: person!.id, kind: 'cast', sortOrder: 0 });

      const byId = new Map([opened, listed].map((row) => [row.providerId, detail(row)]));
      const asked: string[] = [];
      const provider = {
        id: 'tmdb',
        getMovie: async (id: string) => { asked.push(id); return byId.get(id) ?? null; },
      };
      expect(await refreshOldFilms({ provider })).toEqual({ refreshed: 3, failed: 0, finished: true });
      expect(asked.sort()).toEqual([gone, listed, opened].map((row) => row.providerId).sort());
      expect(asked).not.toContain(recent.providerId);

      const rows = await db.select().from(movies).where(inArray(movies.id, [opened.id, listed.id, gone.id]));
      const now = new Map(rows.map((row) => [row.id, row]));
      expect(now.get(opened.id)).toMatchObject({ title: 'opened new', runtime: 99, updatedAt: old });
      expect(now.get(listed.id)).toMatchObject({ title: 'listed new', runtime: 99, updatedAt: old });
      expect(now.get(gone.id)).toMatchObject({ title: 'gone', updatedAt: old });
      const names = await db.select({ name: people.name }).from(credits)
        .innerJoin(people, eq(people.id, credits.personId)).where(eq(credits.movieId, opened.id));
      expect(names).toEqual([{ name: 'New Person' }]);
      // Films nobody opened stay small, and their page still knows cast is missing.
      expect(await hasStoredCredits(listed.id)).toBe(false);

      expect(await refreshOldFilms({ provider })).toMatchObject({ refreshed: 0, finished: true });
      await db.delete(people).where(inArray(people.providerId, [`old-${tag}`, `p-${opened.providerId}`]));
    });

    it('stops when TMDB is down, leaving the films due', async () => {
      const waiting = await makeFilm('waiting', { updatedAt: old, createdAt: old });
      const provider = { id: 'tmdb', getMovie: async () => { throw new Error('down'); } };
      expect(await refreshOldFilms({ provider })).toEqual({ refreshed: 0, failed: 1, finished: false });
      const [row] = await db.select().from(movies).where(eq(movies.id, waiting.id));
      expect(row!.detailsFetchedAt).toBeNull();
    });
  });

  it('keeps diary rows intact throughout', async () => {
    const rows = await db.select().from(diaryEntries).where(eq(diaryEntries.userId, author.id));
    expect(rows).toHaveLength(2);
  });
});
