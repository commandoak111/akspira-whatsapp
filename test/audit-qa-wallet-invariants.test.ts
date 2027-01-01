/**
 * Wallet invariants (audit 2027-01-01 test plan): seeded property test
 * over credit/debit/refund, balance == ledger sum, never negative/NaN,
 * refund <= debit, duplicate credit/refund exactly once, IST month
 * boundary for the free service allowance.
 * Deterministic: fixed seed RNG + injected clock (WA-Q9 hygiene).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store/store.ts';
import { WalletService, istMonthKey } from '../src/modules/wallet.service.ts';
import type { MessageCategory } from '../src/store/types.ts';

const RATES: Record<MessageCategory, number> = {
  service: 10, utility: 12, marketing: 86, authentication: 12,
};

/** mulberry32: tiny deterministic RNG so failures reproduce exactly. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fixture(opts: { freeServicePerMonth?: number; nowMs?: number } = {}) {
  const store = new Store();
  const tenantId = store.id();
  const projectId = store.id();
  store.tenants.set(tenantId, {
    id: tenantId, name: 'Audit QA', plan: 'growth', createdAt: store.now(),
  });
  store.projects.set(projectId, {
    id: projectId, tenantId, name: 'Audit QA Project', package: 'growth',
    wabaId: null, phoneNumberId: null, displayName: null, displayPhone: null,
    quality: 'green', messagingLimit: 1000, kycStatus: 'verified', createdAt: store.now(),
  });
  let nowMs = opts.nowMs ?? Date.UTC(2027, 0, 15, 6, 0, 0);
  const wallet = new WalletService(store, { ...RATES }, {
    freeServicePerMonth: opts.freeServicePerMonth ?? 0,
    nowFn: () => nowMs,
  });
  return {
    store, wallet, tenantId, projectId,
    setNow(ms: number) { nowMs = ms; },
    ledgerSum: () => store.walletLedger
      .filter((e) => e.projectId === projectId)
      .reduce((s, e) => s + e.amountPaise, 0),
  };
}

test('property: 1000 seeded credit/debit/refund ops keep wallet invariants', () => {
  const f = fixture();
  const rand = rng(20270101);
  const categories: MessageCategory[] = ['utility', 'marketing', 'authentication'];
  const openDebits: Array<{ ref: string; category: MessageCategory; cost: number }> = [];
  let orderSeq = 0;
  let attemptSeq = 0;

  const assertInvariants = (label: string) => {
    const balance = f.wallet.balancePaise(f.projectId);
    assert.ok(Number.isInteger(balance), `${label}: balance is an integer (${balance})`);
    assert.ok(balance >= 0, `${label}: balance never negative (${balance})`);
    assert.equal(balance, f.ledgerSum(), `${label}: balance == ledger sum`);
    for (const e of f.store.walletLedger) {
      assert.ok(Number.isInteger(e.amountPaise), `${label}: ledger amounts are integers`);
      assert.ok(Number.isInteger(e.balanceAfterPaise), `${label}: balanceAfter is an integer`);
    }
  };

  f.wallet.creditApprovedOrder(f.tenantId, f.projectId, 50_000, 'order-seed', 'test');
  for (let i = 0; i < 1000; i += 1) {
    const roll = rand();
    if (roll < 0.25) {
      // Credit, sometimes replaying an existing order id (must credit once).
      const replay = orderSeq > 0 && rand() < 0.3;
      const orderId = replay ? `order-${Math.floor(rand() * orderSeq)}` : `order-${orderSeq++}`;
      const amount = 1 + Math.floor(rand() * 5000);
      const before = f.wallet.balancePaise(f.projectId);
      const out = f.wallet.creditApprovedOrder(f.tenantId, f.projectId, amount, orderId, 'test');
      if (replay && !out.credited) {
        assert.equal(f.wallet.balancePaise(f.projectId), before, 'replayed credit is a no-op');
      }
    } else if (roll < 0.75) {
      // Debit; insufficient balance must throw without touching the ledger.
      const category = categories[Math.floor(rand() * categories.length)];
      const ref = `send:${attemptSeq++}`;
      const before = f.wallet.balancePaise(f.projectId);
      const ledgerBefore = f.store.walletLedger.length;
      try {
        const cost = f.wallet.debitMessage(f.tenantId, f.projectId, category, 'probe', ref);
        assert.equal(cost, RATES[category]);
        assert.equal(f.wallet.balancePaise(f.projectId), before - cost);
        openDebits.push({ ref, category, cost });
      } catch {
        assert.equal(f.wallet.balancePaise(f.projectId), before, 'failed debit keeps balance');
        assert.equal(f.store.walletLedger.length, ledgerBefore, 'failed debit writes no ledger row');
      }
    } else if (openDebits.length) {
      // Refund a random open debit, sometimes twice (second must be a no-op).
      const idx = Math.floor(rand() * openDebits.length);
      const [debit] = openDebits.splice(idx, 1);
      const before = f.wallet.balancePaise(f.projectId);
      f.wallet.refundMessage(
        f.tenantId, f.projectId, debit.category, debit.cost, 'probe', `refund:${debit.ref}`);
      assert.equal(f.wallet.balancePaise(f.projectId), before + debit.cost);
      f.wallet.refundMessage(
        f.tenantId, f.projectId, debit.category, debit.cost, 'probe', `refund:${debit.ref}`);
      assert.equal(f.wallet.balancePaise(f.projectId), before + debit.cost,
        'duplicate refund credits exactly once');
    }
    if (i % 50 === 0) assertInvariants(`op ${i}`);
  }
  assertInvariants('final');
});

test('non-integer or negative refund never mints fractional money', () => {
  const f = fixture();
  f.wallet.creditApprovedOrder(f.tenantId, f.projectId, 10_000, 'order-1', 'test');
  const before = f.wallet.balancePaise(f.projectId);
  for (const bad of [10.5, -50, Number.NaN, Number.POSITIVE_INFINITY]) {
    try {
      f.wallet.refundMessage(f.tenantId, f.projectId, 'marketing', bad, 'probe', `refund:bad-${bad}`);
    } catch { /* throwing is also acceptable */ }
    assert.equal(f.wallet.balancePaise(f.projectId), before,
      `refund of ${bad} must not change the balance`);
  }
  assert.equal(f.wallet.balancePaise(f.projectId), f.ledgerSum());
});

