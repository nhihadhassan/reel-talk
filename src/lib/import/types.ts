export const IMPORT_SOURCES = {
  letterboxd: 'Letterboxd',
  imdb: 'IMDb',
  trakt: 'Trakt',
  simkl: 'Simkl',
  tvtime: 'TV Time',
} as const;
export type ImportSource = keyof typeof IMPORT_SOURCES;

/** `name` is the path inside the archive, when there was one. */
export type ImportFile = { name: string; text: string };

export type ImportRowInput = {
  kind: 'diary' | 'review' | 'rating' | 'watched' | 'watchlist' | 'list_item';
  rawTitle: string;
  rawYear: number | null;
  rawUri: string | null;
  payload: {
    watchedDate?: string;
    rating?: number | null;
    review?: string | null;
    tags?: string[];
    rewatch?: boolean;
    liked?: boolean;
    containsSpoilers?: boolean;
    listName?: string;
    position?: number | null;
    note?: string | null;
    imdbId?: string;
    tmdbId?: string;
    /** Another name to search by when the first finds nothing. */
    altTitle?: string;
  };
  /** The same for the same thing every time, so importing twice adds nothing. */
  key: string;
};

export type ImportReading = {
  source: ImportSource;
  rows: ImportRowInput[];
  /** Series, episodes and games. Reel Talk is films only. */
  leftOut: number;
  /** Films whose dates were dropped because too many shared one day. */
  undated: number;
  /** IMDb lists that may or may not be the watchlist. Set when the member has to say. */
  unnamedLists: string[];
};

export class ImportFileError extends Error {}

export const rowKey = (...parts: (string | number | null)[]) => parts.map((part) => part ?? '').join('|');

export const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;
