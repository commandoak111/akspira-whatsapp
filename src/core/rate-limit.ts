import { isIP } from 'node:net';

/**
 * Wave3 general API rate limiting (QA BUG-4 residual: limiting was
 * login-only). Fixed-window, in-process, bounded memory.
 *
 * Honest limit: per-instance only. With one API instance (pilot) this is
 * exact; before multi-instance scaling move the counters to Redis, same
 * as the login/reset limiters in auth.service.ts.
 */
export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

const MAX_TRACKED_KEYS = 10_000;

export class FixedWindowRateLimiter {
  private buckets = new Map<string, { windowStart: number; count: number }>();
  private nowFn: () => number;
  constructor(nowFn: () => number = () => Date.now()) { this.nowFn = nowFn; }

  /**
   * Count one hit against `key`. limit <= 0 disables limiting.
   * Window is aligned to wall-clock minutes so Retry-After is exact.
   */
  hit(key: string, limitPerMinute: number): RateLimitResult {
    if (limitPerMinute <= 0) return { allowed: true, remaining: Number.POSITIVE_INFINITY, retryAfterSeconds: 0 };
    const now = this.nowFn();
    const windowStart = Math.floor(now / 60_000) * 60_000;
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.windowStart !== windowStart) {
      bucket = { windowStart, count: 0 };
      this.buckets.set(key, bucket);
      this.prune(windowStart);
    }
    bucket.count += 1;
    const allowed = bucket.count <= limitPerMinute;
    return {
      allowed,
      remaining: Math.max(0, limitPerMinute - bucket.count),
      retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((windowStart + 60_000 - now) / 1000)),
    };
  }

  /** Drop expired windows; hard-cap map size (oldest insertion first). */
  private prune(currentWindowStart: number): void {
    if (this.buckets.size <= MAX_TRACKED_KEYS) {
      // Cheap path: only sweep when the map is actually growing large.
      if (this.buckets.size % 1000 !== 0) return;
    }
    for (const [key, bucket] of this.buckets) {
      if (bucket.windowStart !== currentWindowStart) this.buckets.delete(key);
    }
    while (this.buckets.size > MAX_TRACKED_KEYS) {
      const first = this.buckets.keys().next().value as string;
      this.buckets.delete(first);
    }
  }

  get size(): number { return this.buckets.size; }
}

/**
 * Resolve the client IP for rate limiting.
 *
 * - trustProxyHops = 0: always the socket address; X-Forwarded-For is
 *   client-spoofable and ignored.
 * - hops >= 1: the client IP is that many entries from the END of
 *   X-Forwarded-For. Each trusted proxy appends the address it saw, so
 *   the rightmost entries are proxy-written; anything a client prepends
 *   to spoof its IP sits at the start and is never selected.
 *   Render alone => 1. Cloudflare in front of Render => 2.
 * - Malformed entries / a chain shorter than the configured hops fall
 *   back to the socket address (fail closed to the proxy bucket rather
 *   than trusting a spoofable value).
 */
export function resolveClientIp(
  socketAddress: string | undefined,
  forwardedFor: string | string[] | undefined,
  trustProxyHops: number,
): string {
  const socket = socketAddress || 'unknown';
  if (trustProxyHops <= 0 || !forwardedFor) return socket;
  const raw = Array.isArray(forwardedFor) ? forwardedFor.join(',') : forwardedFor;
  const entries = raw.split(',').map((e) => e.trim()).filter(Boolean)
    .map((e) => {
      // Some proxies append "ip:port" (IPv4) or "[ipv6]:port".
      const bracket = e.match(/^\[([^\]]+)\](?::\d+)?$/);
      if (bracket) return bracket[1];
      const v4port = e.match(/^(\d+\.\d+\.\d+\.\d+):\d+$/);
      return v4port ? v4port[1] : e;
    });
  const idx = entries.length - trustProxyHops;
  if (idx < 0) return socket;
  const candidate = entries[idx];
  return isIP(candidate) ? candidate : socket;
}
