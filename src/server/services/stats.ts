import 'server-only';

import { and, asc, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';

import type {
  Breakdown,
  ClubYearbook,
  DetailedStats,
  PersonalRecap,
  PersonalStats,
  PersonRole,
  PersonStat,
  PosterStory,
  StatsScope,
  TasteComparison,
} from '@/lib/stats';
import {
  averageOfRatings,
  breakdown,
  decadeOf,
  languageOf,
  ratingShiftOf,
  ratingsOf,
  runtimeBreakdown,
  tasteConfidenceForOverlap,
  timelineOf,
  weekdaysOf,
  type SeenFilm,
  type Viewing,
} from '@/lib/stats-logic';
import { formatDateOnly, formatRuntime } from '@/lib/utils';
import { db } from '@/server/db';
import {
  attendances,
  clubRatings,
  clubs,
  credits,
  diaryEntries,
  favoriteFilms,
  genres,
  movieGenres,
  movies,
  people,
  screenings,
  userMovieState,
  users,
} from '@/server/db/schema';
import { NotFoundError, PermissionError } from '@/server/errors';
import { needsBriefDetails } from '@/server/movies/catalog';
import { viewableSql, type Viewer } from '@/server/privacy';
import { getMembership } from '@/server/services/clubs';

function scopeWhere(scope: StatsScope): SQL {
  if (scope.kind === 'all-time') return sql`true`;
  const [from, until] =
    scope.kind === 'month'
      ? [new Date(Date.UTC(scope.year, scope.month - 1, 1)), new Date(Date.UTC(scope.year, scope.month, 1))]
      : [new Date(Date.UTC(scope.year, 0, 1)), new Date(Date.UTC(scope.year + 1, 0, 1))];
  const day = (date: Date) => date.toISOString().slice(0, 10);
  return sql`${diaryEntries.watchedDate} >= ${day(from)} and ${diaryEntries.watchedDate} < ${day(until)}`;
}

function scopeLabel(scope: StatsScope): string {
  if (scope.kind === 'all-time') return 'All time';
  if (scope.kind === 'month') {
    return new Intl.DateTimeFormat('en-CA', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
      new Date(Date.UTC(scope.year, scope.month - 1, 1)),
    );
  }
  return String(scope.year);
}

function poster(row: {
  id: string;
  slug: string;
  title: string;
  year: number | null;
  posterPath: string | null;
  watchedDate?: string;
  rating?: number | null;
}): PosterStory {
  return {
    movieId: row.id,
    slug: row.slug,
    title: row.title,
    year: row.year,
    posterPath: row.posterPath,
    watchedDate: row.watchedDate,
    rating: row.rating,
  };
}

const canSeeEntry = (viewer: Viewer) =>
  viewableSql(sql`${diaryEntries.visibility}`, sql`${diaryEntries.userId}`, viewer);

/**
 * The films a period covers, one row each, as far as the viewer may know.
 *
 * All time also takes films marked watched without a date, which is how most
 * imported ratings arrive. A film with an entry the viewer cannot see is left
 * out of that part, so a private viewing does not show through its state.
 */
function seenCte(userId: string, viewer: Viewer, scope: StatsScope): SQL {
  const mine = sql`${diaryEntries.userId} = ${userId} and ${diaryEntries.deletedAt} is null`;
  const logged = sql`
    select ${diaryEntries.movieId} as movie_id, count(*)::int as viewings,
      (array_agg(${diaryEntries.rating} order by ${diaryEntries.watchedDate} desc, ${diaryEntries.createdAt} desc)
        filter (where ${diaryEntries.rating} is not null))[1] as rating
    from ${diaryEntries}
    where ${mine} and ${canSeeEntry(viewer)} and ${scopeWhere(scope)}
    group by ${diaryEntries.movieId}`;
  if (scope.kind !== 'all-time') return sql`with seen as (${logged})`;
  return sql`with logged as (${logged}),
    marked as (
      select ${userMovieState.movieId} as movie_id, ${userMovieState.rating} as rating
      from ${userMovieState}
      where ${userMovieState.userId} = ${userId} and ${userMovieState.watched}
        and not exists (
          select 1 from ${diaryEntries}
          where ${mine} and ${diaryEntries.movieId} = ${userMovieState.movieId} and not ${canSeeEntry(viewer)}
        )
    ),
    seen as (
      select coalesce(m.movie_id, l.movie_id) as movie_id, coalesce(l.viewings, 0) as viewings,
        case when m.movie_id is null then l.rating else m.rating end as rating
      from logged l full join marked m on m.movie_id = l.movie_id
    )`;
}

type FilmRow = {
  id: string;
  slug: string;
  title: string;
  year: number | null;
  poster_path: string | null;
  runtime: number | null;
  language: string | null;
  rating_count: number;
  rating_sum: number;
  viewings: number;
  rating: number | null;
  missing: boolean;
};

async function loadPeriod(userId: string, viewer: Viewer, scope: StatsScope) {
  const [filmRows, viewings] = await Promise.all([
    db.execute<FilmRow>(sql`${seenCte(userId, viewer, scope)}
      select ${movies.id}, ${movies.slug}, ${movies.title}, ${movies.year}, ${movies.posterPath}, ${movies.runtime},
        ${movies.originalLanguage} as language, ${movies.ratingCount}, ${movies.ratingSum},
        seen.viewings, seen.rating, ${needsBriefDetails()} as missing
      from seen join ${movies} on ${movies.id} = seen.movie_id
      order by lower(${movies.title}), ${movies.id}`),
    db
      .select({
        movieId: diaryEntries.movieId,
        watchedDate: diaryEntries.watchedDate,
        rating: diaryEntries.rating,
        rewatch: diaryEntries.isRewatch,
        context: diaryEntries.viewingContext,
      })
      .from(diaryEntries)
      .where(
        and(eq(diaryEntries.userId, userId), isNull(diaryEntries.deletedAt), canSeeEntry(viewer), scopeWhere(scope)),
      )
      .orderBy(desc(diaryEntries.watchedDate), desc(diaryEntries.createdAt)),
  ]);
  const films = filmRows.map((row) => ({
    ...poster({ ...row, posterPath: row.poster_path }),
    rating: row.rating,
    viewings: row.viewings,
    runtime: row.runtime,
    language: row.language,
    communityCount: row.rating_count,
    communitySum: row.rating_sum,
    missing: row.missing,
  }));
  return { films, viewings, byId: new Map(films.map((film) => [film.movieId, film])) };
}

type Period = Awaited<ReturnType<typeof loadPeriod>>;

function watchedFilm({ byId }: Period, viewing: Viewing): PosterStory[] {
  const film = byId.get(viewing.movieId);
  if (!film) return [];
  return [{ ...card(film), watchedDate: viewing.watchedDate, rating: viewing.rating }];
}

/** Only what a poster needs, so shared recaps store nothing else. */
const card = ({ movieId, slug, title, year, posterPath, rating }: SeenFilm): PosterStory => ({
  movieId, slug, title, year, posterPath, rating,
});

function summarise(period: Period): PersonalStats {
  const { films, viewings } = period;
  return {
    viewingCount: viewings.length,
    uniqueFilms: films.length,
    // A film without a date was still watched once.
    runtimeMinutes: films.reduce((sum, film) => sum + (film.runtime ?? 0) * Math.max(1, film.viewings), 0),
    averageRating: averageOfRatings(films.map((film) => film.rating)),
    rewatches: viewings.filter((viewing) => viewing.rewatch).length,
    newToYou: viewings.filter((viewing) => !viewing.rewatch).length,
    latestViewings: viewings.slice(0, 24).flatMap((viewing) => watchedFilm(period, viewing)),
  };
}

/** A member's own numbers. For anything another person can open, use `getDetailedStats`. */
export async function getPersonalStats(userId: string, scope: StatsScope): Promise<PersonalStats> {
  return summarise(await loadPeriod(userId, { id: userId, role: 'member' }, scope));
}

/** Best rated first, then the ones returned to. */
const byRating = (a: SeenFilm, b: SeenFilm) =>
  (b.rating ?? 0) - (a.rating ?? 0) || b.viewings - a.viewings || a.title.localeCompare(b.title);

const PEOPLE_SHOWN = 6;
/** One five-star film does not make somebody a favourite. */
const FAVOURITE_MINIMUM = 3;

const CONTEXTS: Record<string, string> = {
  cinema: 'Cinema',
  home: 'At home',
  friend_home: 'Friend’s home',
  club: 'Movie Club',
  festival: 'Festival',
  travel: 'Travelling',
  other: 'Somewhere else',
};

/** Everything on the statistics page, counting only what the viewer may see. */
export async function getDetailedStats(
  profile: { id: string; username: string },
  viewer: Viewer,
  scope: StatsScope,
): Promise<DetailedStats> {
  const seen = seenCte(profile.id, viewer, scope);
  const [period, years, genreRows, peopleRows] = await Promise.all([
    loadPeriod(profile.id, viewer, scope),
    db
      .select({ year: sql<number>`extract(year from ${diaryEntries.watchedDate})::int` })
      .from(diaryEntries)
      .where(and(eq(diaryEntries.userId, profile.id), isNull(diaryEntries.deletedAt), canSeeEntry(viewer)))
      .groupBy(sql`1`)
      .orderBy(desc(sql`1`)),
    db.execute<Breakdown>(sql`${seen}
      select ${genres.name} as label, count(*)::int as count, avg(seen.rating)::float as average
      from seen
      join ${movieGenres} on ${movieGenres.movieId} = seen.movie_id
      join ${genres} on ${genres.id} = ${movieGenres.genreId}
      group by ${genres.id}, ${genres.name}
      order by count(*) desc, ${genres.name}
      limit 8`),
    // Someone credited twice on a film still made it once.
    db.execute<PersonStat & { role: PersonRole; by_count: number; by_rating: number | null }>(sql`${seen},
      worked as (
        select distinct seen.movie_id, seen.rating, ${credits.personId} as person_id,
          case
            when ${credits.kind} = 'cast' then 'actor'
            when ${credits.job} = 'Director' then 'director'
            when ${credits.job} in ('Screenplay', 'Writer') then 'writer'
            when ${credits.job} = 'Director of Photography' then 'cinematographer'
            else 'composer'
          end as role
        from seen join ${credits} on ${credits.movieId} = seen.movie_id
        where (${credits.kind} = 'cast' and ${credits.sortOrder} < 8)
          or (${credits.kind} = 'crew' and ${credits.job} in
            ('Director', 'Screenplay', 'Writer', 'Director of Photography', 'Original Music Composer'))
      ),
      totals as (
        select person_id, role, count(*)::int as count, count(rating)::int as rated, avg(rating)::float as average
        from worked group by person_id, role
      ),
      ranked as (
        select totals.*, ${people.name} as label, ${people.providerId} as provider_id,
          row_number() over (partition by role order by count desc, average desc nulls last, ${people.name})::int as by_count,
          case when rated >= ${FAVOURITE_MINIMUM} then
            row_number() over (partition by role, rated >= ${FAVOURITE_MINIMUM} order by average desc, count desc, ${people.name})::int
          end as by_rating
        from totals join ${people} on ${people.id} = totals.person_id
      )
      select role, label, provider_id as "providerId", count, average, by_count, by_rating
      from ranked where by_count <= ${PEOPLE_SHOWN} or by_rating <= ${PEOPLE_SHOWN}
      order by role, by_count`),
  ]);

  const { films, viewings } = period;
  const known = films.filter((film) => film.runtime);
  const byLength = [...known].sort((a, b) => a.runtime! - b.runtime!);
  const oldest = [...films].filter((film) => film.year).sort((a, b) => a.year! - b.year!)[0];
  const first = viewings.at(-1);
  const records: DetailedStats['records'] = [];
  if (first) {
    const [film] = watchedFilm(period, first);
    if (film) records.push({ label: 'First logged', film, detail: formatDateOnly(first.watchedDate) });
  }
  if (byLength.length > 1) {
    const [shortest, longest] = [byLength[0], byLength[byLength.length - 1]];
    records.push({ label: 'Longest', film: card(longest), detail: formatRuntime(longest.runtime) ?? '' });
    records.push({ label: 'Shortest', film: card(shortest), detail: formatRuntime(shortest.runtime) ?? '' });
  }
  if (oldest) records.push({ label: 'Oldest', film: card(oldest), detail: `Released in ${oldest.year}` });

  const person = ({ label, providerId, count, average }: PersonStat): PersonStat => ({ label, providerId, count, average });
  const mostWatched = (role: PersonRole) =>
    peopleRows.filter((row) => row.role === role && row.by_count <= PEOPLE_SHOWN).map(person);
  const highestRated = (role: PersonRole) =>
    peopleRows
      .filter((row) => row.role === role && row.by_rating !== null && row.by_rating <= PEOPLE_SHOWN)
      .sort((a, b) => a.by_rating! - b.by_rating!)
      .map(person);
  const contexts = new Map<string, Array<number | null>>();
  for (const { context, rating } of viewings) {
    if (context) contexts.set(context, [...(contexts.get(context) ?? []), rating]);
  }

  return {
    ...summarise(period),
    scope,
    scopeLabel: scopeLabel(scope),
    availableYears: years.map((row) => row.year),
    undatedFilms: films.filter((film) => !film.viewings).length,
    ratedCount: films.filter((film) => film.rating !== null).length,
    missingDetails: films.filter((film) => film.missing).length,
    timeline: timelineOf(viewings, scope, `/u/${encodeURIComponent(profile.username)}/stats`),
    weekdays: weekdaysOf(viewings),
    ratings: ratingsOf(films),
    genres: genreRows.map(({ label, count, average }) => ({ label, count, average })),
    decades: breakdown(films, decadeOf).slice(0, 8),
    languages: breakdown(films, languageOf).slice(0, 8),
    runtimeBands: runtimeBreakdown(films),
    contexts: [...contexts]
      .map(([key, ratings]) => ({ label: CONTEXTS[key] ?? key, count: ratings.length, average: averageOfRatings(ratings) }))
      .sort((a, b) => b.count - a.count),
    mostWatched: {
      director: mostWatched('director'),
      actor: mostWatched('actor'),
      writer: mostWatched('writer'),
      cinematographer: mostWatched('cinematographer'),
      composer: mostWatched('composer'),
    },
    highestRated: { director: highestRated('director'), actor: highestRated('actor') },
    topRated: films.filter((film) => (film.rating ?? 0) >= 8).sort(byRating).slice(0, 24).map(card),
    mostRewatched: films
      .filter((film) => film.viewings > 1)
      .sort((a, b) => b.viewings - a.viewings || byRating(a, b))
      .slice(0, 12)
      .map((film) => ({ ...card(film), viewings: film.viewings })),
    records,
    opinionOutliers: films
      .filter((film) => film.rating !== null && film.communityCount >= 3)
      .map((film) => {
        const communityRating = film.communitySum / film.communityCount;
        return { ...card(film), communityRating, difference: film.rating! - communityRating };
      })
      .filter((film) => Math.abs(film.difference) >= 1)
      .sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference))
      .slice(0, 8),
    ratingShift: ratingShiftOf(viewings),
  };
}

