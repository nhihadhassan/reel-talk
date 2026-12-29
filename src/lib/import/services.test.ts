import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { isWantedInZip, openFiles, readExport, type ImportFile } from './index';

const csv = (name: string, ...lines: string[]): ImportFile => ({ name, text: lines.join('\n') });
const json = (name: string, value: unknown): ImportFile => ({ name, text: JSON.stringify(value) });
/** The parts of each row worth reading in a failure. */
const brief = (files: ImportFile[], listsAre?: 'watchlist' | 'list') =>
  readExport(files, listsAre).rows.map(({ kind, rawTitle, payload }) => ({ kind, rawTitle, ...payload }));

describe('IMDb', () => {
  const ratings = csv(
    'ratings.csv',
    'Const,Your Rating,Date Rated,Title,Original Title,URL,Title Type,IMDb Rating,Runtime (mins),Year,Genres,Num Votes,Release Date,Directors',
    'tt0000101,9,2020-05-01,Copper Orchard,Copper Orchard,https://www.imdb.com/title/tt0000101,Movie,8,100,1987,Drama,10,1987-01-01,Someone',
    'tt0000102,7,2020-05-01,Long Series,Long Series,https://www.imdb.com/title/tt0000102,TV Series,8,50,2001,Drama,10,2001-01-01,',
  );
  const list = csv(
    'c0ffee00-1111.csv',
    'Position,Const,Created,Modified,Description,Title,Original Title,URL,Title Type,IMDb Rating,Runtime (mins),Year,Genres,Num Votes,Release Date,Directors,Your Rating,Date Rated',
    '1,tt0000103,2021-02-03,2021-02-03,for a rainy day,Paper Weather,Paper Weather,https://www.imdb.com/title/tt0000103,Movie,8,100,2003,Drama,10,2003-01-01,Someone,,',
  );

  it('keeps ratings without inventing a viewing, and counts the series left out', () => {
    expect(brief([ratings])).toEqual([{ kind: 'rating', rawTitle: 'Copper Orchard', rating: 9, imdbId: 'tt0000101' }]);
    expect(readExport([ratings])).toMatchObject({ source: 'imdb', leftOut: 1, undated: 0 });
  });

  it('asks about a list whose name says nothing, and follows the answer', () => {
    expect(readExport([list]).unnamedLists).toEqual(['c0ffee00-1111']);
    expect(brief([list], 'watchlist')).toEqual([{ kind: 'watchlist', rawTitle: 'Paper Weather', imdbId: 'tt0000103' }]);
    expect(brief([list], 'list')).toEqual([
      expect.objectContaining({ kind: 'list_item', position: 1, note: 'for a rainy day' }),
    ]);
    expect(readExport([{ ...list, name: 'WATCHLIST.csv' }]).unnamedLists).toEqual([]);
  });

  it('dates check-ins', () => {
    expect(brief([{ ...list, name: 'checkins.csv' }])).toEqual([
      expect.objectContaining({ kind: 'diary', watchedDate: '2021-02-03' }),
    ]);
  });
});

describe('Trakt', () => {
  const film = (n: number) => ({ title: `Film ${n}`, year: 2000 + n, ids: { trakt: n, slug: `film-${n}`, imdb: `tt000020${n}`, tmdb: 500 + n } });
  const watched = (at: string, n: number) => ({ id: n, watched_at: at, action: 'watch', type: 'movie', movie: film(n) });

  it('joins numbered pages and puts the rating on the latest viewing', () => {
    const files = [
      json('watched-history-1.json', [
        watched('2021-06-02T12:00:00.000Z', 1),
        { watched_at: '2021-06-02T12:00:00.000Z', type: 'episode', episode: {}, show: film(9) },
      ]),
      json('watched-history-2.json', [watched('2019-06-02T12:00:00.000Z', 1)]),
      json('watched-movies-1.json', [{ plays: 2, last_watched_at: '2021-06-02T12:00:00.000Z', movie: film(1) }, { plays: 1, movie: film(2) }]),
      json('ratings-movies-1.json', [{ rated_at: '2022-01-01T00:00:00.000Z', rating: 8, type: 'movie', movie: film(1) }]),
      json('lists-watchlist.json', [{ type: 'movie', movie: film(1) }, { type: 'movie', movie: film(3) }]),
      json('user-profile.json', [{ username: 'someone' }]),
    ];
    const ids = (n: number) => ({ imdbId: `tt000020${n}`, tmdbId: String(500 + n) });
    expect(brief(files)).toEqual([
      { kind: 'diary', rawTitle: 'Film 1', watchedDate: '2019-06-02', rating: null, rewatch: false, ...ids(1) },
      { kind: 'diary', rawTitle: 'Film 1', watchedDate: '2021-06-02', rating: 8, rewatch: true, ...ids(1) },
      { kind: 'watched', rawTitle: 'Film 2', rating: null, ...ids(2) },
      // Film 1 has been watched, so it is not still to watch.
      { kind: 'watchlist', rawTitle: 'Film 3', ...ids(3) },
    ]);
    expect(readExport(files)).toMatchObject({ source: 'trakt', leftOut: 1 });
  });

  it('drops the date when a back catalogue was marked in one go', () => {
    const { rows, undated } = readExport([
      json('watched-history.json', [1, 2, 3, 4, 5, 6].map((n) => watched('2020-01-05T12:00:00.000Z', n))),
    ]);
    expect(undated).toBe(6);
    expect(rows.map(({ kind }) => kind)).toEqual(Array(6).fill('watched'));
  });
});

