import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import https from 'node:https';

import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const request = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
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

import { cancelScreeningAction, updateScreeningAction } from '@/server/actions/clubs';
import { saveDeviceAction } from '@/server/actions/reminders';
import {
  createSession,
  destroyAllSessions,
  destroyCurrentSession,
  pruneExpiredSessions,
} from '@/server/auth/session';
import { db } from '@/server/db';
import {
  clubMembers,
  clubs,
  movies,
  notifications,
  pushSubscriptions,
  selectionRounds,
  sessions,
  users,
  type Club,
  type User,
} from '@/server/db/schema';
import { deleteAccount } from '@/server/services/account-deletion';
import {
  castVote,
  createClub,
  dispatchScreeningReminders,
  joinClubByCode,
  nominate,
  openVoting,
  getRoundNominations,
  scheduleScreening,
  setRsvp,
  startRound,
} from '@/server/services/clubs';
import { dispatchDeadlineReminders } from '@/server/services/deadline-reminders';
import { notifyClub } from '@/server/services/notifications';
import {
  flushPushQueue,
  pushPublicKey,
  saveDevice,
  sendPush,
  sendTestPush,
  type Delivery,
  type Device,
  type PushMessage,
} from '@/server/services/push';

const suite = process.env.TEST_DATABASE_URL ? describe : describe.skip;
const tag = randomUUID().slice(0, 8);
const HOUR = 60 * 60 * 1000;

