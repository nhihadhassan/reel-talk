import { randomUUID, scryptSync } from 'node:crypto';

import { eq, inArray, like, or, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const request = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
  later: [] as Promise<unknown>[],
  mail: [] as { to: string; subject: string; text: string }[],
}));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.9', 'user-agent': 'test' }),
  cookies: async () => ({
    get: (name: string) =>
      request.cookies.has(name) ? { value: request.cookies.get(name)! } : undefined,
    set: (name: string, value: string) => void request.cookies.set(name, value),
    delete: (name: string) => void request.cookies.delete(name),
  }),
}));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void request.later.push(Promise.resolve(work())),
}));
vi.mock('@/server/email/transport', () => ({
  mailTransport: () => ({
    id: 'test',
    send: async (email: { to: string; subject: string; text: string }) => {
      request.mail.push(email);
      return { ok: true, providerMessageId: null };
    },
  }),
}));

import {
  changeEmailAction,
  changePasswordAction,
  confirmEmailAction,
  resendEmailLinkAction,
} from '@/server/actions/account';
import { deleteAccountAction, loginAction, resetPasswordAction, signupAction } from '@/server/actions/auth';
import { hashPassword } from '@/server/auth/password';
import { createResetToken } from '@/server/auth/reset-token';
import { createSession, getCurrentUser } from '@/server/auth/session';
import { db } from '@/server/db';
import {
  clubDiscussionPosts,
  clubMembers,
  clubs,
  comments,
  diaryEntries,
  emailDeliveries,
  follows,
  lists,
  mediaAssets,
  movies,
  notifications,
  rateLimits,
  reports,
  screenings,
  sessions,
  userMovieState,
  users,
  type User,
} from '@/server/db/schema';
import { queueClubEmail } from '@/server/email/queue';
import { createClub, getDiscussion } from '@/server/services/clubs';
import { logFilm } from '@/server/services/films';
import { createList } from '@/server/services/lists';
import { claimSignUpPlace } from '@/server/sign-ups';

const suite = process.env.TEST_DATABASE_URL ? describe : describe.skip;
const tag = randomUUID().slice(0, 6);
const PASSWORD = 'correct horse battery';
let passwordHash = '';
let number = 0;

async function makeUser(name: string, values: Partial<typeof users.$inferInsert> = {}): Promise<User> {
  const id = `${name}${++number}_${tag}`;
  const [user] = await db
    .insert(users)
    .values({ email: `${id}@example.test`, username: id, displayName: name, passwordHash, ...values })
    .returning();
  return user!;
}
async function signInAs(user: User) {
  request.cookies.clear();
  await createSession(user.id);
}
async function reload(user: User) {
  const [row] = await db.select().from(users).where(eq(users.id, user.id));
  return row!;
}
async function settle() {
  await Promise.all(request.later.splice(0));
}
const lastToken = () => /#token=(\S+)/.exec(request.mail.at(-1)!.text)![1]!;
const signUp = (name: string) =>
  signupAction({ email: `${name}_${tag}@example.test`, username: `${name}_${tag}`, displayName: name, password: PASSWORD });

const newClub = (ownerId: string, name: string) =>
  createClub({ ownerId, name: `${name} ${tag}`, description: null, visibility: 'private', interests: [], imageAssetId: null });

