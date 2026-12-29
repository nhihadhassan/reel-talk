import type { Breakdown, ColumnStat, PosterStory, StatsScope, TasteConfidence } from './stats';

export function tasteConfidenceForOverlap(sharedRatings: number): TasteConfidence {
  if (sharedRatings >= 25) return 'established';
  if (sharedRatings >= 10) return 'emerging';
  return 'limited';
}

const RUNTIME_BANDS = ['Under 90 min', '90–120 min', '121–150 min', 'Over 150 min'];

export function runtimeBandFor(runtime: number | null): string | null {
  if (!runtime) return null;
  if (runtime < 90) return RUNTIME_BANDS[0];
  if (runtime <= 120) return RUNTIME_BANDS[1];
  if (runtime <= 150) return RUNTIME_BANDS[2];
  return RUNTIME_BANDS[3];
}

export function describeRatingShift(firstAverage: number | null, secondAverage: number | null, viewingCount: number): string | null {
  if (viewingCount < 8 || firstAverage == null || secondAverage == null) return null;
  const delta = secondAverage - firstAverage;
  if (Math.abs(delta) < 0.5) return null;
  // Ratings are stored in half-stars, so half of the difference is stars.
  const stars = (Math.abs(delta) / 2).toFixed(1);
  return delta > 0
    ? `Ratings ran ${stars} stars more generous in the later half.`
    : `Ratings ran ${stars} stars stricter in the later half.`;
}

/** One film in the period, with the rating that stood at the end of it. */
export type SeenFilm = PosterStory & {
  rating: number | null;
  viewings: number;
  runtime: number | null;
  language: string | null;
};
export type Viewing = {
  movieId: string;
  watchedDate: string;
  rating: number | null;
  rewatch: boolean;
  context: string | null;
};

export function averageOfRatings(values: Array<number | null>): number | null {
  const rated = values.filter((value): value is number => value !== null);
  return rated.length ? rated.reduce((sum, value) => sum + value, 0) / rated.length : null;
}

/** Groups films, leaving out any the label is unknown for. */
export function breakdown(films: SeenFilm[], labelOf: (film: SeenFilm) => string | null, order?: string[]): Breakdown[] {
  const groups = new Map<string, Array<number | null>>();
  for (const film of films) {
    const label = labelOf(film);
    if (!label) continue;
    const ratings = groups.get(label);
    if (ratings) ratings.push(film.rating);
    else groups.set(label, [film.rating]);
  }
  const rows = [...groups].map(([label, ratings]) => ({
    label,
    count: ratings.length,
    average: averageOfRatings(ratings),
  }));
  return order
    ? rows.sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label))
    : rows.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

export const decadeOf = (film: SeenFilm) => (film.year ? `${Math.floor(film.year / 10) * 10}s` : null);
export const runtimeBreakdown = (films: SeenFilm[]) =>
  breakdown(films, (film) => runtimeBandFor(film.runtime), RUNTIME_BANDS);

const languageNames = new Intl.DisplayNames(['en-CA'], { type: 'language', fallback: 'none' });
export function languageOf(film: SeenFilm): string | null {
  // TMDB says "xx" for films without language and "cn" for Cantonese.
  if (!film.language || film.language === 'xx') return null;
  if (film.language === 'cn') return 'Cantonese';
  try {
    return languageNames.of(film.language) ?? film.language.toUpperCase();
  } catch {
    return film.language.toUpperCase();
  }
}

const utc = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-CA', { ...options, timeZone: 'UTC' });
const count = <K>(keys: K[]) => {
  const counts = new Map<K, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
};

/** Days of a month, months of a year, or every year between the first and last. */
export function timelineOf(viewings: Viewing[], scope: StatsScope, base: string): ColumnStat[] {
  if (scope.kind === 'month') {
    const counts = count(viewings.map((viewing) => Number(viewing.watchedDate.slice(8, 10))));
    const days = new Date(Date.UTC(scope.year, scope.month, 0)).getUTCDate();
    const name = utc({ day: 'numeric', month: 'long' });
    return Array.from({ length: days }, (_, index) => ({
      label: String(index + 1),
      name: name.format(new Date(Date.UTC(scope.year, scope.month - 1, index + 1))),
      count: counts.get(index + 1) ?? 0,
    }));
  }
  if (scope.kind !== 'all-time') {
    const counts = count(viewings.map((viewing) => Number(viewing.watchedDate.slice(5, 7))));
    return Array.from({ length: 12 }, (_, index) => {
      const date = new Date(Date.UTC(scope.year, index, 1));
      const total = counts.get(index + 1) ?? 0;
      return {
        label: utc({ month: 'narrow' }).format(date),
        name: utc({ month: 'long' }).format(date),
        count: total,
        href: total ? `${base}?scope=month&year=${scope.year}&month=${index + 1}` : undefined,
      };
    });
  }
  const counts = count(viewings.map((viewing) => Number(viewing.watchedDate.slice(0, 4))));
  const known = [...counts.keys()].sort((a, b) => a - b);
  if (!known.length) return [];
  const span = known[known.length - 1] - known[0] + 1;
  // One stray date from decades ago should not flatten everything else.
  const years = span > 40 ? known : Array.from({ length: span }, (_, index) => known[0] + index);
  return years.map((year) => {
    const total = counts.get(year) ?? 0;
    return {
      label: `’${String(year).slice(-2)}`,
      name: String(year),
      count: total,
      href: total ? `${base}?scope=custom&year=${year}` : undefined,
    };
  });
}

export function weekdaysOf(viewings: Viewing[]): ColumnStat[] {
  const counts = count(viewings.map((viewing) => new Date(`${viewing.watchedDate}T12:00:00Z`).getUTCDay()));
  // 1 January 2024 was a Monday.
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(Date.UTC(2024, 0, index + 1));
    return {
      label: utc({ weekday: 'short' }).format(date).replace('.', ''),
      name: utc({ weekday: 'long' }).format(date),
      count: counts.get(date.getUTCDay()) ?? 0,
    };
  });
}

export function ratingsOf(films: SeenFilm[]): ColumnStat[] {
  const counts = count(films.map((film) => film.rating));
  return Array.from({ length: 10 }, (_, index) => {
    const stars = (index + 1) / 2;
    return {
      label: `${Math.floor(stars) || ''}${stars % 1 ? '½' : ''}`,
      name: `${stars} ${stars === 1 ? 'star' : 'stars'}`,
      count: counts.get(index + 1) ?? 0,
    };
  });
}

/** Compares the first half of the period with the second. */
export function ratingShiftOf(viewings: Viewing[]): string | null {
  const ordered = [...viewings].sort((a, b) => a.watchedDate.localeCompare(b.watchedDate));
  const middle = Math.floor(ordered.length / 2);
  const average = (rows: Viewing[]) => averageOfRatings(rows.map((row) => row.rating));
  return describeRatingShift(average(ordered.slice(0, middle)), average(ordered.slice(middle)), ordered.length);
}
