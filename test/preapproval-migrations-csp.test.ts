/**
 * Team B pre-Meta-approval (2026-12-29): Postgres migration clone test +
 * backup restore drill + CSP/Embedded Signup popup.
 *
 * Honest scope: this VM has no psql/docker/embedded Postgres (checked:
 * psql, pg_dump, docker, postgres, initdb, pg-mem all absent), so no live
 * clone was run here. Instead: (1) a static SQL audit harness parses every
 * migration statement and fails on anything not provably idempotent,
 * (2) the runner is exercised against a stateful fake pool (transaction,
 * advisory lock, checksum drift, second-run no-op), and (3)
 * scripts/migration-clone-check.ts is the real-Postgres clone test for
 * staging/owner, with guardrails unit-tested here. No live DB, no sends.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { runMigrations, validateMigrationFiles, migrationChecksum } from '../src/migrate.ts';
import { ENTITY_DEFS } from '../src/store/pg-sync.ts';
import type { PgPoolLike } from '../src/store/pg-store.ts';
import { createContext, SECURITY_HEADERS } from '../src/app.ts';
import { seedDemo } from '../src/seed.ts';
import {
  exportStoreSnapshot, restoreStoreSnapshot, verifySnapshotIntegrity,
  type StoreSnapshot,
} from '../src/modules/backup.service.ts';
import { assertCloneTarget } from '../scripts/migration-clone-check.ts';

const read = (rel: string) => readFile(new URL(rel, import.meta.url), 'utf8');

/** Split SQL into statements, respecting single-quoted strings; strip -- comments. */
function splitStatements(sql: string): string[] {
  const noComments = sql.split('\n')
    .map((line) => {
      let inStr = false;
      for (let i = 0; i < line.length - 1; i++) {
        if (line[i] === "'") inStr = !inStr;
        if (!inStr && line[i] === '-' && line[i + 1] === '-') return line.slice(0, i);
      }
      return line;
    }).join('\n');
  const out: string[] = [];
  let cur = ''; let inStr = false;
  for (const ch of noComments) {
    if (ch === "'") inStr = !inStr;
    if (ch === ';' && !inStr) { out.push(cur); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

async function loadMigrations() {
  const dir = new URL('../db/migrations/', import.meta.url);
  const files = validateMigrationFiles(
    (await readdir(dir)).filter((f) => f.endsWith('.sql')));
  const migrations = [];
  for (const file of files) {
    const sql = await readFile(new URL(file, dir), 'utf8');
    migrations.push({ file, sql, statements: splitStatements(sql) });
  }
  return migrations;
}

test('teamB migrations: 001-013 contiguous, every statement provably idempotent', async () => {
  const migrations = await loadMigrations();
  assert.deepEqual(migrations.map((m) => m.file.slice(0, 3)),
    ['001', '002', '003', '004', '005', '006', '007', '008', '009', '010', '011', '012', '013']);

  for (const { file, statements } of migrations) {
    const droppedConstraints = new Set<string>();
    for (const stmt of statements) {
      const s = stmt.toLowerCase();
      const drop = /^alter table (\w+) drop constraint if exists (\w+)$/.exec(s);
      if (drop) { droppedConstraints.add(`${drop[1]}.${drop[2]}`); continue; }
      const addConstraint = /^alter table (\w+) add constraint (\w+) /.exec(s);
      if (addConstraint) {
        assert.ok(droppedConstraints.has(`${addConstraint[1]}.${addConstraint[2]}`),
          `${file}: ADD CONSTRAINT without preceding DROP CONSTRAINT IF EXISTS is not idempotent: ${stmt}`);
        continue;
      }
      const idempotent =
        /^create extension if not exists /.test(s)
        || /^create table if not exists /.test(s)
        || /^create (unique )?index if not exists /.test(s)
        || /^alter table \w+ add column if not exists /.test(s)
        // 005: uuid -> text widening; re-running text->text is a no-op.
        || /^alter table \w+ alter column \w+ type text using \w+::text$/.test(s)
        // Guarded backfill/dedupe UPDATEs (checked in detail below).
        || /^update /.test(s);
      assert.ok(idempotent,
        `${file}: statement is not provably idempotent (clone/re-apply would fail): ${stmt}`);
    }
  }

  // The three UPDATE migrations must keep their re-run guards.
  const byFile = Object.fromEntries(migrations.map((m) => [m.file, m.sql]));
  assert.match(byFile['007_slice3_billing.sql'],
    /UPDATE tenants SET subscription_status = 'active'\s+WHERE subscription_status = 'trial'/,
    '007 re-apply must not resurrect suspended tenants');
  for (const f of ['009_wave3_hardening.sql', '010_wave4_catalog_unique.sql']) {
    assert.match(byFile[f], /EXISTS \(\s+SELECT 1 FROM projects earlier/,
      `${f}: dedupe keeps earliest, later duplicates unlinked`);
  }
});

test('teamB migrations: schema inventory matches pg-sync, FK order + tenant scoping', async () => {
  const migrations = await loadMigrations();
  const createdAt = new Map<string, number>(); // table -> migration index
  const tableBodies = new Map<string, string>();
  migrations.forEach(({ statements }, idx) => {
    for (const stmt of statements) {
      const create = /^create table if not exists (\w+) \((.*)\)$/i.exec(stmt);
      if (create) {
        assert.ok(!createdAt.has(create[1]), `table ${create[1]} created twice`);
        createdAt.set(create[1], idx);
        tableBodies.set(create[1], create[2]);
      }
    }
  });

  // Every table pg-sync persists exists in migrations and vice versa —
  // a missing table here is a first-boot crash on a fresh clone.
  assert.deepEqual([...createdAt.keys()].sort(),
    ENTITY_DEFS.map((d) => d.table).sort());

  // FK references and ALTER targets must exist by the time they are used.
  migrations.forEach(({ file, statements }, idx) => {
    for (const stmt of statements) {
      for (const ref of stmt.matchAll(/references (\w+)\(/gi)) {
        assert.ok(createdAt.has(ref[1]) && createdAt.get(ref[1])! <= idx,
          `${file}: references ${ref[1]} before it is created`);
      }
      const alter = /^alter table (\w+) /i.exec(stmt);
      if (alter) {
        assert.ok(createdAt.has(alter[1]) && createdAt.get(alter[1])! <= idx,
          `${file}: alters ${alter[1]} before it is created`);
      }
    }
  });

  // Tenant scoping: every table carries tenant_id except the tenant root
  // itself and the two token/provider ledgers keyed by user/provider.
  const exceptions = new Set(['tenants', 'password_resets', 'payment_webhook_events']);
  for (const [table, body] of tableBodies) {
    if (exceptions.has(table)) continue;
    assert.match(body, /\btenant_id\b/, `${table} must carry tenant_id`);
  }
});

/** Stateful fake pool: schema_migrations + transaction bookkeeping. */
function fakePgPool() {
  const recorded = new Map<string, string | null>();
  const calls: string[] = [];
  const query = async (text: string, params?: unknown[]) => {
    calls.push(text);
    const t = text.toLowerCase();
    if (t.startsWith('select name from schema_migrations')) {
      return { rows: [...recorded.keys()].map((name) => ({ name })) };
    }
    if (t.startsWith('select name, checksum from schema_migrations')) {
      return { rows: [...recorded].map(([name, checksum]) => ({ name, checksum })) };
    }
    if (t.startsWith('insert into schema_migrations')) {
      recorded.set(String(params?.[0]), String(params?.[1]));
    }
    if (t.startsWith('update schema_migrations set checksum')) {
      if (recorded.get(String(params?.[0])) == null) {
        recorded.set(String(params?.[0]), String(params?.[1]));
      }
    }
    return { rows: [] };
  };
  const pool: PgPoolLike = {
    query,
    connect: async () => ({ query, release: () => { calls.push('release'); } }),
  };
  return { pool, recorded, calls };
}

test('teamB runner: clone apply once, second run no-op, txn + advisory lock, checksums', async () => {
  const { pool, recorded, calls } = fakePgPool();
  const first = await runMigrations(pool);
  assert.equal(first.length, 13);
  assert.equal(first[0], '001_init.sql');
  assert.equal(first[10], '011_wave5_saved_replies.sql');
  assert.equal(first[11], '012_user_token_version.sql');
  assert.equal(first[12], '013_subscription_change_requests.sql');
  assert.equal(recorded.size, 13);
  for (const [name, checksum] of recorded) {
    assert.equal(checksum, migrationChecksum(await read(`../db/migrations/${name}`)), name);
  }
  assert.ok(calls.includes('begin') && calls.includes('commit'));
  assert.ok(calls.some((c) => c.includes('pg_advisory_xact_lock')),
    'concurrent API+worker boots must serialise on the advisory lock');
  assert.ok(!calls.includes('rollback'));

  const second = await runMigrations(pool);
  assert.deepEqual(second, [], 're-running against a migrated clone applies nothing');
});

test('teamB runner: checksum drift fails loudly and rolls back; legacy rows backfill', async () => {
  const drift = fakePgPool();
  drift.recorded.set('001_init.sql', 'deadbeef'.repeat(8));
  await assert.rejects(() => runMigrations(drift.pool), /Migration drift: 001_init\.sql/);
  assert.ok(drift.calls.includes('rollback'), 'drift must roll the transaction back');
  assert.ok(!drift.calls.includes('commit'));

  const legacy = fakePgPool();
  legacy.recorded.set('001_init.sql', null); // applied before checksums existed
  const done = await runMigrations(legacy.pool);
  assert.equal(done.length, 12, 'legacy-applied 001 is skipped, rest apply');
  assert.equal(legacy.recorded.get('001_init.sql'),
    migrationChecksum(await read('../db/migrations/001_init.sql')),
    'legacy checksum backfilled from current file');

  assert.throws(() => validateMigrationFiles(['1_bad.sql']), /Invalid migration filename/);
  assert.throws(() => validateMigrationFiles(['012_a.sql', '012_b.sql']),
    /Duplicate migration prefix 012/);
  assert.deepEqual(validateMigrationFiles(['002_b.sql', '001_a.sql']),
    ['001_a.sql', '002_b.sql']);
});

test('teamB clone-check guardrails: never the live DB, scratch name required', () => {
  assert.throws(() => assertCloneTarget({}), /CLONE_DATABASE_URL is required/);
  assert.throws(() => assertCloneTarget({
    CLONE_DATABASE_URL: 'postgres://u:p@db.example.com:5432/akspira_clone_test',
    DATABASE_URL: 'postgres://u:p@db.example.com:5432/akspira_clone_test',
  }), /same host\+database as DATABASE_URL/);
  assert.throws(() => assertCloneTarget({
    CLONE_DATABASE_URL: 'postgres://u:p@db.example.com:5432/akspira_whatsapp',
  }), /does not look like a scratch/);
  assert.equal(assertCloneTarget({
    CLONE_DATABASE_URL: 'postgres://u:p@localhost:5432/akspira_clone_test',
    DATABASE_URL: 'postgres://u:p@db.example.com:5432/akspira_whatsapp',
  }), 'postgres://u:p@localhost:5432/akspira_clone_test');
  assert.ok(assertCloneTarget(
    { CLONE_DATABASE_URL: 'postgres://u:p@localhost:5432/branch_db' },
    ['--i-understand-this-is-a-scratch-db']));
});

/** Re-sign a mutated snapshot so integrity (not checksum) is what fails. */
function resign(snapshot: StoreSnapshot): StoreSnapshot {
  const payload = {
    version: snapshot.version, createdAt: snapshot.createdAt,
    collections: snapshot.collections, walletLedger: snapshot.walletLedger,
    audit: snapshot.audit, walletBalances: snapshot.walletBalances,
  };
  return {
    ...payload,
    checksum: createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
  } as StoreSnapshot;
}

test('teamB backup drill: integrity catches wallet/duplicate/orphan, restore deep-clones', () => {
  const ctx = createContext();
  seedDemo(ctx);
  const snapshot = exportStoreSnapshot(ctx.store);
  const report = verifySnapshotIntegrity(JSON.parse(JSON.stringify(snapshot)));
  assert.equal(report.ok, true);
  assert.ok(report.walletLedgerRows > 0 && report.auditRows > 0);

  const tampered = JSON.parse(JSON.stringify(snapshot)) as StoreSnapshot;
  (tampered.collections.tenants[0] as { name: string }).name = 'Tampered';
  assert.throws(() => verifySnapshotIntegrity(tampered), /checksum mismatch/);

  const walletLie = JSON.parse(JSON.stringify(snapshot)) as StoreSnapshot;
  const projectId = Object.keys(walletLie.walletBalances)[0];
  walletLie.walletBalances[projectId] += 100;
  assert.throws(() => verifySnapshotIntegrity(resign(walletLie)), /wallet mismatch/);

  const dup = JSON.parse(JSON.stringify(snapshot)) as StoreSnapshot;
  dup.collections.contacts.push({ ...(dup.collections.contacts[0] as object) });
  assert.throws(() => verifySnapshotIntegrity(resign(dup)), /duplicate key/);

  const orphan = JSON.parse(JSON.stringify(snapshot)) as StoreSnapshot;
  (orphan.collections.projects[0] as { tenantId: string }).tenantId = 'missing-tenant';
  assert.throws(() => verifySnapshotIntegrity(resign(orphan)), /missing tenant/);

  const restored = restoreStoreSnapshot(JSON.parse(JSON.stringify(snapshot)));
  const tenant = [...restored.tenants.values()][0];
  tenant.name = 'Mutated after restore';
  assert.notEqual((snapshot.collections.tenants[0] as { name: string }).name,
    'Mutated after restore', 'restored rows must not alias the snapshot');
});

function parseCsp(csp: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const part of csp.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length) map.set(tokens[0], tokens.slice(1));
  }
  return map;
}

test('teamB CSP: Pages _headers allows Embedded Signup popup, nothing broader', async () => {
  const headers = await read('../web/public/_headers');
  const cspText = headers.match(/Content-Security-Policy: (.+)/)?.[1] || '';
  const csp = parseCsp(cspText);

  // FB SDK script (embedded-signup.ts loads connect.facebook.net/en_US/sdk.js)
  const signup = await read('../web/src/embedded-signup.ts');
  const sdkHost = /script\.src = 'https:\/\/([^/]+)\//.exec(signup)?.[1];
  assert.equal(sdkHost, 'connect.facebook.net');
  assert.deepEqual(csp.get('script-src'),
    ["'self'", 'https://connect.facebook.net', 'https://staticxx.facebook.com']);
  assert.ok(!cspText.includes("'unsafe-eval'"));
  // Login dialog / xd-arbiter frames; popup itself is a top-level window
  // kept working by COOP allow-popups below, not by frame-src.
  assert.deepEqual(csp.get('frame-src'),
    ['https://www.facebook.com', 'https://web.facebook.com', 'https://staticxx.facebook.com']);
  assert.deepEqual(csp.get('connect-src'), [
    "'self'", 'https://129.203.25.100.sslip.io', 'https://akspira-whatsapp-api.onrender.com', 'https://api.akspira.in',
    'https://graph.facebook.com', 'https://www.facebook.com', 'https://connect.facebook.net',
  ]);
  assert.ok(csp.get('img-src')?.includes('https://staticxx.facebook.com'));
  assert.ok(csp.get('img-src')?.includes('https://*.fbcdn.net'));
  assert.deepEqual(csp.get('default-src'), ["'self'"]);
  assert.deepEqual(csp.get('object-src'), ["'none'"]);
  assert.deepEqual(csp.get('frame-ancestors'), ["'none'"]);
  assert.deepEqual(csp.get('base-uri'), ["'self'"]);
  assert.ok(csp.has('upgrade-insecure-requests'));
  // No wildcard host anywhere except the fbcdn image subdomain.
  for (const [directive, values] of csp) {
    for (const v of values) {
      if (v.includes('*')) assert.equal(v, 'https://*.fbcdn.net', `${directive} wildcard too broad: ${v}`);
    }
  }
  assert.match(headers, /Cross-Origin-Opener-Policy: same-origin-allow-popups/);
  assert.doesNotMatch(headers, /Cross-Origin-Embedder-Policy/);
  assert.match(headers, /X-Frame-Options: DENY/);
  assert.match(headers, /Referrer-Policy: strict-origin-when-cross-origin/);

  // Legal pages carry no inline script, so script-src needs no unsafe-inline.
  for (const page of ['privacy.html', 'terms.html', 'data-deletion.html']) {
    assert.doesNotMatch(await read(`../web/public/${page}`), /<script/,
      `${page} inline script would force script-src 'unsafe-inline'`);
  }
});

test('teamB CSP: nginx mirror identical to _headers; API headers stay strict', async () => {
  const headers = await read('../web/public/_headers');
  const pagesCsp = headers.match(/Content-Security-Policy: (.+)/)?.[1].trim();
  const nginx = await read('../web/nginx.conf');
  const nginxCsps = [...nginx.matchAll(/add_header Content-Security-Policy "([^"]+)" always;/g)]
    .map((m) => m[1]);
  assert.equal(nginxCsps.length, 2,
    'server block + /assets/ location (add_header inheritance drop) both need CSP');
  for (const c of nginxCsps) assert.equal(c, pagesCsp, 'nginx CSP drifted from _headers');
  assert.match(nginx, /add_header Cross-Origin-Opener-Policy "same-origin-allow-popups" always;/);
  assert.match(nginx, /add_header X-Frame-Options "DENY" always;/);
  assert.doesNotMatch(nginx, /Cross-Origin-Embedder-Policy/);

  // API: JSON only, no Facebook allowances needed or granted; strict COOP.
  assert.equal(SECURITY_HEADERS['content-security-policy'],
    "default-src 'none'; frame-ancestors 'none'");
  assert.equal(SECURITY_HEADERS['cross-origin-opener-policy'], 'same-origin');
  assert.equal(SECURITY_HEADERS['x-frame-options'], 'DENY');
  assert.ok(!JSON.stringify(SECURITY_HEADERS).includes('facebook'));
});

test('teamB backup docs: clone-first drill, no restore over live DB', async () => {
  const doc = await read('../docs/backup-restore.md');
  assert.match(doc, /CLONE_DATABASE_URL/);
  assert.match(doc, /migrate:clone-check/);
  assert.match(doc, /never[^\n]*--clean[^\n]*live|Never[^\n]*live DATABASE_URL/i);
  assert.match(doc, /backup:smoke -- --verify-file/);
});