describe('Simkl', () => {
  const entry = (title: string, status: string, extra = {}) => ({
    status, user_rating: null, last_watched_at: null, movie: { title, year: 1999, ids: { simkl: title.length, tmdb: '42' + title.length } }, ...extra,
  });

  it('reads films from the backup, animated ones included', () => {
    const files = [
      json('SimklBackup.json', {
        movies: [
          entry('Seen', 'completed', { user_rating: 7, last_watched_at: '2020-03-04T12:00:00Z' }),
          entry('Forgot', 'completed', { last_watched_at: '1970-01-01T00:00:01Z' }),
          entry('Someday', 'plantowatch'),
          entry('Given up on', 'dropped'),
        ],
        shows: [{ status: 'watching', show: { title: 'A series' } }],
        anime: [{ status: 'completed', anime_type: 'movie', show: { title: 'Drawn film', ids: {} } }, { anime_type: 'tv', show: { title: 'Drawn series' } }],
      }),
    ];
    expect(brief(files)).toEqual([
      expect.objectContaining({ kind: 'diary', rawTitle: 'Seen', watchedDate: '2020-03-04', rating: 7 }),
      expect.objectContaining({ kind: 'watched', rawTitle: 'Forgot' }),
      expect.objectContaining({ kind: 'watchlist', rawTitle: 'Someday' }),
      expect.objectContaining({ kind: 'watched', rawTitle: 'Drawn film' }),
    ]);
    expect(readExport(files).leftOut).toBe(2);
  });

  it('reads the simpler table, with the month first', () => {
    expect(
      brief([
        csv(
          'simkl.csv',
          'SIMKL_ID,Title,Type,Year,Watchlist,LastEpWatched,WatchedDate,Rating,Memo,TVDB,TMDB,IMDB',
          '1,Nine Quiet Rooms,movie,2011,completed,,02-28-2017 15:58:41,9,,,49047,tt0000301',
          '2,Paper Weather,movie,2003,plan to watch,,,,,,,',
          '3,A series,tv,2003,completed,,,,,,,',
        ),
      ]),
    ).toEqual([
      expect.objectContaining({ kind: 'diary', watchedDate: '2017-02-28', rating: 9, tmdbId: '49047', imdbId: 'tt0000301' }),
      expect.objectContaining({ kind: 'watchlist', rawTitle: 'Paper Weather' }),
    ]);
  });
});

describe('TV Time', () => {
  const seconds = (time: string) => new Date(time).getTime() / 1000;
  const log = csv(
    'tracking-prod-records.csv',
    'uuid,type,created_at,movie_name,entity_type,alpha_range_key,release_date,watch_date_range_key,series_name',
    ',count-watch-movie,,,,,,,',
    'u1,follow,2020-01-01 12:00:00,Le Port,movie,follow-alpha-the-lantern-harbour,1994-01-01 00:00:00,,',
    'u1,towatch,2020-01-01 12:00:00,Le Port,movie,towatch-alpha-the-lantern-harbour,1994-01-01 00:00:00,,',
    `u1,watch,2020-01-02 12:00:00,Le Port,movie,watch-alpha-the-lantern-harbour,1994-01-01 00:00:00,watch-date-${seconds('2019-12-30T12:00:00Z')},`,
    'u1,rewatch,2021-04-05 12:00:00,Le Port,movie,rewatch-alpha-the-lantern-harbour,1994-01-01 00:00:00,,',
    'u2,towatch,2020-01-01 12:00:00,Paper Weather,movie,towatch-alpha-paper-weather,0001-01-01 00:00:00,,',
    'u3,watch,2020-01-01 12:00:00,,episode,,,,A series',
  );
  const votes = csv('ratings-live-votes.csv', 'episode_id,movie_name,uuid,vote_key,user_id', ',Le Port,u1,stars_wording_scalev2-29,7', '55,,u2,stars_wording_scalev2-3,7');

  it('folds the event log into films, with votes and the English title', () => {
    expect(brief([log, votes])).toEqual([
      expect.objectContaining({ kind: 'diary', rawTitle: 'Le Port', altTitle: 'the lantern harbour', watchedDate: '2019-12-30', rating: null }),
      expect.objectContaining({ kind: 'diary', watchedDate: '2021-04-05', rating: 8, rewatch: true }),
      expect.objectContaining({ kind: 'watchlist', rawTitle: 'Paper Weather' }),
    ]);
    expect(readExport([log, votes])).toMatchObject({ source: 'tvtime', leftOut: 1 });
    expect(readExport([log]).rows.at(-1)?.rawYear).toBeNull();
  });

  it('reads the copies browser extensions saved', () => {
    const wanted = [
      expect.objectContaining({ kind: 'diary', rawTitle: 'Copper Orchard', watchedDate: '2022-04-02', imdbId: 'tt0000101' }),
      expect.objectContaining({ kind: 'watchlist', rawTitle: 'Paper Weather' }),
    ];
    expect(
      brief([csv('tvtime-movies.csv', 'uuid,imdb_id,title,year,is_watched,watched_at', 'a,tt0000101,Copper Orchard,1987,true,2022-04-02 12:30:00', 'b,,Paper Weather,0001,false,')]),
    ).toEqual(wanted);
    expect(
      brief([
        json('movies.json', [
          { uuid: 'a', id: { imdb: 'tt0000101' }, title: 'Copper Orchard', year: 1987, is_watched: true, watched_at: '2022-04-02T12:30:00Z' },
          { uuid: 'b', id: {}, title: 'Paper Weather', is_watched: false },
        ]),
      ]),
    ).toEqual(wanted);
  });

  it('says so when there are only series', () => {
    expect(() => readExport([csv('tracking-prod-records-v2.csv', 'key,s_id,series_name', 'watch-episode-1,5,A series')])).toThrow(
      'Reel Talk is for films',
    );
  });
});

