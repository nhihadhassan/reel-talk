import type { Metadata } from 'next';
import Link from 'next/link';

import { Poster } from '@/components/film/poster';
import { PosterRail } from '@/components/film/poster-rail';
import { Columns, RankedTable, stars } from '@/components/stats/charts';
import { FillDetails } from '@/components/stats/fill-details';
import { Button } from '@/components/ui/button';
import { SectionHeading } from '@/components/ui/primitives';
import { filmHref } from '@/lib/links';
import type { DetailedStats, PosterStory, StatsScope } from '@/lib/stats';
import { pluralize } from '@/lib/utils';
import { providerIsConfigured } from '@/server/movies/provider';
import { loadProfileContext } from '@/server/services/profile-context';
import { getDetailedStats } from '@/server/services/stats';

export const dynamic = 'force-dynamic';

type Query = { scope?: string; year?: string; month?: string };
type Props = { params: Promise<{ username: string }>; searchParams: Promise<Query> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: `Statistics for @${decodeURIComponent((await params).username)}`, robots: { index: false } };
}

function parseScope(query: Query): StatsScope {
  const now = new Date();
  const between = (value: string | undefined, min: number, max: number, fallback: number) =>
    Math.max(min, Math.min(max, Math.trunc(Number(value)) || fallback));
  const year = between(query.year, 1900, 2200, now.getFullYear());
  if (query.scope === 'all') return { kind: 'all-time' };
  if (query.scope === 'month') return { kind: 'month', year, month: between(query.month, 1, 12, now.getMonth() + 1) };
  if (query.scope === 'custom') return { kind: 'custom-year', year };
  return { kind: 'year', year };
}

export default async function StatsPage({ params, searchParams }: Props) {
  const { username } = await params;
  const query = await searchParams;
  const { profile, viewer, access } = await loadProfileContext(username);
  let stats = await getDetailedStats(profile, viewer, parseScope(query));
  // Early in January, or straight after importing ratings, this year is empty.
  if (!query.scope && !query.year && !stats.uniqueFilms) {
    stats = await getDetailedStats(profile, viewer, { kind: 'all-time' });
  }
  const { scope } = stats;
  const allTime = scope.kind === 'all-time';
  const thisYear = new Date().getFullYear();
  const thisMonth = new Date().getMonth() + 1;
  const base = `/u/${encodeURIComponent(profile.username)}/stats`;
  const whose = access.isSelf ? 'your' : `${profile.displayName}’s`;

  return (
    <div className="mx-auto max-w-5xl space-y-12">
      <header>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-4xl sm:text-5xl">{stats.scopeLabel}</h2>
            <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted">
              {allTime
                ? `Everything in ${whose} library, dated or not.`
                : `From the dated entries in ${whose} diary.`}
              {access.isSelf ? '' : ' Entries you cannot see are not counted.'}
            </p>
          </div>
          {access.isSelf && (scope.kind === 'year' || scope.kind === 'custom-year') ? (
            <Button asChild variant="primary">
              <Link href={`/u/${profile.username}/recap/${scope.year}`}>
                Open {scope.year === thisYear ? 'Year so far' : `${scope.year} recap`}
              </Link>
            </Button>
          ) : viewer && !access.isSelf ? (
            <Button asChild variant="outline">
              <Link href={`/taste/${viewer.id}/${profile.id}`}>Compare your taste</Link>
            </Button>
          ) : null}
        </div>
        <nav aria-label="Statistics period" className="mobile-tabs -mx-4 mt-6 flex gap-2 overflow-x-auto px-4 text-xs sm:mx-0 sm:px-0">
          <ScopeLink href={`${base}?scope=all`} active={allTime}>All time</ScopeLink>
          <ScopeLink
            href={`${base}?scope=month&year=${thisYear}&month=${thisMonth}`}
            active={scope.kind === 'month' && scope.year === thisYear && scope.month === thisMonth}
          >
            This month
          </ScopeLink>
          {[...new Set([thisYear, ...stats.availableYears])].sort((a, b) => b - a).map((year) => (
            <ScopeLink
              key={year}
              href={`${base}?scope=custom&year=${year}`}
              active={(scope.kind === 'year' || scope.kind === 'custom-year') && scope.year === year}
            >
              {year}
            </ScopeLink>
          ))}
        </nav>
      </header>

      {stats.uniqueFilms ? (
        <Report stats={stats} isSelf={access.isSelf} />
      ) : (
        <p className="rounded-lg border border-line p-6 text-sm text-muted">
          No films {allTime ? 'here' : `logged in ${stats.scopeLabel}`} yet.{' '}
          {allTime ? null : (
            <Link href={`${base}?scope=all`} className="text-text underline underline-offset-2 hover:text-ember">
              See all time
            </Link>
          )}
        </p>
      )}
    </div>
  );
}

