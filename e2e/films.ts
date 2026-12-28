export const PROVIDER_ID_BASE = 9_000_001;

/** Invented films, so a match can only come from the test database. */
export const FILMS = [
  { title: 'The Lantern Harbour', year: 1994 },
  { title: 'Paper Weather', year: 2003 },
  { title: 'Nine Quiet Rooms', year: 2011 },
  { title: 'Copper Orchard', year: 1987 },
  { title: 'Twice Tomorrow', year: 1960 },
  { title: 'Twice Tomorrow', year: 2001 },
];

const service = (name: string, displayPriority: number) => ({ providerId: displayPriority, name, logoPath: null, displayPriority });

/** Invented services, saved as if TMDB had already answered. The rest of the films are on nothing. */
export const SERVICES = [service('Lumen Plus', 1), service('Lumen Plus with Ads', 2), service('Harbour TV', 3)];
export const STREAMS_ON: Record<string, string> = {
  'The Lantern Harbour': 'Lumen Plus with Ads',
  'Paper Weather': 'Harbour TV',
};
