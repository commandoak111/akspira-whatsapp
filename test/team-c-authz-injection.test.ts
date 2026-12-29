/**
 * Team C QA/security (2026-12-28): cross-tenant authz, role escalation,
 * injection-ish inputs, oversized payloads, login throttling, secret
 * redaction. Tests named "BUG:" assert correct secure behaviour and are
 * EXPECTED TO FAIL until Team A fixes the underlying src/ issue — see
 * docs/qa-security-load-2026-12-28.md for severity + file hints.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { startTestApp, futureDateTime } from './helpers.ts';
import { createContext, createHandler } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { seedDemo } from '../src/seed.ts';
import { redact } from '../src/core/logger.ts';

async function tenantB(app: Awaited<ReturnType<typeof startTestApp>>) {
  const reg = await app.call('POST', '/auth/register',
    { tenantName: 'Other Biz', email: 'b@other.in', password: 'long-enough' });
  assert.equal(reg.status, 201);
  return { token: reg.json.token as string, tenantId: reg.json.tenant.id as string };
}

async function agentToken(app: Awaited<ReturnType<typeof startTestApp>>, owner: string) {
  const created = await app.call('POST', '/users',
    { email: 'agent@team.in', password: 'long-enough', role: 'agent' }, owner);
  assert.equal(created.status, 201);
  const login = await app.call('POST', '/auth/login',
    { email: 'agent@team.in', password: 'long-enough' });
  assert.equal(login.status, 200);
  return login.json.token as string;
}

test('team-c cross-tenant: read/write/delete-ish access to other tenant resources is 404 and leaves data intact', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    const b = await tenantB(app);
    const pid = app.seeded.project.id;
    const cid = app.seeded.contact.id;
    const tpl = (await app.call('POST', '/templates',
      { projectId: pid, name: 'teamc_tpl', category: 'utility', body: 'hi' }, a)).json;
    const camp = (await app.call('POST', '/campaigns',
      { projectId: pid, templateId: tpl.id, name: 'teamc-camp' }, a)).json;
    const prod = (await app.call('GET', '/products', undefined, a)).json[0];
    const order = (await app.call('POST', '/billing/orders',
      { kind: 'wallet_topup', projectId: pid, amountPaise: 10_000 }, a)).json;
    const booking = (await app.call('POST', '/bookings', {
      projectId: pid, contactId: cid, serviceName: 'Cleaning',
      appointmentAt: futureDateTime(4),
    }, a)).json;
    await app.call('POST', '/flows/simulate', { contactId: cid, text: 'hi' }, a);
    const conv = (await app.call('GET', '/conversations', undefined, a)).json[0];

    const attempts: Array<[string, string, unknown?]> = [
      ['GET', `/contacts/${cid}`],
      ['PATCH', `/contacts/${cid}`, { name: 'Hacked' }],
      ['POST', `/contacts/${cid}/opt-out`, {}],
      ['DELETE', `/contacts/${cid}`],
      ['GET', `/projects/${pid}/settings`],
      ['PATCH', `/projects/${pid}/settings`, { businessName: 'Hacked' }],
      ['POST', `/projects/${pid}/meta`, { wabaId: 'evil' }],
      ['POST', `/projects/${pid}/media/upload`, { filename: 'x.png', mimeType: 'image/png', base64: 'iVBORw0KGgo=' /* real PNG signature; Wave3 sniffing rejects 'hi' as png */ }],
      ['GET', `/projects/${pid}/onboarding/status`],
      ['GET', `/projects/${pid}/catalog/sync-report`],
      ['GET', `/wallet?projectId=${pid}`],
      ['POST', '/wallet/topup', { projectId: pid, amountPaise: 999 }],
      ['POST', `/templates/${tpl.id}/submit`, {}],
      ['POST', `/campaigns/${camp.id}/send`, {}],
      ['POST', `/campaigns/${camp.id}/cancel`, {}],
      ['GET', `/campaigns/${camp.id}/preview`],
      ['GET', `/campaigns/${camp.id}/recipients`],
      ['PATCH', `/products/${prod.id}`, { name: 'Hacked' }],
      ['POST', `/billing/orders/${order.id}/reference`, { reference: 'UTR-EVIL' }],
      ['GET', `/bookings/${booking.id}`],
      ['POST', `/bookings/${booking.id}/cancel`, {}],
      ['POST', `/bookings/${booking.id}/complete`, {}],
      ['POST', `/bookings/${booking.id}/reschedule`, { appointmentAt: futureDateTime(5) }],
      ['GET', `/conversations/${conv.id}`],
      ['PATCH', `/conversations/${conv.id}`, { status: 'closed' }],
      ['POST', `/conversations/${conv.id}/reply`, { body: 'evil' }],
      ['POST', '/messages/send', { contactId: cid, body: 'evil' }],
      ['POST', '/contacts', { projectId: pid, waId: '919000000002' }],
    ];
    for (const [method, path, body] of attempts) {
      const r = await app.call(method, path, body, b.token);
      assert.ok([400, 403, 404].includes(r.status),
        `${method} ${path} as other tenant -> ${r.status} (expected 400/403/404)`);
      assert.ok(!JSON.stringify(r.json).includes('Demo Customer'),
        `${method} ${path} leaked tenant A data`);
    }
    // List/report/export surfaces must not leak tenant A rows either.
    assert.equal((await app.call('GET', '/contacts', undefined, b.token)).json.length, 0);
    assert.equal((await app.call('GET', '/campaigns', undefined, b.token)).json.length, 0);
    assert.equal((await app.call('GET', '/templates', undefined, b.token)).json.length, 0);
    assert.deepEqual((await app.call('GET', `/media/assets?projectId=${pid}`, undefined, b.token)).json, []);
    const report = await app.call('GET', `/reports/summary?projectId=${pid}`, undefined, b.token);
    assert.equal(report.json.messages.outbound, 0);
    const exported = await app.call('GET', `/contacts/export?projectId=${pid}`, undefined, b.token);
    assert.ok(!exported.text.includes('919876543210'), 'cross-tenant export leaked phone numbers');
    // Tenant A data untouched.
    const contact = await app.call('GET', `/contacts/${cid}`, undefined, a);
    assert.equal(contact.json.name, 'Demo Customer');
    assert.equal(contact.json.optedIn, true);
    assert.equal((await app.call('GET', `/bookings/${booking.id}`, undefined, a)).json.status, 'confirmed');
  } finally { app.close(); }
});

