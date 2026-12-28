/** The parts of a film's availability that matter for "can we stream it?". */
export type StreamingOptions = { stream: { name: string }[]; free: { name: string }[] };

/** How many members can stream each film. A film that is missing has not been checked. */
export type ClubStreaming = {
  /** Everyone in the club. */
  members: number;
  /** Those who have said which services they have. */
  sharing: number;
  films: Record<string, number>;
};

export type StreamingFilterMode = 'any' | 'someone' | 'everyone';

/** Listed as free, but only with a library card, so members have to say they have them. */
const NEEDS_LIBRARY_CARD = new Set(['hoopla', 'kanopy']);

/** Shops that only rent or sell. Having one never means a film can be streamed. */
const SHOPS = new Set([
  'amazon video',
  'apple tv store',
  'cineplex',
  'fandango at home',
  'google play movies',
  'microsoft store',
  'rakuten tv',
  'sky store',
  'youtube',
]);

const SAME_SERVICE: Record<string, string> = {
  'apple tv plus': 'apple tv',
  max: 'hbo max',
  'netflix kids': 'netflix',
  'paramount plus basic': 'paramount plus',
  'paramount plus essential': 'paramount plus',
  'paramount plus premium': 'paramount plus',
  'peacock premium plus': 'peacock premium',
};

/**
 * One service is listed under many names: "Netflix", "Netflix Standard with
 * Ads", "Crave Amazon Channel". They become one key, so a member ticks a
 * service once however they pay for it.
 */
export function serviceKey(name: string): string {
  const plain = name
    .toLowerCase()
    .replace(/\+/g, ' plus ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/ (amazon|apple tv|roku premium) channel$/, '')
    .replace(/( (standard|basic|essential|premium))? with ads$/, '');
  return SAME_SERVICE[plain] ?? plain;
}

export type StreamingService = { key: string; name: string; logoPath: string | null };

/** The services to choose from, most popular first, each listed once. */
export function groupServices(
  options: { name: string; logoPath: string | null; displayPriority: number }[],
): StreamingService[] {
  const byKey = new Map<string, StreamingService>();
  for (const option of [...options].sort((a, b) => a.displayPriority - b.displayPriority)) {
    const key = serviceKey(option.name);
    if (!key || SHOPS.has(key)) continue;
    const known = byKey.get(key);
    // The plainest name is the service itself, not one of its plans.
    if (!known) byKey.set(key, { key, name: option.name.trim(), logoPath: option.logoPath });
    else if (option.name.trim().length < known.name.length) {
      byKey.set(key, { key, name: option.name.trim(), logoPath: option.logoPath ?? known.logoPath });
    }
  }
  return [...byKey.values()];
}

/** Renting and buying do not count. */
export function canStream(options: StreamingOptions | null, services: string[]): boolean {
  if (!options) return false;
  const has = ({ name }: { name: string }) => services.includes(serviceKey(name));
  return (
    options.stream.some(has) ||
    options.free.some((option) => has(option) || !NEEDS_LIBRARY_CARD.has(serviceKey(option.name)))
  );
}

export function passesStreamingFilter(
  streaming: ClubStreaming,
  movieId: string,
  mode: StreamingFilterMode,
): boolean {
  if (mode === 'any') return true;
  const count = streaming.films[movieId] ?? 0;
  return mode === 'someone' ? count > 0 : count > 0 && count === streaming.sharing;
}

export function streamingLabel(streaming: ClubStreaming, movieId: string): string | null {
  const count = streaming.films[movieId];
  if (count === undefined || !streaming.sharing) return null;
  if (count === 0) return 'Not on your services';
  if (count === streaming.members) return 'Everyone can stream it';
  return `${count} of ${streaming.members} can stream it`;
}
