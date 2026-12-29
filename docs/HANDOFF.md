# Handoff

Operational reference reviewed 27 October 2026. For the checks actually performed
and their limits, read [STATUS](STATUS.md). Historical release records describe
past observations; they are not proof of current provider configuration.

## Project map

| Concern | Location |
| --- | --- |
| Product | Reel Talk (formerly Nitrate); local folder retains the LetterCube name |
| Repository | [nhihadhassan/reel-talk](https://github.com/nhihadhassan/reel-talk) |
| Production | [reeltalk.nhihadhassan.ca](https://reeltalk.nhihadhassan.ca); `nitrate-iota.vercel.app` still works |
| Hosting | Vercel project `reel-talk`, team `nhihadhassan-2432s-projects` |
| Data | PostgreSQL, dedicated `nitrate` schema, 63 application tables |
| Auth | Custom sessions and scrypt; no Supabase Auth |
| Catalogue | TMDB provider plus local fallback |
| Email | Resend or console transport with a durable outbox |

Source routes live under `src/app`, business rules in `src/server/services`,
validated entry points in `src/server/actions`, and SQL in `drizzle`.
Profiles are implemented at `/u/[username]`; `/@username` URLs are rewrites.

## Local setup

Use Node 20.9+ and the committed npm lockfile.

```bash
npm ci
cp .env.example .env.local
# Fill in values and confirm the target development database.
npm run db:migrate
npm run dev
```

`.env.local`, `.vercel` and all real secrets stay untracked. `.env.example` is
intentionally tracked. A provider-free build and unit suite can use the offline
catalogue; real personal and club workflows require a database.

## Environment

| Variable | Purpose / requirement |
| --- | --- |
| `DATABASE_URL` | Application PostgreSQL connection; required for data workflows |
| `DIRECT_DATABASE_URL` | Preferred migration connection; falls back to `DATABASE_URL` |
| `SESSION_SECRET` | Required session configuration; use a random 32+ byte secret |
| `TMDB_API_KEY` | TMDB v4 read token or v3 key; optional for offline operation |
| `MOVIE_PROVIDER` | `tmdb` or `offline`; otherwise inferred from the TMDB key |
| `RESEND_API_KEY` | Optional real email transport; without it mail is logged by console transport |
| `EMAIL_FROM` | Sender name/address; verify the domain with the email provider |
| `SIGNUPS_CLOSED` | `true` stops new accounts; takes effect on the next deployment |
| `SIGNUP_LIMIT` | New accounts allowed on top of the original members; default 10 |
| `CLERK_SIGN_IN` | `true` switches sign-in to Clerk; needs the keys below and a new deployment |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Clerk's public key; the live site has its own built in, so only set this elsewhere |
| `CLERK_SECRET_KEY` | Clerk's secret key; server only |
| `CRON_SECRET` | Bearer secret; production cron fails closed when missing |
| `NEXT_PUBLIC_SITE_URL` | Canonical origin for invites, metadata and outgoing links; set explicitly |
| `TEST_DATABASE_URL` | Distinct disposable database for opt-in integration tests |
| `TEST_DIRECT_DATABASE_URL` | Optional direct/session connection for test migrations |
| `ALLOW_SYNTHETIC_FIXTURES` | `true` enables dev fixture routes; keep unset in production |

### Clerk sign-in

Off unless `CLERK_SIGN_IN` is `true` and the keys are set. Clerk proves who
someone is and the server swaps that proof for a normal Reel Talk session, so
pages and actions do not know which system is in use.

- Members match by saved Clerk ID, then by the Reel Talk ID the copy tool gave
  Clerk, then by an address confirmed in Reel Talk. An unconfirmed address also
  needs the old password or a reset link.
- These sessions last at most seven days and are checked with Clerk hourly.
- Before switching on: apply migration `0019`, turn off "Allow users to delete
  their accounts" in Clerk (Reel Talk erases both sides itself), then run
  `npx tsx scripts/clerk-copy.ts`, and again with `--apply`.
- Everyone signs in once more after the switch. To go back, remove
  `CLERK_SIGN_IN` and redeploy: old passwords still work. People who joined
  through Clerk have no password and need a reset link.

`env.siteUrl` falls back to `VERCEL_PROJECT_PRODUCTION_URL`, then localhost.
Console transport does not prove real delivery. Never infer live email
or TMDB credentials from an example, an old handoff, or a successful build.

## Database isolation and migrations

The recorded infrastructure uses Supabase project `rachel-tracker`
(`zgafubhzhxikuknihmnu`, ca-central-1), shared with other apps. Treat the actual
connection as authoritative and verify it before changing anything. Only the
`nitrate` schema belongs to this application. The recorded app role is
`nitrate_app`; application access isolation must be rechecked after role changes.
For that project, the recorded pooler is `aws-1-ca-central-1`, transaction port
6543 for app traffic and session port 5432 for DDL (`prepare: false`).

`npm run db:migrate` reads `.env.local` when variables are absent and uses the
`nitrate_migrations` journal. Never run a broad schema push on the shared project.
The ordered migration journal currently includes:

| Range | Changes |
| --- | --- |
| `0000`–`0004` | Baseline app, wheel/email, blind settings, round/activity and reveal activity |
| `0005`–`0010` | Movie-night utility, history/shares, discovery, curation, library and Network |
| `0011`–`0014` | Club ritual, cadence, live nomination uniqueness and invite links |
| `0015_round_theme` | Optional per-round theme metadata |
| `0016_club_wheel_overrides` | Manager pool/result attribution and result mode |
| `0017_club_discussion_experience` | Review posts and GIF URLs |
| `0018_email_confirmation` | When a member confirmed their email. Apply before deploying the code that reads it |
| `0019_clerk_accounts` | Which Clerk account a member uses |
| `0020_veto_and_ranked_voting` | Ranked ballots and vetoes. Apply before deploying the code that uses it |
| `0021_phone_reminders` | Devices, phone preferences and the push queue. Apply before deploying the code that uses it |
| `0022_streaming_services` | The streaming services a member has. Apply before deploying the code that uses it |
| `0023_film_record_visibility` | Who may see an imported film that has no diary entry. Apply before deploying the code that uses it |

Use the repository's canonical names and `drizzle/meta/_journal.json`. Older
local files named `0015_club_wheel_overrides` and
`0016_club_discussion_experience` were reconciled with upstream; do not reapply
them as extra migrations. Existing databases need journal/schema inspection,
not an assumption that a successful deployment applied SQL. No migration runs
as part of `next build` or Vercel startup.

For tests, set an isolated `TEST_DATABASE_URL`, run `npm run db:migrate:test`,
then `npm run test:integration`. The migration guard checks normalized host,
port and database identities against app URLs; the integration setup additionally
rejects a test URL identical to `DATABASE_URL`. These guards do not establish
ownership of a database or detect every alias to the same target.

## Verification and release

```bash
npm run verify
npm run test:storage
git diff --check
```

`npm run verify` does not run the tests that write to a database. Test
counts belong in [STATUS](STATUS.md), where the date and coverage are explicit.
CI uses Node 22 and runs three jobs on pull requests and main: `npm run verify`
with the storage checks, the database tests, and the browser tests. The last two
each build an empty database from the migrations, on the runner's own PostgreSQL.

The browser tests in `e2e/` cover sign-up, email confirmation, password reset, a
voting round and a wheel round with three people, and import and export. They
run against a production build. Email goes to the server log, films come from
the test database, and any page error fails the test. If one fails in GitHub,
its trace is attached to the run for a week.

GitHub `main` is connected to Vercel production. Before publishing runtime
changes, inspect the database migration state, run appropriate verification,
and preserve unrelated local work. After publishing, verify the GitHub SHA,
Vercel `READY` state and matching SHA, then check the canonical site. A successful
build cannot validate signed-in journeys, email delivery or schema state.

For manual deployment, use the configured Vercel account/CLI. Do not paste
credentials into commands, documentation, screenshots or reports. Deploy-scoped
tokens may lack project-setting permissions.

## Schedulers and updates

`vercel.json` schedules `/api/cron/weekly-picks` at **17:00 UTC daily**. It opens
due rounds by the club's local weekday, dispatches screening reminders, flushes
queued email and prunes expired sessions/rate limits. The stored weekly hour
is reserved; it does not create an hourly scheduler. `/api/cron/reminders` runs at
**22:00 UTC daily** and repeats only the reminders, for whatever was planned since. It then uses up to
30 seconds to fetch genres, length and main credits for films in members' libraries.

Phone reminders use standard web push. `notify` queues a row, and it is sent after
the response, or by the next scheduled run. The signing key is derived from
`SESSION_SECRET`: changing that secret also makes each device register again the
next time its owner opens the site.

`/api/cron/network-eligibility` exists but has no schedule in `vercel.json`.
Network auto-unlock requires daily evidence over seven eligible days. Wire a
reviewed scheduler before relying on automatic unlocks.

Club pages use `ClubPulse`, not websockets: poll every 5 seconds, slow to 20
seconds after two idle minutes, stop after ten, pause when hidden and resume on
visibility/focus. Other pages generally reflect changes on refresh/navigation.

## Administration and troubleshooting

| Route | Operation |
| --- | --- |
| `/admin` | Product metrics |
| `/admin/reports` | Moderation queue |
| `/admin/users` | Suspension and roles |
| `/admin/clubs` | Club inspection |
| `/admin/movies` | Catalogue repair |
| `/admin/email` | Outbox status and manual flush |
| `/admin/audit` | Moderation audit log |
| `/admin/network` | Eligibility evidence and feature controls |

Admin/moderator access is enforced by the server. Bootstrap an administrator
only for an explicitly identified account in the confirmed database. Never
infer admin rights from a test username.

For failures, inspect Vercel runtime logs first. Check database reachability,
provider availability and outbox attempts. Media uploads are stored as PostgreSQL
`bytea` and served through `/media/[id]` with immutable caching; a future move
to object storage needs a deliberate migration. Avoid deleting test accounts
or live club data as routine housekeeping.

For a large local folder, use [STORAGE](STORAGE.md). Source, secrets and Git
history are not cleanup targets.