test('team-c cross-tenant: platform-admin billing actions denied to normal owners of any tenant', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login(); // demo@akspira.local IS platform admin in helpers
    const b = await tenantB(app);
    const order = (await app.call('POST', '/billing/orders',
      { kind: 'wallet_topup', projectId: app.seeded.project.id, amountPaise: 5_000 }, a)).json;
    assert.equal((await app.call('POST', `/billing/orders/${order.id}/approve`, {}, b.token)).status, 403);
    assert.equal((await app.call('POST', `/billing/orders/${order.id}/reject`, {}, b.token)).status, 403);
    assert.equal((await app.call('POST', '/billing/admin/assign',
      { tenantId: b.tenantId, plan: 'premium' }, b.token)).status, 403);
    assert.equal((await app.call('POST', '/billing/admin/suspend',
      { tenantId: app.seeded.tenant.id }, b.token)).status, 403);
    // Self-upgrade via registration plan field is ignored (server-controlled plan).
    const reg = await app.call('POST', '/auth/register',
      { tenantName: 'Sneaky', email: 'sneaky@x.in', password: 'long-enough', plan: 'premium' });
    assert.equal(reg.json.tenant.plan, 'starter');
    // Body-supplied tenantId never overrides the JWT tenant scope.
    const created = await app.call('POST', '/contacts',
      { projectId: app.seeded.project.id, waId: '919111111111', tenantId: b.tenantId }, a);
    assert.equal(created.json.tenantId, app.seeded.tenant.id);
  } finally { app.close(); }
});

