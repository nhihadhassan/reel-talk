import postgres from 'postgres';

import { testDatabaseUrl } from './environment';
import { FILMS, PROVIDER_ID_BASE, SERVICES, STREAMS_ON } from './films';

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
          provider_id: String(PROVIDER_ID_BASE + index),
          slug: `browser-test-${index + 1}`,
          title: film.title,
          year: film.year,
          runtime: 100,
        })),
      )} on conflict do nothing`;
    const answers: [string, unknown][] = [
      ['tmdb:watch-regions', [{ code: 'CA', name: 'Canada' }, { code: 'US', name: 'United States' }]],
      ['tmdb:watch-services:CA', SERVICES],
      ['tmdb:watch-services:US', SERVICES],
      ...FILMS.map(({ title }, index): [string, unknown] => [
        `tmdb:watch:${PROVIDER_ID_BASE + index}:CA`,
        {
          region: 'CA',
          link: null,
          stream: SERVICES.filter(({ name }) => name === STREAMS_ON[title]),
          rent: [],
          buy: [],
          free: [],
        },
      ]),
    ];
    for (const [key, value] of answers) {
      await sql`
        insert into nitrate.provider_cache (key, payload, expires_at)
        values (${key}, ${sql.json({ value } as never)}, now() + interval '1 day')
        on conflict (key) do update set payload = excluded.payload, expires_at = excluded.expires_at`;
    }
  } finally {
    await sql.end();
  }
}
