import { pick, type CsvTable } from './csv';
import { imdbIdFrom, ratingFrom, toRows, yearFrom, type FilmRecord } from './films';
import { baseName, rowKey, type ImportReading, type ImportRowInput } from './types';

const FILM_TYPES = new Set(['movie', 'tvmovie', 'short', 'tvshort', 'tvspecial', 'video']);

export type ListMeaning = 'watchlist' | 'list';

/**
 * IMDb exports ratings and lists separately. A rating says when it was given,
 * not when the film was watched, so only check-ins become diary entries.
 */
export function readImdb(
  tables: { name: string; table: CsvTable }[],
  listsAre?: ListMeaning,
): Omit<ImportReading, 'source'> {
  const records: FilmRecord[] = [];
  const listRows: ImportRowInput[] = [];
  const unnamedLists: string[] = [];
  let leftOut = 0;

  for (const { name, table } of tables) {
    const file = baseName(name).replace(/\.csv$/i, '');
    const isList = table.headers.some((header) => header.toLowerCase() === 'position');
    const isCheckIns = isList && /check-?ins/i.test(file);
    const isNamedWatchlist = /watchlist/i.test(file);
    const isUnnamed = isList && !isCheckIns && !isNamedWatchlist;
    if (isUnnamed) unnamedLists.push(file);

    for (const row of table.rows) {
      const title = pick(row, 'Title', 'Original Title');
      const type = (pick(row, 'Title Type') ?? 'movie').toLowerCase().replace(/[^a-z]/g, '');
      if (!title) continue;
      if (!FILM_TYPES.has(type)) {
        leftOut += 1;
        continue;
      }
      const film = { title, year: yearFrom(pick(row, 'Year')), imdbId: imdbIdFrom(pick(row, 'Const')) };
      if (!isList) {
        records.push({ ...film, rating: ratingFrom(pick(row, 'Your Rating')), watched: true });
      } else if (isCheckIns) {
        const day = /^\d{4}-\d{2}-\d{2}/.exec(pick(row, 'Created') ?? '')?.[0] ?? null;
        records.push({ ...film, watchedOn: [day] });
      } else if (isUnnamed && listsAre === 'list') {
        listRows.push({
          kind: 'list_item',
          rawTitle: title,
          rawYear: film.year,
          rawUri: null,
          payload: {
            listName: `IMDb ${file}`.slice(0, 120),
            position: Number(pick(row, 'Position')) || null,
            note: pick(row, 'Description')?.slice(0, 1000) ?? null,
            ...(film.imdbId ? { imdbId: film.imdbId } : {}),
          },
          key: rowKey('list', file, film.imdbId ?? title),
        });
      } else {
        records.push({ ...film, watchlist: true });
      }
    }
  }

  const { rows, undated } = toRows(records, { trustDates: true });
  return { rows: [...rows, ...listRows], leftOut, undated, unnamedLists };
}