export async function getDiaryAnniversaries(userId: string, today = new Date()) {
  const monthDay = today.toISOString().slice(5, 10);
  const currentYear = today.getUTCFullYear();
  const rows = await db
    .select({
      id: movies.id,
      slug: movies.slug,
      title: movies.title,
      year: movies.year,
      posterPath: movies.posterPath,
      watchedDate: diaryEntries.watchedDate,
      rating: diaryEntries.rating,
    })
    .from(diaryEntries)
    .innerJoin(movies, eq(movies.id, diaryEntries.movieId))
    .where(
      and(
        eq(diaryEntries.userId, userId),
        isNull(diaryEntries.deletedAt),
        sql`to_char(${diaryEntries.watchedDate}, 'MM-DD') = ${monthDay}`,
        sql`extract(year from ${diaryEntries.watchedDate}) < ${currentYear}`,
      ),
    )
    .orderBy(desc(diaryEntries.watchedDate))
    .limit(8);
  return rows.map((row) => ({
    ...poster(row),
    yearsAgo: currentYear - Number(row.watchedDate.slice(0, 4)),
  }));
}

export async function getPersonalRecap(userId: string, year: number): Promise<PersonalRecap> {
  const [owner] = await db
    .select({ id: users.id, username: users.username, displayName: users.displayName })
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.deletedAt)))
    .limit(1);
  if (!owner) throw new NotFoundError('That profile no longer exists.');
  const period = await loadPeriod(userId, { id: userId, role: 'member' }, { kind: 'year', year });
  const stats = summarise(period);
  const highestRated = period.films.filter((film) => film.rating !== null).sort(byRating).slice(0, 6).map(card);
  const opening = period.viewings.at(-1);
  const [clubContribution] = await db.execute<{ screenings: number; picks: number; ratings: number }>(sql`
    select
      count(distinct s.id)::int as screenings,
      count(distinct n.id)::int as picks,
      count(distinct cr.id)::int as ratings
    from nitrate.users u
    left join nitrate.attendances a on a.user_id = u.id and a.attended
    left join nitrate.screenings s on s.id = a.screening_id and s.status = 'completed'
      and extract(year from s.completed_at) = ${year}
    left join nitrate.nominations n on n.nominated_by_user_id = u.id
      and extract(year from n.created_at) = ${year}
    left join nitrate.club_ratings cr on cr.user_id = u.id
      and extract(year from cr.created_at) = ${year}
    where u.id = ${userId}
    group by u.id
  `);
  const currentYear = new Date().getFullYear();
  return {
    owner,
    year,
    title: year === currentYear ? `${year} so far` : `${owner.displayName} in ${year}`,
    sparse: stats.viewingCount < 5,
    stats,
    openingFilm: (opening && watchedFilm(period, opening)[0]) ?? null,
    highestRated,
    collage: stats.latestViewings.slice(0, 18),
    clubContribution: {
      screenings: Number(clubContribution?.screenings ?? 0),
      picks: Number(clubContribution?.picks ?? 0),
      ratings: Number(clubContribution?.ratings ?? 0),
    },
    closingLine:
      stats.viewingCount === 0
        ? 'The year is still waiting for its first frame.'
        : stats.viewingCount < 5
          ? 'A small year on paper can still hold the film that stayed.'
          : `${stats.uniqueFilms} films, remembered as one year of your taste.`,
  };
}

