import 'server-only';

import { sql, type SQL } from 'drizzle-orm';

import { db } from '@/server/db';
import { diaryEntries, userMovieState } from '@/server/db/schema';
import { viewableSql, type Viewer } from '@/server/privacy';

/**
 * Members' film records (watched, liked, rated) as far as the viewer may know.
 *
 * A record is updated by diary entries, which have their own visibility, and one
 * that was imported without a date may have a limit of its own. So read other people's records through here, never from `userMovieState`:
 *
 * - nothing about it is hidden from the viewer: the record as it is;
 * - something is hidden: only what the entries they can see say about the film;
 * - there are none they can see: nothing, as if the film was never logged.
 *
 * A deleted entry still counts as hidden. Deleting a private viewing must not be
 * what makes the film public. The owner always sees their own records in full.
 */
export function shownFilms(viewer: Viewer) {
  const visible = viewableSql(sql`e.visibility`, sql`e.user_id`, viewer);
  const recordVisible = viewableSql(
    sql`coalesce(${userMovieState.visibility}, 'public')`,
    sql`${userMovieState.userId}`,
    viewer,
  );
  const newest = sql`order by e.watched_date desc, e.created_at desc`;
  const seen = sql`(${visible} and e.deleted_at is null)`;
  const entries = sql`(
    select (coalesce(bool_or(not ${visible}), false) or not ${recordVisible}) as hidden, coalesce(bool_or(${seen}), false) as shown,
      (array_agg(e.rating ${newest}) filter (where ${seen} and e.rating is not null))[1] as rating,
      coalesce(bool_or(e.liked) filter (where ${seen}), false) as liked,
      max(e.watched_date) filter (where ${seen}) as last_watched,
      max(e.created_at) filter (where ${seen}) as logged_at
    from ${diaryEntries} e
    where e.user_id = ${userMovieState.userId} and e.movie_id = ${userMovieState.movieId}
  ) as entry_view`;
  const pick = <T>(record: SQL | typeof userMovieState.rating, entry: SQL, name: string) =>
    sql<T>`case when entry_view.hidden then ${entry} else ${record} end`.as(name);

  return db
    .select({
      userId: userMovieState.userId,
      movieId: userMovieState.movieId,
      watched: sql<boolean>`(entry_view.hidden or ${userMovieState.watched})`.as('watched'),
      rating: pick<number | null>(userMovieState.rating, sql`entry_view.rating`, 'rating'),
      liked: pick<boolean>(sql`${userMovieState.liked}`, sql`entry_view.liked`, 'liked'),
      watchedOn: pick<string | null>(
        sql`coalesce(${userMovieState.lastWatchedDate}, ${userMovieState.watchedAt}::date)`,
        sql`entry_view.last_watched`,
        'watched_on',
      ),
      likedAt: pick<Date | null>(sql`${userMovieState.likedAt}`, sql`entry_view.logged_at`, 'liked_at'),
      updatedAt: pick<Date>(sql`${userMovieState.updatedAt}`, sql`entry_view.logged_at`, 'updated_at'),
    })
    .from(userMovieState)
    .leftJoinLateral(entries, sql`true`)
    .where(sql`(not entry_view.hidden or entry_view.shown)`)
    .as('shown_films');
}

/** An entry `de` the viewer may see, for filters that search a member's diary. */
export const shownEntry = (viewer: Viewer) =>
  sql`de.deleted_at is null and ${viewableSql(sql`de.visibility`, sql`de.user_id`, viewer)}`;

/**
 * For club counts, which name nobody: leaves out a film its member only ever
 * logged or imported as "Only me". `record` is the alias of a film record.
 */
export const notOnlyPrivate = (record: SQL) => sql`(
  (${record}.visibility is distinct from 'private' and not exists (select 1 from ${diaryEntries} e
    where e.user_id = ${record}.user_id and e.movie_id = ${record}.movie_id and e.visibility = 'private'))
  or exists (select 1 from ${diaryEntries} e
    where e.user_id = ${record}.user_id and e.movie_id = ${record}.movie_id and e.visibility <> 'private' and e.deleted_at is null)
)`;
