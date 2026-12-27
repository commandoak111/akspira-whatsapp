/**
 * Backup/restore smoke (Slice 3).
 * Default: seed demo in-memory, snapshot -> JSON -> restore -> verify.
 * With DATABASE_URL + --pg: also prints the pg_dump/pg_restore drill commands
 * (never runs them against a live DB from here; owner runs the drill).
 * Usage: npm run backup:smoke [-- --out=/tmp/akspira-snapshot.json]
 */
import { writeFileSync } from 'node:fs';
import { createContext } from '../src/app.ts';
import { seedDemo } from '../src/seed.ts';
import { exportStoreSnapshot, verifySnapshotRoundTrip } from '../src/modules/backup.service.ts';

const ctx = createContext();
seedDemo(ctx);
const result = verifySnapshotRoundTrip(ctx.store);
console.log('backup/restore smoke OK', JSON.stringify(result, null, 2));

const outArg = process.argv.find((a) => a.startsWith('--out='));
if (outArg) {
  const path = outArg.slice('--out='.length);
  writeFileSync(path, JSON.stringify(exportStoreSnapshot(ctx.store), null, 2));
  console.log(`snapshot written to ${path} (contains demo data only in this smoke run)`);
}
if (process.argv.includes('--pg')) {
  console.log([
    '',
    'Postgres drill (run manually on staging, see docs/backup-restore.md):',
    '  pg_dump "$DATABASE_URL" -Fc -f akspira-$(date +%F-%H%M).dump',
    '  pg_restore --clean --if-exists -d "$DATABASE_URL" akspira-<stamp>.dump',
    '  npm run migrate && npm start   # then check /ready + dashboard + wallet',
  ].join('\n'));
}
