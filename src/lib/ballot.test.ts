import { describe, expect, it } from 'vitest';

import { countBallots, scoreLabel, survivingBallot } from './ballot';

const picks = ['a', 'b', 'c'];
const none = new Set<string>();

describe('countBallots', () => {
  it('gives one vote per ballot in a single-choice round', () => {
    const result = countBallots({ method: 'single', picks, ballots: [['b'], ['b'], ['a']], vetoed: none });
    expect(result).toEqual({
      standings: [{ id: 'b', score: 2 }, { id: 'a', score: 1 }, { id: 'c', score: 0 }],
      tieBreak: null,
    });
  });

  it('lets a shared second choice beat three rival favourites', () => {
    const result = countBallots({
      method: 'ranked',
      picks: ['a', 'b', 'c', 'd'],
      ballots: [['a', 'd'], ['b', 'd'], ['c', 'd']],
      vetoed: none,
    });
    expect(result.standings[0]).toEqual({ id: 'd', score: 9 });
    expect(result.tieBreak).toBeNull();
  });

  it('settles a complete tie by the earliest pick', () => {
    const tie = countBallots({ method: 'ranked', picks: ['a', 'b', 'c'], ballots: [['b'], ['c', 'a'], ['c', 'a'], ['b']], vetoed: none });
    expect(tie.standings.slice(0, 2)).toEqual([{ id: 'b', score: 6 }, { id: 'c', score: 6 }]);
    expect(tie.tieBreak).toBe('earliest_pick');
  });

  it('says when first choices decided a tie', () => {
    // x: 2nd, 2nd, 2nd = 6. y: 1st, 1st = 6, picked later.
    const result = countBallots({
      method: 'ranked',
      picks: ['x', 'y', 'z'],
      ballots: [['y', 'x'], ['y', 'x'], ['z', 'x']],
      vetoed: none,
    });
    expect(result.standings.slice(0, 2)).toEqual([{ id: 'y', score: 6 }, { id: 'x', score: 6 }]);
    expect(result.tieBreak).toBe('first_choices');
  });

  it('drops vetoed movies and moves ranked choices up', () => {
    const vetoed = new Set(['a']);
    expect(survivingBallot(['a', 'c'], vetoed)).toEqual(['c']);
    expect(countBallots({ method: 'ranked', picks, ballots: [['a', 'c'], ['a', 'c'], ['b']], vetoed }).standings)
      .toEqual([{ id: 'c', score: 4 }, { id: 'b', score: 2 }]);
    expect(countBallots({ method: 'single', picks, ballots: [['a'], ['a'], ['b']], vetoed }).standings[0])
      .toEqual({ id: 'b', score: 1 });
  });

  it('falls back to the earliest pick when nobody votes', () => {
    expect(countBallots({ method: 'single', picks, ballots: [], vetoed: none })).toMatchObject({
      standings: [{ id: 'a', score: 0 }, { id: 'b' }, { id: 'c' }],
      tieBreak: 'earliest_pick',
    });
  });

  it('names the unit', () => {
    expect([scoreLabel('single', 1), scoreLabel('single', 2), scoreLabel('ranked', 1), scoreLabel('ranked', 0)])
      .toEqual(['1 vote', '2 votes', '1 point', '0 points']);
  });
});