export async function getTasteComparison(leftId: string, rightId: string): Promise<TasteComparison> {
  if (leftId === rightId) throw new PermissionError('Choose another person to compare with.');
  const profiles = await db
    .select({ id: users.id, username: users.username, displayName: users.displayName })
    .from(users)
    .where(and(inArray(users.id, [leftId, rightId]), isNull(users.deletedAt)));
  const left = profiles.find((profile) => profile.id === leftId);
  const right = profiles.find((profile) => profile.id === rightId);
  if (!left || !right) throw new NotFoundError('One of those profiles no longer exists.');
  const states = await db
    .select({
      userId: userMovieState.userId,
      rating: userMovieState.rating,
      liked: userMovieState.liked,
      watched: userMovieState.watched,
      id: movies.id,
      slug: movies.slug,
      title: movies.title,
      year: movies.year,
      posterPath: movies.posterPath,
    })
    .from(userMovieState)
    .innerJoin(movies, eq(movies.id, userMovieState.movieId))
    .where(and(inArray(userMovieState.userId, [leftId, rightId]), eq(userMovieState.watched, true)));
  const byMovie = new Map<string, { film: PosterStory; left?: (typeof states)[number]; right?: (typeof states)[number] }>();
  for (const state of states) {
    const item = byMovie.get(state.id) ?? { film: poster(state) };
    if (state.userId === leftId) item.left = state;
    else item.right = state;
    byMovie.set(state.id, item);
  }
  const shared = [...byMovie.values()].filter((item) => item.left?.rating != null && item.right?.rating != null);
  const agreements = shared
    .filter((item) => Math.abs(item.left!.rating! - item.right!.rating!) <= 1)
    .sort((a, b) => Math.max(b.left!.rating!, b.right!.rating!) - Math.max(a.left!.rating!, a.right!.rating!))
    .slice(0, 8)
    .map((item) => ({ ...item.film, leftRating: item.left!.rating!, rightRating: item.right!.rating! }));
  const disagreements = shared
    .filter((item) => Math.abs(item.left!.rating! - item.right!.rating!) >= 4)
    .sort((a, b) => Math.abs(b.left!.rating! - b.right!.rating!) - Math.abs(a.left!.rating! - a.right!.rating!))
    .slice(0, 8)
    .map((item) => ({ ...item.film, leftRating: item.left!.rating!, rightRating: item.right!.rating! }));
  const favourites = await db
    .select({ userId: favoriteFilms.userId, movieId: favoriteFilms.movieId })
    .from(favoriteFilms)
    .where(inArray(favoriteFilms.userId, [leftId, rightId]));
  const leftFavs = new Set(favourites.filter((item) => item.userId === leftId).map((item) => item.movieId));
  const rightFavs = new Set(favourites.filter((item) => item.userId === rightId).map((item) => item.movieId));
  const confidence = tasteConfidenceForOverlap(shared.length);
  const recommend = (from: 'left' | 'right', to: 'left' | 'right') =>
    [...byMovie.values()]
      .filter((item) => {
        const source = item[from];
        return source && (source.liked || (source.rating ?? 0) >= 8) && !item[to];
      })
      .slice(0, 8)
      .map((item) => item.film);
  return {
    left,
    right,
    sharedRatingCount: shared.length,
    confidence,
    confidenceLabel:
      confidence === 'established'
        ? `Established comparison from ${shared.length} shared ratings`
        : confidence === 'emerging'
          ? `Emerging comparison from ${shared.length} shared ratings`
          : `Limited comparison from ${shared.length} shared ratings`,
    sharedFavourites: [...byMovie.values()].filter((item) => leftFavs.has(item.film.movieId) && rightFavs.has(item.film.movieId)).map((item) => item.film),
    agreements,
    disagreements,
    recommendationsForLeft: recommend('right', 'left'),
    recommendationsForRight: recommend('left', 'right'),
  };
}

