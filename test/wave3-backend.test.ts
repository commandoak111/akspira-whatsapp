/**
 * Wave3 BACKEND hardening: waba/phone DB uniqueness migration, security
 * headers + final public legal pages, media sniffing/size/host allowlist,
 * bounded idempotency, general rate limiting, TRUST_PROXY hop handling,
 * rich dental+boutique demo seed, v0.6.0 health identity.
 * Mock only: no live sends, no network (injected fetch), no secrets.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createContext, createHandler, pruneIdempotencyKeys } from '../src/app.ts';
import { APP_STAGE, APP_VERSION, loadConfig, parseTrustProxyHops, productionConfigProblems } from '../src/config.ts';
import { FixedWindowRateLimiter, resolveClientIp } from '../src/core/rate-limit.ts';
import {
  MemoryMediaStorage, assertMediaBytesMatchMime, decodeMediaBase64, sniffMediaMime,
} from '../src/modules/media.service.ts';
import { MetaClient, isAllowedMediaDownloadUrl, type FetchLike } from '../src/modules/meta-client.ts';
import { Store } from '../src/store/store.ts';
import { seedDemo } from '../src/seed.ts';
import { startTestApp } from './helpers.ts';

const PNG_B64 = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]).toString('base64');

/** Test app with env overrides + response headers exposed. */
async function startCustomApp(env: Record<string, string> = {}) {
  const config = loadConfig({
    JWT_SECRET: 'test-secret', WEBHOOK_VERIFY_TOKEN: 'test-verify',
    META_APP_SECRET: 'test-app-secret', PLATFORM_ADMIN_EMAILS: 'demo@akspira.local',
    ...env,
  } as NodeJS.ProcessEnv);
  const ctx = createContext(config);
  const seeded = seedDemo(ctx)!;
  const server = createServer(createHandler(ctx));
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  const call = async (method: string, path: string, body?: unknown,
    token?: string, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* html/text */ }
    return { status: res.status, json, text, headers: res.headers };
  };
  const login = async () => (await call('POST', '/auth/login',
    { email: 'demo@akspira.local', password: 'demo-password' })).json.token as string;
  return { ctx, seeded, base, call, login, close: () => { server.closeAllConnections(); server.close(); } };
}

test('wave3 migration 009: waba + phone unique indexes, legacy dedupe, idempotency expiry', async () => {
  const sql = await readFile(new URL('../db/migrations/009_wave3_hardening.sql', import.meta.url), 'utf8');
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS projects_waba_id_unique/);
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS projects_phone_number_id_unique/);
  assert.match(sql, /WHERE waba_id IS NOT NULL AND waba_id <> ''/);
  assert.match(sql, /UPDATE projects p\s+SET waba_id = NULL/); // earliest keeps id, deploy cannot fail
  assert.match(sql, /UPDATE projects p\s+SET phone_number_id = NULL/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS expires_at timestamptz/);
  const init = await readFile(new URL('../db/migrations/001_init.sql', import.meta.url), 'utf8');
  assert.match(init, /phone_number_id text unique/); // pre-existing column unique verified
});

