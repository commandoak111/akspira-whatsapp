/**
 * Regression: backup smoke must exit even when REDIS_URL/DATABASE_URL are
 * set (CI integration job env). Before the fix, createContext() opened a
 * BullMQ/Redis queue whose sockets kept the event loop alive; the script
 * printed "snapshot written" then hung until the 15-minute CI job timeout
 * (PR #1, 2027-01-01). The smoke is in-memory by design and must not
 * connect to env Redis/Postgres at all.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('backup smoke exits promptly with REDIS_URL/DATABASE_URL set', () => {
  const out = join(mkdtempSync(join(tmpdir(), 'wa-backup-smoke-')), 'snapshot.json');
  const env = {
    ...process.env,
    // Unreachable on purpose: any real connection attempt would hang/retry.
    REDIS_URL: 'redis://127.0.0.1:6399',
    DATABASE_URL: 'postgres://127.0.0.1:6398/akspira_whatsapp_test',
  };
  const write = spawnSync(
    process.execPath,
    ['scripts/backup-restore-smoke.ts', `--out=${out}`],
    { env, timeout: 30_000, encoding: 'utf8' },
  );
  assert.equal(write.error, undefined, `script must not time out: ${write.error}`);
  assert.equal(write.status, 0, write.stderr);
  assert.match(write.stdout, /snapshot written to/);

  const verify = spawnSync(
    process.execPath,
    ['scripts/backup-restore-smoke.ts', `--verify-file=${out}`],
    { env, timeout: 30_000, encoding: 'utf8' },
  );
  assert.equal(verify.error, undefined, `verify must not time out: ${verify.error}`);
  assert.equal(verify.status, 0, verify.stderr);
  assert.match(verify.stdout, /snapshot file OK/);
});
