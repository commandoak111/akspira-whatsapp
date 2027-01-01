/**
 * WA-Q1/Q3: Postgres persist/load + cross-process-style concurrency
 * (audit 2027-01-01). Two in-memory Stores loaded from the same database
 * stand in for the API and worker processes: concurrent persists must not
 * lose rows or double-count wallet debits, a failed batch must commit
 * nothing, and wallet balance after reload is the ledger sum.
 *
 * Env-gated: skips cleanly without DATABASE_URL; hard-refuses any
 * database whose name does not end in _test (see helpers.ts).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createContext } from '../../src/app.ts';
import { loadConfig } from '../../src/config.ts';
import { seedDemo } from '../../src/seed.ts';
import { runMigrations } from '../../src/migrate.ts';
import { createPgPool, type PgPoolLike } from '../../src/store/pg-store.ts';
import { loadStoreFromPg, persistStoreToPg } from '../../src/store/pg-sync.ts';
import { Store } from '../../src/store/store.ts';
import type { Contact } from '../../src/store/types.ts';
import {
  ensureDatabaseExists, resetPublicSchema, siblingTestDatabaseUrl,
  skipWithoutDb, testDatabaseUrl,
} from './helpers.ts';

let pool: PgPoolLike | null = null;
let tenantId = '';
let projectId = '';
let seedLedgerSum = 0;
let seedContactCount = 0;

function probeContact(waId: string, name: string): Contact {
  return {
    id: randomUUID(), tenantId, projectId, waId, name,
    tags: ['audit-qa'], attributes: {}, optedIn: true, optedOutAt: null,
    lastInboundAt: null, optInSource: 'audit-qa',
    flowState: { step: 'idle', data: {} }, createdAt: new Date().toISOString(),
  };
}

function debitEntry(amountPaise: number) {
  return {
    id: randomUUID(), tenantId, projectId, amountPaise: -amountPaise,
    category: 'marketing' as const, reason: 'audit-qa concurrency debit',
    balanceAfterPaise: 0, createdAt: new Date().toISOString(), referenceId: null,
  };
}

before(async () => {
  if (!testDatabaseUrl) return;
  // Own sibling database: test files run in parallel (see helpers.ts).
  const ownUrl = siblingTestDatabaseUrl(testDatabaseUrl, 'persist');
  await ensureDatabaseExists(ownUrl);
  pool = await createPgPool(ownUrl);
  await resetPublicSchema(pool);
  await runMigrations(pool);
  // Minimal env (WA-Q9): never inherit DATABASE_URL/REDIS_URL/Meta tokens.
  const ctx = createContext(loadConfig({
    JWT_SECRET: 'audit-qa-jwt-secret',
    META_APP_SECRET: 'audit-qa-app-secret',
    WEBHOOK_VERIFY_TOKEN: 'audit-qa-verify-token',
  }));
  const seeded = seedDemo(ctx)!;
  tenantId = seeded.tenant.id;
  projectId = seeded.project.id;
  seedLedgerSum = ctx.store.walletLedger
    .filter((e) => e.projectId === projectId)
    .reduce((s, e) => s + e.amountPaise, 0);
  seedContactCount = ctx.store.contacts.size;
  await persistStoreToPg(pool, ctx.store);
});
after(async () => { await pool?.end?.(); });

test('seeded store persists and reloads with ledger-derived wallet balance',
  { skip: skipWithoutDb }, async () => {
    const reloaded = new Store();
    const count = await loadStoreFromPg(pool!, reloaded);
    assert.ok(count > 0);
    assert.equal(reloaded.contacts.size, seedContactCount);
    assert.ok(reloaded.projects.has(projectId));
    assert.equal(reloaded.walletBalances.get(projectId), seedLedgerSum);
    const ledgerSum = reloaded.walletLedger
      .filter((e) => e.projectId === projectId)
      .reduce((s, e) => s + e.amountPaise, 0);
    assert.equal(ledgerSum, seedLedgerSum);
  });

test('API-vs-worker concurrent persists: no lost rows, no lost/double debit',
  { skip: skipWithoutDb }, async () => {
    const storeA = new Store();
    const storeB = new Store();
    await loadStoreFromPg(pool!, storeA);
    await loadStoreFromPg(pool!, storeB);

    const contactA = probeContact('919000001001', 'Persist A');
    const contactB = probeContact('919000001002', 'Persist B');
    storeA.contacts.set(contactA.id, contactA);
    storeB.contacts.set(contactB.id, contactB);
    storeA.walletLedger.push(debitEntry(100));
    storeB.walletLedger.push(debitEntry(200));

    await Promise.all([
      persistStoreToPg(pool!, storeA),
      persistStoreToPg(pool!, storeB),
    ]);

    const reloaded = new Store();
    await loadStoreFromPg(pool!, reloaded);
    assert.ok(reloaded.contacts.has(contactA.id), 'contact from process A survived');
    assert.ok(reloaded.contacts.has(contactB.id), 'contact from process B survived');
    assert.equal(
      reloaded.walletBalances.get(projectId), seedLedgerSum - 300,
      'both debits counted exactly once in the ledger-derived balance');
  });

test('concurrent update of the same row: one row, last writer wins, no corruption',
  { skip: skipWithoutDb }, async () => {
    const storeA = new Store();
    const storeB = new Store();
    await loadStoreFromPg(pool!, storeA);
    await loadStoreFromPg(pool!, storeB);
    const target = [...storeA.contacts.values()].find((c) => c.projectId === projectId)!;
    storeA.contacts.get(target.id)!.name = 'Writer A';
    storeB.contacts.get(target.id)!.name = 'Writer B';

    await Promise.all([
      persistStoreToPg(pool!, storeA),
      persistStoreToPg(pool!, storeB),
    ]);

    const { rows } = await pool!.query(
      'select name from contacts where id = $1', [target.id]);
    assert.equal(rows.length, 1);
    assert.ok(['Writer A', 'Writer B'].includes(String(rows[0].name)),
      `name is one writer's value, got ${String(rows[0].name)}`);
  });

test('failed persist batch commits nothing (no partial rows)',
  { skip: skipWithoutDb }, async () => {
    const store = new Store();
    await loadStoreFromPg(pool!, store);
    const valid = probeContact('919000001003', 'Must Roll Back');
    const invalid: Contact = {
      ...probeContact('919000001004', 'Bad FK'),
      projectId: randomUUID(), // no such project: FK violation mid-batch
    };
    store.contacts.set(valid.id, valid);
    store.contacts.set(invalid.id, invalid);

    await assert.rejects(() => persistStoreToPg(pool!, store), /persist contacts failed/);

    const { rows } = await pool!.query(
      'select id from contacts where id in ($1, $2)', [valid.id, invalid.id]);
    assert.deepEqual(rows, [], 'valid row in the same batch was rolled back too');
  });
