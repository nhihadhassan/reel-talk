/**
 * How a club's votes are counted.
 *
 * "Single" gives one vote to each member's choice. "Ranked" gives points: with
 * four movies on the ballot, a first place is worth 4, a second 3, and so on,
 * and a movie left off a ballot gets nothing from it.
 *
 * Points rather than knock-out rounds on purpose. Clubs are small and most
 * people put their own pick first, so a knock-out would mostly be decided by
 * its tie rule. Points let everyone's second choice matter from the start.
 */
export type VoteMethod = 'single' | 'ranked';
export type TieBreak = 'first_choices' | 'earliest_pick';

export type BallotCount = {
  /** Best first. Vetoed movies are not in it. */
  standings: { id: string; score: number }[];
  /** How the winner got ahead of a movie with the same score, if one did. */
  tieBreak: TieBreak | null;
};

/** A ballot without the movies that have been vetoed since it was cast. */
export function survivingBallot(ballot: string[], vetoed: ReadonlySet<string>): string[] {
  return ballot.filter((id) => !vetoed.has(id));
}

export function countBallots({
  method,
  picks,
  ballots,
  vetoed,
}: {
  method: VoteMethod;
  /** Every movie in the round, earliest pick first. */
  picks: string[];
  /** One per member, favourite first. */
  ballots: string[][];
  vetoed: ReadonlySet<string>;
}): BallotCount {
  const standing = picks.filter((id) => !vetoed.has(id));
  const score = new Map(standing.map((id) => [id, 0]));
  const firsts = new Map(standing.map((id) => [id, 0]));

  for (const ballot of ballots) {
    const choices = survivingBallot(ballot, vetoed).filter((id) => score.has(id));
    if (!choices.length) continue;
    firsts.set(choices[0]!, firsts.get(choices[0]!)! + 1);
    if (method === 'single') {
      score.set(choices[0]!, score.get(choices[0]!)! + 1);
    } else {
      choices.forEach((id, place) => score.set(id, score.get(id)! + standing.length - place));
    }
  }

  // `sort` is stable, so the earliest pick stays ahead when all else is equal.
  const sorted = [...standing].sort(
    (a, b) => score.get(b)! - score.get(a)! || firsts.get(b)! - firsts.get(a)!,
  );
  const [first, second] = sorted;
  const tied = first && second && score.get(first) === score.get(second);

  return {
    standings: sorted.map((id) => ({ id, score: score.get(id)! })),
    tieBreak: !tied
      ? null
      : firsts.get(first)! > firsts.get(second)!
        ? 'first_choices'
        : 'earliest_pick',
  };
}

/** "3 votes", or "7 points" in a ranked round. */
export function scoreLabel(method: VoteMethod, score: number): string {
  const unit = method === 'ranked' ? 'point' : 'vote';
  return `${score} ${unit}${score === 1 ? '' : 's'}`;
}
