import { dayOf, imdbIdFrom, ratingFrom, tmdbIdFrom, toRows, yearFrom, type FilmRecord } from './films';
import { baseName, type ImportReading } from './types';

type TraktRow = {
  type?: string;
  watched_at?: string;
  last_watched_at?: string;
  rating?: number;
  movie?: { title?: string; year?: number | null; ids?: { imdb?: string | null; tmdb?: number | null } };
};

/** Collections and custom lists are left alone: owning or listing a film is not watching it. */
export const TRAKT_FILE = /^(watched-history|watched-movies|ratings-movies|lists-watchlist)(-\d+)?\.json$/i;

export function readTrakt(files: { name: string; data: unknown[] }[]): Omit<ImportReading, 'source'> {
  const records: FilmRecord[] = [];
  let leftOut = 0;
  for (const { name, data } of files) {
    const kind = TRAKT_FILE.exec(baseName(name))?.[1].toLowerCase();
    if (!kind) continue;
    for (const row of data as TraktRow[]) {
      const movie = row?.movie;
      if (!movie?.title) {
        leftOut += 1;
        continue;
      }
      const film = {
        title: movie.title,
        year: yearFrom(movie.year),
        imdbId: imdbIdFrom(movie.ids?.imdb),
        tmdbId: tmdbIdFrom(movie.ids?.tmdb),
      };
      if (kind === 'watched-history') records.push({ ...film, watchedOn: [dayOf(row.watched_at)] });
      // The same viewings added up, so it only says that the film was watched.
      else if (kind === 'watched-movies') records.push({ ...film, watched: true });
      else if (kind === 'ratings-movies') records.push({ ...film, rating: ratingFrom(row.rating) });
      else records.push({ ...film, watchlist: true });
    }
  }
  return { ...toRows(records), leftOut, unnamedLists: [] };
}