test('wave3 health/version + security headers on every public surface', async () => {
  const app = await startCustomApp();
  try {
    assert.equal(APP_VERSION, '0.6.0');
    assert.equal(APP_STAGE, 5);
    const health = await app.call('GET', '/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.version, '0.6.0');
    assert.equal(health.json.stage, 5);
    for (const [name, value] of [
      ['x-content-type-options', 'nosniff'],
      ['x-frame-options', 'DENY'],
      ['referrer-policy', 'no-referrer'],
      ['strict-transport-security', 'max-age=31536000; includeSubDomains'],
      ['x-permitted-cross-domain-policies', 'none'],
    ] as const) assert.equal(health.headers.get(name), value, name);
    assert.match(health.headers.get('content-security-policy') || '', /default-src 'none'/);
    assert.match(health.headers.get('permissions-policy') || '', /camera=\(\)/);

    const ready = await app.call('GET', '/ready');
    assert.equal(ready.json.version, '0.6.0');
    assert.equal(ready.json.stage, 5);

    // Webhook verify (plain text) carries the same headers now.
    const verify = await app.call('GET',
      '/webhook?hub.mode=subscribe&hub.verify_token=test-verify&hub.challenge=chal-1');
    assert.equal(verify.status, 200);
    assert.equal(verify.text, 'chal-1');
    assert.equal(verify.headers.get('x-frame-options'), 'DENY');
    assert.ok(verify.headers.get('strict-transport-security'));

    const head = await fetch(`${app.base}/health`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
  } finally { app.close(); }
});

test('wave3 legal pages: public, final, consistent, data-deletion exists', async () => {
  const app = await startCustomApp();
  try {
    for (const [path, title] of [
      ['/privacy', 'Privacy Policy'], ['/terms', 'Terms of Service'], ['/data-deletion', 'Data Deletion'],
    ] as const) {
      const page = await app.call('GET', path); // no token: public for Meta review
      assert.equal(page.status, 200, path);
      assert.match(page.text, new RegExp(title));
      assert.match(page.text, /\+91 91235 40915/);
      assert.doesNotMatch(page.text, /DRAFT|OWNER TO CONFIRM|placeholder/i, `${path} must not be a draft`);
      assert.equal(page.headers.get('x-frame-options'), 'DENY');
      // Cross-linked so reviewers can reach all three from any one.
      for (const href of ['/privacy', '/terms', '/data-deletion']) {
        assert.ok(page.text.includes(`href="${href}"`), `${path} links ${href}`);
      }
      const head = await fetch(`${app.base}${path}`, { method: 'HEAD' });
      assert.equal(head.status, 200, `HEAD ${path}`);
      assert.equal(await head.text(), '');
    }
    assert.equal((await app.call('GET', '/privacy/')).status, 200); // trailing slash
    const deletion = await app.call('GET', '/data-deletion');
    assert.match(deletion.text, /How to request deletion/);
    assert.match(deletion.text, /What we delete/);
  } finally { app.close(); }
});

test('wave3 media sniffing: magic bytes must match declared type', () => {
  assert.equal(sniffMediaMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(sniffMediaMime(Buffer.from('%PDF-1.7')), 'application/pdf');
  assert.equal(sniffMediaMime(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1])), 'application/zip');
  assert.equal(sniffMediaMime(Buffer.from('Vanakkam nga\nprice list')), 'text/plain');
  assert.equal(sniffMediaMime(new Uint8Array([0x4d, 0x5a, 0x90, 0x00])), null); // MZ exe

  assertMediaBytesMatchMime('image/png', Buffer.from(PNG_B64, 'base64'));
  assertMediaBytesMatchMime('application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    new Uint8Array([0x50, 0x4b, 0x03, 0x04, 9])); // docx is a zip container
  assertMediaBytesMatchMime('text/plain', Buffer.from('hello'));
  // Renamed executable / mislabelled image: rejected.
  assert.throws(() => assertMediaBytesMatchMime('image/png', new Uint8Array([0x4d, 0x5a, 0x90, 0x00])),
    /does not match declared type/);
  assert.throws(() => assertMediaBytesMatchMime('image/png', Buffer.from('hi')), /looks like text\/plain/);
  assert.throws(() => assertMediaBytesMatchMime('application/pdf', Buffer.from(PNG_B64, 'base64')),
    /looks like image\/png/);

  assert.throws(() => decodeMediaBase64('!!!not-base64!!!', 'image/png'), /malformed/);
  assert.throws(() => decodeMediaBase64('A'.repeat(7_500_000), 'image/png'),
    (e: any) => e.status === 413 && e.code === 'media_too_large');
});

test('wave3 media API: sniffed upload, raised route cap, global cap unchanged', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const pid = app.seeded.project.id;
    const renamedExe = await app.call('POST', `/projects/${pid}/media/upload`, {
      filename: 'photo.png', mimeType: 'image/png',
      base64: Buffer.from([0x4d, 0x5a, 0x90, 0x00, 3, 0, 0, 0]).toString('base64'),
    }, token);
    assert.equal(renamedExe.status, 400);
    assert.match(renamedExe.json.message, /does not match declared type/);

    // ~1.5 MB valid PNG (header + padding): over the old 1 MB global cap,
    // under the media route cap + 5 MB WhatsApp image limit.
    const bigPng = Buffer.concat([Buffer.from(PNG_B64, 'base64'), Buffer.alloc(1_500_000)]);
    const up = await app.call('POST', `/projects/${pid}/media/upload`, {
      filename: 'big.png', mimeType: 'image/png', base64: bigPng.toString('base64'),
    }, token);
    assert.equal(up.status, 201, JSON.stringify(up.json).slice(0, 200));
    assert.equal(up.json.sizeBytes, bigPng.length);
    assert.equal(up.json.mock, true);

    // Non-media routes keep the 1 MB cap.
    const bigJson = await app.call('POST', '/contacts', `{"x":"${'a'.repeat(1_050_000)}"}`, token);
    assert.equal(bigJson.status, 413);
  } finally { app.close(); }
});

