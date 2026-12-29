import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  REFRESH_LEAD_MS, REFRESH_WAKE_MAX_ATTEMPTS, TRANSIENT_REFRESH_RETRY_MS,
  accessExpiryMs, classifyRefreshStatus, createSharedRefresh, decodeJwtExpMs,
  isAccessExpired, isNearExpiry, msUntilProactiveRefresh,
  refreshTokenRotatedElsewhere, shouldClearAfterTransientRefreshFailure,
  shouldClearSessionOnRefreshFailure, shouldWakeRetryRefresh,
  storageSyncAction, storedSessionState, withCrossTabLock,
} from '../web/src/token-refresh.ts';
import { ACCESS_TOKEN_TTL_SECONDS } from '../src/modules/auth.service.ts';
import { startTestApp } from './helpers.ts';

const apiSrc = readFileSync(new URL('../web/src/api.ts', import.meta.url), 'utf8');
const appSrc = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');

const b64url = (obj: unknown) =>
  Buffer.from(JSON.stringify(obj)).toString('base64url');
const fakeJwt = (payload: Record<string, unknown>) =>
  `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url(payload)}.signature`;

test('decodeJwtExpMs reads exp, rejects malformed tokens', () => {
  assert.equal(decodeJwtExpMs(fakeJwt({ sub: 'u1', exp: 1_900_000_000 })), 1_900_000_000_000);
  // Unicode payload (email) must survive base64url decoding.
  assert.equal(decodeJwtExpMs(fakeJwt({ email: 'கருணா@example.in', exp: 42 })), 42_000);
  assert.equal(decodeJwtExpMs(null), null);
  assert.equal(decodeJwtExpMs(undefined), null);
  assert.equal(decodeJwtExpMs(''), null);
  assert.equal(decodeJwtExpMs('not-a-jwt'), null);
  assert.equal(decodeJwtExpMs('a.!!!.c'), null);
  assert.equal(decodeJwtExpMs(fakeJwt({ sub: 'u1' })), null);
  assert.equal(decodeJwtExpMs(fakeJwt({ exp: 'soon' })), null);
});

test('accessExpiryMs prefers JWT exp, falls back to server expiresIn', () => {
  const now = 1_000_000;
  assert.equal(accessExpiryMs(fakeJwt({ exp: 2000 }), 3600, now), 2_000_000);
  assert.equal(accessExpiryMs('garbage', 3600, now), now + 3_600_000);
  assert.equal(accessExpiryMs(null, 3600, now), now + 3_600_000);
  assert.equal(accessExpiryMs('garbage', undefined, now), null);
  assert.equal(accessExpiryMs('garbage', 0, now), null);
  assert.equal(accessExpiryMs('garbage', -5, now), null);
});

test('proactive refresh fires 5 min before expiry, immediately when inside the lead window', () => {
  const now = 10_000_000;
  const expiry = now + 60 * 60 * 1000; // 1h access token
  assert.equal(REFRESH_LEAD_MS, 5 * 60 * 1000);
  assert.equal(msUntilProactiveRefresh(expiry, now), 55 * 60 * 1000);
  assert.equal(msUntilProactiveRefresh(now + REFRESH_LEAD_MS, now), 0);
  assert.equal(msUntilProactiveRefresh(now + 60_000, now), 0); // inside lead window
  assert.equal(msUntilProactiveRefresh(now - 60_000, now), 0); // already expired
  assert.equal(msUntilProactiveRefresh(null, now), null); // unknown: 401 path covers
  assert.equal(isNearExpiry(now + REFRESH_LEAD_MS, now), true);
  assert.equal(isNearExpiry(now + REFRESH_LEAD_MS + 1, now), false);
  assert.equal(isNearExpiry(now - 1, now), true);
  assert.equal(isNearExpiry(null, now), false);
  assert.ok(TRANSIENT_REFRESH_RETRY_MS > 0 && TRANSIENT_REFRESH_RETRY_MS <= 5 * 60 * 1000);
});

