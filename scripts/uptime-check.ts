/**
 * Uptime / wake check (Team D, pre-Meta-approval monitoring).
 *
 * Hits the public, unauthenticated surfaces only — no secrets, no login,
 * no tenant data:
 *   GET {API}/health    liveness + version + uptimeSeconds
 *   GET {API}/ready     dependency readiness (store/queue), 503 = not ready
 *   GET {WEB}/privacy   Meta-review legal page must stay reachable
 *
 * Render free instances sleep when idle, so the first /health can take
 * 30-60s while the instance wakes. This script distinguishes "was
 * asleep, now awake" (slow first response, small uptimeSeconds) from
 * "actually down" (still failing after the wake budget) instead of
 * paging on every cold start.
 *
 * Usage:
 *   node scripts/uptime-check.ts [--api URL] [--web URL]
 *        [--wake-budget-seconds N] [--json]
 *   API_BASE / WEB_BASE env vars work too. Defaults are the staging hosts.
 *
 * Exit codes: 0 = all ok (wake-slow still 0, flagged in output),
 *             1 = a check failed / not ready,
 *             2 = usage error.
 * Suitable for cron / GitHub Actions / any external monitor that can run
 * a command; for a hosted monitor, point it at /health + /ready directly
 * (see docs/monitoring-and-alerts.md).
 */
import { pathToFileURL } from 'node:url';

export interface CheckResult {
  name: string;
  url: string;
  ok: boolean;
  status: number | null;
  ms: number;
  detail: string;
}

export interface UptimeReport {
  ok: boolean;
  /** True when the API answered but slowly / with tiny uptime: it was asleep. */
  wokeFromSleep: boolean;
  version: string | null;
  uptimeSeconds: number | null;
  checks: CheckResult[];
  checkedAt: string;
}

/** Slow first answer or tiny process uptime => it was sleeping, not broken. */
export function looksLikeWake(ms: number, uptimeSeconds: number | null): boolean {
  return ms >= 5_000 || (uptimeSeconds !== null && uptimeSeconds < 120);
}

export function evaluateHealth(status: number | null, body: unknown): { ok: boolean; detail: string } {
  if (status !== 200) return { ok: false, detail: `HTTP ${status ?? 'no response'}` };
  const b = body as { ok?: unknown; service?: unknown } | null;
  if (!b || b.ok !== true) return { ok: false, detail: 'health body missing ok:true' };
  return { ok: true, detail: `service=${String(b.service ?? '?')}` };
}

export function evaluateReady(status: number | null, body: unknown): { ok: boolean; detail: string } {
  const b = body as { ok?: unknown; checks?: Record<string, string> } | null;
  const checks = b?.checks
    ? Object.entries(b.checks).map(([k, v]) => `${k}=${v}`).join(' ')
    : 'no checks in body';
  if (status === 200 && b?.ok === true) return { ok: true, detail: checks };
  return { ok: false, detail: `HTTP ${status ?? 'no response'} ${checks}` };
}

export function evaluatePrivacy(status: number | null, text: string): { ok: boolean; detail: string } {
  if (status !== 200) return { ok: false, detail: `HTTP ${status ?? 'no response'}` };
  // Guard against the SPA fallback / a parked page returning 200 HTML:
  // the real legal page names itself.
  if (!/privacy/i.test(text.slice(0, 4_000))) {
    return { ok: false, detail: '200 but body does not look like the privacy page' };
  }
  return { ok: true, detail: `${text.length} bytes` };
}

async function timedFetch(url: string, timeoutMs: number) {
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: 'follow' });
    const text = await res.text();
    let json: unknown = null;
    try { json = JSON.parse(text); } catch { /* HTML page */ }
    return { status: res.status as number | null, text, json, ms: Date.now() - started };
  } catch (e) {
    return {
      status: null, text: '', json: null, ms: Date.now() - started,
      error: e instanceof Error ? e.name : 'fetch failed',
    };
  } finally { clearTimeout(timer); }
}