function device(): Device {
  const pair = createECDH('prime256v1');
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`,
    p256dh: pair.generateKeys().toString('base64url'),
    auth: randomBytes(16).toString('base64url'),
  };
}

suite('reminders on phones', () => {
  let members: User[];
  let films: string[];
  let club: Club;
  let phones: Device[];
  let sent: { who: string; message: PushMessage }[];
  let answer: (device: Device) => Delivery;

  const send = async (to: Device, message: PushMessage): Promise<Delivery> => {
    const delivery = answer(to);
    if (delivery === 'sent') {
      const owner = phones.findIndex((phone) => phone.endpoint === to.endpoint);
      sent.push({ who: members[owner].displayName, message });
    }
    return delivery;
  };
  const buzzed = async () => {
    sent = [];
    await flushPushQueue(send);
    return sent.map(({ who }) => who).sort();
  };
  const devicesOf = (user: User) =>
    db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, user.id));
  const signInAs = async (user: User) => {
    request.cookies.clear();
    await createSession(user.id);
  };

  beforeAll(async () => {
    films = (
      await db
        .insert(movies)
        .values(
          ['Alder', 'Birch', 'Cedar'].map((title) => ({
            title: `${title} ${tag}`,
            slug: `${title.toLowerCase()}-${tag}`,
            provider: 'offline',
            providerId: `${title}-${tag}`,
          })),
        )
        .returning({ id: movies.id })
    ).map((row) => row.id);
  });

  beforeEach(async () => {
    const run = randomUUID().slice(0, 8);
    members = await db
      .insert(users)
      .values(
        ['ann', 'ben', 'cat'].map((name) => ({
          email: `${name}-${run}@example.test`,
          username: `${name}_${run}`,
          displayName: name,
          passwordHash: tag,
        })),
      )
      .returning();
    const created = await createClub({
      ownerId: members[0].id,
      name: `Reminders ${run}`,
      description: null,
      visibility: 'private',
      interests: [],
      imageAssetId: null,
    });
    [club] = await db.select().from(clubs).where(eq(clubs.id, created.id));
    for (const member of members.slice(1)) await joinClubByCode(club.inviteCode, member.id);
    phones = members.map(device);
    for (const [index, member] of members.entries()) await saveDevice(member.id, null, phones[index]);
    await db.update(notifications).set({ pushQueuedAt: null });
    answer = () => 'sent';
  });

  afterAll(async () => {
    const people = await db.select({ id: users.id }).from(users).where(eq(users.passwordHash, tag));
    const ids = people.map((row) => row.id);
    if (ids.length) {
      await db.delete(clubs).where(inArray(clubs.ownerId, ids));
      await db.delete(users).where(inArray(users.id, ids));
    }
    await db.delete(movies).where(inArray(movies.id, films));
  });

  const votingOpened = () =>
    notifyClub(club.id, {
      actorId: members[0].id,
      type: 'club_voting_opened',
      url: `/club/${club.slug}`,
      body: 'Voting is open',
      dedupeKey: `voting:${club.id}`,
    });

  it('reaches everyone else once, even when two senders run together', async () => {
    await votingOpened();
    await votingOpened();
    sent = [];
    await Promise.all([flushPushQueue(send), flushPushQueue(send)]);
    expect(sent.map(({ who }) => who).sort()).toEqual(['ben', 'cat']);
    expect(sent[0].message).toMatchObject({ title: 'Time to vote', body: 'Voting is open', url: `/club/${club.slug}` });
    expect(await buzzed()).toEqual([]);
  });

  it('respects a muted club, a switched-off kind and a suspended account', async () => {
    await db
      .update(clubMembers)
      .set({ notificationsMuted: true })
      .where(and(eq(clubMembers.clubId, club.id), eq(clubMembers.userId, members[1].id)));
    await db.update(users).set({ pushPicksAndVoting: false }).where(eq(users.id, members[2].id));
    await votingOpened();
    expect(await buzzed()).toEqual([]);

    await notifyClub(club.id, { type: 'club_winner_selected', url: '/', body: 'x' });
    await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, members[0].id));
    expect(await buzzed()).toEqual(['cat']);
  });

  it('leaves quieter news, read news and old news in the app', async () => {
    await notifyClub(club.id, { type: 'club_member_joined', url: '/', body: 'x' });
    expect(await buzzed()).toEqual([]);

    await votingOpened();
    const mine = (user: User) => and(eq(notifications.userId, user.id), eq(notifications.type, 'club_voting_opened'));
    await db.update(notifications).set({ readAt: new Date() }).where(mine(members[1]));
    await db.update(notifications).set({ createdAt: new Date(Date.now() - 7 * HOUR) }).where(mine(members[2]));
    expect(await buzzed()).toEqual([]);
  });

  it('forgets a device that is gone and keeps one that only failed', async () => {
    answer = (to) => (to.endpoint === phones[1].endpoint ? 'gone' : 'failed');
    await votingOpened();
    expect(await flushPushQueue(send)).toEqual({ sent: 0, failed: 1, removed: 1 });
    expect(await devicesOf(members[1])).toHaveLength(0);
    expect(await devicesOf(members[2])).toHaveLength(1);
  });

  it('asks only people who still owe a pick or a vote, once per deadline', async () => {
    const round = await startRound({
      clubId: club.id,
      userId: members[0].id,
      title: null,
      mode: 'vote',
      nominationLimitPerMember: 1,
      nominationsCloseAt: new Date(Date.now() + 5 * HOUR),
      votingCloseAt: new Date(Date.now() + 48 * HOUR),
    });
    const pick = (index: number) =>
      nominate({ roundId: round.id, userId: members[index].id, movieId: films[index], pitch: null });
    await pick(0);
    await dispatchDeadlineReminders();
    expect(await buzzed()).toEqual(['ben', 'cat']);
    expect(sent[0].message.body).toMatch(/waiting for your pick\. Picks close/);
    await dispatchDeadlineReminders();
    expect(await buzzed()).toEqual([]);

    await pick(1);
    await pick(2);
    await openVoting(round.id, members[0].id);
    await dispatchDeadlineReminders();
    expect(await buzzed()).toEqual([]);

    const closes = (hours: number) =>
      db
        .update(selectionRounds)
        .set({ votingCloseAt: new Date(Date.now() + hours * HOUR) })
        .where(eq(selectionRounds.id, round.id));
    const { nominations: ballot } = await getRoundNominations(round.id, members[0].id);
    await castVote(round.id, members[0].id, [ballot[0].id]);
    await closes(10);
    await dispatchDeadlineReminders();
    expect(await buzzed()).toEqual(['ben', 'cat']);
    expect(sent[0].message.title).toBe('Last call to vote');
    await closes(20);
    await castVote(round.id, members[1].id, [ballot[0].id]);
    await dispatchDeadlineReminders();
    expect(await buzzed()).toEqual(['cat']);
  });

  it('reminds people of a movie night, tells them when it moves, and skips who cannot come', async () => {
    const night = await scheduleScreening({
      clubId: club.id,
      userId: members[0].id,
      movieId: films[0],
      roundId: null,
      scheduledAt: new Date(Date.now() + 8 * HOUR),
      location: null,
      watchLink: null,
      notes: null,
    });
    await setRsvp(night.id, members[2].id, 'cant');
    await dispatchScreeningReminders();
    expect(await buzzed()).toEqual(['ann', 'ben']);
    expect(sent[0].message).toMatchObject({ title: 'Movie night is coming up' });
    await dispatchScreeningReminders();
    expect(await buzzed()).toEqual([]);

    await signInAs(members[0]);
    const change = { screeningId: night.id, clubSlug: club.slug };
    const moved = new Date(Date.now() + 9 * HOUR).toISOString();
    expect(await updateScreeningAction({ ...change, scheduledAt: moved })).toMatchObject({ ok: true });
    expect(await buzzed()).toEqual(['ben', 'cat']);
    expect(sent[0].message.body).toContain('moved to');
    // Saving the form again without a new time is not news.
    await updateScreeningAction({ ...change, scheduledAt: moved, notes: 'Bring snacks' });
    expect(await buzzed()).toEqual([]);
    await dispatchScreeningReminders();
    expect(await buzzed()).toEqual(['ann', 'ben']);

    expect(await cancelScreeningAction(night.id, club.slug)).toMatchObject({ ok: true });
    expect(await buzzed()).toEqual(['ben', 'cat']);
    expect(sent[0].message.body).toContain('was cancelled');
  });

  it('stops when somebody signs out, but not when a sign-in runs out', async () => {
    const [ann] = members;
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, ann.id));
    await signInAs(ann);
    expect(await saveDeviceAction(device())).toMatchObject({ ok: true });
    await db.update(sessions).set({ expiresAt: new Date(Date.now() - HOUR) }).where(eq(sessions.userId, ann.id));
    await pruneExpiredSessions();
    expect(await devicesOf(ann)).toMatchObject([{ sessionId: null }]);

    await signInAs(ann);
    const second = device();
    await saveDeviceAction(second);
    expect(await devicesOf(ann)).toHaveLength(2);
    await destroyCurrentSession();
    expect(await devicesOf(ann)).toHaveLength(1);
    await destroyAllSessions(ann.id);
    expect(await devicesOf(ann)).toHaveLength(0);
  });

  it('moves a shared device to whoever registered it last, and erases it with the account', async () => {
    await saveDevice(members[1].id, null, phones[0]);
    expect(await devicesOf(members[0])).toHaveLength(0);
    expect(await sendTestPush(members[0].id, phones[0].endpoint, async () => 'sent')).toBe(false);
    expect(await sendTestPush(members[1].id, phones[0].endpoint, async () => 'sent')).toBe(true);
    await deleteAccount(members[1].id);
    expect(await devicesOf(members[1])).toHaveLength(0);
  });

  it('refuses made-up devices and keeps ten at most', async () => {
    const [ann] = members;
    await expect(saveDevice(ann.id, null, { ...device(), endpoint: 'https://example.com/x' })).rejects.toThrow();
    await expect(saveDevice(ann.id, null, { ...device(), p256dh: 'short' })).rejects.toThrow();
    await expect(saveDevice(ann.id, null, { ...device(), auth: '!!' })).rejects.toThrow();
    for (let count = 0; count < 11; count += 1) await saveDevice(ann.id, null, device());
    expect(await devicesOf(ann)).toHaveLength(10);
  });

  it('signs and encrypts what goes to the push service, and understands its answers', async () => {
    let status = 201;
    const written: Buffer[] = [];
    const request = vi.spyOn(https, 'request').mockImplementation(((_: unknown, respond: (r: unknown) => void) => {
      const outgoing = new EventEmitter();
      return Object.assign(outgoing, {
        write: (body: Buffer) => void written.push(body),
        end: () => {
          const response = Object.assign(new EventEmitter(), { statusCode: status, headers: {} });
          respond(response);
          response.emit('end');
        },
      });
    }) as unknown as typeof https.request);
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const message = { title: 'Time to vote', body: 'Velvet Frame', url: '/' };
      expect(await sendPush(phones[0], message)).toBe('sent');
      const options = request.mock.calls[0][0] as unknown as https.RequestOptions;
      expect(options).toMatchObject({ hostname: 'fcm.googleapis.com', method: 'POST' });
      expect(JSON.stringify(options.headers)).toContain(pushPublicKey());
      expect(Buffer.concat(written).toString('latin1')).not.toContain('Velvet Frame');

      status = 410;
      expect(await sendPush(phones[0], message)).toBe('gone');
      status = 500;
      expect(await sendPush(phones[0], message)).toBe('failed');
      expect(JSON.stringify(quiet.mock.calls)).not.toContain(phones[0].endpoint);

      request.mockClear();
      expect(await sendPush({ ...phones[0], endpoint: 'https://example.com/x' }, message)).toBe('gone');
      expect(request).not.toHaveBeenCalled();
    } finally {
      request.mockRestore();
      quiet.mockRestore();
    }
  });

  it('keeps the same public key between runs', () => {
    expect(Buffer.from(pushPublicKey(), 'base64url')).toHaveLength(65);
    expect(pushPublicKey()).toBe(pushPublicKey());
  });
});