test('only refresh 401/403 clears the session; 5xx/429/network are transient', () => {
  assert.equal(classifyRefreshStatus(200), 'ok');
  assert.equal(classifyRefreshStatus(401), 'auth-rejected');
  assert.equal(classifyRefreshStatus(403), 'auth-rejected');
  for (const status of [400, 404, 408, 429, 500, 502, 503, 504]) {
    assert.equal(classifyRefreshStatus(status), 'transient', `status ${status}`);
    assert.equal(shouldClearSessionOnRefreshFailure(status), false, `status ${status}`);
  }
  assert.equal(shouldClearSessionOnRefreshFailure(401), true);
  assert.equal(shouldClearSessionOnRefreshFailure(403), true);
  assert.equal(shouldClearSessionOnRefreshFailure(null), false); // network failure
});

test('cross-tab rotation adoption: changed stored refresh token means do not present the old one', () => {
  assert.equal(refreshTokenRotatedElsewhere('old', 'new'), true);
  assert.equal(refreshTokenRotatedElsewhere('same', 'same'), false);
  assert.equal(refreshTokenRotatedElsewhere('old', null), false); // logout handled separately
  assert.equal(refreshTokenRotatedElsewhere(null, 'new'), false);
});

test('storage-event sync: adopt rotation, sync logout, reschedule, ignore noise', () => {
  const keys = {
    accessKey: 'akspira_token',
    refreshKey: 'akspira_refresh_token',
    expiryKey: 'akspira_token_expires_at',
  };
  assert.equal(storageSyncAction(
    { key: keys.accessKey, oldValue: 'a', newValue: 'b' }, keys), 'adopt');
  assert.equal(storageSyncAction(
    { key: keys.accessKey, oldValue: 'a', newValue: null }, keys), 'logout');
  assert.equal(storageSyncAction(
    { key: keys.refreshKey, oldValue: 'a', newValue: 'b' }, keys), 'reschedule');
  assert.equal(storageSyncAction(
    { key: keys.expiryKey, oldValue: '1', newValue: '2' }, keys), 'reschedule');
  assert.equal(storageSyncAction(
    { key: keys.accessKey, oldValue: 'a', newValue: 'a' }, keys), 'ignore');
  assert.equal(storageSyncAction(
    { key: 'akspira_project_id', oldValue: 'a', newValue: 'b' }, keys), 'ignore');
  assert.equal(storageSyncAction(
    { key: null, oldValue: null, newValue: null }, keys), 'ignore');
});

test('shared in-flight refresh: concurrent callers share one attempt, later callers re-run', async () => {
  let runs = 0;
  let release!: (v: boolean) => void;
  const refresh = createSharedRefresh(() => {
    runs += 1;
    return new Promise<boolean>((r) => { release = r; });
  });
  const p1 = refresh();
  const p2 = refresh();
  const p3 = refresh();
  assert.equal(runs, 1);
  release(true);
  assert.deepEqual(await Promise.all([p1, p2, p3]), [true, true, true]);
  const p4 = refresh();
  assert.equal(runs, 2);
  release(false);
  assert.equal(await p4, false);
});

test('cross-tab lock: serialises when available, falls back unlocked without Web Locks', async () => {
  const order: string[] = [];
  let tail: Promise<unknown> = Promise.resolve();
  const fakeLocks = {
    request<T>(_name: string, cb: () => Promise<T>): Promise<T> {
      const run = tail.then(cb);
      tail = run.catch(() => undefined);
      return run;
    },
  };
  const slow = withCrossTabLock(fakeLocks, 'akspira-token-refresh', async () => {
    order.push('slow-start');
    await new Promise((r) => setTimeout(r, 20));
    order.push('slow-end');
    return 'slow';
  });
  const fast = withCrossTabLock(fakeLocks, 'akspira-token-refresh', async () => {
    order.push('fast');
    return 'fast';
  });
  assert.deepEqual(await Promise.all([slow, fast]), ['slow', 'fast']);
  assert.deepEqual(order, ['slow-start', 'slow-end', 'fast']);

  // No Web Locks (older browser): still runs.
  assert.equal(await withCrossTabLock(null, 'x', async () => 7), 7);
  assert.equal(await withCrossTabLock(undefined, 'x', async () => 8), 8);
  // Lock acquisition itself failing before fn ran: fall back, never skip.
  const brokenLocks = { request: async () => { throw new Error('no locks'); } };
  assert.equal(await withCrossTabLock(brokenLocks as never, 'x', async () => 9), 9);
  // Failure inside fn propagates (no double-run fallback).
  let calls = 0;
  await assert.rejects(withCrossTabLock(fakeLocks, 'x', async () => {
    calls += 1;
    throw new Error('inside');
  }), /inside/);
  assert.equal(calls, 1);
});

