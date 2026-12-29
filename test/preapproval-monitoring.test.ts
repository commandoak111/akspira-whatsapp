import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers.ts';
import { READY_CHECK_TIMEOUT_MS } from '../src/app.ts';
import {
  WAKE_MAX_ATTEMPTS, createInFlightDeduper, friendlyNetworkMessage,
  isIdempotentMethod, shouldWakeRetry, wakeBackoffMs,
} from '../web/src/wake-retry.ts';
import {
  evaluateHealth, evaluatePrivacy, evaluateReady, looksLikeWake,
  runUptimeCheck,
} from '../scripts/uptime-check.ts';

/**
 * Team D pre-Meta-approval (2026-12-29): Render wake/retry policy,
 * /health + /ready monitoring detail, request-id correlation, and the
 * uptime-check script's pure evaluation logic. No live network: the
 * uptime runner is exercised with an injected fetch.
 */

test('wake retry: only idempotent GET/HEAD, bounded, gateway/network only', () => {
  assert.equal(isIdempotentMethod('GET'), true);
  assert.equal(isIdempotentMethod(undefined), true);
  assert.equal(isIdempotentMethod('POST'), false);
  // Mutations are never auto-replayed, whatever failed.
  for (const method of ['POST', 'PATCH', 'DELETE']) {
    assert.equal(shouldWakeRetry({ method, attemptsMade: 1, networkError: true }), false, method);
    assert.equal(shouldWakeRetry({ method, attemptsMade: 1, status: 503 }), false, method);
  }
  // GET retries on network failure and waking-proxy statuses...
  assert.equal(shouldWakeRetry({ method: 'GET', attemptsMade: 1, networkError: true }), true);
  for (const status of [502, 503, 504]) {
    assert.equal(shouldWakeRetry({ method: 'GET', attemptsMade: 1, status }), true, String(status));
  }
  // ...but not on 4xx/429/500 (real answers; retrying cannot help / harms).
  for (const status of [400, 401, 403, 404, 409, 429, 500]) {
    assert.equal(shouldWakeRetry({ method: 'GET', attemptsMade: 1, status }), false, String(status));
  }
  // Bounded: no retry once attempts are exhausted; offline fails fast.
  assert.equal(shouldWakeRetry({ method: 'GET', attemptsMade: WAKE_MAX_ATTEMPTS, networkError: true }), false);
  assert.equal(shouldWakeRetry({ method: 'GET', attemptsMade: 1, networkError: true, offline: true }), false);
  // Backoff grows and is capped.
  assert.ok(wakeBackoffMs(1) < wakeBackoffMs(2));
  assert.equal(wakeBackoffMs(99), wakeBackoffMs(3));
});

test('wake messages: plain language, mutations say "not confirmed"', () => {
  assert.match(friendlyNetworkMessage('GET', { offline: true }), /offline/i);
  assert.match(friendlyNetworkMessage('GET', { timedOut: true }), /taking too long/i);
  assert.match(friendlyNetworkMessage('POST', { timedOut: true }), /Nothing was confirmed/);
  assert.doesNotMatch(friendlyNetworkMessage('POST', {}), /Failed to fetch|AbortError/);
});

test('in-flight GET dedupe shares concurrent calls, refetches after settle', async () => {
  const deduper = createInFlightDeduper<number>();
  let calls = 0;
  const fn = async () => { calls += 1; await new Promise((r) => setTimeout(r, 10)); return calls; };
  const [a, b] = await Promise.all([deduper.run('k', fn), deduper.run('k', fn)]);
  assert.equal(a, 1); assert.equal(b, 1); assert.equal(calls, 1);
  assert.equal(await deduper.run('k', fn), 2, 'settled entries are not cached');
  // A rejection clears the entry too (next call retries for real).
  await assert.rejects(deduper.run('x', async () => { throw new Error('boom'); }));
  assert.equal(await deduper.run('x', async () => 7), 7);
});