test('team-c role escalation: agent cannot perform owner/admin actions', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    const agent = await agentToken(app, a);
    const pid = app.seeded.project.id;
    const cid = app.seeded.contact.id;
    const tpl = (await app.call('GET', '/templates', undefined, a)).json[0];
    const camp = (await app.call('POST', '/campaigns',
      { projectId: pid, templateId: tpl.id, name: 'agent-target' }, a)).json;
    const order = (await app.call('POST', '/billing/orders',
      { kind: 'wallet_topup', projectId: pid, amountPaise: 5_000 }, a)).json;

    const attempts: Array<[string, string, unknown?]> = [
      ['POST', '/projects', { name: 'Evil' }],
      ['POST', '/users', { email: 'e1@x.in', password: 'long-enough', role: 'owner' }],
      ['POST', '/users', { email: 'e2@x.in', password: 'long-enough', role: 'admin' }],
      ['POST', '/users', { email: 'e3@x.in', password: 'long-enough', role: 'agent' }],
      ['POST', '/users/invites', { email: 'e4@x.in', role: 'admin' }],
      ['GET', '/users/invites'],
      ['POST', '/campaigns', { projectId: pid, templateId: tpl.id, name: 'evil' }],
      ['POST', `/campaigns/${camp.id}/send`, {}],
      ['POST', `/campaigns/${camp.id}/pause`, {}],
      ['GET', `/campaigns/${camp.id}/preview`],
      ['GET', `/campaigns/${camp.id}/recipients`],
      ['POST', '/templates', { projectId: pid, name: 'evil', category: 'marketing', body: 'x' }],
      ['POST', '/templates/sync', { projectId: pid }],
      ['GET', '/contacts/export'],
      ['POST', '/contacts/import', { projectId: pid, csv: 'phone,opt_in_source\n9876543210,x' }],
      ['POST', `/contacts/${cid}/opt-in`, {}],
      ['POST', '/wallet/topup', { projectId: pid, amountPaise: 100 }],
      ['POST', '/billing/orders', { kind: 'wallet_topup', projectId: pid, amountPaise: 100 }],
      ['POST', `/billing/orders/${order.id}/approve`, {}],
      ['POST', '/billing/admin/assign', { tenantId: app.seeded.tenant.id, plan: 'premium' }],
      ['POST', `/projects/${pid}/meta`, { wabaId: 'evil' }],
      ['PATCH', `/projects/${pid}/settings`, { businessName: 'Evil' }],
      ['POST', '/products', { projectId: pid, retailerId: 'E1', name: 'E', pricePaise: 1 }],
      ['GET', '/audit'],
      ['GET', '/reports/export.csv'],
      ['POST', '/flows/simulate', { contactId: cid, text: 'hi' }],
    ];
    for (const [method, path, body] of attempts) {
      const r = await app.call(method, path, body, agent);
      assert.equal(r.status, 403, `agent ${method} ${path} -> ${r.status} (expected 403)`);
    }
  } finally { app.close(); }
});

test('team-c injection: SQL-ish strings are stored/searched literally, no rows leaked or dropped', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    const pid = app.seeded.project.id;
    const name = "Robert'); DROP TABLE contacts;--";
    const created = await app.call('POST', '/contacts',
      { projectId: pid, waId: '919777777777', name }, a);
    assert.equal(created.status, 201);
    assert.equal(created.json.name, name);
    const search = await app.call('GET',
      `/contacts?search=${encodeURIComponent("' OR 1=1 --")}`, undefined, a);
    assert.equal(search.status, 200);
    assert.equal(search.json.length, 0);
    const all = await app.call('GET', '/contacts', undefined, a);
    assert.ok(all.json.length >= 2, 'contacts table intact after SQL-ish input');
    // Prototype-pollution shaped bodies must not pollute Object.prototype.
    await app.call('POST', '/contacts',
      `{"projectId":"${pid}","waId":"919444444444","__proto__":{"teamcPolluted":"yes"}}`, a);
    await app.call('PATCH', `/projects/${pid}/settings`,
      '{"__proto__":{"teamcPolluted2":"yes"},"businessName":"X"}', a);
    assert.equal(({} as Record<string, unknown>).teamcPolluted, undefined);
    assert.equal(({} as Record<string, unknown>).teamcPolluted2, undefined);
  } finally { app.close(); }
});

test('team-c injection: XSS payload stored verbatim but served as inert JSON with security headers', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    const payload = '<script>alert(1)</script><img src=x onerror=alert(2)>';
    const created = await app.call('POST', '/contacts',
      { projectId: app.seeded.project.id, waId: '919222222222', name: payload }, a);
    assert.equal(created.status, 201);
    assert.equal(created.json.name, payload); // API stores data; rendering layer must escape (React does)
    const res = await fetch(`${app.base}/contacts/${created.json.id}`,
      { headers: { authorization: `Bearer ${a}` } });
    assert.match(res.headers.get('content-type') || '', /application\/json/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.match(res.headers.get('content-security-policy') || '', /default-src 'none'/);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    await res.text();
  } finally { app.close(); }
});

test('team-c BUG: CSV export neutralises spreadsheet formula injection in contact names', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    await app.call('POST', '/contacts', {
      projectId: app.seeded.project.id, waId: '919333333333',
      name: "=2+5+cmd|' /C calc'!A0",
    }, a);
    await app.call('POST', '/contacts', {
      projectId: app.seeded.project.id, waId: '919333333334', name: '@SUM(1+1)',
    }, a);
    const exported = await app.call('GET', '/contacts/export', undefined, a);
    assert.equal(exported.status, 200);
    for (const line of exported.text.split('\n')) {
      assert.ok(!/(^|,)[=+\-@]/.test(line),
        `exported CSV cell starts with a formula trigger: ${line}`);
    }
  } finally { app.close(); }
});

