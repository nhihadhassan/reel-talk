import postgres from 'postgres';

import { testDatabaseUrl } from './environment';
import { FILMS } from './films';

/** Films the offline provider can find. Artwork is left out so nothing is fetched. */
export default async function globalSetup() {
  const sql = postgres(testDatabaseUrl(), { max: 1, ssl: 'require', onnotice: () => {} });
  try {
    // Email limits are per day, and this database may be kept between runs.
    await sql`delete from nitrate.rate_limits`;
    await sql`
      insert into nitrate.movies ${sql(
        FILMS.map((film, index) => ({
          provider: 'tmdb',
          provider_id: String(9_000_001 + index),
          slug: `browser-test-${index + 1}`,
          title: film.title,
          year: film.year,
          runtime: 100,
        })),
      )} on conflict do nothing`;
  } finally {
    await sql.end();
  }
}