export async function runUptimeCheck(opts: {
  apiBase: string; webBase: string; wakeBudgetSeconds?: number;
  fetchFn?: typeof timedFetch;
}): Promise<UptimeReport> {
  const doFetch = opts.fetchFn || timedFetch;
  const api = opts.apiBase.replace(/\/$/, '');
  const web = opts.webBase.replace(/\/$/, '');
  const budgetMs = Math.max(5, opts.wakeBudgetSeconds ?? 90) * 1000;
  const checks: CheckResult[] = [];

  // /health with wake retries: keep trying until the budget runs out,
  // each attempt bounded, so a sleeping instance gets its full wake
  // window but a dead one fails in bounded time.
  const healthStarted = Date.now();
  let health = await doFetch(`${api}/health`, Math.min(60_000, budgetMs));
  while (!evaluateHealth(health.status, health.json).ok
    && Date.now() - healthStarted < budgetMs) {
    await new Promise((r) => setTimeout(r, 5_000));
    health = await doFetch(`${api}/health`, Math.min(60_000, budgetMs));
  }
  const healthMs = Date.now() - healthStarted;
  const healthEval = evaluateHealth(health.status, health.json);
  const healthBody = health.json as { version?: string; uptimeSeconds?: number } | null;
  const uptimeSeconds = typeof healthBody?.uptimeSeconds === 'number'
    ? healthBody.uptimeSeconds : null;
  checks.push({
    name: 'api-health', url: `${api}/health`, ok: healthEval.ok,
    status: health.status, ms: healthMs,
    detail: healthEval.ok
      ? `${healthEval.detail} version=${healthBody?.version ?? '?'} uptime=${uptimeSeconds ?? '?'}s`
      : healthEval.detail,
  });

  // /ready only makes sense once the process answers; still run it after
  // a failed health so the report shows both, with a short timeout.
  const ready = await doFetch(`${api}/ready`, 15_000);
  const readyEval = evaluateReady(ready.status, ready.json);
  checks.push({
    name: 'api-ready', url: `${api}/ready`, ok: readyEval.ok,
    status: ready.status, ms: ready.ms, detail: readyEval.detail,
  });

  const privacy = await doFetch(`${web}/privacy`, 15_000);
  const privacyEval = evaluatePrivacy(privacy.status, privacy.text);
  checks.push({
    name: 'web-privacy', url: `${web}/privacy`, ok: privacyEval.ok,
    status: privacy.status, ms: privacy.ms, detail: privacyEval.detail,
  });

  return {
    ok: checks.every((c) => c.ok),
    wokeFromSleep: healthEval.ok && looksLikeWake(healthMs, uptimeSeconds),
    version: healthBody?.version ?? null,
    uptimeSeconds,
    checks,
    checkedAt: new Date().toISOString(),
  };
}

function parseArgs(argv: string[]) {
  const out = {
    apiBase: process.env.API_BASE || 'https://akspira-whatsapp-api.onrender.com',
    webBase: process.env.WEB_BASE || 'https://akspira-whatsapp.pages.dev',
    wakeBudgetSeconds: 90,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--api') out.apiBase = argv[++i] || '';
    else if (a === '--web') out.webBase = argv[++i] || '';
    else if (a === '--wake-budget-seconds') out.wakeBudgetSeconds = Number(argv[++i]);
    else throw new Error(`unknown argument: ${a}`);
  }
  for (const [label, url] of [['--api', out.apiBase], ['--web', out.webBase]] as const) {
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new Error(`${label} is not a valid URL: ${url}`); }
    if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost'
      && parsed.hostname !== '127.0.0.1') {
      throw new Error(`${label} must be https (got ${parsed.protocol}//${parsed.hostname})`);
    }
  }
  if (!Number.isFinite(out.wakeBudgetSeconds) || out.wakeBudgetSeconds < 5) {
    throw new Error('--wake-budget-seconds must be a number >= 5');
  }
  return out;
}

async function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); }
  catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    console.error('Usage: node scripts/uptime-check.ts [--api URL] [--web URL] [--wake-budget-seconds N] [--json]');
    process.exit(2);
  }
  const report = await runUptimeCheck(args);
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const c of report.checks) {
      console.log(`${c.ok ? 'OK  ' : 'FAIL'} ${c.name} ${c.status ?? '-'} ${c.ms}ms ${c.detail} (${c.url})`);
    }
    console.log(report.ok
      ? `UP${report.wokeFromSleep ? ' (woke from sleep — first request paid the cold start)' : ''} version=${report.version ?? '?'}`
      : 'DOWN / NOT READY — see FAIL lines above');
  }
  process.exit(report.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
