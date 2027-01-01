/**
 * WA-Q2: migrations against real Postgres (audit 2027-01-01).
 * Empty apply 001->013, re-run no-op, seeded upgrade, checksum drift,
 * and whole-set rollback on a bad migration.
 *
 * Env-gated: skips cleanly without DATABASE_URL; hard-refuses any
 * database whose name does not end in _test (see helpers.ts).
 * Run: DATABASE_URL=postgres://.../akspira_whatsapp_test npm run test:integration
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../../src/migrate.ts';
import { createPgPool, type PgPoolLike } from '../../src/store/pg-store.ts';
import { ENTITY_DEFS } from '../../src/store/pg-sync.ts';
import {
  ensureDatabaseExists, parseTestDatabaseUrl, resetPublicSchema,
  siblingTestDatabaseUrl, skipWithoutDb, testDatabaseUrl,
} from './helpers.ts';

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'db', 'migrations');

test('guard: only *_test databases are accepted, absence skips', () => {
  assert.equal(parseTestDatabaseUrl(undefined), null);
  assert.equal(
    parseTestDatabaseUrl('postgres://u:p@127.0.0.1:5432/akspira_whatsapp_test'),
    'postgres://u:p@127.0.0.1:5432/akspira_whatsapp_test');
  assert.throws(
    () => parseTestDatabaseUrl('postgres://u:p@127.0.0.1:5432/akspira_whatsapp'),
    /must end in _test/);
  assert.throws(
    () => parseTestDatabaseUrl('postgres://u:p@127.0.0.1:5432/test_backup'),
    /must end in _test/);
  assert.throws(() => parseTestDatabaseUrl('not a url'), /not a valid URL/);
  assert.equal(
    siblingTestDatabaseUrl('postgres://u:p@127.0.0.1:5432/akspira_whatsapp_test', 'migrations'),
    'postgres://u:p@127.0.0.1:5432/akspira_whatsapp_migrations_test');
});

let pool: PgPoolLike | null = null;
before(async () => {
  if (testDatabaseUrl) {
    // Own sibling database: test files run in parallel (see helpers.ts).
    const ownUrl = siblingTestDatabaseUrl(testDatabaseUrl, 'migrations');
    await ensureDatabaseExists(ownUrl);
    pool = await createPgPool(ownUrl);
  }
});
after(async () => { await pool?.end?.(); });

async function migrationFiles(): Promise<string[]> {
  return (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
}

test('empty database: full migration set applies, tables + checksums recorded',
  { skip: skipWithoutDb }, async () => {
    await resetPublicSchema(pool!);
    const files = await migrationFiles();
    assert.ok(files.length >= 13, `expected at least 13 migrations, saw ${files.length}`);

    const applied = await runMigrations(pool!);
    assert.deepEqual(applied, files);

    const { rows: recorded } = await pool!.query(
      'select name, checksum from schema_migrations order by name');
    assert.deepEqual(recorded.map((r) => String(r.name)), files);
    assert.ok(recorded.every((r) => typeof r.checksum === 'string' && r.checksum.length === 64),
      'every applied migration has a sha256 checksum');

    const { rows: tables } = await pool!.query(
      `select table_name from information_schema.tables where table_schema = 'public'`);
    const tableNames = new Set(tables.map((r) => String(r.table_name)));
    for (const def of ENTITY_DEFS) {
      assert.ok(tableNames.has(def.table), `entity table ${def.table} exists after migrations`);
    }
  });

test('re-run is a no-op (runner idempotent on a migrated database)',
  { skip: skipWithoutDb }, async () => {
    await resetPublicSchema(pool!);
    await runMigrations(pool!);
    assert.deepEqual(await runMigrations(pool!), []);
    assert.deepEqual(await runMigrations(pool!), []);
  });

test('seeded upgrade: partial set + live row, then remaining migrations keep the row',
  { skip: skipWithoutDb }, async () => {
    await resetPublicSchema(pool!);
    const files = await migrationFiles();
    const partialDir = await mkdtemp(join(tmpdir(), 'akspira-mig-partial-'));
    try {
      const head = files.slice(0, 5);
      for (const f of head) await copyFile(join(migrationsDir, f), join(partialDir, f));
      assert.deepEqual(await runMigrations(pool!, partialDir), head);

      const { rows } = await pool!.query(
        `insert into tenants (name, plan) values ('Upgrade Probe', 'growth') returning id`);
      const tenantId = String(rows[0].id);

      const rest = await runMigrations(pool!);
      assert.deepEqual(rest, files.slice(5));

      const { rows: kept } = await pool!.query(
        'select name from tenants where id = $1', [tenantId]);
      assert.equal(kept[0]?.name, 'Upgrade Probe');
    } finally {
      await rm(partialDir, { recursive: true, force: true });
    }
  });

test('checksum drift on an applied migration is a loud failure',
  { skip: skipWithoutDb }, async () => {
    await resetPublicSchema(pool!);
    await runMigrations(pool!);
    await pool!.query(
      `update schema_migrations set checksum = 'deadbeef' where name = '001_init.sql'`);
    await assert.rejects(() => runMigrations(pool!), /Migration drift: 001_init\.sql/);
  });

test('a bad migration rolls back the whole set (no half-applied schema)',
  { skip: skipWithoutDb }, async () => {
    await resetPublicSchema(pool!);
    const badDir = await mkdtemp(join(tmpdir(), 'akspira-mig-bad-'));
    try {
      await writeFile(join(badDir, '001_probe.sql'),
        'create table audit_qa_probe (id int primary key);\n');
      await writeFile(join(badDir, '002_broken.sql'),
        'create table audit_qa_broken (id int primary key,);\n'); // syntax error
      await assert.rejects(() => runMigrations(pool!, badDir));
      const { rows } = await pool!.query(
        `select table_name from information_schema.tables
          where table_schema = 'public'
            and table_name in ('audit_qa_probe', 'audit_qa_broken', 'schema_migrations')`);
      assert.deepEqual(rows, [], 'transaction rolled back: no probe table, no migration record');
    } finally {
      await rm(badDir, { recursive: true, force: true });
    }
  });
