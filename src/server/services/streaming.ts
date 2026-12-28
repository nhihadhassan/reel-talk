import 'server-only';

import { and, eq, inArray, isNull } from 'drizzle-orm';

import { canStream, groupServices, type ClubStreaming } from '@/lib/streaming';
import { db } from '@/server/db';
import { clubMembers, movies, users } from '@/server/db/schema';
import { ValidationError } from '@/server/errors';
import { getAvailabilityForMovies, getWatchRegions, getWatchServices } from '@/server/movies/watch-providers';

/** New films to look up per page view. The rest are looked up on later ones. */
const LOOKUPS_PER_VIEW = 48;

/**
 * How many members can stream each film. Only counts leave this function,
 * never a member's list of services.
 */
export async function getClubStreaming(
  clubId: string,
  films: { id: string }[],
): Promise<ClubStreaming> {
  const members = await db
    .select({ region: users.watchRegion, services: users.streamingServices })
    .from(clubMembers)
    .innerJoin(users, eq(users.id, clubMembers.userId))
    .where(and(eq(clubMembers.clubId, clubId), eq(clubMembers.status, 'active'), isNull(users.deletedAt)));

  const byRegion = new Map<string, string[][]>();
  for (const { region, services } of members) {
    if (!region || !services.length) continue;
    byRegion.set(region, [...(byRegion.get(region) ?? []), services]);
  }
  const sharing = [...byRegion.values()].flat().length;
  const result: ClubStreaming = { members: members.length, sharing, films: {} };
  if (!sharing) return result;

  // In the order given, so the films nearest the top are looked up first.
  const ids = [...new Set(films.map(({ id }) => id))];
  if (!ids.length) return result;
  const known = new Map(
    (
      await db
        .select({ id: movies.id, providerId: movies.providerId })
        .from(movies)
        .where(inArray(movies.id, ids))
    ).map((film) => [film.id, film]),
  );
  const unique = ids.flatMap((id) => known.get(id) ?? []);
  const regions = await Promise.all(
    [...byRegion].map(async ([region, people]) => ({
      people,
      availability: await getAvailabilityForMovies(unique, region, {
        limit: Math.ceil(LOOKUPS_PER_VIEW / byRegion.size),
        concurrency: 8,
      }),
    })),
  );
  for (const { id } of unique) {
    // Members abroad see a different catalogue, so a film counts once every country is known.
    if (!regions.every(({ availability }) => availability.has(id))) continue;
    result.films[id] = regions.reduce(
      (total, { people, availability }) =>
        total + people.filter((services) => canStream(availability.get(id) ?? null, services)).length,
      0,
    );
  }
  return result;
}

export async function getServicesIn(region: string) {
  return groupServices(await getWatchServices(region));
}

export async function saveStreamingServices(
  userId: string,
  input: { region: string; services: string[] },
): Promise<void> {
  const region = input.region.toUpperCase();
  const [regions, available] = await Promise.all([getWatchRegions(), getServicesIn(region)]);
  if (regions.length && !regions.some(({ code }) => code === region)) {
    throw new ValidationError('Choose a country from the list.');
  }
  if (input.services.length && !available.length) {
    throw new ValidationError('The list of services could not be loaded. Try again in a moment.');
  }
  const services = available.map(({ key }) => key).filter((key) => input.services.includes(key));
  await db
    .update(users)
    .set({ watchRegion: region, streamingServices: services, updatedAt: new Date() })
    .where(eq(users.id, userId));
}
