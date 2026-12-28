/**
 * Local load test (mock mode, no Meta/network): boots the API in-process,
 * seeds the demo, hammers dashboard + flow simulate with concurrency and
 * reports throughput/latency. Run: npm run load-test -- [requests] [concurrency]
 */
import { createServer } from 'node:http';
import { createContext, createHandler } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { seedDemo } from '../src/seed.ts';

const total = Math.max(10, Number(process.argv[2] || 500));
const concurrency = Math.max(1, Number(process.argv[3] || 20));
process.env.LOG_LEVEL = 'error';

const ctx = createContext(loadConfig({ ...process.env, JWT_SECRET: 'load-test-secret' }));
const seeded = seedDemo(ctx)!;
const server = createServer(createHandler(ctx));
await new Promise<void>((r) => server.listen(0, r));
const port = (server.address() as { port: number }).port;
const base = `http://127.0.0.1:${port}`;

const login = await fetch(`${base}/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'demo@akspira.local', password: 'demo-password' }),
}).then((r) => r.json()) as { token: string };
const contacts = await fetch(`${base}/contacts`, {
  headers: { authorization: `Bearer ${login.token}` },
}).then((r) => r.json()) as Array<{ id: string }>;
const contactId = contacts[0]?.id || seeded.contact.id;

const latencies: number[] = [];
const byEndpoint = new Map<string, { n: number; errors: number; latencies: number[] }>();
const statusCounts = new Map<number, number>();
let errors = 0; let done = 0;
const started = Date.now();
async function worker() {
  while (done < total) {
    const i = done++;
    if (i >= total) break;
    const endpoint = i % 2 === 0 ? 'GET /dashboard' : 'POST /flows/simulate';
    const t0 = Date.now();
    let failed = false;
    try {
      const res = i % 2 === 0
        ? await fetch(`${base}/dashboard`, { headers: { authorization: `Bearer ${login.token}` } })
        : await fetch(`${base}/flows/simulate`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` },
            body: JSON.stringify({ contactId, text: 'hi' }),
          });
      await res.text();
      statusCounts.set(res.status, (statusCounts.get(res.status) || 0) + 1);
      if (!res.ok) failed = true;
    } catch { failed = true; }
    const ms = Date.now() - t0;
    if (failed) errors += 1;
    latencies.push(ms);
    const bucket = byEndpoint.get(endpoint) || { n: 0, errors: 0, latencies: [] };
    bucket.n += 1; bucket.errors += failed ? 1 : 0; bucket.latencies.push(ms);
    byEndpoint.set(endpoint, bucket);
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
const elapsedMs = Date.now() - started;
latencies.sort((a, b) => a - b);
const pctOf = (xs: number[], p: number) =>
  xs[Math.min(xs.length - 1, Math.floor(p * xs.length))] || 0;
const summarize = (xs: number[]) => {
  const sorted = [...xs].sort((a, b) => a - b);
  return {
    mean: Math.round(sorted.reduce((a, b) => a + b, 0) / Math.max(1, sorted.length)),
    p50: pctOf(sorted, 0.5), p95: pctOf(sorted, 0.95),
    p99: pctOf(sorted, 0.99), max: sorted[sorted.length - 1] || 0,
  };
};
console.log(JSON.stringify({
  mode: 'mock (in-process, no Meta/Postgres/Redis)',
  requests: total, concurrency, errors,
  statusCounts: Object.fromEntries([...statusCounts.entries()].sort()),
  elapsedMs, requestsPerSecond: Math.round((total / elapsedMs) * 1000),
  latencyMs: summarize(latencies),
  byEndpoint: Object.fromEntries([...byEndpoint.entries()].map(([name, b]) => [
    name, { requests: b.n, errors: b.errors, latencyMs: summarize(b.latencies) },
  ])),
}, null, 2));
server.closeAllConnections(); server.close();
process.exit(errors > total * 0.05 ? 1 : 0);
