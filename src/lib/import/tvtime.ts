import { pick, type CsvTable } from './csv';
import { dayOf, imdbIdFrom, ratingFrom, toRows, yearFrom, type FilmRecord } from './films';
import { baseName, type ImportReading } from './types';

/**
 * The files read from a TV Time archive. The same archive holds sign-in tokens,
 * so nothing else in it is ever opened.
 */
export const TVTIME_FILE = /^(tracking-prod-records|ratings-live-votes|tvtime-movies|movies)([- (][^.]*)?\.(csv|json)$/i;
const IS_SERIES_LOG = /^tracking-prod-records-v2/i;

/** TV Time's five wordings, from "bad" to "wow", as halves of five stars. */
const VOTES: Record<string, number> = { '1': 2, '27': 4, '28': 6, '29': 8, '3': 10 };

/** Its times carry no zone and are in UTC. */
const utc = (value: string | null) => (value ? dayOf(`${value.trim().replace(' ', 'T').replace(/Z?$/, 'Z')}`) : null);

type AppMovie = {
  uuid?: string;
  id?: { imdb?: string };
  title?: string;
  year?: number | string;
  is_watched?: boolean;
  watched_at?: string | null;
  rating?: number | null;
};

export const isTvTimeMovies = (data: unknown): data is AppMovie[] =>
  Array.isArray(data) && data.some((row) => row && typeof row === 'object' && 'is_watched' in row);

export function readTvTime(
  tables: { name: string; table: CsvTable }[],
  lists: AppMovie[][],
): Omit<ImportReading, 'source'> {
  const records: FilmRecord[] = [];
  let leftOut = 0;
  const votes = new Map<string, number>();
  const has = (table: CsvTable, column: string) => table.headers.some((header) => header.toLowerCase() === column);

  for (const { table } of tables) {
    if (!has(table, 'vote_key')) continue;
    for (const row of table.rows) {
      const uuid = pick(row, 'uuid');
      const vote = /stars_wording/i.test(pick(row, 'vote_key') ?? '') && VOTES[pick(row, 'vote_key')!.split('-').pop()!];
      if (uuid && vote && !pick(row, 'episode_id')) votes.set(uuid, vote);
    }
  }

  for (const { name, table } of tables) {
    if (has(table, 'vote_key')) continue;
    if (IS_SERIES_LOG.test(baseName(name))) {
      leftOut += table.rows.length;
      continue;
    }
    if (has(table, 'is_watched')) {
      for (const row of table.rows) {
        records.push(
          appMovie({
            uuid: pick(row, 'uuid') ?? undefined,
            id: { imdb: pick(row, 'imdb_id') ?? undefined },
            title: pick(row, 'title') ?? undefined,
            year: pick(row, 'year') ?? undefined,
            is_watched: pick(row, 'is_watched')?.toLowerCase() === 'true',
            watched_at: pick(row, 'watched_at'),
            rating: Number(pick(row, 'rating')) || null,
          }),
        );
      }
      continue;
    }
    for (const row of table.rows) {
      const type = (pick(row, 'type') ?? '').toLowerCase();
      const title = pick(row, 'movie_name');
      if (!title || (pick(row, 'entity_type') ?? 'movie').toLowerCase() !== 'movie') {
        if (/^(re)?watch$/.test(type)) leftOut += 1;
        continue;
      }
      if (!/^((re)?watch|towatch)$/.test(type)) continue;
      const uuid = pick(row, 'uuid');
      const seconds = /^watch-date-(\d+)$/.exec(pick(row, 'watch_date_range_key') ?? '')?.[1];
      // Titles are in the member's language; the sort key keeps the English one.
      const altTitle = /-alpha-(.+)$/.exec(pick(row, 'alpha_range_key') ?? '')?.[1]?.replaceAll('-', ' ') ?? null;
      records.push({
        title,
        altTitle,
        year: yearFrom(pick(row, 'release_date')),
        ownId: uuid,
        ...(type === 'towatch'
          ? { watchlist: true }
          : {
              watchedOn: [(seconds ? dayOf(Number(seconds) * 1000) : null) ?? utc(pick(row, 'created_at'))],
              rating: (uuid && votes.get(uuid)) || null,
            }),
      });
    }
  }

  for (const list of lists) records.push(...list.map(appMovie));
  return { ...toRows(records), leftOut, unnamedLists: [] };
}

function appMovie(row: AppMovie): FilmRecord {
  const at = row.watched_at ?? null;
  return {
    title: row.title ?? '',
    year: yearFrom(row.year),
    imdbId: imdbIdFrom(row.id?.imdb),
    ownId: row.uuid ?? null,
    ...(row.is_watched
      ? { watched: true, watchedOn: at ? [utc(at)] : [], rating: ratingFrom(row.rating) }
      : { watchlist: true }),
  };
}
