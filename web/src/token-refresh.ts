/**
 * Access-token refresh policy — pure logic, no DOM, so it is unit-tested
 * from test/token-refresh.test.ts (same pattern as wake-retry.ts).
 *
 * Model (mirrors Akspira Venue's auth.service/interceptors, adapted):
 * Venue keeps the access token in memory and the refresh token in an
 * HttpOnly cookie. Here the web app (pages.dev) and API (onrender.com)
 * are cross-site, so a refresh cookie would need SameSite=None; Secure
 * + credentialed CORS + CSRF defence, and ideally a same-site custom
 * domain first. Until that migration, both tokens stay in localStorage
 * and the mitigations are: 1h access TTL, rotating refresh tokens with
 * server-side reuse detection, proactive refresh before expiry, one
 * shared in-flight refresh per tab, a cross-tab Web Lock so two tabs
 * never present the same refresh token (reuse would revoke the whole
 * token family), storage-event sync so tabs adopt rotations/logouts,
 * and logout ONLY when the server actually rejects the refresh token
 * (401/403) — a transient 5xx/network failure keeps the session and
 * retries later instead of dumping the user at the login screen.
 *
 * Stale-session rule (2026-12-29): that keep-and-retry policy applies
 * only while the access token is still usable. If the access token is
 * already expired/incomplete (or the server just answered 401) and the
 * refresh cannot restore the session — missing refresh token, rejected
 * refresh, or transient failure after bounded wake retries — the
 * session is cleared and the shell returns to login with a
 * "session expired" toast, instead of stranding the user on a
 * skeleton dashboard toasting "Token expired or incomplete".
 */

/** Refresh this long before the access token expires. */
export const REFRESH_LEAD_MS = 5 * 60 * 1000;
/** After a transient refresh failure, retry after this long. */
export const TRANSIENT_REFRESH_RETRY_MS = 60 * 1000;
/** Refresh fetch bound: Render wake can exceed the generic 45s attempt
 * timeout; aborting after the server rotated loses the new token. */
export const REFRESH_TIMEOUT_MS = 90 * 1000;
/** setTimeout ceiling (2^31 - 1); longer delays are clamped and re-armed. */
export const MAX_TIMER_MS = 2_147_483_647;
/**
 * Bounded wake retries for one refresh: a sleeping Render instance
 * answers 502/503/504 (or the fetch times out) while it boots.
 * Re-presenting the refresh token is safe: the server's grace window
 * reissues when a rotation response was lost (see auth.service).
 */
export const REFRESH_WAKE_MAX_ATTEMPTS = 3;

/**
 * Decode the `exp` claim (ms since epoch) from a JWT without verifying
 * it — scheduling only; the server still verifies every request.
 * Returns null for anything malformed or without a numeric exp.
 */
export function decodeJwtExpMs(token: string | null | undefined): number | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes)) as { exp?: unknown };
    return typeof payload.exp === 'number' && Number.isFinite(payload.exp)
      ? payload.exp * 1000
      : null;
  } catch {
    return null;
  }
}

/**
 * Best-known access-token expiry (ms): the JWT's own exp wins; the
 * server-reported expiresIn (seconds from issue) is the fallback for
 * an undecodable token. Null when neither is known.
 */
export function accessExpiryMs(
  token: string | null | undefined,
  expiresInSeconds?: number | null,
  nowMs: number = Date.now(),
): number | null {
  const fromJwt = decodeJwtExpMs(token);
  const fromServer = typeof expiresInSeconds === 'number' && Number.isFinite(expiresInSeconds) && expiresInSeconds > 0
    ? nowMs + expiresInSeconds * 1000 : null;
  // Clock skew: JWT exp is server-clock; expiresIn is relative. Taking the
  // earlier bound refreshes on time even if the client clock runs behind.
  if (fromJwt !== null && fromServer !== null) return Math.min(fromJwt, fromServer);
  return fromJwt ?? fromServer;
}

/**
 * Delay until the proactive refresh should fire: expiry minus the lead
 * window, clamped to [0, MAX_TIMER_MS]. Null when expiry is unknown
 * (no timer; the 401 refresh-and-retry path still covers the session).
 * A clamped delay simply re-arms when it fires and expiry is still far.
 */
export function msUntilProactiveRefresh(
  expiryMs: number | null,
  nowMs: number = Date.now(),
  leadMs: number = REFRESH_LEAD_MS,
): number | null {
  if (expiryMs === null) return null;
  return Math.min(Math.max(expiryMs - leadMs - nowMs, 0), MAX_TIMER_MS);
}

/** True when expiry is inside the lead window (including already expired). */
export function isNearExpiry(
  expiryMs: number | null,
  nowMs: number = Date.now(),
  leadMs: number = REFRESH_LEAD_MS,
): boolean {
  return expiryMs !== null && expiryMs - nowMs <= leadMs;
}

export type RefreshOutcome = 'ok' | 'auth-rejected' | 'transient';

/**
 * Classify a refresh response. Only 401/403 mean the refresh token
 * itself is dead (expired/revoked/reused) and the session must end.
 * Everything else — 5xx, 429, a waking proxy, any other status — is
 * transient: keep the tokens and retry later. Network failures never
 * reach here; callers treat a thrown fetch as transient too.
 */
export function classifyRefreshStatus(status: number): RefreshOutcome {
  if (status >= 200 && status < 300) return 'ok';
  if (status === 401 || status === 403) return 'auth-rejected';
  return 'transient';
}

export function shouldClearSessionOnRefreshFailure(status: number | null): boolean {
  return status !== null && classifyRefreshStatus(status) === 'auth-rejected';
}