export async function getClubYearbook(
  clubId: string,
  year: number | null,
  viewerId: string | null,
): Promise<ClubYearbook> {
  const [club] = await db.select().from(clubs).where(and(eq(clubs.id, clubId), isNull(clubs.deletedAt))).limit(1);
  if (!club) throw new NotFoundError('That club no longer exists.');
  const membership = await getMembership(clubId, viewerId);
  if (club.visibility === 'private' && membership?.status !== 'active') throw new PermissionError('This yearbook is private.');
  const rows = await db
    .select({ screening: screenings, movie: movies })
    .from(screenings)
    .innerJoin(movies, eq(movies.id, screenings.movieId))
    .where(
      and(
        eq(screenings.clubId, clubId),
        eq(screenings.status, 'completed'),
        year ? sql`extract(year from ${screenings.completedAt}) = ${year}` : undefined,
      ),
    )
    .orderBy(asc(screenings.completedAt));
  const screeningIds = rows.map((row) => row.screening.id);
  const [attendanceRows, ratingRows, genreRows, memberRows] = await Promise.all([
    screeningIds.length
      ? db.select({ screeningId: attendances.screeningId, count: sql<number>`count(*) filter (where ${attendances.attended})::int` }).from(attendances).where(inArray(attendances.screeningId, screeningIds)).groupBy(attendances.screeningId)
      : Promise.resolve([]),
    screeningIds.length
      ? db.select({ screeningId: clubRatings.screeningId, average: sql<number>`avg(${clubRatings.rating})::float`, viewerRated: sql<boolean>`bool_or(${clubRatings.userId} = ${viewerId})` }).from(clubRatings).where(inArray(clubRatings.screeningId, screeningIds)).groupBy(clubRatings.screeningId)
      : Promise.resolve([]),
    screeningIds.length
      ? db
          .select({ label: genres.name, count: sql<number>`count(*)::int` })
          .from(screenings)
          .innerJoin(movieGenres, eq(movieGenres.movieId, screenings.movieId))
          .innerJoin(genres, eq(genres.id, movieGenres.genreId))
          .where(inArray(screenings.id, screeningIds))
          .groupBy(genres.name)
          .orderBy(desc(sql`count(*)`))
          .limit(8)
      : Promise.resolve([]),
    db.execute<{ display_name: string; picks: number; attended: number }>(sql`
      select u.display_name,
        count(distinct n.id) filter (where nr.id is not null and ${year ? sql`extract(year from n.created_at) = ${year}` : sql`true`})::int as picks,
        count(distinct a.screening_id) filter (where a.attended and ${year ? sql`extract(year from s.completed_at) = ${year}` : sql`true`})::int as attended
      from nitrate.club_members cm
      join nitrate.users u on u.id = cm.user_id
      left join nitrate.nominations n on n.nominated_by_user_id = u.id
      left join nitrate.selection_rounds nr on nr.id = n.round_id and nr.club_id = cm.club_id
      left join nitrate.attendances a on a.user_id = u.id
      left join nitrate.screenings s on s.id = a.screening_id and s.club_id = cm.club_id
      where cm.club_id = ${clubId} and cm.status = 'active'
      group by u.display_name order by lower(u.display_name)
    `),
  ]);
  const attendance = new Map(attendanceRows.map((row) => [row.screeningId, row.count]));
  const ratings = new Map(ratingRows.map((row) => [row.screeningId, row]));
  const ratingsWithheld = club.blindRatingsEnabled && (!membership || membership.status !== 'active');
  return {
    club: { id: club.id, slug: club.slug, name: club.name, visibility: club.visibility },
    year,
    title: year ? `${club.name} in ${year}` : `${club.name}, all time`,
    screenings: rows.map(({ screening, movie }) => {
      const rating = ratings.get(screening.id);
      const canSee = !club.blindRatingsEnabled || Boolean(rating?.viewerRated);
      return {
        ...poster({ ...movie, watchedDate: screening.completedAt?.toISOString().slice(0, 10) }),
        screeningId: screening.id,
        attendeeCount: attendance.get(screening.id) ?? 0,
        groupRating: canSee ? rating?.average ?? null : null,
      };
    }),
    totalRuntimeMinutes: rows.reduce((sum, row) => sum + (row.movie.runtime ?? 0), 0),
    uniqueFilms: new Set(rows.map((row) => row.movie.id)).size,
    memberStories: memberRows.map((row) => ({ displayName: row.display_name, picks: Number(row.picks), attended: Number(row.attended) })),
    topGenres: genreRows.map((row) => ({ label: row.label, count: Number(row.count) })),
    collage: rows.slice(-18).reverse().map((row) => poster(row.movie)),
    ratingsWithheld,
  };
}