test('server auth responses carry expiresIn and never leak refreshRecordId', async () => {
  const app = await startTestApp();
  try {
    const login = await app.call('POST', '/auth/login',
      { email: 'demo@akspira.local', password: 'demo-password' });
    assert.equal(login.status, 200);
    assert.equal(login.json.expiresIn, ACCESS_TOKEN_TTL_SECONDS);
    assert.equal(login.json.refreshRecordId, undefined);
    assert.ok(login.json.token && login.json.refreshToken);
    // Client-side expiry decode agrees with the server-reported TTL.
    const expMs = decodeJwtExpMs(login.json.token);
    assert.ok(expMs !== null && Math.abs(expMs - (Date.now() + ACCESS_TOKEN_TTL_SECONDS * 1000)) < 10_000);

    const refreshed = await app.call('POST', '/auth/refresh',
      { refreshToken: login.json.refreshToken });
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.json.expiresIn, ACCESS_TOKEN_TTL_SECONDS);
    assert.equal(refreshed.json.refreshRecordId, undefined);
    assert.notEqual(refreshed.json.refreshToken, login.json.refreshToken);

    const registered = await app.call('POST', '/auth/register',
      { tenantName: 'Refresh Salon', email: 'refresh@salon.in', password: 'long-enough' });
    assert.equal(registered.status, 201);
    assert.equal(registered.json.expiresIn, ACCESS_TOKEN_TTL_SECONDS);
    assert.equal(registered.json.refreshRecordId, undefined);
  } finally { app.close(); }
});

test('storedSessionState: stale/incomplete sessions never render the dashboard', () => {
  const now = 10_000_000;
  assert.equal(storedSessionState(null, null, null, now), 'none');
  assert.equal(storedSessionState(null, 'refresh', now + 60_000, now), 'none');
  // Access token without a refresh token can never be restored.
  assert.equal(storedSessionState('access', null, now + 60_000, now), 'incomplete');
  assert.equal(storedSessionState('access', '', now + 60_000, now), 'incomplete');
  // Undecodable expiry = incomplete token, even with a refresh token.
  assert.equal(storedSessionState('access', 'refresh', null, now), 'incomplete');
  assert.equal(storedSessionState('access', 'refresh', now - 1, now), 'expired');
  assert.equal(storedSessionState('access', 'refresh', now, now), 'expired');
  assert.equal(storedSessionState('access', 'refresh', now + 1, now), 'valid');
  assert.equal(isAccessExpired(now - 1, now), true);
  assert.equal(isAccessExpired(null, now), false);
});

test('refresh wake retries: gateway/network only, bounded, never 401/429/offline', () => {
  assert.equal(REFRESH_WAKE_MAX_ATTEMPTS, 3);
  for (const status of [502, 503, 504]) {
    assert.equal(shouldWakeRetryRefresh({ status, attemptsMade: 1 }), true, `status ${status}`);
    assert.equal(shouldWakeRetryRefresh({ status, attemptsMade: 2 }), true, `status ${status}`);
    assert.equal(shouldWakeRetryRefresh({ status, attemptsMade: 3 }), false, `status ${status} exhausted`);
  }
  assert.equal(shouldWakeRetryRefresh({ networkError: true, attemptsMade: 1 }), true);
  assert.equal(shouldWakeRetryRefresh({ networkError: true, attemptsMade: 3 }), false);
  for (const status of [400, 401, 403, 404, 408, 429, 500]) {
    assert.equal(shouldWakeRetryRefresh({ status, attemptsMade: 1 }), false, `status ${status}`);
  }
  assert.equal(shouldWakeRetryRefresh({ status: 503, attemptsMade: 1, offline: true }), false);
  assert.equal(shouldWakeRetryRefresh({ networkError: true, attemptsMade: 1, offline: true }), false);
});