/** True when the access token's known expiry has passed. */
export function isAccessExpired(
  expiryMs: number | null,
  nowMs: number = Date.now(),
): boolean {
  return expiryMs !== null && expiryMs <= nowMs;
}

export type StoredSessionState = 'none' | 'valid' | 'expired' | 'incomplete';

/**
 * Classify the stored session at bootstrap:
 *  - none:       no access token — show login
 *  - incomplete: access token without a refresh token, or an access
 *                token whose expiry cannot be decoded — it can never
 *                be refreshed/validated, so it must not render the
 *                dashboard; refresh-or-clear before showing the shell
 *  - expired:    access token past expiry but refreshable
 *  - valid:      access token present, refreshable, not yet expired
 */
export function storedSessionState(
  accessToken: string | null | undefined,
  refreshToken: string | null | undefined,
  expiryMs: number | null,
  nowMs: number = Date.now(),
): StoredSessionState {
  if (!accessToken) return 'none';
  if (!refreshToken) return 'incomplete';
  if (expiryMs === null) return 'incomplete';
  return isAccessExpired(expiryMs, nowMs) ? 'expired' : 'valid';
}

export interface RefreshWakeRetryInput {
  /** HTTP status when the server answered; undefined on network failure. */
  status?: number;
  networkError?: boolean;
  /** Attempts already made (>= 1 when deciding whether to retry). */
  attemptsMade: number;
  offline?: boolean;
}

/**
 * Wake-retry one refresh attempt: only gateway statuses from a waking
 * proxy (502/503/504) and network/timeout failures, bounded. Never
 * 401/403 (refresh token dead), 429 (rate limited) or other 4xx/5xx —
 * replaying those cannot succeed and delays the login redirect.
 */
export function shouldWakeRetryRefresh(input: RefreshWakeRetryInput): boolean {
  if (input.offline) return false;
  if (input.attemptsMade >= REFRESH_WAKE_MAX_ATTEMPTS) return false;
  if (input.networkError) return true;
  return input.status === 502 || input.status === 503 || input.status === 504;
}

/**
 * After transient refresh failure (wake retries exhausted): keep the
 * session only while the access token is still usable — the proactive
 * path fires 5 min early, so a server blip must not log the user out.
 * An expired or undecodable (incomplete) access token cannot load
 * anything, so the session ends and the shell returns to login.
 */
export function shouldClearAfterTransientRefreshFailure(
  expiryMs: number | null,
  nowMs: number = Date.now(),
): boolean {
  return expiryMs === null || isAccessExpired(expiryMs, nowMs);
}

/**
 * While this tab waited for the cross-tab lock, another tab may have
 * rotated the refresh token. If the stored token changed, adopt the
 * rotation (the other tab already refreshed) instead of presenting
 * the now-revoked old token, which the server treats as reuse/theft
 * and answers by revoking the whole token family.
 */
export function refreshTokenRotatedElsewhere(
  tokenAtStart: string | null,
  tokenNow: string | null,
): boolean {
  return tokenAtStart !== null && tokenNow !== null && tokenNow !== tokenAtStart;
}

export type StorageSyncAction = 'adopt' | 'logout' | 'reschedule' | 'ignore';

/**
 * Decide what a `storage` event (fired in OTHER tabs when localStorage
 * changes) means for this tab's session:
 *  - access token removed        -> logout sync (drop to login screen)
 *  - access token changed         -> adopt the rotated session
 *  - refresh/expiry key changed   -> reschedule the proactive timer
 *  - anything else / no-op change -> ignore
 * saveSession writes the refresh token BEFORE the access token, so an
 * access-token event always implies the new refresh token is stored.
 */
export function storageSyncAction(
  event: { key: string | null; oldValue: string | null; newValue: string | null },
  keys: { accessKey: string; refreshKey: string; expiryKey: string },
): StorageSyncAction {
  if (event.key === null) return 'ignore'; // localStorage.clear() elsewhere; next request/401 settles it
  if (event.oldValue === event.newValue) return 'ignore';
  if (event.key === keys.accessKey) return event.newValue ? 'adopt' : 'logout';
  if (event.key === keys.refreshKey || event.key === keys.expiryKey) return 'reschedule';
  return 'ignore';
}

/**
 * Shared in-flight refresh: concurrent callers (proactive timer,
 * visibility/focus/online, several 401s at once) all await the one
 * running refresh instead of each presenting the refresh token.
 * A later call, after it settles, starts a fresh refresh.
 */
export function createSharedRefresh(run: () => Promise<boolean>): () => Promise<boolean> {
  let inFlight: Promise<boolean> | null = null;
  return () => {
    if (inFlight) return inFlight;
    const p = run().finally(() => {
      if (inFlight === p) inFlight = null;
    });
    inFlight = p;
    return p;
  };
}

/** Minimal shape of the Web Locks API used here (navigator.locks). */
export interface LockManagerLike {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

/**
 * Run `fn` under a cross-tab exclusive lock when Web Locks are
 * available, so only one tab refreshes at a time; waiting tabs then
 * adopt the rotation via refreshTokenRotatedElsewhere. Without Web
 * Locks (older browsers) fn runs directly — storage-event sync still
 * narrows the race, it just cannot fully close it. If acquiring the
 * lock itself fails before fn ran, fall back to running fn unlocked
 * rather than never refreshing.
 */
export async function withCrossTabLock<T>(
  locks: LockManagerLike | null | undefined,
  name: string,
  fn: () => Promise<T>,
): Promise<T> {
  if (!locks || typeof locks.request !== 'function') return fn();
  let ran = false;
  try {
    return await locks.request(name, async () => {
      ran = true;
      return fn();
    });
  } catch (e) {
    if (!ran) return fn();
    throw e;
  }
}