describe('working out what was chosen', () => {
  it('still reads Letterboxd, with a list under its own name', () => {
    const list = csv(
      'lists/rainy-sundays.csv',
      'Letterboxd list export v7',
      'Date,Name,Tags,URL,Description',
      '2024-01-01,Rainy Sundays,,https://boxd.it/x,',
      '',
      'Position,Name,Year,URL,Description',
      '1,Paper Weather,2003,https://boxd.it/y,the one with the kite',
    );
    expect(brief([list])).toEqual([
      { kind: 'list_item', rawTitle: 'Paper Weather', listName: 'Rainy Sundays', position: 1, note: 'the one with the kite' },
    ]);
  });

  it('refuses mixed, damaged and unrelated files', () => {
    const imdb = csv('ratings.csv', 'Const,Your Rating,Title', 'tt0000101,9,Copper Orchard');
    expect(() => readExport([imdb, json('watched-history.json', [])])).toThrow('different services');
    expect(() => readExport([{ name: 'watched-history.json', text: '[{' }])).toThrow('could not be read');
    expect(() => readExport([csv('bank.csv', 'Date,Amount', '2024-01-01,5')])).toThrow('could not find any films');
  });

  it('never opens the private files in an archive', () => {
    for (const path of ['access_token.csv', 'gdpr/auth-prod-login.csv', 'user-settings.json', 'deleted/diary.csv', 'likes/films.csv', '__MACOSX/diary.csv', 'comments.csv']) {
      expect(isWantedInZip(path), path).toBe(false);
    }
    for (const path of ['diary.csv', 'lists/one.csv', 'trakt/watched-history-3.json', 'SimklBackup.json', 'gdpr/tracking-prod-records.csv']) {
      expect(isWantedInZip(path), path).toBe(true);
    }
  });

  const zip = (files: Record<string, string>, ...options: string[]) => {
    const folder = mkdtempSync(join(tmpdir(), 'import-'));
    try {
      for (const [name, text] of Object.entries(files)) {
        mkdirSync(dirname(join(folder, name)), { recursive: true });
        writeFileSync(join(folder, name), text);
      }
      execFileSync('zip', ['-qr', ...options, 'out.zip', '.'], { cwd: folder });
      return new File([readFileSync(join(folder, 'out.zip'))], 'export.ZIP');
    } finally {
      rmSync(folder, { recursive: true });
    }
  };

  it('opens a zip, packed or not, and takes only what it needs', async () => {
    const files = { 'data/watched-history.json': `[${'"é",'.repeat(5_000)}1]`, 'data/user-settings.json': '{}' };
    for (const options of [[], ['-0']]) {
      expect(await openFiles([zip(files, ...options)])).toEqual([
        { name: 'data/watched-history.json', text: files['data/watched-history.json'] },
      ]);
    }
  });

  it('explains a locked zip, a broken one and an empty choice', async () => {
    await expect(openFiles([zip({ 'tracking-prod-records.csv': 'uuid' }, '-P', 'example')])).rejects.toThrow('password');
    await expect(openFiles([new File(['not a zip, but long enough to look'], 'a.zip')])).rejects.toThrow('could not be read');
    await expect(openFiles([new File(['x'], 'photo.png')])).rejects.toThrow('could not find an export');
  });
});