suite('accounts', () => {
  beforeAll(async () => {
    passwordHash = await hashPassword(PASSWORD);
  });
  beforeEach(async () => {
    vi.unstubAllEnvs();
    // The test database keeps accounts from other suites, so start from plenty of room.
    vi.stubEnv('SIGNUP_LIMIT', '100000');
    request.cookies.clear();
    request.mail.length = 0;
    await db.delete(rateLimits);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    const mine = db.select({ id: users.id }).from(users)
      .where(or(like(users.username, `%${tag}`), like(users.displayName, 'Deleted account')));
    await db.delete(clubs).where(inArray(clubs.ownerId, mine));
    await db.delete(users).where(like(users.username, `%${tag}`));
    await db.delete(movies).where(like(movies.providerId, `%${tag}`));
  });

  describe('confirming an email', () => {
    it('sends a link at sign-up that works only for that signed-in account', async () => {
      expect(await signUp('fresh')).toMatchObject({ ok: true });
      await settle();
      expect(request.mail).toHaveLength(1);
      const token = lastToken();
      const fresh = (await getCurrentUser())!;
      expect(fresh.emailVerifiedAt).toBeNull();

      request.cookies.clear();
      expect(await confirmEmailAction(token)).toMatchObject({ ok: false });
      await signInAs(await makeUser('stranger'));
      expect(await confirmEmailAction(token)).toMatchObject({ ok: false });
      expect((await reload(fresh)).emailVerifiedAt).toBeNull();

      await signInAs(fresh);
      expect(await confirmEmailAction(token)).toMatchObject({ ok: true });
      expect((await reload(fresh)).emailVerifiedAt).not.toBeNull();
      expect(await resendEmailLinkAction()).toMatchObject({ ok: false });
    });

    it('limits how many links one member can send', async () => {
      await signInAs(await makeUser('eager'));
      for (let i = 0; i < 5; i++) expect(await resendEmailLinkAction()).toMatchObject({ ok: true });
      expect(await resendEmailLinkAction()).toMatchObject({ ok: false });
      expect(request.mail).toHaveLength(5);
    });

    it('counts a password reset as proof, since the link came by email', async () => {
      const user = await makeUser('forgetful');
      expect(await resetPasswordAction({ token: createResetToken(user), password: 'a new long password' }))
        .toMatchObject({ ok: true });
      expect((await reload(user)).emailVerifiedAt).not.toBeNull();
    });

    it('sends club mail to original and confirmed members, not to new unconfirmed ones', async () => {
      const old = await makeUser('old', { createdAt: new Date('2026-08-01') });
      const later = new Date('2026-12-30');
      const confirmed = await makeUser('sure', { createdAt: later, emailVerifiedAt: later });
      const unconfirmed = await makeUser('unsure', { createdAt: later });
      const club = await newClub(old.id, 'Mail');
      await db.insert(clubMembers).values([confirmed, unconfirmed].map((u) => ({ clubId: club.id, userId: u.id })));
      await queueClubEmail(club.id, 'wheel_winner', 'x', () => ({}));
      const sent = await db.select({ id: emailDeliveries.userId }).from(emailDeliveries)
        .where(inArray(emailDeliveries.userId, [old.id, confirmed.id, unconfirmed.id]));
      expect(sent.map((row) => row.id).sort()).toEqual([old.id, confirmed.id].sort());
    });
  });

  describe('changing details', () => {
    it('changes the email only once the new address is confirmed, and tells the old one', async () => {
      const user = await makeUser('mover');
      const next = `Moved_${tag}@example.test`;
      await signInAs(user);
      expect(await changeEmailAction({ email: next, password: 'wrong' })).toMatchObject({ ok: false });
      expect(await changeEmailAction({ email: user.email.toUpperCase(), password: PASSWORD })).toMatchObject({ ok: false });
      expect(request.mail).toHaveLength(0);
      expect(await changeEmailAction({ email: next, password: PASSWORD })).toMatchObject({ ok: true });
      expect(request.mail.at(-1)!.to).toBe(next);
      expect((await reload(user)).email).toBe(user.email);

      const token = lastToken();
      expect(await confirmEmailAction(token)).toMatchObject({ ok: true, data: { email: next } });
      await settle();
      expect(await reload(user)).toMatchObject({ email: next });
      expect(request.mail.at(-1)!.to).toBe(user.email);
      expect(await confirmEmailAction(token)).toMatchObject({ ok: false });
    });

    it('will not take an address another account uses, even if it is claimed in between', async () => {
      const user = await makeUser('first');
      const other = await makeUser('second');
      await signInAs(user);
      expect(await changeEmailAction({ email: other.email, password: PASSWORD })).toMatchObject({ ok: false });
      const wanted = `wanted_${tag}@example.test`;
      expect(await changeEmailAction({ email: wanted, password: PASSWORD })).toMatchObject({ ok: true });
      await makeUser('quick', { email: wanted });
      expect(await confirmEmailAction(lastToken())).toMatchObject({ ok: false });
      expect((await reload(user)).email).toBe(user.email);
    });

    it('changes the password, signs out other devices and stops waiting links', async () => {
      const user = await makeUser('careful');
      await createSession(user.id);
      await signInAs(user);
      expect(await changeEmailAction({ email: `c_${tag}@example.test`, password: PASSWORD })).toMatchObject({ ok: true });
      const token = lastToken();
      const newPassword = 'another long password';
      expect(await changePasswordAction({ password: 'wrong', newPassword })).toMatchObject({ ok: false });
      expect(await changePasswordAction({ password: PASSWORD, newPassword: 'short' })).toMatchObject({ ok: false });
      expect(await changePasswordAction({ password: PASSWORD, newPassword })).toMatchObject({ ok: true });
      await settle();
      expect(request.mail.at(-1)!.to).toBe(user.email);
      expect(await db.select().from(sessions).where(eq(sessions.userId, user.id))).toHaveLength(1);
      expect((await getCurrentUser())?.id).toBe(user.id);
      expect(await confirmEmailAction(token)).toMatchObject({ ok: false });
      expect(await loginAction({ identifier: user.username, password: PASSWORD })).toMatchObject({ ok: false });
      expect(await loginAction({ identifier: user.username, password: newPassword })).toMatchObject({ ok: true });
    });

    it('re-saves an older password when its owner signs in', async () => {
      const salt = Buffer.from('0123456789abcdef');
      const hash = scryptSync(PASSWORD, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 2 ** 27 });
      const old = `scrypt$32768$8$1$${salt.toString('base64')}$${hash.toString('base64')}`;
      const user = await makeUser('longtime', { passwordHash: old });
      expect(await loginAction({ identifier: user.username, password: 'wrong' })).toMatchObject({ ok: false });
      expect((await reload(user)).passwordHash).toBe(old);
      expect(await loginAction({ identifier: user.username, password: PASSWORD })).toMatchObject({ ok: true });
      expect((await reload(user)).passwordHash).toMatch(/^scrypt:32768:8:1\$/);
      expect(await loginAction({ identifier: user.username, password: PASSWORD })).toMatchObject({ ok: true });
    });
  });

  describe('sign-up limit', () => {
    it('closes with the switch, and existing members still sign in', async () => {
      const member = await makeUser('member');
      vi.stubEnv('SIGNUPS_CLOSED', 'true');
      expect(await signUp('late')).toMatchObject({ ok: false });
      expect(await loginAction({ identifier: member.username, password: PASSWORD })).toMatchObject({ ok: true });
    });

    it('gives the last place to only one of two people at once', async () => {
      const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(users)
        .where(sql`${users.createdAt} >= '2026-12-27' and ${users.deletedAt} is null`);
      vi.stubEnv('SIGNUP_LIMIT', String(row!.n + 1));
      // A second connection, as another server would have. It takes the last
      // place but has not finished yet when this sign-up arrives.
      const other = postgres(process.env.DATABASE_URL!, { ssl: 'require', max: 1, onnotice: () => {} });
      try {
        let second: ReturnType<typeof signUp>;
        await drizzle(other).transaction(async (tx) => {
          await claimSignUpPlace(tx as never);
          await tx.insert(users).values({
            email: `racea_${tag}@example.test`, username: `racea_${tag}`, displayName: 'a', passwordHash,
          });
          second = signUp('raceb');
          await new Promise((resolve) => setTimeout(resolve, 500));
        });
        expect(await second!).toMatchObject({ ok: false });
      } finally {
        await other.end();
      }
    });
  });

  it('erases what a deleted member wrote, and leaves everybody else whole', async () => {
    const leaver = await makeUser('leaver', { bio: 'about me' });
    const friend = await makeUser('friend');
    const helper = await makeUser('helper');
    const [film] = await db.insert(movies)
      .values({ provider: 'tmdb', providerId: `film-${tag}`, slug: `film-${tag}`, title: 'Film', year: 2000 }).returning();
    const movieId = film!.id;
    const shown = { liked: false, containsSpoilers: false, tags: [], visibility: 'public' as const, watchedDate: '2026-12-01' };
    await logFilm({ ...shown, userId: leaver.id, movieId, rating: 8, liked: true, reviewText: 'my words' });
    await logFilm({ ...shown, userId: friend.id, movieId, rating: 6, reviewText: 'their words' });
    const myEntry = (await db.select().from(diaryEntries).where(eq(diaryEntries.userId, leaver.id)))[0]!;
    const theirEntry = (await db.select().from(diaryEntries).where(eq(diaryEntries.userId, friend.id)))[0]!;
    await createList({ userId: leaver.id, title: 'My list', description: null, visibility: 'public', isRanked: false, movieIds: [movieId] });

    await db.insert(comments).values([
      { userId: leaver.id, subjectType: 'review', subjectId: theirEntry.id, body: 'my comment' },
      { userId: friend.id, subjectType: 'review', subjectId: myEntry.id, body: 'on theirs' },
      { userId: helper.id, subjectType: 'review', subjectId: theirEntry.id, body: 'stays' },
    ]);
    await db.update(diaryEntries).set({ commentCount: 2 }).where(eq(diaryEntries.id, theirEntry.id));
    await db.insert(follows).values({ followerId: leaver.id, followingId: friend.id });
    await db.update(users).set({ followerCount: 1 }).where(eq(users.id, friend.id));
    await db.insert(notifications).values({ userId: friend.id, actorId: leaver.id, type: 'new_follower', url: '/', body: 'leaver followed you' });

    const shared = await newClub(leaver.id, 'Shared');
    const alone = await newClub(leaver.id, 'Alone');
    await db.insert(clubMembers).values([
      { clubId: shared.id, userId: friend.id, joinedAt: new Date('2026-01-01') },
      { clubId: shared.id, userId: helper.id, role: 'admin' },
    ]);
    await db.update(clubs).set({ memberCount: 3 }).where(eq(clubs.id, shared.id));
    const picture = { kind: 'club_image' as const, mime: 'image/png', width: 1, height: 1, byteSize: 1, checksum: 'x', data: Buffer.from('x') };
    const [cover, avatar] = await db.insert(mediaAssets)
      .values([{ ...picture, ownerUserId: leaver.id }, { ...picture, kind: 'avatar', ownerUserId: leaver.id }]).returning();
    await db.update(clubs).set({ imageAssetId: cover!.id }).where(eq(clubs.id, shared.id));
    await db.update(users).set({ avatarAssetId: avatar!.id }).where(eq(users.id, leaver.id));
    const [screening] = await db.insert(screenings)
      .values({ clubId: shared.id, movieId, scheduledAt: new Date(), status: 'completed', createdByUserId: leaver.id }).returning();
    await db.insert(clubDiscussionPosts).values([
      { clubId: shared.id, screeningId: screening!.id, userId: leaver.id, body: 'my message' },
      { clubId: shared.id, screeningId: screening!.id, userId: friend.id, body: 'their message' },
    ]);
    await db.insert(reports).values({
      reporterId: friend.id, subjectType: 'review', subjectId: myEntry.id, subjectOwnerId: leaver.id,
      category: 'other', snapshot: { text: 'kept' },
    });

    await signInAs(leaver);
    expect(await deleteAccountAction({ confirmation: leaver.username, password: PASSWORD })).toMatchObject({ ok: true });

    const gone = await reload(leaver);
    expect(gone).toMatchObject({ displayName: 'Deleted account', bio: null, avatarAssetId: null, passwordHash: 'deleted' });
    expect(gone.email).not.toContain(tag);
    for (const [table, column] of [
      [diaryEntries, diaryEntries.userId], [lists, lists.userId], [comments, comments.userId],
      [userMovieState, userMovieState.userId], [sessions, sessions.userId], [follows, follows.followerId],
      [notifications, notifications.actorId], [emailDeliveries, emailDeliveries.userId],
    ] as const) {
      expect(await db.select({ one: sql`1` }).from(table as never).where(eq(column as never, leaver.id))).toHaveLength(0);
    }

    // The words are gone from the database itself, not only from the page.
    const posts = await db.select().from(clubDiscussionPosts).where(eq(clubDiscussionPosts.clubId, shared.id));
    expect(posts.map((post) => post.body).sort()).toEqual(['', 'their message']);
    expect((await getDiscussion(screening!.id, friend.id)).find((post) => post.author.id === leaver.id)?.author.displayName).toBe('Deleted account');

    // Clubs: the admin takes over before the longer-standing member; an unshared club goes.
    expect((await db.select().from(clubs).where(eq(clubs.id, shared.id)))[0]).toMatchObject({
      ownerId: helper.id, memberCount: 2, imageAssetId: cover!.id, deletedAt: null,
    });
    expect(await db.select().from(clubs).where(eq(clubs.id, alone.id))).toHaveLength(0);
    expect((await db.select({ id: mediaAssets.id }).from(mediaAssets).where(eq(mediaAssets.ownerUserId, leaver.id)))).toEqual([{ id: cover!.id }]);

    // Everybody else's work and totals.
    expect((await db.select().from(movies).where(eq(movies.id, movieId)))[0]).toMatchObject({
      ratingCount: 1, ratingSum: 6, logCount: 1, watchCount: 1, likeCount: 0,
    });
    expect((await db.select().from(diaryEntries).where(eq(diaryEntries.id, theirEntry.id)))[0]).toMatchObject({ reviewText: 'their words', commentCount: 1 });
    expect((await db.select().from(comments).where(eq(comments.subjectId, theirEntry.id))).map((row) => row.body)).toEqual(['stays']);
    expect((await reload(friend)).followerCount).toBe(0);
    expect((await db.select().from(reports).where(eq(reports.subjectId, myEntry.id)))[0]?.snapshot).toEqual({ text: 'kept' });
    expect(await loginAction({ identifier: leaver.email, password: PASSWORD })).toMatchObject({ ok: false });
  });
});
