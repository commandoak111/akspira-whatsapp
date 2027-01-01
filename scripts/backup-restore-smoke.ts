/**
 * Backup/restore smoke (Slice 3; drill hardening Team B 2026-12-29).
 * Default: seed demo in-memory, snapshot -> JSON -> restore -> verify
 * (counts, wallet ledger reconciliation, referential integrity).
 * --out=<file>: also write the demo snapshot JSON.
 * --verify-file=<file>: verify a snapshot JSON file (checksum, duplicates,
 *   wallet ledger sum vs balances, tenant/project references) and exit
 *   non-zero on any problem. Use after copying a snapshot anywhere.
 * --pg: print the Postgres restore-drill commands (never runs them; the
 *   owner runs the drill). The drill restores into a CLONE database —
 *   never pg_restore --clean over the live DATABASE_URL.
 * Usage: npm run backup:smoke [-- --out=/tmp/akspira-snapshot.json]
 *        npm run backup:smoke -- --verify-file=/tmp/akspira-snapshot.json
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createContext } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { seedDemo } from '../src/seed.ts';
import {
  exportStoreSnapshot, verifySnapshotIntegrity, verifySnapshotRoundTrip,
  type StoreSnapshot,
} from '../src/modules/backup.service.ts';

// Explicit exit on every path: createContext() opens a BullMQ/Redis queue
// when REDIS_URL is set (as in the CI integration job), and those sockets
// keep the event loop alive forever — the 2027-01-01 PR #1 integration job
// printed "snapshot written" then hung until the 15-minute job timeout.
// This smoke is in-memory by design, so it must never connect to the real
// Redis/Postgres from the environment; null both URLs, close the queue,
// and exit explicitly as a belt-and-braces guard.
async function main(): Promise<number> {
  const verifyArg = process.argv.find((a) => a.startsWith('--verify-file='));
  if (verifyArg) {
    const path = verifyArg.slice('--verify-file='.length);
    try {
      const snapshot = JSON.parse(readFileSync(path, 'utf8')) as StoreSnapshot;
      const report = verifySnapshotIntegrity(snapshot);
      console.log(`snapshot file OK: ${path}`, JSON.stringify(report, null, 2));
    } catch (e) {
      console.error(`snapshot file FAILED: ${path}: ${e instanceof Error ? e.message : e}`);
      return 1;
    }
  } else {
    const ctx = createContext({ ...loadConfig(), redisUrl: null, databaseUrl: null });
    try {
      seedDemo(ctx);
      const result = verifySnapshotRoundTrip(ctx.store);
      console.log('backup/restore smoke OK', JSON.stringify(result, null, 2));

      const outArg = process.argv.find((a) => a.startsWith('--out='));
      if (outArg) {
        const path = outArg.slice('--out='.length);
        writeFileSync(path, JSON.stringify(exportStoreSnapshot(ctx.store), null, 2));
        console.log(`snapshot written to ${path} (contains demo data only in this smoke run)`);
      }
    } finally {
      await ctx.queue.close?.().catch(() => undefined);
    }
  }
  if (process.argv.includes('--pg')) {
  console.log([
    '',
    'Postgres restore drill (run manually; full runbook docs/backup-restore.md).',
    'Restore into a CLONE database first — never --clean over live DATABASE_URL:',
    '  pg_dump "$DATABASE_URL" -Fc -f akspira-$(date +%F-%H%M).dump',
    '  createdb akspira_restore_drill   # scratch DB, or a provider branch',
    '  pg_restore --clean --if-exists -d "$CLONE_DATABASE_URL" akspira-<stamp>.dump',
    '  CLONE_DATABASE_URL=... npm run migrate:clone-check   # migrations + idempotency on the clone',
    '  # point a staging API at the clone, then check /ready, owner login,',
    '  # dashboard counts, wallet balance vs ledger, audit log; time it (RTO).',
    '  # Only after the clone verifies: schedule the real restore/cutover.',
  ].join('\n'));
}
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error(`backup/restore smoke FAILED: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  });
