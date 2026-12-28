import { parseCsv, pick, tableFrom, toTable, type CsvTable } from './csv';
import { baseName, rowKey, type ImportFile, type ImportRowInput } from './types';

/** Letterboxd stores ratings as 0.5–5.0; we store 1–10 half-stars. */
function parseRating(value: string | null): number | null {
  if (!value) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.max(1, Math.min(10, Math.round(parsed * 2)));
}

function parseDate(value: string | null): string | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

/**
 * A list's file opens with lines about the list itself:
 *
 *   Letterboxd list export v7
 *   Date,Name,Tags,URL,Description
 *   2024-01-01,Rainy Sundays,,https://boxd.it/x,
 *   Position,Name,Year,URL,Description
 */
function readList(file: ImportFile): { title: string | null; table: CsvTable } | null {
  const lines = parseCsv(file.text);
  if (!/^letterboxd list export/i.test(lines[0]?.[0] ?? '')) return null;
  const start = lines.findIndex((line) => line[0]?.trim().toLowerCase() === 'position');
  const about = tableFrom(lines.slice(1, start === -1 ? undefined : start)).rows[0];
  return {
    title: (about && pick(about, 'Name'))?.slice(0, 120) ?? null,
    table: tableFrom(start === -1 ? [] : lines.slice(start)),
  };
}

/**
 * Turns a Letterboxd export into staged rows.
 *
 * Filenames are the reliable signal for what each CSV contains; we fall back to
 * inspecting headers so a renamed file still works.
 */
export function stageFiles(files: ImportFile[]): ImportRowInput[] {
  const staged: ImportRowInput[] = [];

  for (const file of files) {
    const list = readList(file);
    const name = baseName(file.name).toLowerCase();
    const table = list?.table ?? toTable(file.text);
    if (!table.rows.length) continue;

    const headers = table.headers.map((h) => h.toLowerCase());
    const isDiary = name.includes('diary') || headers.includes('watched date');
    const isReviews = name.includes('review') || headers.includes('review');
    const isWatchlist = !list && name.includes('watchlist');
    const isRatings = name.includes('ratings') || (headers.includes('rating') && !isDiary);
    const isList = Boolean(list) || (name.includes('list') && !isWatchlist);

    for (const row of table.rows) {
      const title = pick(row, 'Name', 'Title', 'Film');
      if (!title) continue;
      const yearRaw = pick(row, 'Year');
      const year = yearRaw ? Number(yearRaw) : null;
      const uri = pick(row, 'Letterboxd URI', 'URI', 'URL');

      const base = {
        rawTitle: title,
        rawYear: Number.isFinite(year) ? year : null,
        rawUri: uri,
      };

      if (isWatchlist) {
        staged.push({
          ...base,
          kind: 'watchlist',
          payload: {},
          key: rowKey('watchlist', title, base.rawYear),
        });
        continue;
      }

      if (isList) {
        staged.push({
          ...base,
          kind: 'list_item',
          payload: {
            listName: list?.title ?? baseName(file.name).replace(/\.csv$/i, ''),
            position: Number(pick(row, 'Position') ?? 0) || null,
            note: pick(row, 'Notes', 'Description'),
          },
          key: rowKey('list', baseName(file.name), title, base.rawYear),
        });
        continue;
      }

      const watchedDate = parseDate(pick(row, 'Watched Date', 'Date'));
      const rating = parseRating(pick(row, 'Rating'));
      const review = pick(row, 'Review');
      const tags = (pick(row, 'Tags') ?? '')
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      const rewatch = (pick(row, 'Rewatch') ?? '').toLowerCase() === 'yes';
      const liked = (pick(row, 'Liked') ?? '').toLowerCase() === 'yes';
      const containsSpoilers = (pick(row, 'Contains Spoilers') ?? '').toLowerCase() === 'yes';

      if ((isDiary || isReviews) && watchedDate) {
        staged.push({
          ...base,
          kind: review ? 'review' : 'diary',
          payload: { watchedDate, rating, review, tags, rewatch, liked, containsSpoilers },
          // Same film + same date is the same viewing, however many files it is in.
          key: rowKey('diary', title, base.rawYear, watchedDate),
        });
        continue;
      }

      staged.push({
        ...base,
        kind: isRatings || rating !== null ? 'rating' : 'watched',
        payload: { rating, liked },
        key: rowKey('watched', title, base.rawYear),
      });
    }
  }

  // Collapse duplicates across files (diary and reviews overlap heavily).
  const seen = new Map<string, ImportRowInput>();
  for (const row of staged) {
    const existing = seen.get(row.key);
    if (!existing) {
      seen.set(row.key, row);
      continue;
    }
    // Prefer the richer record when the same viewing appears twice.
    if (row.kind === 'review' && existing.kind !== 'review') seen.set(row.key, row);
  }
  return Array.from(seen.values());
}
