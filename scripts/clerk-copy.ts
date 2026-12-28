/**
 * Copies members into Clerk so they keep their password and their diary.
 *
 *   npx tsx scripts/clerk-copy.ts            shows what would happen
 *   npx tsx scripts/clerk-copy.ts --apply    does it
 *
 * Needs DATABASE_URL and CLERK_SECRET_KEY. Safe to run again: members already
 * at Clerk are skipped. Only members who confirmed their address are copied,
 * because Clerk marks every copied address as confirmed. The others join
 * themselves the first time they sign in, with their old password. Prints
 * counts, never names or addresses.
 */
import { createClerkClient } from '@clerk/backend';
import postgres from 'postgres';

type Member = { id: string; email: string; password_hash: string };

async function main() {
  const { DATABASE_URL, CLERK_SECRET_KEY } = process.env;
  if (!DATABASE_URL || !CLERK_SECRET_KEY) throw new Error('DATABASE_URL and CLERK_SECRET_KEY must be set');
  const apply = process.argv.includes('--apply');
  const sql = postgres(DATABASE_URL, { max: 1, ssl: 'require', prepare: false, onnotice: () => {} });
  const clerk = createClerkClient({ secretKey: CLERK_SECRET_KEY, telemetry: { disabled: true } });
  const count = { copied: 0, withPassword: 0, alreadyThere: 0, failed: 0 };

  try {
    const members = await sql<Member[]>`
      select id, email, password_hash from nitrate.users
      where deleted_at is null and clerk_user_id is null and email_verified_at is not null
      order by created_at`;
    const [left] = await sql<{ n: number }[]>`
      select count(*)::int n from nitrate.users
      where deleted_at is null and clerk_user_id is null and email_verified_at is null`;

    for (const member of members) {
      // Only the newer layout can be read by Clerk. The rest sign in with an emailed code.
      const password = member.password_hash.startsWith('scrypt:');
      try {
        const known = await clerk.users.getUserList({ externalId: [member.id], limit: 1 });
        let id = known.data[0]?.id;
        if (id) count.alreadyThere++;
        else {
          count.copied++;
          if (password) count.withPassword++;
          if (!apply) continue;
          const user = await clerk.users.createUser({
            externalId: member.id,
            emailAddress: [member.email],
            ...(password
              ? { passwordDigest: member.password_hash, passwordHasher: 'scrypt_werkzeug' as const, skipPasswordChecks: true }
              : { skipPasswordRequirement: true }),
          });
          id = user.id;
        }
        if (apply) {
          await sql`update nitrate.users set clerk_user_id = ${id}
            where id = ${member.id} and clerk_user_id is null and deleted_at is null`;
        }
      } catch (error) {
        count.failed++;
        const codes = (error as { errors?: { code: string }[] }).errors?.map((row) => row.code).join(', ');
        console.error(`Member ${member.id} was not copied: ${codes || 'unexpected error'}`);
      }
    }
    console.log(apply ? 'Done.' : 'Nothing was changed. Add --apply to copy.');
    console.log(`Copied: ${count.copied} (${count.withPassword} keep their password)`);
    console.log(`Already at Clerk: ${count.alreadyThere}. Failed: ${count.failed}. Not confirmed yet: ${left!.n}`);
    if (count.failed) process.exitCode = 1;
  } finally {
    await sql.end();
  }
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exit(1);
});
