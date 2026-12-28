import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPgPool, type PgPoolLike } from './store/pg-store.ts';

/**
 * Migration runner: applies db/migrations/*.sql in filename order, once each,
 * tracked in schema_migrations. Run: DATABASE_URL=... npm run migrate
 * (requires optional `pg` package). Compose also auto-applies on first boot
 * via docker-entrypoint-initdb.d, but this runner is the upgrade path — and
 * every migration file is idempotent, so the runner re-applying the set a
 * compose-provisioned DB already has (to record schema_migrations) is a
 * no-op instead of a boot crash.
 *
 * Hardening (Team B pre-approval, 2026-12-29):
 * - Whole run in ONE transaction under a pg advisory xact lock when the pool
 *   can hand out a client (real `pg` Pool can): API + worker booting together
 *   serialise instead of racing DDL / schema_migrations inserts, and a
 *   failure mid-set rolls the whole set back rather than leaving a
 *   half-applied schema with no record of where it stopped. Fake pools in
 *   unit tests have no connect(), so they keep the sequential pool.query
 *   path — same statements, no transaction (test doubles only).
 * - SHA-256 checksum per applied file, verified on every run: editing an
 *   already-applied migration is a loud boot failure, not silent drift
 *   between staging/prod/clone. Legacy rows (applied before checksums, or
 *   by compose initdb) have NULL checksum and are backfilled with the
 *   current file's checksum on first run under this runner — that first
 *   run therefore trusts the current files for legacy rows; every later
 *   edit is caught.
 * - Filename shape validated (NNN_name.sql, unique numeric prefix) so a
 *   misnamed file cannot silently sort into the wrong position.
 */

/** Arbitrary but stable key; only this runner takes it. */
export const MIGRATION_ADVISORY_LOCK_KEY = 727_001;

export function migrationChecksum(sql: string): string {
  return createHash('sha256').update(sql).digest('hex');
}

export function validateMigrationFiles(files: string[]): string[] {
  const sorted = [...files].sort();
  const prefixes = new Map<string, string>();
  for (const file of sorted) {
    const m = /^(\d{3})_[a-z0-9_]+\.sql$/.exec(file);
    if (!m) {
      throw new Error(
        `Invalid migration filename "${file}": expected NNN_snake_case.sql ` +
        '(zero-padded prefix keeps filename order == apply order)');
    }
    const clash = prefixes.get(m[1]);
    if (clash) {
      throw new Error(`Duplicate migration prefix ${m[1]}: ${clash} and ${file} — renumber one of them`);
    }
    prefixes.set(m[1], file);
  }
  return sorted;
}

type QueryFn = PgPoolLike['query'];

async function applyMigrations(query: QueryFn, dir: string): Promise<string[]> {
  await query(`create table if not exists schema_migrations (
    name text primary key, applied_at timestamptz not null default now(),
    checksum text)`);
  // DBs provisioned before checksums (or by compose initdb + an older
  // runner) have the table without the column.
  await query('alter table schema_migrations add column if not exists checksum text');
  const { rows } = await query('select name from schema_migrations');
  const applied = new Set(rows.map((r) => String(r.name)));
  const { rows: checksumRows } = await query('select name, checksum from schema_migrations');
  const recordedChecksum = new Map(
    checksumRows.map((r) => [String(r.name), r.checksum == null ? null : String(r.checksum)]));

  const files = validateMigrationFiles(
    (await readdir(dir)).filter((f) => f.endsWith('.sql')));
  const done: string[] = [];
  for (const file of files) {
    const sql = await readFile(join(dir, file), 'utf8');
    const checksum = migrationChecksum(sql);
    if (applied.has(file)) {
      const recorded = recordedChecksum.get(file);
      if (recorded && recorded !== checksum) {
        throw new Error(
          `Migration drift: ${file} was already applied with checksum ` +
          `${recorded.slice(0, 12)}… but the file now hashes to ` +
          `${checksum.slice(0, 12)}…. Never edit an applied migration; ` +
          'add a new numbered migration instead. (If this edit was the ' +
          'intentional 2026-12-29 idempotency fix to 001/007 and this DB ' +
          'recorded a checksum before it, update that one row manually ' +
          'after confirming the schema matches.)');
      }
      if (!recorded) {
        await query(
          'update schema_migrations set checksum = $2 where name = $1 and checksum is null',
          [file, checksum]);
      }
      continue;
    }
    await query(sql);
    await query('insert into schema_migrations (name, checksum) values ($1, $2)',
      [file, checksum]);
    done.push(file);
  }
  return done;
}

export async function runMigrations(pool: PgPoolLike, migrationsDir?: string): Promise<string[]> {
  const dir = migrationsDir || join(dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations');
  if (!pool.connect) {
    // Unit-test fake pools only; a real pg Pool always has connect().
    return applyMigrations((text, params) => pool.query(text, params), dir);
  }
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
    const done = await applyMigrations((text, params) => client.query(text, params), dir);
    await client.query('commit');
    return done;
  } catch (e) {
    await client.query('rollback').catch(() => { /* surface the original error */ });
    throw e;
  } finally {
    client.release();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.DATABASE_URL;
  if (!url) { console.error('DATABASE_URL is required for migrations'); process.exit(1); }
  const pool = await createPgPool(url);
  try {
    const done = await runMigrations(pool);
    console.log(done.length ? `Applied migrations: ${done.join(', ')}` : 'No pending migrations');
  } finally {
    await pool.end?.();
  }
}