test('wave3 media download: host allowlist, token never sent to evil host, size caps', async () => {
  assert.equal(isAllowedMediaDownloadUrl('https://lookaside.fbsbx.com/v/t64/file'), true);
  assert.equal(isAllowedMediaDownloadUrl('https://scontent.xx.fbcdn.net/file'), true);
  assert.equal(isAllowedMediaDownloadUrl('https://graph.facebook.com/v21.0/123'), true);
  assert.equal(isAllowedMediaDownloadUrl('https://evil.example/file'), false);
  assert.equal(isAllowedMediaDownloadUrl('https://facebook.com.evil.example/file'), false);
  assert.equal(isAllowedMediaDownloadUrl('http://lookaside.fbsbx.com/file'), false); // https only
  assert.equal(isAllowedMediaDownloadUrl('https://user:pass@lookaside.fbsbx.com/file'), false);
  assert.equal(isAllowedMediaDownloadUrl('not a url'), false);
  // Operator-configured base origin only (tests/proxy).
  assert.equal(isAllowedMediaDownloadUrl('http://127.0.0.1:9999/file', 'http://127.0.0.1:9999'), true);
  assert.equal(isAllowedMediaDownloadUrl('http://127.0.0.1:8888/file', 'http://127.0.0.1:9999'), false);

  let fetchCalls = 0;
  const fetchFn: FetchLike = async (url) => {
    fetchCalls += 1;
    if (url.includes('big')) {
      return { status: 200, json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(10),
        headers: { get: (n: string) => (n === 'content-length' ? '999999999' : null) } };
    }
    return { status: 200, json: async () => ({}),
      arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0]).buffer,
      headers: { get: () => 'image/jpeg' } };
  };
  const client = new MetaClient({ accessToken: 't', phoneNumberId: 'phone-1', fetchFn });
  await assert.rejects(() => client.downloadMedia('https://evil.example/steal'),
    /non-Meta host/);
  assert.equal(fetchCalls, 0, 'fetch (with Bearer token) must not fire for a disallowed host');
  const ok = await client.downloadMedia('https://lookaside.fbsbx.com/file', { maxBytes: 1024 });
  assert.equal(ok.bytes.length, 4);
  await assert.rejects(
    () => client.downloadMedia('https://lookaside.fbsbx.com/big', { maxBytes: 1024 }),
    /limit is 1024/);
  await assert.rejects(
    () => client.downloadMedia('https://lookaside.fbsbx.com/file', { maxBytes: 2 }),
    /limit is 2/);
});

test('wave3 memory media storage is byte-bounded with oldest-first eviction', async () => {
  const storage = new MemoryMediaStorage(100);
  await storage.put('a', new Uint8Array(60), 'image/png');
  await storage.put('b', new Uint8Array(60), 'image/png'); // evicts a
  assert.equal(await storage.get('a'), null);
  assert.equal((await storage.get('b'))?.length, 60);
  assert.ok(storage.bytesStored <= 100);
});

test('wave3 idempotency prune: TTL, legacy rows, record + byte budgets', () => {
  const store = new Store();
  const now = Date.now();
  const rec = (key: string, createdMs: number, expiresMs: number | null, bytes = 10) => ({
    id: key, tenantId: 't', scope: 's', key, requestHash: 'h', status: 201,
    responseJson: 'x'.repeat(bytes), createdAt: new Date(createdMs).toISOString(),
    expiresAt: expiresMs === null ? null : new Date(expiresMs).toISOString(),
  });
  store.idempotencyKeys.set('expired', rec('expired', now - 1000, now - 1) as never);
  store.idempotencyKeys.set('legacy-expired', rec('legacy-expired', now - 25 * 3600_000, null) as never);
  store.idempotencyKeys.set('fresh', rec('fresh', now, now + 3600_000) as never);
  assert.equal(pruneIdempotencyKeys(store, { now, ttlMs: 24 * 3600_000, maxRecords: 100 }), 2);
  assert.deepEqual([...store.idempotencyKeys.keys()], ['fresh']);

  for (let i = 0; i < 5; i += 1) {
    store.idempotencyKeys.set(`k${i}`, rec(`k${i}`, now + i, now + 3600_000) as never);
  }
  pruneIdempotencyKeys(store, { now, ttlMs: 24 * 3600_000, maxRecords: 3 });
  assert.equal(store.idempotencyKeys.size, 3);
  assert.ok(store.idempotencyKeys.has('k4'), 'newest survives');
  pruneIdempotencyKeys(store, { now, ttlMs: 24 * 3600_000, maxRecords: 100, maxBytes: 15 });
  assert.ok([...store.idempotencyKeys.values()]
    .reduce((n, r) => n + r.responseJson.length, 0) <= 15);
});