test('transient refresh failure clears only an expired/incomplete access token', () => {
  const now = 10_000_000;
  // Proactive path (access still valid): keep session, retry later.
  assert.equal(shouldClearAfterTransientRefreshFailure(now + 5 * 60_000, now), false);
  assert.equal(shouldClearAfterTransientRefreshFailure(now + 1, now), false);
  // Expired/incomplete: session cannot load anything — end it.
  assert.equal(shouldClearAfterTransientRefreshFailure(now, now), true);
  assert.equal(shouldClearAfterTransientRefreshFailure(now - 60_000, now), true);
  assert.equal(shouldClearAfterTransientRefreshFailure(null, now), true);
});

test('api.ts wires proactive + cross-tab refresh and clears only on 401/403', () => {
  // Proactive scheduling: saveSession arms, clearSession cancels.
  assert.match(apiSrc, /export function saveSession[\s\S]*?scheduleProactiveRefresh\(\)/);
  assert.match(apiSrc, /export function clearSession[\s\S]*?cancelProactiveRefresh\(\)/);
  // Wake-up checks when timers were throttled in a background tab.
  assert.match(apiSrc, /visibilitychange/);
  assert.match(apiSrc, /addEventListener\('focus', refreshIfNearExpiry\)/);
  assert.match(apiSrc, /addEventListener\('online', refreshIfNearExpiry\)/);
  // Cross-tab: Web Lock + storage sync + adopt-rotated guard.
  assert.match(apiSrc, /withCrossTabLock\(locks, REFRESH_LOCK_NAME/);
  assert.match(apiSrc, /addEventListener\('storage'/);
  assert.match(apiSrc, /refreshTokenRotatedElsewhere\(tokenAtStart, refreshToken\)/);
  // Shared in-flight refresh.
  assert.match(apiSrc, /createSharedRefresh\(refreshOnce\)/);
  // Session ends on auth-rejected refresh; transient failure keeps
  // tokens only while the access token is still valid, else clears.
  assert.match(apiSrc, /outcome === 'auth-rejected'[\s\S]*?clearSession\(\{ expired: true \}\)/);
  assert.match(apiSrc, /shouldClearAfterTransientRefreshFailure\(currentExpiryMs\(\)\)\) clearSession\(\{ expired: true \}\)/);
  assert.match(apiSrc, /else scheduleTransientRetry\(\)/);
  assert.doesNotMatch(apiSrc, /if \(!res\.ok\) \{ clearSession\(\)/);
  // Incomplete session (access token, no refresh token) clears to login.
  assert.match(apiSrc, /if \(!tokenAtStart\) \{[\s\S]*?if \(getAccessToken\(\)\) clearSession\(\{ expired: true \}\)/);
  // Wake retries inside refresh (Render cold start), bounded policy.
  assert.match(apiSrc, /shouldWakeRetryRefresh\(\{ status: res\.status/);
  assert.match(apiSrc, /shouldWakeRetryRefresh\(\{ networkError: true/);
  assert.match(apiSrc, /attempt <= REFRESH_WAKE_MAX_ATTEMPTS/);
  // 401 + refresh failure clears the same stale token; retry-401 clears too.
  assert.match(apiSrc, /if \(getAccessToken\(\) === tokenBefore\) clearSession\(\{ expired: true \}\)/);
  assert.match(apiSrc, /if \(retry\.status === 401 && getAccessToken\(\)\) clearSession\(\{ expired: true \}\)/);
  // Anonymous 401 never clears/toasts.
  assert.match(apiSrc, /res\.status !== 401 \|\| path\.startsWith\('\/auth\/'\) \|\| !tokenBefore/);
  // Refresh token is written before the access token (cross-tab ordering).
  const save = apiSrc.slice(apiSrc.indexOf('export function saveSession'));
  assert.ok(save.indexOf('localStorage.setItem(REFRESH_KEY') <
    save.indexOf('localStorage.setItem(ACCESS_KEY'));
  // One 401 refresh-and-retry helper serves api() and both downloads.
  assert.equal(apiSrc.match(/fetchWithAuthRetry\(/g)?.length, 4); // def + api + 2 downloads
  assert.match(apiSrc, /SESSION_EXPIRED_EVENT = 'akspira:session-expired'/);
  assert.match(apiSrc, /SESSION_CHANGED_EVENT = 'akspira:session-changed'/);
});

test('App.tsx syncs token state from session events, not stale local state', () => {
  assert.match(appSrc, /addEventListener\(SESSION_CHANGED_EVENT, onChanged\)/);
  assert.match(appSrc, /addEventListener\(SESSION_EXPIRED_EVENT, onExpired\)/);
  assert.match(appSrc, /Session expired\. Please sign in again\./);
  // Shell 401 = unrestorable session: clear + login, no generic toast.
  assert.match(appSrc, /e instanceof ApiError && e\.status === 401\) \{\s*if \(getAccessToken\(\)\) clearSession\(\{ expired: true \}\);/);
  assert.doesNotMatch(appSrc, /e\.status === 401 && !getAccessToken\(\)/);
  // Bootstrap gate: expired/incomplete stored session refreshes-or-clears
  // before the dashboard (and its skeletons) renders.
  assert.match(appSrc, /getStoredSessionState\(\)/);
  assert.match(appSrc, /state === 'expired' \|\| state === 'incomplete'/);
  assert.match(appSrc, /refreshStoredSession\(\)\.finally/);
  assert.match(appSrc, /if \(token && !bootstrapping\) void loadShell\(\)/);
  assert.match(appSrc, /Checking your session/);
});

test('lost refresh response: replay within grace reissues, successor dead', async () => {
  const app = await startTestApp();
  try {
    const login = await app.call('POST', '/auth/login', { email: 'demo@akspira.local', password: 'demo-password' });
    const rotated = await app.call('POST', '/auth/refresh', { refreshToken: login.json.refreshToken });
    assert.equal(rotated.status, 200);
    // Client never received rotated pair (Render wake timeout): replay old.
    const grace = await app.call('POST', '/auth/refresh', { refreshToken: login.json.refreshToken });
    assert.equal(grace.status, 200);
    assert.ok(grace.json.token && grace.json.refreshToken);
    assert.notEqual(grace.json.refreshToken, rotated.json.refreshToken);
    assert.equal((await app.call('GET', '/me', undefined, grace.json.token)).status, 200);
    // The lost successor is revoked; using it now is reuse after grace chain.
    assert.equal((await app.call('POST', '/auth/refresh', { refreshToken: grace.json.refreshToken })).status, 200);
  } finally { app.close(); }
});

test('accessExpiryMs clock skew: earlier of JWT exp and expiresIn wins', () => {
  const now = 1_000_000_000;
  // Client clock behind server: JWT exp looks 2h away, expiresIn says 1h.
  assert.equal(accessExpiryMs(fakeJwt({ exp: (now / 1000) + 7200 }), 3600, now), now + 3_600_000);
  // Client clock ahead: JWT exp sooner, keep it.
  assert.equal(accessExpiryMs(fakeJwt({ exp: (now / 1000) + 1800 }), 3600, now), now + 1_800_000);
});

test('dirty tracker: concurrent rotation during persist is not marked clean unwritten', async () => {
  const { DirtyTracker, persistStoreToPg } = await import('../src/store/pg-sync.ts');
  const { Store } = await import('../src/store/store.ts');
  const store = new Store();
  store.tenants.set('t1', { id: 't1', name: 'A' } as never);
  const tracker = new DirtyTracker();
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const inserted: string[] = [];
  let first = true;
  const pool = { query: async (text: string) => {
    if (first) { first = false; await gate; }
    inserted.push(text.split(' ')[2]);
    return { rows: [] };
  } };
  const p1 = persistStoreToPg(pool as never, store, tracker);
  // Rotation happens while persist #1 is blocked in PG.
  store.refreshTokens.set('hash1', { id: 'rt1', tokenHash: 'hash1', userId: 'u1' } as never);
  release();
  await p1;
  const n2 = await persistStoreToPg(pool as never, store, tracker);
  assert.ok(n2 >= 1, 'second persist wrote nothing — rotation lost');
  assert.ok(inserted.includes('refresh_tokens'), 'refresh token row never inserted');
});
