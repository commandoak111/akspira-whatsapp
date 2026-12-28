/**
 * Render free-tier cold-start ("wake") policy — pure logic, no DOM, so it
 * is unit-tested from test/preapproval-monitoring.test.ts.
 *
 * Render free web services sleep after ~15 min idle; the first request
 * then waits while the instance boots (commonly 30-60s). The old client
 * aborted every request at 20s, so a cold start always looked like a
 * broken app. Policy now:
 *  - Any request still in flight after WAKE_SLOW_MS is treated as a
 *    probable cold start and the shell shows a "waking server" banner
 *    (see WAKING_EVENT in api.ts) instead of a silent spinner.
 *  - Per-attempt timeout is long enough to ride out a normal wake.
 *  - Automatic retries are BOUNDED and only for idempotent GET/HEAD:
 *    a mutation (send message, create campaign, login, refresh-token
 *    rotation) is never replayed automatically, because the first
 *    attempt may have reached the server. The user retries those
 *    manually after seeing the outcome state.
 *  - Retryable failures: network error / our own timeout, and the
 *    gateway statuses a waking proxy returns (502/503/504). Never
 *    429 (rate limited — retrying makes it worse) or any 4xx.
 *  - Offline (navigator.onLine === false): fail fast with an offline
 *    message; retrying cannot help and "waking" would be a lie.
 */

/** Show the waking banner when a request is slower than this. */
export const WAKE_SLOW_MS = 3_500;
/** Per-attempt ceiling: rides out a normal Render wake, still bounded. */
export const WAKE_ATTEMPT_TIMEOUT_MS = 45_000;
/** Total attempts for an idempotent request (1 initial + 2 retries). */
export const WAKE_MAX_ATTEMPTS = 3;
/** Health ping on the login screen may wait a little longer. */
export const WAKE_PING_TIMEOUT_MS = 60_000;

export function isIdempotentMethod(method: string | undefined): boolean {
  const m = (method || 'GET').toUpperCase();
  return m === 'GET' || m === 'HEAD';
}

export function isWakeRetryableStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

/** Backoff before retry number `attempt` (1 = first retry). Capped. */
export function wakeBackoffMs(attempt: number): number {
  if (attempt <= 1) return 1_500;
  if (attempt === 2) return 4_000;
  return 8_000;
}

export interface WakeRetryInput {
  method?: string;
  /** Attempts already made (>= 1 when deciding whether to retry). */
  attemptsMade: number;
  /** HTTP status when the server answered; undefined on network failure. */
  status?: number;
  /** True for fetch rejection / abort-timeout (no usable response). */
  networkError?: boolean;
  offline?: boolean;
}

export function shouldWakeRetry(input: WakeRetryInput): boolean {
  if (input.offline) return false;
  if (!isIdempotentMethod(input.method)) return false;
  if (input.attemptsMade >= WAKE_MAX_ATTEMPTS) return false;
  if (input.networkError) return true;
  return input.status !== undefined && isWakeRetryableStatus(input.status);
}

/**
 * Plain-language failure for a request that never got a usable response.
 * Never leak raw browser strings ("Failed to fetch", "AbortError").
 * Mutations get the honest "not confirmed" wording: the request may or
 * may not have reached the server, so check before sending again.
 */
export function friendlyNetworkMessage(
  method: string | undefined,
  opts: { offline?: boolean; timedOut?: boolean } = {},
): string {
  if (opts.offline) {
    return 'You appear to be offline. Check your connection — nothing was sent.';
  }
  if (isIdempotentMethod(method)) {
    return opts.timedOut
      ? 'The server is taking too long to wake up. Wait a few seconds and try again.'
      : 'Could not reach the server. It may still be waking up — wait a few seconds and try again.';
  }
  return opts.timedOut
    ? 'Request timed out — the server may still be waking up. Nothing was confirmed; check the result before trying again.'
    : 'Could not reach the server — nothing was confirmed. Check your connection and the result before trying again.';
}

/**
 * In-flight dedupe for identical concurrent GETs (shell + dashboard both
 * fetch /dashboard on load; inbox polling overlaps manual refresh).
 * Only shares while the first call is still running — a later call
 * always re-fetches, so post-mutation reloads never see stale data.
 */
export function createInFlightDeduper<T>() {
  const inFlight = new Map<string, Promise<T>>();
  return {
    run(key: string, fn: () => Promise<T>): Promise<T> {
      const existing = inFlight.get(key);
      if (existing) return existing;
      const p = fn().finally(() => {
        if (inFlight.get(key) === p) inFlight.delete(key);
      });
      inFlight.set(key, p);
      return p;
    },
    get size() { return inFlight.size; },
  };
}