test('wave3 idempotency API: expiry re-executes, keys are user-scoped, expiry stored', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const cid = app.seeded.contact.id;
    app.seeded.contact.lastInboundAt = app.ctx.store.now(); // open 24h window
    const headers = { 'idempotency-key': 'wave3-key-1' };
    const first = await app.call('POST', '/messages/send', { contactId: cid, body: 'hello wave3' }, token, headers);
    assert.equal(first.status, 201);
    const replay = await app.call('POST', '/messages/send', { contactId: cid, body: 'hello wave3' }, token, headers);
    assert.equal(replay.json.message.id, first.json.message.id, 'same user+key replays');
    const stored = [...app.ctx.store.idempotencyKeys.values()]
      .find((r) => r.key === 'wave3-key-1')!;
    assert.ok(stored.expiresAt && new Date(stored.expiresAt).getTime() > Date.now());
    assert.match(stored.scope, /\|u:/);

    // Expire it: same key+body must execute again, not replay forever.
    stored.expiresAt = new Date(Date.now() - 1000).toISOString();
    const again = await app.call('POST', '/messages/send', { contactId: cid, body: 'hello wave3' }, token, headers);
    assert.equal(again.status, 201);
    assert.notEqual(again.json.message.id, first.json.message.id);

    // A different user (agent) with the same key executes their own send.
    await app.call('POST', '/users', { email: 'agent@wave3.in', password: 'agent-pass-1', role: 'agent' }, token);
    const agentLogin = await app.call('POST', '/auth/login', { email: 'agent@wave3.in', password: 'agent-pass-1' });
    const agentSend = await app.call('POST', '/messages/send',
      { contactId: cid, body: 'hello wave3' }, agentLogin.json.token, headers);
    assert.equal(agentSend.status, 201, JSON.stringify(agentSend.json));
    assert.notEqual(agentSend.json.message.id, again.json.message.id);
  } finally { app.close(); }
});

test('wave3 rate limiter unit + TRUST_PROXY hop resolution', () => {
  let now = 60_000;
  const limiter = new FixedWindowRateLimiter(() => now);
  assert.equal(limiter.hit('k', 2).allowed, true);
  assert.equal(limiter.hit('k', 2).allowed, true);
  const blocked = limiter.hit('k', 2);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 1 && blocked.retryAfterSeconds <= 60);
  assert.equal(limiter.hit('other', 2).allowed, true);
  now += 60_000; // next window
  assert.equal(limiter.hit('k', 2).allowed, true);
  assert.equal(limiter.hit('k', 0).allowed, true, '0 disables');

  assert.equal(parseTrustProxyHops(undefined), 0);
  assert.equal(parseTrustProxyHops('true'), 1);
  assert.equal(parseTrustProxyHops('2'), 2);
  assert.equal(parseTrustProxyHops('false'), 0);
  assert.equal(parseTrustProxyHops('banana'), 0);

  // No trust: spoofed XFF ignored.
  assert.equal(resolveClientIp('10.0.0.1', '1.2.3.4', 0), '10.0.0.1');
  // 1 hop (Render): last entry is proxy-written; spoofed prefix ignored.
  assert.equal(resolveClientIp('10.0.0.1', '6.6.6.6, 1.2.3.4', 1), '1.2.3.4');
  // 2 hops (Cloudflare+Render): client is second from the end.
  assert.equal(resolveClientIp('10.0.0.1', '6.6.6.6, 1.2.3.4, 172.16.0.9', 2), '1.2.3.4');
  // Chain shorter than configured hops / malformed: socket fallback.
  assert.equal(resolveClientIp('10.0.0.1', '1.2.3.4', 2), '10.0.0.1');
  assert.equal(resolveClientIp('10.0.0.1', 'not-an-ip', 1), '10.0.0.1');
  assert.equal(resolveClientIp('10.0.0.1', '1.2.3.4:5678', 1), '1.2.3.4');
  assert.equal(resolveClientIp('10.0.0.1', '[2001:db8::1]:443', 1), '2001:db8::1');
});