test('team-c path traversal: media filename cannot influence the storage key', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    const pid = app.seeded.project.id;
    const up = await app.call('POST', `/projects/${pid}/media/upload`, {
      filename: '../../../../etc/passwd.png', mimeType: 'image/png', base64: 'iVBORw0KGgo=' /* real PNG signature; Wave3 sniffing rejects 'hi' as png */,
    }, a);
    assert.equal(up.status, 201);
    const assets = (await app.call('GET', '/media/assets', undefined, a)).json;
    assert.equal(assets.length, 1);
    assert.ok(!assets[0].storageKey.includes('..'), 'storage key contains traversal');
    assert.ok(assets[0].storageKey.startsWith(`${app.seeded.tenant.id}/${pid}/`),
      'storage key is server-generated tenant/project/uuid');
  } finally { app.close(); }
});

test('team-c BUG: media filename is sanitised before storage/audit/Meta upload', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    const pid = app.seeded.project.id;
    await app.call('POST', `/projects/${pid}/media/upload`, {
      filename: '../../../../etc/passwd.png', mimeType: 'image/png', base64: 'iVBORw0KGgo=' /* real PNG signature; Wave3 sniffing rejects 'hi' as png */,
    }, a);
    const assets = (await app.call('GET', '/media/assets', undefined, a)).json;
    assert.ok(!String(assets[0].filename).includes('/'),
      `stored filename still contains path separators: ${assets[0].filename}`);
    assert.ok(!String(assets[0].filename).includes('..'),
      `stored filename still contains traversal: ${assets[0].filename}`);
  } finally { app.close(); }
});

test('team-c oversized payload: body over 1MB is 413, malformed JSON is 400, server stays up', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    const big = await app.call('POST', '/contacts',
      `{"x":"${'a'.repeat(1_050_000)}"}`, a);
    assert.equal(big.status, 413);
    assert.equal(big.json.error, 'body_too_large');
    const bad = await app.call('POST', '/contacts', '{not json', a);
    assert.equal(bad.status, 400);
    assert.equal((await app.call('GET', '/health')).status, 200);
  } finally { app.close(); }
});

test('team-c BUG: multi-MB oversized body reliably returns 413 (no connection reset)', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    for (let i = 0; i < 5; i += 1) {
      const r = await app.call('POST', '/contacts',
        `{"x":"${'a'.repeat(2_000_000)}"}`, a);
      assert.equal(r.status, 413, `attempt ${i} -> ${r.status}`);
    }
  } finally { app.close(); }
});

test('team-c BUG: wrong-typed JSON fields return 400, never 500', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    const pid = app.seeded.project.id;
    const cases: Array<[string, string, unknown, string?]> = [
      ['POST', '/auth/login', 'null'],
      ['POST', '/auth/login', { email: 123, password: true }],
      ['POST', '/auth/login', { email: ['a@b.in'], password: {} }],
      ['POST', '/auth/register', 'null'],
      ['POST', '/contacts', { projectId: pid, waId: 919876543210 }, a],
      ['POST', '/contacts', { projectId: pid, waId: '919666666666', name: { x: 1 } }, a],
      ['POST', '/contacts', { projectId: pid, waId: '919666666667', tags: 'vip' }, a],
    ];
    for (const [method, path, body, token] of cases) {
      const r = await app.call(method, path, body, token);
      assert.ok(r.status >= 400 && r.status < 500,
        `${method} ${path} body=${JSON.stringify(body)?.slice(0, 60)} -> ${r.status} (expected 4xx)`);
    }
    assert.equal((await app.call('GET', '/health')).status, 200);
  } finally { app.close(); }
});

test('team-c BUG: unbounded field sizes are rejected or truncated (900k name, 10k tags)', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    const r = await app.call('POST', '/contacts', {
      projectId: app.seeded.project.id, waId: '919555555555',
      name: 'x'.repeat(900_000),
      tags: Array.from({ length: 10_000 }, (_, i) => `t${i}`),
    }, a);
    if (r.status === 201) {
      assert.ok(r.json.name.length <= 1000,
        `stored contact name is ${r.json.name.length} chars (unbounded)`);
      assert.ok(r.json.tags.length <= 100,
        `stored ${r.json.tags.length} tags (unbounded)`);
    } else {
      assert.ok(r.status >= 400 && r.status < 500, `expected 4xx, got ${r.status}`);
    }
  } finally { app.close(); }
});

