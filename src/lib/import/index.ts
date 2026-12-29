import { toTable, type CsvTable } from './csv';
import { readImdb, type ListMeaning } from './imdb';
import { stageFiles } from './letterboxd';
import { readSimklBackups, readSimklTables, type SimklBackup } from './simkl';
import { readTrakt, TRAKT_FILE } from './trakt';
import { isTvTimeMovies, readTvTime, TVTIME_FILE } from './tvtime';
import { baseName, ImportFileError, type ImportFile, type ImportReading, type ImportSource } from './types';
import { unzip } from './unzip';

export * from './types';
export type { ListMeaning };

/** Letterboxd's archive also holds deleted and orphaned entries, which must stay gone. */
const LETTERBOXD_FILE = /^(diary|reviews|ratings|watched|watchlist)\.csv$/i;

export function isWantedInZip(path: string): boolean {
  if (/(^|\/)(__MACOSX|deleted|orphaned|likes)\//i.test(path)) return false;
  const name = baseName(path);
  return (
    LETTERBOXD_FILE.test(name) ||
    /(^|\/)lists\/[^/]+\.csv$/i.test(path) ||
    TRAKT_FILE.test(name) ||
    /^simkl.*\.(json|csv)$/i.test(name) ||
    TVTIME_FILE.test(name)
  );
}

export async function openFiles(chosen: File[]): Promise<ImportFile[]> {
  const files: ImportFile[] = [];
  for (const file of chosen) {
    if (/\.zip$/i.test(file.name)) files.push(...(await unzip(file, isWantedInZip)));
    else if (/\.(csv|json)$/i.test(file.name)) files.push({ name: file.name, text: await file.text() });
  }
  if (!files.length) {
    throw new ImportFileError('We could not find an export in there. Choose the zip, CSV or JSON files you downloaded.');
  }
  return files;
}

type Sorted = { source: ImportSource; name: string; table?: CsvTable; data?: unknown };

function sort(file: ImportFile): Sorted | null {
  const { name } = file;
  if (/\.json$/i.test(name)) {
    let data: unknown;
    try {
      data = JSON.parse(file.text.replace(/^\ufeff/, ''));
    } catch {
      throw new ImportFileError(`${baseName(name)} could not be read. Download your export again.`);
    }
    if (isTvTimeMovies(data)) return { source: 'tvtime', name, data };
    if (Array.isArray(data)) return TRAKT_FILE.test(baseName(name)) ? { source: 'trakt', name, data } : null;
    const backup = data as SimklBackup | null;
    return [backup?.movies, backup?.shows, backup?.anime].some(Array.isArray) ? { source: 'simkl', name, data } : null;
  }
  const table = toTable(file.text);
  const has = (...columns: string[]) =>
    columns.every((column) => table.headers.some((header) => header.toLowerCase() === column));
  if (has('const')) return { source: 'imdb', name, table };
  if (has('simkl_id')) return { source: 'simkl', name, table };
  if (has('movie_name') || has('vote_key') || has('is_watched', 'uuid')) return { source: 'tvtime', name, table };
  if (/^tracking-prod-records-v2/i.test(baseName(name))) return { source: 'tvtime', name, table };
  if (has('name') || /^letterboxd list export/i.test(table.headers[0] ?? '')) return { source: 'letterboxd', name, table };
  return null;
}

/** Works out which service the files came from by what is in them, then reads the films. */
export function readExport(files: ImportFile[], listsAre?: ListMeaning): ImportReading {
  const sorted = files.flatMap((file) => sort(file) ?? []);
  const sources = new Set(sorted.map(({ source }) => source));
  if (sources.size > 1) throw new ImportFileError('Those files are from different services. Import one service at a time.');
  const [source] = sources;
  if (!source) {
    throw new ImportFileError('We could not find any films in those files. Check that they are the export you downloaded.');
  }
  const tables = sorted.flatMap(({ name, table }) => (table ? [{ name, table }] : []));
  const data = sorted.flatMap(({ name, data: value }) => (value ? [{ name, data: value }] : []));

  const read = (): Omit<ImportReading, 'source'> => {
    switch (source) {
      case 'letterboxd': {
        const names = new Set(sorted.map(({ name }) => name));
        return { rows: stageFiles(files.filter(({ name }) => names.has(name))), leftOut: 0, undated: 0, unnamedLists: [] };
      }
      case 'imdb':
        return readImdb(tables, listsAre);
      case 'trakt':
        return readTrakt(data as { name: string; data: unknown[] }[]);
      case 'simkl':
        // The CSV repeats the backup with less in it.
        return data.length
          ? readSimklBackups(data.map((file) => file.data as SimklBackup))
          : readSimklTables(tables.map(({ table }) => table));
      case 'tvtime':
        return readTvTime(tables, data.map((file) => file.data).filter(isTvTimeMovies));
    }
  };
  const reading = { source, ...read() };
  if (!reading.rows.length) {
    throw new ImportFileError(
      reading.leftOut
        ? 'Those files only have series and episodes in them. Reel Talk is for films.'
        : 'We could not find any films in those files. Check that they are the export you downloaded.',
    );
  }
  return reading;
}
