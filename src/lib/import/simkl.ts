import { pick, type CsvTable } from './csv';
import { dayOf, imdbIdFrom, ratingFrom, tmdbIdFrom, toRows, yearFrom, type FilmRecord } from './films';
import type { ImportReading } from './types';

type SimklRow = {
  status?: string;
  user_rating?: number | null;
  last_watched_at?: string | null;
  anime_type?: string;
  movie?: SimklTitle;
  show?: SimklTitle;
};
type SimklTitle = { title?: string; year?: number; ids?: { imdb?: string; tmdb?: string | number; simkl?: number } };
export type SimklBackup = { movies?: SimklRow[]; shows?: SimklRow[]; anime?: SimklRow[] };

type Film = Pick<FilmRecord, 'title' | 'year' | 'imdbId' | 'tmdbId' | 'ownId'>;

function record(film: Film, status: string, day: string | null, rating: number | null): FilmRecord | null {
  if (status === 'completed') return { ...film, watched: true, watchedOn: day ? [day] : [], rating };
  if (/^plan ?to ?watch$/.test(status)) return { ...film, watchlist: true };
  // On hold or dropped: not finished, so not watched, but a rating still says it was seen.
  return rating ? { ...film, rating } : null;
}

export function readSimklBackups(backups: SimklBackup[]): Omit<ImportReading, 'source'> {
  const records: FilmRecord[] = [];
  let leftOut = 0;
  for (const backup of backups) {
    const anime = backup.anime ?? [];
    const films = [...(backup.movies ?? []), ...anime.filter((row) => row.anime_type === 'movie')];
    leftOut += (backup.shows?.length ?? 0) + anime.filter((row) => row.anime_type !== 'movie').length;
    for (const row of films) {
      const title = row.movie ?? row.show;
      if (!title?.title) continue;
      const found = record(
        {
          title: title.title,
          year: yearFrom(title.year),
          imdbId: imdbIdFrom(title.ids?.imdb),
          tmdbId: tmdbIdFrom(title.ids?.tmdb),
          ownId: title.ids?.simkl ? `simkl-${title.ids.simkl}` : null,
        },
        (row.status ?? '').toLowerCase(),
        dayOf(row.last_watched_at),
        ratingFrom(row.user_rating),
      );
      if (found) records.push(found);
    }
  }
  return { ...toRows(records), leftOut, unnamedLists: [] };
}

export function readSimklTables(tables: CsvTable[]): Omit<ImportReading, 'source'> {
  const records: FilmRecord[] = [];
  let leftOut = 0;
  for (const { rows } of tables) {
    for (const row of rows) {
      const title = pick(row, 'Title');
      if (!title) continue;
      if ((pick(row, 'Type') ?? '').toLowerCase() !== 'movie') {
        leftOut += 1;
        continue;
      }
      // Month first: 02-28-2017 15:58:41
      const date = /^(\d{2})-(\d{2})-(\d{4})/.exec(pick(row, 'WatchedDate') ?? '');
      const found = record(
        {
          title,
          year: yearFrom(pick(row, 'Year')),
          imdbId: imdbIdFrom(pick(row, 'IMDB')),
          tmdbId: tmdbIdFrom(pick(row, 'TMDB')),
          ownId: `simkl-${pick(row, 'SIMKL_ID')}`,
        },
        (pick(row, 'Watchlist') ?? '').toLowerCase(),
        date && Number(date[3]) > 1970 ? `${date[3]}-${date[1]}-${date[2]}` : null,
        ratingFrom(pick(row, 'Rating')),
      );
      if (found) records.push(found);
    }
  }
  return { ...toRows(records), leftOut, unnamedLists: [] };
}