test('GET /health: liveness detail, no-store, request id, no secrets', async () => {
  const app = await startTestApp();
  try {
    const res = await fetch(`${app.base}/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(res.headers.get('x-request-id'), 'x-request-id header present');
    const body = await res.json() as Record<string, unknown>;
    assert.equal(body.ok, true);
    assert.equal(body.service, 'akspira-whatsapp-ts');
    assert.equal(typeof body.version, 'string');
    assert.equal(typeof body.uptimeSeconds, 'number');
    assert.ok((body.uptimeSeconds as number) >= 0);
    assert.ok(!Number.isNaN(Date.parse(String(body.time))));
    // Unauthenticated surface must not leak config/tenant detail.
    const keys = Object.keys(body).join(',');
    assert.doesNotMatch(keys, /secret|token|database|redis|tenant|password/i);
    const head = await fetch(`${app.base}/health`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
  } finally { app.close(); }
});

test('GET+HEAD /ready: checks, duration, checkedAt; HEAD has no body', async () => {
  const app = await startTestApp();
  try {
    const r = await app.call('GET', '/ready');
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.ok, true);
    assert.equal(r.json.checks.store, 'in-memory');
    assert.equal(r.json.checks.queue, 'in-memory');
    assert.equal(typeof r.json.durationMs, 'number');
    assert.equal(typeof r.json.uptimeSeconds, 'number');
    assert.ok(!Number.isNaN(Date.parse(r.json.checkedAt)));
    const head = await fetch(`${app.base}/ready`, { method: 'HEAD' });
    assert.equal(head.status, 200, 'monitors may probe readiness with HEAD');
    assert.equal(await head.text(), '');
  } finally { app.close(); }
});

test('/ready: a hung store check answers 503 within the timeout budget', async () => {
  const app = await startTestApp();
  try {
    // Simulate a wedged Postgres: check() never settles.
    (app.ctx as { persister: unknown }).persister = {
      check: () => new Promise(() => {}),
      persist: async () => {}, reload: async () => {}, close: async () => {},
    };
    const started = Date.now();
    const r = await app.call('GET', '/ready');
    const elapsed = Date.now() - started;
    assert.equal(r.status, 503);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.checks.store, 'down: timeout');
    assert.ok(elapsed >= READY_CHECK_TIMEOUT_MS - 250, `waited for the budget (${elapsed}ms)`);
    assert.ok(elapsed < READY_CHECK_TIMEOUT_MS + 3_000, `probe itself did not hang (${elapsed}ms)`);
    // Coarse detail only: no driver/host error text for anonymous callers.
    assert.doesNotMatch(JSON.stringify(r.json), /postgres:\/\/|password|ECONNREFUSED/i);
  } finally { app.close(); }
});

test('errors carry a requestId matching the x-request-id header', async () => {
  const app = await startTestApp();
  try {
    const res = await fetch(`${app.base}/dashboard`); // no auth -> 401
    assert.equal(res.status, 401);
    const body = await res.json() as { requestId?: string };
    assert.ok(body.requestId);
    assert.equal(body.requestId, res.headers.get('x-request-id'));
    // Client-supplied ids are never echoed (log-injection guard).
    const spoof = await fetch(`${app.base}/health`, {
      headers: { 'x-request-id': 'spoofed-id' },
    });
    assert.notEqual(spoof.headers.get('x-request-id'), 'spoofed-id');
  } finally { app.close(); }
});

test('uptime-check evaluation: health/ready/privacy/wake detection', () => {
  assert.equal(evaluateHealth(200, { ok: true, service: 'x' }).ok, true);
  assert.equal(evaluateHealth(200, { ok: false }).ok, false);
  assert.equal(evaluateHealth(503, null).ok, false);
  assert.equal(evaluateReady(200, { ok: true, checks: { store: 'ok' } }).ok, true);
  const down = evaluateReady(503, { ok: false, checks: { store: 'down: timeout' } });
  assert.equal(down.ok, false);
  assert.match(down.detail, /store=down: timeout/);
  assert.equal(evaluatePrivacy(200, '<title>Privacy Policy</title>').ok, true);
  assert.equal(evaluatePrivacy(200, '<div id="root"></div>').ok, false,
    'SPA fallback 200 must not pass as the legal page');
  assert.equal(looksLikeWake(30_000, 3_600), true, 'slow answer = was asleep');
  assert.equal(looksLikeWake(120, 45), true, 'tiny uptime = just woke');
  assert.equal(looksLikeWake(120, 3_600), false);
});

test('uptime-check runner: injected fetch, wake flag, failure aggregation', async () => {
  const fake = (healthBody: unknown, readyStatus = 200) => async (url: string) => {
    if (url.endsWith('/health')) {
      return { status: 200, text: JSON.stringify(healthBody), json: healthBody, ms: 40_000 };
    }
    if (url.endsWith('/ready')) {
      const json = { ok: readyStatus === 200, checks: { store: 'ok', queue: 'ok' } };
      return { status: readyStatus, text: JSON.stringify(json), json, ms: 10 };
    }
    return { status: 200, text: '<title>Privacy</title>', json: null, ms: 10 };
  };
  const up = await runUptimeCheck({
    apiBase: 'https://api.example', webBase: 'https://web.example',
    fetchFn: fake({ ok: true, service: 'akspira-whatsapp-ts', version: '0.6.0', uptimeSeconds: 30 }) as never,
  });
  assert.equal(up.ok, true);
  assert.equal(up.wokeFromSleep, true);
  assert.equal(up.version, '0.6.0');
  const notReady = await runUptimeCheck({
    apiBase: 'https://api.example', webBase: 'https://web.example',
    fetchFn: fake({ ok: true, service: 'x', uptimeSeconds: 9_999 }, 503) as never,
  });
  assert.equal(notReady.ok, false, 'ready 503 fails the report even when health is up');
});