test('refund larger than the original debit cannot mint money', () => {
  const f = fixture();
  f.wallet.creditApprovedOrder(f.tenantId, f.projectId, 10_000, 'order-1', 'test');
  const cost = f.wallet.debitMessage(f.tenantId, f.projectId, 'marketing', 'probe', 'send:cap');
  const before = f.wallet.balancePaise(f.projectId);
  try {
    f.wallet.refundMessage(
      f.tenantId, f.projectId, 'marketing', cost + 100_000, 'probe', 'refund:send:cap');
  } catch { /* throwing is also acceptable */ }
  assert.ok(f.wallet.balancePaise(f.projectId) <= before + cost,
    'refund is capped at the debit it reverses');
  assert.equal(f.wallet.balancePaise(f.projectId), f.ledgerSum());
});

test('missing/NaN rate fails loudly before touching the balance', () => {
  const f = fixture();
  f.wallet.creditApprovedOrder(f.tenantId, f.projectId, 10_000, 'order-1', 'test');
  (f.wallet.rates as Record<string, number>).marketing = Number.NaN;
  const before = f.wallet.balancePaise(f.projectId);
  const ledgerBefore = f.store.walletLedger.length;
  assert.throws(
    () => f.wallet.debitMessage(f.tenantId, f.projectId, 'marketing', 'probe', 'send:nan'),
    /not configured/);
  assert.equal(f.wallet.balancePaise(f.projectId), before);
  assert.equal(f.store.walletLedger.length, ledgerBefore);
});

test('IST month boundary: free service allowance resets at IST midnight', () => {
  // 2026-01-31 23:59:59 IST == 18:29:59Z; one second later is February IST.
  assert.equal(istMonthKey(Date.UTC(2026, 0, 31, 18, 29, 59)), '2026-01');
  assert.equal(istMonthKey(Date.UTC(2026, 0, 31, 18, 30, 0)), '2026-02');

  const f = fixture({ freeServicePerMonth: 1, nowMs: Date.UTC(2026, 0, 31, 18, 29, 59) });
  f.wallet.creditApprovedOrder(f.tenantId, f.projectId, 10_000, 'order-1', 'test');
  assert.equal(
    f.wallet.debitMessage(f.tenantId, f.projectId, 'service', 'jan free', 'send:jan1'), 0);
  assert.equal(
    f.wallet.debitMessage(f.tenantId, f.projectId, 'service', 'jan paid', 'send:jan2'),
    RATES.service, 'allowance exhausted within January IST');
  f.setNow(Date.UTC(2026, 0, 31, 18, 30, 0)); // 2026-02-01 00:00 IST
  assert.equal(
    f.wallet.debitMessage(f.tenantId, f.projectId, 'service', 'feb free', 'send:feb1'), 0,
    'allowance resets in the new IST month');
  assert.equal(f.wallet.balancePaise(f.projectId), f.ledgerSum());
});

test('concurrent locked debits: exactly the affordable number succeed', async () => {
  const f = fixture();
  f.wallet.creditApprovedOrder(
    f.tenantId, f.projectId, 10 * RATES.marketing, 'order-1', 'test');
  const results = await Promise.allSettled(
    Array.from({ length: 20 }, (_, i) => f.wallet.withProjectLock(f.projectId, () =>
      f.wallet.debitMessage(f.tenantId, f.projectId, 'marketing', 'probe', `send:conc-${i}`))));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 10);
  assert.equal(results.filter((r) => r.status === 'rejected').length, 10);
  assert.equal(f.wallet.balancePaise(f.projectId), 0);
  assert.equal(f.wallet.balancePaise(f.projectId), f.ledgerSum());
});
