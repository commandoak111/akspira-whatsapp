/**
 * Postgres migration clone test (Team B pre-approval, 2026-12-29).
 *
 * Proves, against a real Postgres, that a FRESH database takes the full
 * 001-011 set and that re-running the runner is a no-op (idempotency at
 * the runner level; every file is also individually idempotent, so a
 * compose-initdb-provisioned DB re-applies cleanly too).
 *
 * Run it ONLY against a scratch/clone database, never production:
 *   createdb akspira_clone_test   # or a throwaway Neon/Render branch
 *   CLONE_DATABASE_URL=postgres://…/akspira_clone_test npm run migrate:clone-check
 *
 * Guardrails (assertCloneTarget, unit-tested):
 * - CLONE_DATABASE_URL is required; DATABASE_URL alone is never used.
 * - Refuses if CLONE_DATABASE_URL equals DATABASE_URL (same host+db).
 * - Refuses a database whose name does not look like a scratch/clone/test
 *   DB unless --i-understand-this-is-a-scratch-db is passed.
 * This script only runs migrations + read-only inventory queries. It does
 * not seed, send, or touch any other database.
 */
import { createPgPool } from '../src/store/pg-store.ts';
import { runMigrations } from '../src/migrate.ts';

export function assertCloneTarget(
  env: Record<string, string | undefined>, argv: string[] = [],
): string {
  const cloneUrl = env.CLONE_DATABASE_URL;
  if (!cloneUrl) {
    throw new Error(
      'CLONE_DATABASE_URL is required (a scratch/clone Postgres). ' +
      'DATABASE_URL is deliberately never used by this script.');
  }
  let clone: URL;
  try { clone = new URL(cloneUrl); } catch {
    throw new Error('CLONE_DATABASE_URL is not a valid URL');
  }
  const dbName = clone.pathname.replace(/^\//, '');
  if (env.DATABASE_URL) {
    try {
      const prod = new URL(env.DATABASE_URL);
      if (prod.host === clone.host && prod.pathname === clone.pathname) {
        throw new Error(
          'CLONE_DATABASE_URL points at the same host+database as DATABASE_URL — ' +
          'refusing to run a clone test against the live database.');
      }
    } catch (e) {
      if (e instanceof Error && e.message.includes('refusing')) throw e;
      // Unparseable DATABASE_URL: cannot prove difference, so refuse.
      throw new Error('DATABASE_URL is set but unparseable — cannot prove the clone target differs; refusing.');
    }
  }
  if (!/(clone|scratch|test|tmp|drill)/i.test(dbName)
    && !argv.includes('--i-understand-this-is-a-scratch-db')) {
    throw new Error(
      `Database name "${dbName}" does not look like a scratch/clone/test DB. ` +
      'Rename it (e.g. akspira_clone_test) or pass --i-understand-this-is-a-scratch-db.');
  }
  return cloneUrl;
}

async function main(): Promise<void> {
  const url = assertCloneTarget(process.env, process.argv.slice(2));
  const pool = await createPgPool(url);
  try {
    const first = await runMigrations(pool);
    console.log(`first run applied: ${first.length ? first.join(', ') : '(none — DB was not fresh)'}`);
    const second = await runMigrations(pool);
    if (second.length !== 0) {
      throw new Error(`clone check FAILED: second run applied ${second.join(', ')} — runner is not idempotent`);
    }
    console.log('second run applied: (none) — runner idempotent OK');

    const { rows: tables } = await pool.query(
      `select table_name from information_schema.tables
        where table_schema = 'public' order by table_name`);
    console.log(`public tables (${tables.length}): ${tables.map((r) => String(r.table_name)).join(', ')}`);
    const { rows: recorded } = await pool.query(
      'select name, checksum is not null as has_checksum from schema_migrations order by name');
    console.log(`schema_migrations rows: ${recorded.length}, all checksummed: ${
      recorded.every((r) => r.has_checksum === true)}`);
    if (recorded.length === 0) throw new Error('clone check FAILED: schema_migrations is empty');
    console.log('migration clone check OK');
  } finally {
    await pool.end?.();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