function Report({ stats, isSelf }: { stats: DetailedStats; isSelf: boolean }) {
  const { scope } = stats;
  const [timelineTitle, timelineNote] =
    scope.kind === 'all-time'
      ? ['Year by year', 'Dated viewings. Choose a year to open it.']
      : scope.kind === 'month'
        ? ['Day by day', 'Viewings on each day.']
        : ['Month by month', 'Viewings in each month. Choose a month to open it.'];
  const people = stats.mostWatched;
  return (
    <>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-7 border-y border-line py-7 sm:grid-cols-3">
        <Metric label="Films" value={stats.uniqueFilms} />
        <Metric
          label="Viewings"
          value={stats.viewingCount}
          note={stats.undatedFilms ? `plus ${pluralize(stats.undatedFilms, 'film')} without a date` : undefined}
        />
        <Metric label="Hours" value={Math.round(stats.runtimeMinutes / 60)} />
        <Metric
          label="Average rating"
          value={stats.averageRating === null ? '–' : stars(stats.averageRating)}
          note={stats.ratedCount ? `out of 5, from ${pluralize(stats.ratedCount, 'film')}` : 'nothing rated yet'}
        />
        <Metric label="First-time viewings" value={stats.newToYou} />
        <Metric label="Rewatches" value={stats.rewatches} />
      </dl>

      {isSelf && stats.missingDetails ? (
        <FillDetails missing={stats.missingDetails} canFetch={providerIsConfigured()} />
      ) : null}

      <Columns id="stats-timeline" title={timelineTitle} note={timelineNote} unit="viewing" items={stats.timeline} />

      <div className="grid gap-10 sm:grid-cols-2">
        <Columns id="stats-ratings" title="Ratings" note="Films at each star rating." unit="film" items={stats.ratings} />
        <Columns id="stats-weekdays" title="Days of the week" note="Viewings on each day." unit="viewing" items={stats.weekdays} />
      </div>

      <Rail title="Highest rated" films={stats.topRated} />
      <Rail
        title="Most rewatched"
        films={stats.mostRewatched.map((film) => ({ ...film, caption: `${film.viewings} times` }))}
      />
      <Rail title="Latest viewings" films={stats.latestViewings} />

      <Group title="What the films were" note="Each film counts once, however often it was watched. Averages use its latest rating.">
        <RankedTable title="Genres" items={stats.genres} />
        <RankedTable title="Decades" items={stats.decades} />
        <RankedTable title="Languages" items={stats.languages} />
        <RankedTable title="Length" items={stats.runtimeBands} />
        <RankedTable title="Where they were watched" note="Only viewings with a place." unit="Viewings" items={stats.contexts} />
      </Group>

      <Group title="Who made them" note="Actors count when they are among a film’s first eight credits.">
        <RankedTable title="Most watched directors" items={people.director} />
        <RankedTable title="Highest rated directors" note="At least three rated films." items={stats.highestRated.director} />
        <RankedTable title="Most watched actors" items={people.actor} />
        <RankedTable title="Highest rated actors" note="At least three rated films." items={stats.highestRated.actor} />
        <RankedTable title="Writers" items={people.writer} />
        <RankedTable title="Cinematographers" items={people.cinematographer} />
        <RankedTable title="Composers" items={people.composer} />
      </Group>

      {stats.records.length ? (
        <section className="border-t border-line pt-9">
          <SectionHeading title="First, longest, shortest, oldest" />
          <ul className="grid gap-4 sm:grid-cols-2">
            {stats.records.map(({ label, film, detail }) => (
              <li key={label} className="flex min-w-0 items-center gap-4">
                <div className="w-14 shrink-0"><Poster film={film} size="xs" /></div>
                <div className="min-w-0">
                  <p className="text-xs text-dim">{label}</p>
                  <Link href={filmHref(film)} className="block truncate font-medium hover:text-ember">{film.title}</Link>
                  <p className="text-xs text-muted tabular">{detail}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {stats.opinionOutliers.length || stats.ratingShift ? (
        <section className="border-t border-line pt-9">
          <SectionHeading
            title="Against the crowd"
            subtitle="Ratings furthest from the Reel Talk average, for films at least three members have rated."
          />
          {stats.ratingShift ? <p className="mb-3 text-sm text-muted">{stats.ratingShift}</p> : null}
          <ul className="divide-y divide-line">
            {stats.opinionOutliers.map((film) => (
              <li key={film.movieId} className="flex items-baseline justify-between gap-4 py-3 text-sm">
                <Link href={filmHref(film)} className="min-w-0 truncate font-medium hover:text-ember">{film.title}</Link>
                <span className="shrink-0 text-xs text-muted tabular">
                  {stars(film.rating!)}★, members {stars(film.communityRating)}★
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

function ScopeLink({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return <Link href={href} aria-current={active ? 'page' : undefined} className={active ? 'flex min-h-11 shrink-0 items-center rounded-md border border-ember/40 bg-ember/10 px-3 text-ember' : 'flex min-h-11 shrink-0 items-center rounded-md border border-line px-3 text-muted hover:text-text'}>{children}</Link>;
}

function Metric({ label, value, note }: { label: string; value: string | number; note?: string }) {
  return (
    <div className="flex min-w-0 flex-col-reverse justify-end">
      <dt className="mt-1 text-sm text-muted">
        {label}
        {note ? <span className="mt-0.5 block text-xs text-dim">{note}</span> : null}
      </dt>
      <dd className="font-display text-4xl tabular">{typeof value === 'number' ? value.toLocaleString('en-CA') : value}</dd>
    </div>
  );
}

function Rail({ title, films }: { title: string; films: Array<PosterStory & { caption?: string }> }) {
  if (!films.length) return null;
  return (
    <section className="min-w-0">
      <SectionHeading title={title} />
      <PosterRail
        label={title}
        films={films.map(({ slug, title: name, year, posterPath, rating, caption }) => ({
          slug, title: name, year, posterPath, caption: caption ?? (rating ? `${stars(rating)}★` : undefined),
        }))}
      />
    </section>
  );
}

function Group({ title, note, children }: { title: string; note: string; children: React.ReactNode }) {
  return (
    <section className="border-t border-line pt-9">
      <SectionHeading title={title} subtitle={note} />
      <div className="mt-6 grid gap-x-12 gap-y-10 sm:grid-cols-2">{children}</div>
    </section>
  );
}
