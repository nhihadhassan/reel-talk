import 'server-only';

import { and, eq, gt, isNull, lt, or } from 'drizzle-orm';

import { survivingBallot } from '@/lib/ballot';
import { clubHref } from '@/lib/links';
import { formatClubDateTime } from '@/lib/utils';
import { db } from '@/server/db';
import {
  clubMembers,
  clubs,
  nominations,
  selectionRoundParticipants,
  selectionRounds,
  vetoes,
  votes,
  type Club,
  type SelectionRound,
} from '@/server/db/schema';
import { notify } from '@/server/services/notifications';

const WITHIN_MS = 24 * 60 * 60 * 1000;

/**
 * Reminds the people a round is still waiting for when picks or voting close
 * within a day. Safe to repeat: one reminder per person per deadline, and a
 * moved deadline counts as a new one.
 */
export async function dispatchDeadlineReminders(now = new Date()): Promise<number> {
  const soon = new Date(now.getTime() + WITHIN_MS);
  const closing = await db
    .select({ round: selectionRounds, club: clubs })
    .from(selectionRounds)
    .innerJoin(clubs, eq(clubs.id, selectionRounds.clubId))
    .where(
      and(
        isNull(clubs.deletedAt),
        or(
          and(
            eq(selectionRounds.status, 'nominations_open'),
            isNull(selectionRounds.picksClosedAt),
            gt(selectionRounds.nominationsCloseAt, now),
            lt(selectionRounds.nominationsCloseAt, soon),
          ),
          and(
            eq(selectionRounds.status, 'voting_open'),
            gt(selectionRounds.votingCloseAt, now),
            lt(selectionRounds.votingCloseAt, soon),
          ),
        ),
      ),
    );

  let reminded = 0;
  for (const { round, club } of closing) {
    reminded += round.status === 'voting_open' ? await remindVoters(round, club) : await remindPickers(round, club);
  }
  return reminded;
}

async function remindPickers(round: SelectionRound, club: Club): Promise<number> {
  const [participants, picks] = await Promise.all([
    db
      .select({ userId: selectionRoundParticipants.userId })
      .from(selectionRoundParticipants)
      .innerJoin(
        clubMembers,
        and(
          eq(clubMembers.clubId, club.id),
          eq(clubMembers.userId, selectionRoundParticipants.userId),
          eq(clubMembers.status, 'active'),
        ),
      )
      .where(
        and(eq(selectionRoundParticipants.roundId, round.id), eq(selectionRoundParticipants.participating, true)),
      ),
    db
      .select({ userId: nominations.nominatedByUserId })
      .from(nominations)
      .where(and(eq(nominations.roundId, round.id), isNull(nominations.withdrawnAt))),
  ]);
  const waitingFor = participants.filter(
    ({ userId }) => picks.filter((pick) => pick.userId === userId).length < round.nominationLimitPerMember,
  );
  const closesAt = round.nominationsCloseAt!;
  for (const { userId } of waitingFor) {
    await notify({
      userId,
      type: 'club_nominations_opened',
      clubId: club.id,
      url: clubHref(club),
      body: `${club.name} is waiting for your pick. Picks close ${formatClubDateTime(closesAt)}.`,
      dedupeKey: `picks_closing:${round.id}:${closesAt.getTime()}`,
    });
  }
  return waitingFor.length;
}

async function remindVoters(round: SelectionRound, club: Club): Promise<number> {
  const [members, ballots, struck] = await Promise.all([
    db
      .select({ userId: clubMembers.userId })
      .from(clubMembers)
      .where(and(eq(clubMembers.clubId, club.id), eq(clubMembers.status, 'active'))),
    db.select().from(votes).where(eq(votes.roundId, round.id)),
    db.select({ id: vetoes.nominationId }).from(vetoes).where(eq(vetoes.roundId, round.id)),
  ]);
  const vetoed = new Set(struck.map((row) => row.id));
  const voted = new Set(
    ballots
      .filter((vote) => survivingBallot(vote.ranking ?? [vote.nominationId], vetoed).length > 0)
      .map((vote) => vote.userId),
  );
  const waitingFor = members.filter(({ userId }) => !voted.has(userId));
  const closesAt = round.votingCloseAt!;
  for (const { userId } of waitingFor) {
    await notify({
      userId,
      type: 'club_voting_ending',
      clubId: club.id,
      url: clubHref(club),
      body: `${club.name} is waiting for your vote. Voting closes ${formatClubDateTime(closesAt)}.`,
      dedupeKey: `voting_closing:${round.id}:${closesAt.getTime()}`,
    });
  }
  return waitingFor.length;
}