test('team-c rate limit: login locks after 5 failures (429), correct password also blocked, case variants share the lock', async () => {
  const app = await startTestApp();
  try {
    for (let i = 0; i < 5; i += 1) {
      const r = await app.call('POST', '/auth/login',
        { email: 'demo@akspira.local', password: 'wrong-password' });
      assert.equal(r.status, 401, `failure ${i + 1}`);
    }
    const sixth = await app.call('POST', '/auth/login',
      { email: 'demo@akspira.local', password: 'wrong-password' });
    assert.equal(sixth.status, 429);
    assert.equal(sixth.json.error, 'login_rate_limited');
    assert.equal((await app.call('POST', '/auth/login',
      { email: 'demo@akspira.local', password: 'demo-password' })).status, 429);
    assert.equal((await app.call('POST', '/auth/login',
      { email: 'DEMO@akspira.local', password: 'demo-password' })).status, 429);
    // A different account is not locked by another account's failures.
    const other = await app.call('POST', '/auth/login',
      { email: 'nobody@x.in', password: 'wrong-password' });
    assert.equal(other.status, 401);
  } finally { app.close(); }
});

test('team-c secret redaction: API responses never expose password hashes or Meta tokens', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    for (const path of ['/me', '/projects', '/users', '/dashboard', '/billing']) {
      const r = await app.call('GET', path, undefined, a);
      assert.equal(r.status, 200, path);
      assert.ok(!r.text.includes('passwordHash'), `${path} leaked passwordHash`);
      assert.ok(!r.text.includes('scrypt:'), `${path} leaked a password hash value`);
      assert.ok(!r.text.includes('metaTokenEncrypted'), `${path} leaked encrypted Meta token field`);
      assert.ok(!r.text.includes('test-secret'), `${path} leaked JWT secret`);
    }
    // Password-reset request is enumeration-safe and never returns a token outside dev mode.
    const existing = await app.call('POST', '/auth/password-reset/request',
      { email: 'demo@akspira.local' });
    const missing = await app.call('POST', '/auth/password-reset/request',
      { email: 'nobody@x.in' });
    assert.deepEqual(existing.json, { ok: true, emailConfigured: false });
    assert.deepEqual(missing.json, existing.json);
  } finally { app.close(); }
});

test('team-c BUG: logger redact() covers apiKey/cookie/databaseUrl keys and secrets inside string values', () => {
  const out = redact({
    apiKey: 'AKIA-EXAMPLE-SECRET',
    accessKeyId: 'AKIA-EXAMPLE-ID',
    cookie: 'session=abc123',
    databaseUrl: 'postgres://user:dbpass@host/db',
    path: '/webhook?hub.mode=subscribe&hub.verify_token=verify-secret-value',
    error: 'upstream failed password=hunter2',
    nested: { refreshToken: 'tok-value', authorization: 'Bearer xyz' },
  }) as Record<string, unknown>;
  const serialised = JSON.stringify(out);
  for (const secret of ['AKIA-EXAMPLE-SECRET', 'session=abc123', 'dbpass',
    'verify-secret-value', 'hunter2', 'tok-value', 'Bearer xyz']) {
    assert.ok(!serialised.includes(secret), `redact() leaked: ${secret}`);
  }
});

test('team-c CORS: allowlisted origin echoed, other origins get no ACAO header', async () => {
  const config = loadConfig({
    ...process.env, JWT_SECRET: 'test-secret', WEBHOOK_VERIFY_TOKEN: 'test-verify',
    META_APP_SECRET: 'test-app-secret', CORS_ORIGINS: 'https://app.akspira.example',
  });
  const ctx = createContext(config);
  seedDemo(ctx);
  const server = createServer(createHandler(ctx));
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const good = await fetch(`http://127.0.0.1:${port}/health`,
      { headers: { origin: 'https://app.akspira.example' } });
    assert.equal(good.headers.get('access-control-allow-origin'), 'https://app.akspira.example');
    await good.text();
    const evil = await fetch(`http://127.0.0.1:${port}/health`,
      { headers: { origin: 'https://evil.example' } });
    assert.equal(evil.headers.get('access-control-allow-origin'), null);
    await evil.text();
  } finally { server.closeAllConnections(); server.close(); }
});