test('wave3 general + auth rate limits over HTTP; health/webhook exempt', async () => {
  const app = await startCustomApp({ RATE_LIMIT_PER_MINUTE: '5', AUTH_RATE_LIMIT_PER_MINUTE: '3' });
  try {
    for (let i = 0; i < 8; i += 1) {
      assert.equal((await app.call('GET', '/health')).status, 200, 'health exempt');
      assert.equal((await app.call('GET', '/privacy')).status, 200, 'legal exempt');
    }
    // Auth bucket: 3/min allowed, then 429 with Retry-After. Loop (distinct
    // emails, so the per-email login lock never masks this) because the
    // fixed minute window can roll over mid-test.
    let last: Awaited<ReturnType<typeof app.call>> | null = null;
    for (let i = 0; i < 12 && last?.json?.error !== 'rate_limited'; i += 1) {
      last = await app.call('POST', '/auth/login', { email: `nobody${i}@wave3.in`, password: 'wrong-pass' });
    }
    assert.equal(last!.status, 429);
    assert.equal(last!.json.error, 'rate_limited');
    assert.ok(Number(last!.headers.get('retry-after')) >= 1);
  } finally { app.close(); }

  const app2 = await startCustomApp({ RATE_LIMIT_PER_MINUTE: '4', AUTH_RATE_LIMIT_PER_MINUTE: '100' });
  try {
    const token = await app2.login(); // counts toward IP bucket
    let status = 0;
    for (let i = 0; i < 14 && status !== 429; i += 1) { // window may roll mid-test
      status = (await app2.call('GET', '/me', undefined, token)).status;
    }
    assert.equal(status, 429, 'general per-IP/user limit eventually blocks');
    // Webhook POSTs are exempt (HMAC-gated; Meta retries must not 429).
    for (let i = 0; i < 6; i += 1) {
      const wh = await app2.call('POST', '/webhook', { object: 'whatsapp_business_account', entry: [] });
      assert.notEqual(wh.status, 429);
    }
  } finally { app2.close(); }
});

test('wave3 config: defaults, clamps, production guard for new vars', () => {
  const cfg = loadConfig({} as NodeJS.ProcessEnv);
  assert.equal(cfg.rateLimitPerMinute, 3000);
  assert.equal(cfg.authRateLimitPerMinute, 120);
  assert.equal(cfg.mediaMaxBodyBytes, 24 * 1024 * 1024);
  assert.equal(cfg.idempotencyTtlMs, 24 * 3600_000);
  assert.equal(cfg.idempotencyMaxRecords, 10_000);
  assert.equal(cfg.trustProxyHops, 0);
  assert.equal(loadConfig({ TRUST_PROXY: '2' } as NodeJS.ProcessEnv).trustProxyHops, 2);
  assert.equal(loadConfig({ MAX_BODY_BYTES: '999999999' } as NodeJS.ProcessEnv).maxBodyBytes,
    16 * 1024 * 1024, 'global body cap clamped');
  assert.equal(loadConfig({ RATE_LIMIT_PER_MINUTE: 'banana' } as NodeJS.ProcessEnv).rateLimitPerMinute, 3000);

  const prod = {
    NODE_ENV: 'production', JWT_SECRET: 'x'.repeat(40), WEBHOOK_VERIFY_TOKEN: 'x'.repeat(20),
    META_APP_SECRET: 'x'.repeat(20), TOKEN_ENCRYPTION_KEY: 'x'.repeat(20),
    DATABASE_URL: 'postgresql://example', REDIS_URL: 'rediss://example',
    META_APP_ID: '1', META_EMBEDDED_SIGNUP_CONFIG_ID: '2',
    PUBLIC_BASE_URL: 'https://api.example.in', CORS_ORIGINS: 'https://app.example.in',
    SEED_DEMO: 'false', PLATFORM_ADMIN_EMAILS: 'owner@example.in',
  } as NodeJS.ProcessEnv;
  assert.deepEqual(productionConfigProblems(prod), []);
  assert.ok(productionConfigProblems({ ...prod, RATE_LIMIT_PER_MINUTE: '0' })
    .some((p) => p.includes('RATE_LIMIT_PER_MINUTE')));
  assert.ok(productionConfigProblems({ ...prod, TRUST_PROXY: 'banana' })
    .some((p) => p.includes('TRUST_PROXY')));
  assert.deepEqual(productionConfigProblems({ ...prod, TRUST_PROXY: '2' }), []);
});

