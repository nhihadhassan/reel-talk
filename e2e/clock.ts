import postgres from 'postgres';

import { testDatabaseUrl } from './environment';

/** Moves a booked movie night to yesterday, so what follows it can be tested today. */
export async function letTheNightPass(screeningId: string) {
  const sql = postgres(testDatabaseUrl(), { max: 1, ssl: 'require', onnotice: () => {} });
  try {
    const moved = await sql`
      update nitrate.screenings set scheduled_at = now() - interval '1 day'
      where id = ${screeningId} returning id`;
    if (moved.length !== 1) throw new Error('That movie night is not in the test database.');
  } finally {
    await sql.end();
  }
}
