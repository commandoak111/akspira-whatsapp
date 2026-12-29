/**
 * Team C QA/security (2026-12-28): webhook HMAC + replay, payment webhook,
 * JWT tampering/expiry, refresh-token reuse, idempotency-key abuse.
 * Tests named "BUG:" assert correct secure behaviour and are EXPECTED TO
 * FAIL until Team A fixes the underlying src/ issue — see
 * docs/qa-security-load-2026-12-28.md.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startTestApp } from './helpers.ts';

const APP_SECRET = 'test-app-secret'; // from test/helpers.ts
const PAYMENT_SECRET = 'test-payment-secret';
const sign = (raw: string, secret = APP_SECRET) =>
  `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;

function messagePayload(tsSeconds: number, id: string, body = 'hi') {
  return JSON.stringify({
    entry: [{
      id: 'waba-x',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: 'demo-phone-number-id' },
          messages: [{ from: '919876543210', id, type: 'text', text: { body }, timestamp: String(tsSeconds) }],
        },
      }],
    }],
  });
}

test('team-c webhook: missing/bad/tampered/wrong-secret/sha1 signatures are all 403', async () => {
  const app = await startTestApp();
  try {
    const now = Math.floor(Date.now() / 1000);
    const raw = messagePayload(now, 'wamid.sig1');
    const cases: Array<[string, string, Record<string, string>]> = [
      ['missing', raw, {}],
      ['garbage', raw, { 'x-hub-signature-256': 'not-a-signature' }],
      ['zeroes', raw, { 'x-hub-signature-256': `sha256=${'0'.repeat(64)}` }],
      ['wrong secret', raw, { 'x-hub-signature-256': sign(raw, 'attacker-secret') }],
      ['tampered body', messagePayload(now, 'wamid.sig1', 'send money'),
        { 'x-hub-signature-256': sign(raw) }],
      ['sha1 downgrade', raw, {
        'x-hub-signature-256': `sha1=${createHmac('sha1', APP_SECRET).update(raw).digest('hex')}`,
      }],
      ['truncated hex', raw, { 'x-hub-signature-256': sign(raw).slice(0, 30) }],
    ];
    for (const [label, body, headers] of cases) {
      const r = await app.call('POST', '/webhook', body, undefined, headers);
      assert.equal(r.status, 403, `${label} signature -> ${r.status} (expected 403)`);
    }
    // Nothing was recorded from the forged events.
    assert.equal(app.ctx.store.processedMetaMessageIds.size, 0);
    // Verify handshake: wrong token rejected, right token echoes challenge.
    const bad = await app.call('GET',
      '/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=abc123');
    assert.equal(bad.status, 403);
    const good = await app.call('GET',
      '/webhook?hub.mode=subscribe&hub.verify_token=test-verify&hub.challenge=abc123');
    assert.equal(good.status, 200);
    assert.equal(good.text, 'abc123');
  } finally { app.close(); }
});

test('team-c webhook: valid event processed once, replay deduped, stale (>7d) event ignored', async () => {
  const app = await startTestApp();
  try {
    const now = Math.floor(Date.now() / 1000);
    const raw = messagePayload(now, 'wamid.replay1');
    const first = await app.call('POST', '/webhook', raw, undefined,
      { 'x-hub-signature-256': sign(raw) });
    assert.equal(first.status, 200);
    assert.equal(first.json.results[0].type, 'message');
    const replay = await app.call('POST', '/webhook', raw, undefined,
      { 'x-hub-signature-256': sign(raw) });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.results[0].duplicate, true);
    const staleRaw = messagePayload(now - 8 * 24 * 3600, 'wamid.stale1');
    const stale = await app.call('POST', '/webhook', staleRaw, undefined,
      { 'x-hub-signature-256': sign(staleRaw) });
    assert.equal(stale.status, 200);
    assert.equal(stale.json.results[0].stale, true);
    // Unknown phone_number_id never lands in another tenant's inbox.
    const unknown = JSON.stringify({
      entry: [{
        id: 'waba-x',
        changes: [{
          field: 'messages',
          value: {
            metadata: { phone_number_id: 'someone-elses-number' },
            messages: [{ from: '919000000009', id: 'wamid.unknown1', type: 'text', text: { body: 'hi' }, timestamp: String(now) }],
          },
        }],
      }],
    });
    const r = await app.call('POST', '/webhook', unknown, undefined,
      { 'x-hub-signature-256': sign(unknown) });
    assert.equal(r.json.results[0].ignored, true);
  } finally { app.close(); }
});

test('team-c webhook: future-dated events are rejected as replays (zero/missing ts is fail-open by design, dedupe-bounded)', async () => {
  const app = await startTestApp();
  try {
    const now = Math.floor(Date.now() / 1000);
    const futureRaw = messagePayload(now + 365 * 24 * 3600, 'wamid.future1');
    const future = await app.call('POST', '/webhook', futureRaw, undefined,
      { 'x-hub-signature-256': sign(futureRaw) });
    assert.equal(future.json.results[0].stale, true,
      'event timestamped 1 year in the future was processed');
  } finally { app.close(); }
});

test('team-c BUG: replayed template-status webhook cannot flip a rejected template back to approved', async () => {
  const app = await startTestApp();
  try {
    const pid = app.seeded.project.id;
    app.ctx.store.projects.get(pid)!.wabaId = 'waba-teamc';
    const tpl = [...app.ctx.store.templates.values()][0];
    const payload = (event: string) => JSON.stringify({
      entry: [{
        id: 'waba-teamc',
        changes: [{
          field: 'message_template_status_update',
          value: {
            event, message_template_name: tpl.name,
            message_template_language: tpl.language,
          },
        }],
      }],
    });
    const approved = payload('APPROVED');
    await app.call('POST', '/webhook', approved, undefined,
      { 'x-hub-signature-256': sign(approved) });
    assert.equal(tpl.status, 'approved');
    const rejected = payload('REJECTED');
    await app.call('POST', '/webhook', rejected, undefined,
      { 'x-hub-signature-256': sign(rejected) });
    assert.equal(tpl.status, 'rejected');
    // Exact replay of the earlier (captured) APPROVED delivery.
    await app.call('POST', '/webhook', approved, undefined,
      { 'x-hub-signature-256': sign(approved) });
    assert.equal(tpl.status, 'rejected',
      'replayed APPROVED webhook flipped template back to approved');
  } finally { app.close(); }
});

test('team-c payment webhook: bad/missing signature 401, valid credits once, replay deduped, amount mismatch never credits', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    const pid = app.seeded.project.id;
    const balance = async () =>
      (await app.call('GET', `/wallet?projectId=${pid}`, undefined, a)).json.balancePaise;
    const before = await balance();
    const order = (await app.call('POST', '/billing/orders',
      { kind: 'wallet_topup', projectId: pid, amountPaise: 5_000 }, a)).json;
    const pay = JSON.stringify({ eventId: 'ev-teamc-1', orderId: order.id, status: 'paid', amountPaise: 5_000 });
    assert.equal((await app.call('POST', '/payments/webhook/test', pay)).status, 401);
    assert.equal((await app.call('POST', '/payments/webhook/test', pay, undefined,
      { 'x-payment-signature': sign(pay, 'attacker-secret') })).status, 401);
    const ok = await app.call('POST', '/payments/webhook/test', pay, undefined,
      { 'x-payment-signature': sign(pay, PAYMENT_SECRET) });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.result, 'paid_applied');
    const replay = await app.call('POST', '/payments/webhook/test', pay, undefined,
      { 'x-payment-signature': sign(pay, PAYMENT_SECRET) });
    assert.equal(replay.json.duplicate, true);
    assert.equal(await balance(), before + 5_000, 'credited exactly once');
    // Amount mismatch on a fresh order: recorded, never credited.
    const order2 = (await app.call('POST', '/billing/orders',
      { kind: 'wallet_topup', projectId: pid, amountPaise: 7_000 }, a)).json;
    const mismatch = JSON.stringify({ eventId: 'ev-teamc-2', orderId: order2.id, status: 'paid', amountPaise: 1 });
    const r = await app.call('POST', '/payments/webhook/test', mismatch, undefined,
      { 'x-payment-signature': sign(mismatch, PAYMENT_SECRET) });
    assert.equal(r.json.result, 'amount_mismatch');
    assert.equal(await balance(), before + 5_000);
  } finally { app.close(); }
});

const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
function craftJwt(header: unknown, payload: unknown, secret = 'test-secret') {
  const unsigned = `${b64url(header)}.${b64url(payload)}`;
  return `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
}

test('team-c JWT: tampered payload, alg=none, wrong secret and expired tokens are 401', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    const [header, body, sig] = a.split('.');
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    const tampered = `${header}.${b64url({ ...payload, role: 'owner', tenantId: 'other-tenant' })}.${sig}`;
    assert.equal((await app.call('GET', '/me', undefined, tampered)).status, 401);
    assert.equal((await app.call('GET', '/me', undefined,
      `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url(payload)}.`)).status, 401);
    assert.equal((await app.call('GET', '/me', undefined,
      craftJwt({ alg: 'HS256' }, payload, 'attacker-secret'))).status, 401);
    assert.equal((await app.call('GET', '/me', undefined,
      craftJwt({ alg: 'HS256' }, { ...payload, exp: Math.floor(Date.now() / 1000) - 60 }))).status, 401);
    assert.equal((await app.call('GET', '/me', undefined, 'not.a.jwt')).status, 401);
    assert.equal((await app.call('GET', '/me', undefined, a)).status, 200);
  } finally { app.close(); }
});

test('team-c BUG: JWT verify requires numeric exp and a known role (no-exp / string-exp / bogus-role rejected)', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    const payload = JSON.parse(
      Buffer.from(a.split('.')[1], 'base64url').toString('utf8'));
    const { exp: _exp, ...noExp } = payload;
    assert.equal((await app.call('GET', '/me', undefined,
      craftJwt({ alg: 'HS256' }, noExp))).status, 401,
      'token without exp was accepted (never expires)');
    assert.equal((await app.call('GET', '/me', undefined,
      craftJwt({ alg: 'HS256' }, { ...payload, exp: '9999999999' }))).status, 401,
      'token with string exp was accepted');
    assert.equal((await app.call('GET', '/me', undefined,
      craftJwt({ alg: 'HS256' }, { ...payload, role: 'superadmin' }))).status, 401,
      'token with unknown role was accepted');
  } finally { app.close(); }
});

test('team-c refresh tokens: rotation works, reuse revokes the whole family', async () => {
  const app = await startTestApp();
  try {
    const reg = await app.call('POST', '/auth/register',
      { tenantName: 'Refresh Biz', email: 'refresh@x.in', password: 'long-enough' });
    const first = reg.json.refreshToken;
    const rotated = await app.call('POST', '/auth/refresh', { refreshToken: first });
    assert.equal(rotated.status, 200);
    assert.notEqual(rotated.json.refreshToken, first);
    const rotated2 = await app.call('POST', '/auth/refresh', { refreshToken: rotated.json.refreshToken });
    assert.equal(rotated2.status, 200);
    assert.equal((await app.call('POST', '/auth/refresh', { refreshToken: first })).status, 401,
      'reused (rotated) refresh token accepted');
    assert.equal((await app.call('POST', '/auth/refresh',
      { refreshToken: rotated2.json.refreshToken })).status, 401,
      'family not revoked after reuse detection');
    assert.equal((await app.call('POST', '/auth/refresh',
      { refreshToken: 'garbage-token' })).status, 401);
  } finally { app.close(); }
});

test('team-c idempotency: same key+body replays, same key+different body is 409, keys are tenant-scoped', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    const cid = app.seeded.contact.id;
    await app.call('POST', '/flows/simulate', { contactId: cid, text: 'hi' }, a); // open 24h window
    const first = await app.call('POST', '/messages/send',
      { contactId: cid, body: 'idem hello' }, a, { 'idempotency-key': 'teamc-k1' });
    assert.equal(first.status, 201);
    const replay = await app.call('POST', '/messages/send',
      { contactId: cid, body: 'idem hello' }, a, { 'idempotency-key': 'teamc-k1' });
    assert.equal(replay.status, 201);
    assert.deepEqual(replay.json, first.json);
    const sent = [...app.ctx.store.messages.values()].filter((m) => m.body === 'idem hello');
    assert.equal(sent.length, 1, 'replay sent a second message');
    const conflict = await app.call('POST', '/messages/send',
      { contactId: cid, body: 'DIFFERENT body' }, a, { 'idempotency-key': 'teamc-k1' });
    assert.equal(conflict.status, 409);
    // Same key in another tenant is an independent key (no cross-tenant replay/conflict).
    const regB = await app.call('POST', '/auth/register',
      { tenantName: 'B Biz', email: 'b-idem@x.in', password: 'long-enough' });
    const projB = await app.call('POST', '/projects', { name: 'B Project' }, regB.json.token);
    const contactB = await app.call('POST', '/contacts',
      { projectId: projB.json.id, waId: '919000000003' }, regB.json.token);
    await app.call('POST', '/flows/simulate',
      { contactId: contactB.json.id, text: 'hi' }, regB.json.token);
    const other = await app.call('POST', '/messages/send',
      { contactId: contactB.json.id, body: 'DIFFERENT body' }, regB.json.token,
      { 'idempotency-key': 'teamc-k1' });
    assert.equal(other.status, 201, 'idempotency key leaked across tenants');
    // Oversized key rejected.
    const longKey = await app.call('POST', '/messages/send',
      { contactId: cid, body: 'x' }, a, { 'idempotency-key': 'k'.repeat(201) });
    assert.equal(longKey.status, 400);
  } finally { app.close(); }
});

test('team-c idempotency: 10 concurrent same-key sends create exactly one message', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    const cid = app.seeded.contact.id;
    await app.call('POST', '/flows/simulate', { contactId: cid, text: 'hi' }, a);
    const results = await Promise.all(Array.from({ length: 10 }, () =>
      app.call('POST', '/messages/send', { contactId: cid, body: 'idem concurrent' },
        a, { 'idempotency-key': 'teamc-conc' })));
    assert.ok(results.every((r) => r.status === 201));
    assert.equal(new Set(results.map((r) => JSON.stringify(r.json))).size, 1);
    const sent = [...app.ctx.store.messages.values()].filter((m) => m.body === 'idem concurrent');
    assert.equal(sent.length, 1);
  } finally { app.close(); }
});