test('wave3 rich seed: dental + boutique, saved-reply settings, mock only', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const projects = (await app.call('GET', '/projects', undefined, token)).json;
    assert.equal(projects.length, 2);
    assert.deepEqual(projects.map((p: any) => p.name),
      ['Akspira Dental Care', 'Akspira Boutique (Demo)']);
    for (const p of projects) {
      assert.equal(p.metaConnected, false, 'mock only: no Meta token seeded');
      assert.match(p.phoneNumberId, /^demo-/);
      assert.match(p.wabaId, /^demo-/);
      const settings = (await app.call('GET', `/projects/${p.id}/settings`, undefined, token)).json;
      // Saved-reply friendly: every field the inbox replies derive from.
      assert.ok(settings.businessName.includes('(Demo)'));
      assert.ok(settings.services.length >= 4 && settings.services.every((s: any) => s.name && s.pricePaise >= 0));
      assert.ok(settings.timingsText && settings.location && settings.reviewLink);
      assert.equal(settings.language, 'tanglish');
      assert.equal(settings.bookingEnabled, true);
    }
    // Unique demo ids across projects (claim-uniqueness invariant).
    assert.notEqual(projects[0].phoneNumberId, projects[1].phoneNumberId);
    assert.notEqual(projects[0].wabaId, projects[1].wabaId);

    const templates = (await app.call('GET', '/templates', undefined, token)).json;
    assert.ok(templates.some((t: any) => t.name === 'cleaning_due_reminder' && t.status === 'approved'));
    assert.ok(templates.some((t: any) => t.name === 'new_collection_alert' && t.status === 'approved'));
    assert.ok(templates.some((t: any) => t.name === 'order_ready_pickup' && t.status === 'pending'));
    assert.ok(templates.some((t: any) => t.status === 'pending'), 'pending state demoed');

    const contacts = (await app.call('GET', '/contacts', undefined, token)).json;
    assert.equal(contacts.length, 7);
    assert.ok(contacts.every((c: any) => c.optInSource === 'demo-seed'));
    assert.equal(contacts.filter((c: any) => !c.optedIn).length, 1, 'one STOP demo contact');
    const tags = (await app.call('GET', '/contacts/tags', undefined, token)).json;
    assert.ok(tags.some((t: any) => t.tag === 'cleaning-due'));
    assert.ok(tags.some((t: any) => t.tag === 'new-collection'));

    const bookings = (await app.call('GET', '/bookings', undefined, token)).json;
    assert.equal(bookings.length, 7);
    const confirmed = bookings.filter((b: any) => b.status === 'confirmed');
    assert.ok(confirmed.length >= 4);
    assert.ok(confirmed.every((b: any) => new Date(b.appointmentAt).getTime() > Date.now()),
      'confirmed demo bookings are in the future');
    assert.ok(bookings.some((b: any) => b.status === 'completed'));
    assert.ok(bookings.some((b: any) => b.status === 'cancelled'));

    const convs = (await app.call('GET', '/conversations', undefined, token)).json;
    assert.equal(convs.length, 4);
    assert.ok(convs.some((c: any) => c.unreadCount > 0), 'unread demo thread');
    assert.ok(convs.some((c: any) => c.botPaused), 'human-handoff demo thread');

    const products = (await app.call('GET', '/products', undefined, token)).json;
    assert.equal(products.length, 6);
    // Wallet: dental Rs.1,000 + boutique Rs.500, reconciliation exact.
    const report = (await app.call('GET', '/reports/summary', undefined, token)).json;
    assert.equal(report.wallet.topUpsPaise, 150_000);
    assert.equal(report.reconciliation.reconciled, true);

    // Seed is one-shot.
    assert.equal(seedDemo(app.ctx), null);
  } finally { app.close(); }
});
