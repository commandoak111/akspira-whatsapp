/**
 * WA-Q1/Q2 integration-suite guards (audit 2027-01-01).
 *
 * These tests run against REAL Postgres/Redis and reset schemas / create
 * queues, so the safety rules are hard, not advisory:
 * - No DATABASE_URL / REDIS_URL  -> suite skips cleanly (unit CI stays green).
 * - DATABASE_URL set but the database name does not end in `_test`
 *   -> throw at load time. Never silently skip, never touch it.
 * - REDIS_URL set but the host is not local/compose -> throw, unless the
 *   operator explicitly sets ALLOW_REMOTE_TEST_REDIS=1 for a throwaway Redis.
 * Minimal env only: nothing here inherits other process.env values into the
 * app config (WA-Q9 hygiene).
 */
import { createPgPool, type PgPoolLike } from '../../src/store/pg-store.ts';

export function parseTestDatabaseUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('DATABASE_URL is set but is not a valid URL; refusing to run integration tests');
  }
  const dbName = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to run integration tests against database "${dbName}": ` +
      'the database name must end in _test (these tests drop and recreate the public schema)');
  }
  return raw;
}

export function parseTestRedisUrl(
  raw: string | undefined,
  env: Record<string, string | undefined> = process.env,
): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('REDIS_URL is set but is not a valid URL; refusing to run integration tests');
  }
  const localHosts = new Set(['127.0.0.1', 'localhost', '::1', 'redis']);
  if (!localHosts.has(url.hostname) && env.ALLOW_REMOTE_TEST_REDIS !== '1') {
    throw new Error(
      `Refusing to run integration tests against Redis host "${url.hostname}": ` +
      'use a local/compose Redis, or set ALLOW_REMOTE_TEST_REDIS=1 for a throwaway instance');
  }
  return raw;
}

/** Resolved once at import; a bad target fails the file loudly (by design). */
export const testDatabaseUrl = parseTestDatabaseUrl(process.env.DATABASE_URL);
export const testRedisUrl = parseTestRedisUrl(process.env.REDIS_URL);

export const skipWithoutDb = testDatabaseUrl
  ? false
  : 'DATABASE_URL not set (integration suite needs a real Postgres *_test database)';
export const skipWithoutRedis = testRedisUrl
  ? false
  : 'REDIS_URL not set (integration suite needs a real Redis)';

/**
 * Node's test runner executes test FILES in parallel, and each Postgres
 * file resets the public schema — sharing one database would have the
 * files dropping each other's tables. Each file therefore gets a sibling
 * database (base name minus `_test`, plus `_<label>_test`), created on
 * demand via the base database. Still hard-gated to *_test names.
 */
export function siblingTestDatabaseUrl(raw: string, label: string): string {
  const base = parseTestDatabaseUrl(raw)!;
  const url = new URL(base);
  const dbName = decodeURIComponent(url.pathname.replace(/^\//, ''));
  const stem = dbName.replace(/_test$/, '');
  const safeLabel = label.replace(/[^a-z0-9_]/gi, '_').toLowerCase();
  url.pathname = `/${stem}_${safeLabel}_test`;
  return parseTestDatabaseUrl(url.toString())!;
}

export async function ensureDatabaseExists(databaseUrl: string): Promise<void> {
  const target = new URL(parseTestDatabaseUrl(databaseUrl)!);
  const dbName = decodeURIComponent(target.pathname.replace(/^\//, ''));
  const admin = new URL(target.toString());
  admin.pathname = '/postgres';
  const pool = await createPgPool(admin.toString());
  try {
    const { rows } = await pool.query(
      'select 1 from pg_database where datname = $1', [dbName]);
    if (!rows.length) {
      // dbName is derived from the gated *_test URL + a sanitised label.
      await pool.query(`create database "${dbName.replace(/"/g, '')}"`);
    }
  } finally {
    await pool.end?.();
  }
}

/**
 * Drop and recreate the public schema. Only ever called after
 * parseTestDatabaseUrl has proven the target database ends in _test.
 */
export async function resetPublicSchema(pool: PgPoolLike): Promise<void> {
  await pool.query('drop schema public cascade');
  await pool.query('create schema public');
}

/** Poll `check` until truthy or the deadline passes; returns the last value. */
export async function waitFor<T>(
  check: () => Promise<T> | T,
  opts: { timeoutMs?: number; intervalMs?: number; label?: string } = {},
): Promise<NonNullable<T>> {
  const deadline = Date.now() + (opts.timeoutMs ?? 10_000);
  let last = await check();
  while (!last && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, opts.intervalMs ?? 50));
    last = await check();
  }
  if (!last) throw new Error(`Timed out waiting for ${opts.label || 'condition'}`);
  return last as NonNullable<T>;
}
