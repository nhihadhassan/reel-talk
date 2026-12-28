import { randomUUID } from 'node:crypto';

import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const request = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.7', 'user-agent': 'test' }),
  cookies: async () => ({
    get: (name: string) =>
      request.cookies.has(name) ? { value: request.cookies.get(name)! } : undefined,
    set: (name: string, value: string) => void request.cookies.set(name, value),
    delete: (name: string) => void request.cookies.delete(name),
  }),
}));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));

import type { VoteMethod } from '@/lib/ballot';
import { setVetoAction } from '@/server/actions/clubs';
import { createSession } from '@/server/auth/session';
import { db } from '@/server/db';
import { clubs, movies, notifications, selectionRounds, users, type Club, type User } from '@/server/db/schema';
import {
  castVote,
  closeVoting,
  createClub,
  getClubAttention,
  getClubPulse,
  getRoundNominations,
  joinClubByCode,
  nominate,
  openVoting,
  setVeto,
  startRound,
} from '@/server/services/clubs';

const suite = process.env.TEST_DATABASE_URL ? describe : describe.skip;
const tag = randomUUID().slice(0, 8);
const TITLES = ['Alder', 'Birch', 'Cedar'] as const;

suite('ranked votes and vetoes', () => {
  let members: User[];
  let films: string[];
  let club: Club;

  beforeAll(async () => {
    members = await db
      .insert(users)
      .values(
        ['ann', 'ben', 'cat', 'outsider'].map((name) => ({
          email: `${name}-${tag}@example.test`,
          username: `${name}_${tag}`,
          displayName: name,
          passwordHash: 'x',
        })),
      )
      .returning();
    const rows = await db
      .insert(movies)
      .values(
        TITLES.map((title) => ({
          provider: 'tmdb' as const,
          providerId: `${title}-${tag}`,
          slug: `${title}-${tag}`.toLowerCase(),
          title,
          year: 2000,
        })),
      )
      .returning();
    films = TITLES.map((title) => rows.find((row) => row.title === title)!.id);
  });

  beforeEach(async () => {
    club = await createClub({
      ownerId: members[0]!.id,
      name: `Votes ${randomUUID().slice(0, 8)}`,
      description: null,
      visibility: 'private',
      interests: [],
      imageAssetId: null,
    });
    await joinClubByCode(club.inviteCode, members[1]!.id);
    await joinClubByCode(club.inviteCode, members[2]!.id);
  });

  afterAll(async () => {
    const ids = members.map((member) => member.id);
    await db.delete(clubs).where(inArray(clubs.ownerId, ids));
    await db.delete(users).where(inArray(users.id, ids));
    await db.delete(movies).where(inArray(movies.id, films));
  });

  /** A round with voting open. Each member picked one film, in order. */
  async function openRound(voteMethod: VoteMethod, vetoesAllowed: boolean) {
    const round = await startRound({
      clubId: club.id,
      userId: members[0]!.id,
      title: null,
      mode: 'vote',
      voteMethod,
      vetoesAllowed,
      nominationLimitPerMember: 1,
      nominationsCloseAt: null,
      votingCloseAt: null,
    });
    for (const index of [0, 1, 2]) {
      await nominate({ roundId: round.id, userId: members[index]!.id, movieId: films[index]!, pitch: null });
    }
    await openVoting(round.id, members[0]!.id);
    const { nominations } = await getRoundNominations(round.id, members[0]!.id);
    const [a, b, c] = films.map((film) => nominations.find((n) => n.movie.id === film)!.id);
    return { id: round.id, a: a!, b: b!, c: c! };
  }

  const wantsVote = async (user: User) =>
    (await getClubAttention(user.id)).some((item) => item.clubId === club.id && item.kind === 'vote');

  it('counts a ranked round in points and lets members change their order', async () => {
    const [ann, ben, cat, outsider] = members as [User, User, User, User];
    const { id, a, b, c } = await openRound('ranked', false);

    await castVote(id, ann.id, [c, a]);
    await castVote(id, ann.id, [a, c]);
    await castVote(id, ben.id, [b, c, a]);
    await castVote(id, cat.id, [c]);

    const open = await getRoundNominations(id, ann.id);
    expect(open.viewerBallot).toEqual([a, c]);
    expect(open.totalsVisible).toBe(false);
    expect(open.nominations.every((n) => n.voteCount === 0)).toBe(true);

    await expect(castVote(id, ann.id, [a, a])).rejects.toThrow(/once/i);
    await expect(castVote(id, ann.id, [])).rejects.toThrow(/choose/i);
    await expect(castVote(id, ann.id, [randomUUID()])).rejects.toThrow(/not part/i);
    await expect(castVote(id, outsider.id, [a])).rejects.toThrow();
    await expect(setVeto(id, ann.id, a)).rejects.toThrow(/does not use vetoes/i);

    // a = 3 + 0 + 1, b = 3, c = 2 + 2 + 3.
    const result = await closeVoting(id, ann.id);
    expect(result.winner).toMatchObject({ nominationId: c, voteCount: 7 });
    expect(result.tieBreak).toBeNull();
    const closed = await getRoundNominations(id, ben.id);
    expect(closed.nominations.map((n) => [n.id, n.voteCount])).toEqual([[c, 7], [a, 4], [b, 3]]);
  });

  it('takes one choice in an ordinary round', async () => {
    const { id, a, b } = await openRound('single', false);
    await expect(castVote(id, members[0]!.id, [a, b])).rejects.toThrow(/one movie/i);
    await castVote(id, members[0]!.id, [b]);
    await expect(closeVoting(id, members[1]!.id)).rejects.toThrow();
    expect((await closeVoting(id, members[0]!.id)).winner).toMatchObject({ nominationId: b, voteCount: 1 });
    await expect(castVote(id, members[1]!.id, [a])).rejects.toThrow(/not open/i);
  });

  it('will not close voting that never opened', async () => {
    const round = await startRound({
      clubId: club.id,
      userId: members[0]!.id,
      title: null,
      mode: 'vote',
      nominationLimitPerMember: 1,
      nominationsCloseAt: null,
      votingCloseAt: null,
    });
    await nominate({ roundId: round.id, userId: members[0]!.id, movieId: films[0]!, pitch: null });
    await expect(closeVoting(round.id, members[0]!.id)).rejects.toThrow(/not open/i);
  });

  it('takes a vetoed movie off the ballot, anonymously, and asks for new votes', async () => {
    const [ann, ben, cat, outsider] = members as [User, User, User, User];
    const { id, a, b, c } = await openRound('single', true);
    await castVote(id, ann.id, [a]);
    await castVote(id, cat.id, [a]);
    const before = await getClubPulse(club.id);

    await expect(setVeto(id, outsider.id, a)).rejects.toThrow();
    request.cookies.clear();
    await createSession(ben.id);
    expect(await setVetoAction({ roundId: id, clubId: club.id, nominationId: a })).toMatchObject({ ok: true });

    // Everyone sees that it happened, and only Ben sees that it was him.
    const seen = await getRoundNominations(id, ann.id);
    expect(seen.nominations.find((n) => n.id === a)).toMatchObject({ vetoed: true, vetoedByViewer: false });
    expect(JSON.stringify(seen)).not.toMatch(/"(vetoes|vetoedBy)"/);
    expect((await getRoundNominations(id, ben.id)).nominations.find((n) => n.id === a)?.vetoedByViewer).toBe(true);
    expect(await getClubPulse(club.id)).not.toEqual(before);

    expect(seen.viewerVoted).toBe(false);
    expect(await wantsVote(ann)).toBe(true);
    const asked = await db.select().from(notifications).where(eq(notifications.clubId, club.id));
    const again = asked.filter((row) => row.body?.includes('was vetoed'));
    expect(again.map((row) => row.userId).sort()).toEqual([ann.id, cat.id].sort());
    expect(again.every((row) => row.actorId === null)).toBe(true);
    expect(JSON.stringify(again)).not.toContain(ben.id);

    await expect(castVote(id, ann.id, [a])).rejects.toThrow(/vetoed/i);
    // Two movies are left, so nobody else can veto.
    await expect(setVeto(id, ann.id, b)).rejects.toThrow(/at least two/i);
    await expect(setVeto(id, cat.id, a)).rejects.toThrow(/already/i);

    await castVote(id, ben.id, [c]);
    const result = await closeVoting(id, ann.id);
    expect(result.winner).toMatchObject({ nominationId: c, voteCount: 1 });
    const closed = await getRoundNominations(id, cat.id);
    expect(closed.nominations.find((n) => n.id === a)).toMatchObject({ vetoed: true, voteCount: 0 });
    await expect(setVeto(id, ben.id, null)).rejects.toThrow(/not open/i);
  });

  it('gives votes back when a veto is taken back', async () => {
    const [ann, ben] = members as [User, User];
    const { id, a, b, c } = await openRound('ranked', true);
    await castVote(id, ann.id, [a, b]);
    await setVeto(id, ben.id, a);
    // Her second choice still counts, so she is not asked again.
    expect((await getRoundNominations(id, ann.id)).viewerVoted).toBe(true);
    expect(await wantsVote(ann)).toBe(false);

    await setVeto(id, ben.id, c);
    expect((await getRoundNominations(id, ann.id)).nominations.filter((n) => n.vetoed).map((n) => n.id)).toEqual([c]);
    await setVeto(id, ben.id, null);
    expect((await closeVoting(id, ann.id)).winner).toMatchObject({ nominationId: a, voteCount: 3 });
  });

  it('never leaves fewer than two movies when members veto at the same moment', async () => {
    const [ann, ben, cat] = members as [User, User, User];
    const { id, a, b, c } = await openRound('single', true);
    const results = await Promise.allSettled([setVeto(id, ann.id, b), setVeto(id, ben.id, c), setVeto(id, cat.id, a)]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  });

  it('stops votes and vetoes at the voting deadline', async () => {
    const { id, a } = await openRound('single', true);
    await db.update(selectionRounds).set({ votingCloseAt: new Date(Date.now() - 1000) }).where(eq(selectionRounds.id, id));
    await expect(castVote(id, members[1]!.id, [a])).rejects.toThrow(/has closed/i);
    await expect(setVeto(id, members[1]!.id, a)).rejects.toThrow(/has closed/i);
  });

  it('ignores vote settings on a wheel round', async () => {
    const round = await startRound({
      clubId: club.id,
      userId: members[0]!.id,
      title: null,
      mode: 'wheel',
      voteMethod: 'ranked',
      vetoesAllowed: true,
      nominationLimitPerMember: 1,
      nominationsCloseAt: null,
      votingCloseAt: null,
    });
    expect(round).toMatchObject({ mode: 'wheel', voteMethod: 'single', vetoesAllowed: false });
  });
});
