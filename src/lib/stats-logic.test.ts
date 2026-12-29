import { describe, expect, it } from 'vitest';

import {
  breakdown,
  decadeOf,
  describeRatingShift,
  languageOf,
  ratingsOf,
  runtimeBandFor,
  runtimeBreakdown,
  tasteConfidenceForOverlap,
  timelineOf,
  weekdaysOf,
  type SeenFilm,
  type Viewing,
} from './stats-logic';

const film = (values: Partial<SeenFilm>): SeenFilm => ({
  movieId: 'm', slug: 'm', title: 'M', year: 1994, posterPath: null, rating: null, viewings: 1, runtime: 100, language: 'en', ...values,
});
const on = (...dates: string[]): Viewing[] =>
  dates.map((watchedDate) => ({ movieId: 'm', watchedDate, rating: null, rewatch: false, context: null }));
const total = (items: { count: number }[]) => items.reduce((sum, item) => sum + item.count, 0);

describe('taste history interpretation', () => {
  it('labels overlap without inventing a percentage', () => {
    expect(tasteConfidenceForOverlap(9)).toBe('limited');
    expect(tasteConfidenceForOverlap(10)).toBe('emerging');
    expect(tasteConfidenceForOverlap(25)).toBe('established');
  });

  it('keeps runtime boundaries deterministic', () => {
    expect(runtimeBandFor(89)).toBe('Under 90 min');
    expect(runtimeBandFor(90)).toBe('90–120 min');
    expect(runtimeBandFor(151)).toBe('Over 150 min');
  });

  it('refuses a taste-change claim when the sample or shift is too small', () => {
    expect(describeRatingShift(6, 7, 7)).toBeNull();
    expect(describeRatingShift(6, 6.4, 20)).toBeNull();
    expect(describeRatingShift(6, 6.8, 20)).toMatch(/more generous/);
  });
});

describe('statistics charts', () => {
  it('averages only rated films and leaves unknowns out', () => {
    const films = [film({ rating: 8 }), film({ rating: 5 }), film({}), film({ year: null }), film({ year: 2001 })];
    expect(breakdown(films, decadeOf)).toEqual([
      { label: '1990s', count: 3, average: 6.5 },
      { label: '2000s', count: 1, average: null },
    ]);
    expect(runtimeBreakdown([film({ runtime: 200 }), film({ runtime: 80 }), film({ runtime: null }), film({ runtime: 0 })])
      .map(({ label }) => label)).toEqual(['Under 90 min', 'Over 150 min']);
  });

  it('names languages, including the codes TMDB invented', () => {
    expect(['fr', 'cn', 'xx', null].map((language) => languageOf(film({ language })))).toEqual(['French', 'Cantonese', null, null]);
  });

  it('gives every half star a column', () => {
    const columns = ratingsOf([film({ rating: 1 }), film({ rating: 10 }), film({ rating: 7 }), film({})]);
    expect(columns.map(({ label }) => label)).toEqual(['½', '1', '1½', '2', '2½', '3', '3½', '4', '4½', '5']);
    expect(total(columns)).toBe(3);
    expect(columns[6]).toMatchObject({ name: '3.5 stars', count: 1 });
  });

  it('keeps dates on their own day whatever the time zone', () => {
    const days = timelineOf(on('2024-02-01', '2024-02-29'), { kind: 'month', year: 2024, month: 2 }, '/s');
    expect(days).toHaveLength(29);
    expect([days[0].count, days[28].count, total(days)]).toEqual([1, 1, 2]);
    // 29 February 2024 was a Thursday.
    expect(weekdaysOf(on('2024-02-29')).filter(({ count }) => count).map(({ name }) => name)).toEqual(['Thursday']);
  });

  it('links months and years that have something in them', () => {
    const months = timelineOf(on('2024-03-05'), { kind: 'year', year: 2024 }, '/s');
    expect(months).toHaveLength(12);
    expect(months[2].href).toBe('/s?scope=month&year=2024&month=3');
    expect(months[3].href).toBeUndefined();
    const years = timelineOf(on('2019-01-01', '2022-01-01'), { kind: 'all-time' }, '/s');
    expect(years.map(({ name, count }) => [name, count])).toEqual([['2019', 1], ['2020', 0], ['2021', 0], ['2022', 1]]);
  });

  it('does not stretch the years for one stray date', () => {
    expect(timelineOf(on('1950-01-01', '2024-01-01'), { kind: 'all-time' }, '/s')).toHaveLength(2);
    expect(timelineOf([], { kind: 'all-time' }, '/s')).toEqual([]);
  });
});
