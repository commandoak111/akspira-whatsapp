# Backup & restore runbook (Stage 4 draft — owner to confirm schedule/host)
<!-- Team B pre-approval drill hardening: 2026-12-29. Restore is clone-first;
     the old wording restored --clean straight over $DATABASE_URL. -->

## What to back up
1. **PostgreSQL** (source of truth when DATABASE_URL set): all tenant data,
   wallet ledger, audit log, encrypted Meta tokens.
2. **Secrets** (password manager, never in repo): JWT_SECRET,
   TOKEN_ENCRYPTION_KEY (losing it = onboarded Meta tokens unrecoverable,
   clients must re-run embedded signup), META_APP_SECRET, webhook verify token.
   A DB restore without the same TOKEN_ENCRYPTION_KEY restores rows whose
   Meta tokens cannot be decrypted — back secrets up separately, test both.
3. **Media storage**: in-memory by default (lost on restart). Before client
   media matters, move to S3-compatible storage and back that bucket up.
4. Redis/BullMQ is a queue, not a store of record — no backup; jobs are
   re-derivable (campaign recipients + bookings live in Postgres).

## Backup (managed Postgres preferred)
- Enable provider automated daily backups + point-in-time recovery.
- Manual logical backup before every migration/deploy:
  `pg_dump "$DATABASE_URL" -Fc -f akspira-$(date +%F-%H%M).dump`
- Store dumps encrypted, off-host, retain 7 daily + 4 weekly. [OWNER: confirm]
- A backup that has never been restored is a hope, not a backup: run the
  drill below at least once before the first paying client, then quarterly.

## Restore drill — clone first (do this on staging before first client)
Never `pg_restore --clean` over the live DATABASE_URL as a "drill": --clean
drops objects first, so a bad dump or wrong target destroys the live DB
before you learn anything. Restore into a scratch/clone DB, verify, and
only then plan any real cutover.

1. Take/choose a dump: `pg_dump "$DATABASE_URL" -Fc -f akspira-$(date +%F-%H%M).dump`
2. Provision a scratch Postgres (local `createdb akspira_restore_drill`, a
   Neon branch, or a throwaway Render DB) and export it as
   `CLONE_DATABASE_URL` — a different host/database from `DATABASE_URL`.
3. Restore into the clone only:
   `pg_restore --clean --if-exists -d "$CLONE_DATABASE_URL" akspira-<stamp>.dump`
4. Verify migrations on the clone (applies any newer migrations, then
   re-runs to prove idempotency; refuses if CLONE == live DATABASE_URL):
   `npm run migrate:clone-check`
   For a from-empty clone test (no dump), skip step 3: the same command
   proves a fresh DB takes 001–011 and a second run applies nothing.
5. Point a staging API at the clone (`DATABASE_URL=$CLONE_DATABASE_URL`
   for that process only), start it, check `/ready`.
6. Smoke: owner login, dashboard counts vs production, wallet balance vs
   ledger sum per project, audit log visible, one mock template send.
   Spot-check row counts, e.g.
   `psql "$CLONE_DATABASE_URL" -c "select count(*) from tenants"` and
   `select name, checksum is not null from schema_migrations order by name`.
7. Time the whole drill (that is your RTO evidence) and record it below.
8. Drop the clone DB when done — it contains production data.

App-layer snapshot check (no Postgres needed):
`npm run backup:smoke` round-trips a seeded in-memory snapshot;
`npm run backup:smoke -- --verify-file=<snapshot.json>` verifies a snapshot
file's checksum, duplicate keys, wallet ledger sum vs balances, and
tenant/project references, exiting non-zero on any problem.

## Drill log
| Date | Dump age | Clone target | Duration (RTO) | Verified by | Result |
|---|---|---|---|---|---|
| — | — | — | — | — | Not yet run against live Postgres; VM has no Postgres service (no psql/docker). Static migration audit + fake-pool runner tests: test/preapproval-migrations-csp.test.ts (2026-12-29). Owner/staging to run steps 1–8. |

## Rollback
- App: redeploy previous container image/commit (see staging-runbook.md).
- Data: migrations are additive and idempotent; the runner records a
  SHA-256 checksum per applied file and refuses to boot on drift. Restore
  the pre-deploy dump (clone-first, above) only if a migration corrupted
  data (accepts losing writes since the dump).
