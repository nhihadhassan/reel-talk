import { rowKey, type ImportRowInput } from './types';

/** What one service knows about one film. The same film may be given more than once. */
export type FilmRecord = {
  title: string;
  year: number | null;
  imdbId?: string | null;
  tmdbId?: string | null;
  /** The service's own id, for films with no other. */
  ownId?: string | null;
  altTitle?: string | null;
  /** YYYY-MM-DD, one per viewing. */
  watchedOn?: (string | null)[];
  watched?: boolean;
  /** Out of 10, which is half stars here. */
  rating?: number | null;
  watchlist?: boolean;
};

/** Marking a whole back catalogue gives it all one date. More films than this on a day are not viewings. */
const MOST_FILMS_IN_A_DAY = 5;

export const imdbIdFrom = (value: unknown): string | null =>
  typeof value === 'string' && /^tt\d{5,12}$/.test(value) ? value : null;

export const tmdbIdFrom = (value: unknown): string | null =>
  /^[1-9]\d{0,8}$/.test(String(value ?? '')) ? String(value) : null;

export function yearFrom(value: unknown): number | null {
  const year = Number(String(value ?? '').slice(0, 4));
  return Number.isInteger(year) && year >= 1870 && year <= 2100 ? year : null;
}

export function ratingFrom(value: unknown): number | null {
  const rating = Math.round(Number(value));
  return rating >= 1 && rating <= 10 ? rating : null;
}

/** The day on the member's own calendar. Services use 1970 to mean "I don't remember". */
export function dayOf(time: string | number | null | undefined): string | null {
  if (time === null || time === undefined || time === '') return null;
  const at = new Date(time);
  if (Number.isNaN(at.getTime()) || at.getUTCFullYear() <= 1970 || at.getTime() > Date.now()) return null;
  const day = [
    at.getFullYear(),
    String(at.getMonth() + 1).padStart(2, '0'),
    String(at.getDate()).padStart(2, '0'),
  ].join('-');
  // The diary refuses dates after today in UTC, which can lag behind the member's own.
  const today = new Date().toISOString().slice(0, 10);
  return day > today ? today : day;
}

/** Merges everything said about each film, then writes it as rows to match and import. */
export function toRows(
  records: FilmRecord[],
  { trustDates = false }: { trustDates?: boolean } = {},
): { rows: ImportRowInput[]; undated: number } {
  const films = new Map<string, FilmRecord & { days: Set<string>; id: string }>();
  for (const record of records) {
    const title = record.title.trim();
    if (!title) continue;
    const id = record.imdbId ?? record.tmdbId ?? record.ownId ?? rowKey(title.toLowerCase(), record.year);
    const film = films.get(id) ?? { ...record, title, id, days: new Set<string>(), rating: null, watched: false, watchlist: false };
    for (const day of record.watchedOn ?? []) if (day) film.days.add(day);
    film.watched ||= Boolean(record.watched || record.watchedOn?.length || record.rating);
    film.watchlist ||= Boolean(record.watchlist);
    film.rating = record.rating ?? film.rating;
    films.set(id, film);
  }

  const perDay = new Map<string, number>();
  for (const { days } of films.values()) for (const day of days) perDay.set(day, (perDay.get(day) ?? 0) + 1);

  let undated = 0;
  const rows: ImportRowInput[] = [];
  for (const film of films.values()) {
    const all = [...film.days].sort();
    const days = trustDates ? all : all.filter((day) => perDay.get(day)! <= MOST_FILMS_IN_A_DAY);
    if (days.length < all.length) undated += 1;
    const row = (kind: ImportRowInput['kind'], payload: ImportRowInput['payload'], key: string): ImportRowInput => ({
      kind,
      rawTitle: film.title.slice(0, 500),
      rawYear: film.year,
      rawUri: null,
      payload: {
        ...payload,
        ...(film.imdbId ? { imdbId: film.imdbId } : {}),
        ...(film.tmdbId ? { tmdbId: film.tmdbId } : {}),
        ...(film.altTitle ? { altTitle: film.altTitle.slice(0, 500) } : {}),
      },
      key,
    });
    if (days.length) {
      days.forEach((watchedDate, index) =>
        rows.push(
          row(
            'diary',
            {
              watchedDate,
              // One rating per film, so it goes with the latest viewing.
              rating: index === days.length - 1 ? film.rating : null,
              rewatch: index > 0 || days.length < all.length,
            },
            rowKey('diary', film.id, watchedDate),
          ),
        ),
      );
    } else if (film.watched) {
      rows.push(row(film.rating ? 'rating' : 'watched', { rating: film.rating }, rowKey('watched', film.id)));
    } else if (film.watchlist) {
      rows.push(row('watchlist', {}, rowKey('watchlist', film.id)));
    }
  }
  return { rows, undated };
}
