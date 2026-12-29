export type StatsScope =
  | { kind: 'all-time' }
  | { kind: 'month'; year: number; month: number }
  | { kind: 'year'; year: number }
  | { kind: 'custom-year'; year: number };

export type RankedStat = { label: string; count: number };
export type PosterStory = {
  movieId: string;
  slug: string;
  title: string;
  year: number | null;
  posterPath: string | null;
  watchedDate?: string;
  rating?: number | null;
};

/** The short version, for the home page, recaps and shared recaps. */
export interface PersonalStats {
  viewingCount: number;
  uniqueFilms: number;
  runtimeMinutes: number;
  /** In half-stars, like every stored rating. */
  averageRating: number | null;
  rewatches: number;
  newToYou: number;
  latestViewings: PosterStory[];
}

/** One bar in a chart over time. */
export type ColumnStat = { label: string; name: string; count: number; href?: string };

/** Films sharing something. Each film counts once, however often it was watched. */
export type Breakdown = { label: string; count: number; average: number | null };
export type PersonStat = Breakdown & { providerId: string };
export type PersonRole = 'director' | 'actor' | 'writer' | 'cinematographer' | 'composer';

export interface DetailedStats extends PersonalStats {
  scope: StatsScope;
  scopeLabel: string;
  availableYears: number[];
  /** Films with no date. Only counted in the all-time view. */
  undatedFilms: number;
  ratedCount: number;
  /** Films whose cast, genres and length have not been fetched yet. */
  missingDetails: number;
  timeline: ColumnStat[];
  weekdays: ColumnStat[];
  ratings: ColumnStat[];
  genres: Breakdown[];
  decades: Breakdown[];
  languages: Breakdown[];
  runtimeBands: Breakdown[];
  contexts: Breakdown[];
  mostWatched: Record<PersonRole, PersonStat[]>;
  highestRated: Record<'director' | 'actor', PersonStat[]>;
  topRated: PosterStory[];
  mostRewatched: Array<PosterStory & { viewings: number }>;
  records: Array<{ label: string; film: PosterStory; detail: string }>;
  opinionOutliers: Array<PosterStory & { difference: number; communityRating: number }>;
  ratingShift: string | null;
}

export interface PersonalRecap {
  owner: { id: string; username: string; displayName: string };
  year: number;
  title: string;
  sparse: boolean;
  stats: PersonalStats;
  openingFilm: PosterStory | null;
  highestRated: PosterStory[];
  collage: PosterStory[];
  clubContribution: { screenings: number; picks: number; ratings: number };
  closingLine: string;
}

export interface ClubYearbook {
  club: { id: string; slug: string; name: string; visibility: 'private' | 'public' };
  year: number | null;
  title: string;
  screenings: Array<PosterStory & { screeningId: string; attendeeCount: number; groupRating: number | null }>;
  totalRuntimeMinutes: number;
  uniqueFilms: number;
  memberStories: Array<{ displayName: string; picks: number; attended: number }>;
  topGenres: RankedStat[];
  collage: PosterStory[];
  ratingsWithheld: boolean;
}

export type TasteConfidence = 'limited' | 'emerging' | 'established';

export interface TasteComparison {
  left: { id: string; username: string; displayName: string };
  right: { id: string; username: string; displayName: string };
  sharedRatingCount: number;
  confidence: TasteConfidence;
  confidenceLabel: string;
  sharedFavourites: PosterStory[];
  agreements: Array<PosterStory & { leftRating: number; rightRating: number }>;
  disagreements: Array<PosterStory & { leftRating: number; rightRating: number }>;
  recommendationsForLeft: PosterStory[];
  recommendationsForRight: PosterStory[];
}

export type ShareSnapshot =
  | { version: 1; kind: 'personal_recap'; createdAt: string; payload: PersonalRecap }
  | { version: 1; kind: 'club_yearbook'; createdAt: string; payload: ClubYearbook }
  | { version: 1; kind: 'taste_comparison'; createdAt: string; payload: TasteComparison };
