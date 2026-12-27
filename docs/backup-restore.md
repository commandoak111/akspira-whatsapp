# Backup & restore runbook (Stage 4 draft — owner to confirm schedule/host)

## What to back up
1. **PostgreSQL** (source of truth when DATABASE_URL set): all tenant data,
   wallet ledger, audit log, encrypted Meta tokens.
2. **Secrets** (password manager, never in repo): JWT_SECRET,
   TOKEN_ENCRYPTION_KEY (losing it = onboarded Meta tokens unrecoverable,
   clients must re-run embedded signup), META_APP_SECRET, webhook verify token.
3. **Media storage**: in-memory by default (lost on restart). Before client
   media matters, move to S3-compatible storage and back that bucket up.
4. Redis/BullMQ is a queue, not a store of record — no backup; jobs are
   re-derivable (campaign recipients + bookings live in Postgres).

## Backup (managed Postgres preferred)
- Enable provider automated daily backups + point-in-time recovery.
- Manual logical backup before every migration/deploy:
  `pg_dump "$DATABASE_URL" -Fc -f akspira-$(date +%F-%H%M).dump`
- Store dumps encrypted, off-host, retain 7 daily + 4 weekly. [OWNER: confirm]

## Restore drill (do this on staging before first client)
1. Provision a fresh Postgres, set DATABASE_URL to it.
2. `pg_restore --clean --if-exists -d "$DATABASE_URL" akspira-<stamp>.dump`
3. `npm run migrate` (applies any newer migrations), start API, check `/ready`.
4. Smoke: demo/owner login, dashboard counts, wallet balance vs ledger,
   one mock template send, audit log visible.
5. Record drill date + duration here. Last drill: [OWNER TO FILL — not yet run
   against live Postgres; VM has no Postgres service.]

## Rollback
- App: redeploy previous container image/commit (see staging-runbook.md).
- Data: migrations are additive; restore the pre-deploy dump only if a
  migration corrupted data (accepts losing writes since the dump).
