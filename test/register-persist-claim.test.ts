import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store/store.ts';
import { createPgPersister, persistStoreToPg } from '../src/store/pg-sync.ts';
import { AuthService } from '../src/modules/auth.service.ts';
import type { PgPoolLike } from '../src/store/pg-store.ts';

// Regression 2026-12-29: register 503 persistence_failed on staging.
// First persist after boot re-upserted every legacy row because the
// dirty tracker was never marked clean after the initial PG load.

test('loadedClean persister writes only new rows, not legacy rows', async () => {
  const store = new Store();
  const legacyId = store.id();
  store.tenants.set(legacyId, {
    id: legacyId, name: 'Legacy', plan: 'starter', createdAt: store.now(),
    subscriptionStatus: 'trial', trialEndsAt: null, currentPeriodEndsAt: null,
    planAssignedBy: null, planAssignedAt: null, suspendedReason: null,
  } as never);
  const inserts: string[] = [];
  const pool: PgPoolLike = {
    async query(text: string) {
      if (/^insert into/i.test(text.trim())) inserts.push(text);
      return { rows: [] };
    },
    async end() { /* noop */ },
  };
  const persister = createPgPersister(pool, store, { loadedClean: true });
  await persister.persist();
  assert.equal(inserts.length, 0, 'no legacy re-upsert on first persist');
  const newId = store.id();
  store.tenants.set(newId, { ...store.tenants.get(legacyId)!, id: newId, name: 'New' } as never);
  await persister.persist();
  assert.equal(inserts.length, 1, 'only the new tenant is written');
});

test('persist failure is tagged with table + pg code', async () => {
  const store = new Store();
  const id = store.id();
  store.tenants.set(id, {
    id, name: 'X', plan: 'starter', createdAt: store.now(),
    subscriptionStatus: 'trial', trialEndsAt: null, currentPeriodEndsAt: null,
    planAssignedBy: null, planAssignedAt: null, suspendedReason: null,
  } as never);
  const pool: PgPoolLike = {
    async query() {
      const e = new Error('column "nope" does not exist') as Error & { code: string };
      e.code = '42703';
      throw e;
    },
  };
  await assert.rejects(persistStoreToPg(pool, store), (e: Error & { code?: string; table?: string }) => {
    assert.equal(e.code, '42703');
    assert.equal(e.table, 'tenants');
    assert.match(e.message, /persist tenants failed \[42703\]/);
    return true;
  });
});

test('platform-admin email register: blocked without claim, allowed with claim code', () => {
  const store = new Store();
  const auth = new AuthService(store, 'test-secret-test-secret-test-secret', {
    platformAdminEmails: ['owner@example.com'],
    platformOwnerClaimCode: 'claim-code-123',
  });
  assert.throws(
    () => auth.register({ tenantName: 'Akspira', email: 'owner@example.com', password: 'strong-pass-1' }),
    (e: Error & { status?: number; code?: string }) => e.status === 403 && e.code === 'platform_admin_reserved',
  );
  assert.throws(
    () => auth.register({ tenantName: 'Akspira', email: 'owner@example.com', password: 'strong-pass-1', claimCode: 'wrong' }),
    (e: Error & { status?: number }) => e.status === 403,
  );
  const r = auth.register({
    tenantName: 'Akspira', email: 'owner@example.com',
    password: 'strong-pass-1', claimCode: 'claim-code-123',
  });
  assert.equal(r.user.email, 'owner@example.com');
  // Second claim attempt: email now registered -> conflict, code reuse useless.
  assert.throws(
    () => auth.register({ tenantName: 'Again', email: 'owner@example.com', password: 'strong-pass-2', claimCode: 'claim-code-123' }),
    (e: Error & { status?: number }) => e.status === 409,
  );
});

test('claim code unset: admin email stays unregistrable', () => {
  const auth = new AuthService(new Store(), 'test-secret-test-secret-test-secret', {
    platformAdminEmails: ['owner@example.com'],
  });
  assert.throws(
    () => auth.register({ tenantName: 'A', email: 'owner@example.com', password: 'strong-pass-1', claimCode: 'anything' }),
    (e: Error & { status?: number }) => e.status === 403,
  );
});

test('ownerClaimCode alias accepted in register payload', () => {
  const auth = new AuthService(new Store(), 'test-secret-test-secret-test-secret', {
    platformAdminEmails: ['owner2@example.com'],
    platformOwnerClaimCode: 'claim-code-xyz',
  });
  const r = auth.register({
    tenantName: 'Akspira', email: 'owner2@example.com',
    password: 'strong-pass-1', ownerClaimCode: ' claim-code-xyz ',
  });
  assert.equal(r.user.email, 'owner2@example.com');
});
