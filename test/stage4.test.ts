import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startTestApp } from './helpers.ts';
import { createContext } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { seedDemo } from '../src/seed.ts';
import {
  buildFbLoginOptions, extractLoginCode, initialSignupState, parseEmbeddedSignupMessage,
  pollDelayMs, readyToExchange, signupReducer,
} from '../web/src/embedded-signup.ts';
import { buildCatalogItemRequest, MetaClient, type FetchLike } from '../src/modules/meta-client.ts';
import { assertMediaAllowed, mediaKindForMime } from '../src/modules/media.service.ts';
import { ConsoleEmailProvider, createEmailProvider, passwordResetEmail } from '../src/modules/email.service.ts';
import { corsOrigin } from '../src/app.ts';

// ---------- 1. Embedded signup pure helpers ----------
test('embedded signup: parse WA_EMBEDDED_SIGNUP finish/cancel/error, ignore others', () => {
  const finish = parseEmbeddedSignupMessage(JSON.stringify({
    type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH',
    data: { waba_id: '111', phone_number_id: '222', business_id: '333' },
  }));
  assert.deepEqual(finish, { kind: 'finish', session: { wabaId: '111', phoneNumberId: '222', businessId: '333' } });
  assert.equal(parseEmbeddedSignupMessage({ type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL', data: { current_step: 'PHONE_NUMBER' } }).kind, 'cancel');
  assert.equal(parseEmbeddedSignupMessage({ type: 'WA_EMBEDDED_SIGNUP', event: 'ERROR', data: { error_message: 'boom' } }).kind, 'error');
  assert.equal(parseEmbeddedSignupMessage({ type: 'SOMETHING_ELSE' }).kind, 'unknown');
  assert.equal(parseEmbeddedSignupMessage('not json').kind, 'unknown');
});

test('embedded signup: extract code + login options + state machine', () => {
  assert.equal(extractLoginCode({ authResponse: { code: 'abc' } }).code, 'abc');
  assert.match(extractLoginCode({ status: 'unknown' }).error!, /closed/);
  assert.match(extractLoginCode({ status: 'not_authorized' }).error!, /not authorised/);
  const opts = buildFbLoginOptions('cfg-1');
  assert.equal(opts.config_id, 'cfg-1');
  assert.equal(opts.response_type, 'code');
  assert.equal(opts.extras.sessionInfoVersion, '3');

  let s = signupReducer(initialSignupState, { type: 'launch' });
  s = signupReducer(s, { type: 'sdk_ready' });
  assert.equal(s.phase, 'awaiting_login');
  s = signupReducer(s, { type: 'session', session: { wabaId: '111', phoneNumberId: '222' } });
  assert.equal(readyToExchange(s), false, 'no code yet');
  s = signupReducer(s, { type: 'login_code', code: 'abc' });
  assert.equal(readyToExchange(s), true);
  s = signupReducer(s, { type: 'exchange_done' });
  assert.equal(s.phase, 'polling');
  s = signupReducer(s, { type: 'status', onboardingStatus: 'complete' });
  assert.equal(s.phase, 'complete');
  assert.equal(pollDelayMs(0), 1000);
  assert.equal(pollDelayMs(99), 10_000);
});

// ---------- helpers for live-client fakes ----------
function liveContext(fetchFn: FetchLike) {
  const config = loadConfig({
    ...process.env, JWT_SECRET: 'test-secret', META_ACCESS_TOKEN: 'test-token', META_PLATFORM_PHONE_NUMBER_ID: 'phone-123', META_PLATFORM_WABA_ID: 'waba-123',
    TOKEN_ENCRYPTION_KEY: 'test-encryption-key-123456', META_APP_ID: 'app-123',
    META_EMBEDDED_SIGNUP_CONFIG_ID: 'cfg-1',
  });
  const ctx = createContext(config, { metaFetchFn: fetchFn });
  const seeded = seedDemo(ctx)!;
  seeded.project.phoneNumberId = 'phone-123';
  seeded.project.wabaId = 'waba-123';
  seeded.project.catalogId = 'cat-123';
  return { ctx, seeded };
}

// ---------- 2. Catalog sync ----------
test('catalog: buildCatalogItemRequest UPDATE/DELETE shapes', () => {
  const up = buildCatalogItemRequest({
    retailerId: 'SKU1', name: 'Cleaning', description: 'desc', pricePaise: 99900,
    currency: 'INR', imageUrl: 'https://x.in/a.jpg', availability: 'in stock', active: true,
  });
  assert.equal(up.method, 'UPDATE');
  assert.equal(up.data.price, 99900);
  assert.equal(up.data.image_url, 'https://x.in/a.jpg');
  const del = buildCatalogItemRequest({
    retailerId: 'SKU1', name: 'x', description: '', pricePaise: 0,
    currency: 'INR', imageUrl: null, availability: 'in stock', active: false,
  });
  assert.equal(del.method, 'DELETE');
});

test('catalog sync: push marks synced + handles; pull flags missing/extra; report counts', async () => {
  const calls: Array<{ url: string; body: any }> = [];
  const fetchFn: FetchLike = async (url, init) => {
    calls.push({ url, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
    if (url.includes('/cat-123/batch')) return { status: 200, json: async () => ({ handles: ['h1'] }) };
    if (url.includes('/cat-123/products')) {
      return { status: 200, json: async () => ({ data: [
        { retailer_id: 'DENTAL-CLEANING', name: 'Teeth Cleaning', availability: 'in stock' },
        { retailer_id: 'META-ONLY', name: 'Ghost', availability: 'in stock' },
      ] }) };
    }
    return { status: 200, json: async () => ({}) };
  };
  const { ctx, seeded } = liveContext(fetchFn);
  const pushed = await ctx.catalogSync.pushToMeta(seeded.tenant.id, seeded.project.id, 'owner@test.in');
  assert.equal(pushed.pushed, 3); // Wave3 seed dental catalogue
  assert.deepEqual(pushed.handles, ['h1']);
  assert.equal(calls[0].body.requests[0].retailer_id, 'DENTAL-CLEANING');
  assert.equal(pushed.report.byStatus.synced, 3);

  const pulled = await ctx.catalogSync.pullFromMeta(seeded.tenant.id, seeded.project.id, 'owner@test.in');
  assert.equal(pulled.remoteCount, 2);
  assert.deepEqual(pulled.extraOnMeta, ['META-ONLY']);
  assert.equal(pulled.report.byStatus.missing_on_meta, 2, 'DENTAL-CONSULT + DENTAL-WHITENING not on Meta');
  assert.equal(pulled.report.byStatus.synced, 1);
});

test('catalog sync: mock project fails clearly, no fake synced state', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const projects = await app.call('GET', '/projects', undefined, token);
    const r = await app.call('POST', `/projects/${projects.json[0].id}/catalog/sync`, {}, token);
    assert.equal(r.status, 400); // no catalogId on demo project
    const report = await app.call('GET', `/projects/${projects.json[0].id}/catalog/sync-report`, undefined, token);
    assert.equal(report.status, 200);
    assert.equal(report.json.byStatus.never, 3);
  } finally { app.close(); }
});

// ---------- 3. Media ----------
test('media: mime kind + size limits enforced', () => {
  assert.equal(mediaKindForMime('image/jpeg'), 'image');
  assert.equal(mediaKindForMime('application/pdf'), 'document');
  assert.equal(mediaKindForMime('application/x-msdownload'), null);
  assert.throws(() => assertMediaAllowed('image/png', 6 * 1024 * 1024), /limit/);
  assert.throws(() => assertMediaAllowed('text/html', 100), /Unsupported/);
  assert.equal(assertMediaAllowed('audio/ogg; codecs=opus', 1000), 'audio');
});

test('media: resumable upload chunks until handle; whatsapp media multipart upload', async () => {
  const seen: string[] = [];
  const fetchFn: FetchLike = async (url, init) => {
    seen.push(`${init.method} ${url} offset=${init.headers.file_offset ?? '-'}`);
    if (url.includes('/app-123/uploads')) return { status: 200, json: async () => ({ id: 'upload:session1' }) };
    if (url.includes('/upload:session1')) {
      const offset = Number(init.headers.file_offset || 0);
      const len = (init.body as Uint8Array).length;
      if (offset + len >= 10) return { status: 200, json: async () => ({ h: 'handle-xyz' }) };
      return { status: 200, json: async () => ({ file_offset: offset + len }) };
    }
    if (url.includes('/phone-123/media')) {
      assert.match(init.headers['content-type'], /multipart\/form-data/);
      assert.ok((init.body as Uint8Array).length > 10);
      return { status: 200, json: async () => ({ id: 'media-999' }) };
    }
    return { status: 200, json: async () => ({}) };
  };
  const client = new MetaClient({ accessToken: 't', phoneNumberId: 'phone-123', fetchFn });
  const up = await client.uploadResumable('app-123', new Uint8Array(10), 'image/png', 'a.png', 4);
  assert.equal(up.handle, 'handle-xyz');
  assert.equal(up.chunks, 3);
  const media = await client.uploadWhatsAppMedia(new Uint8Array([1, 2, 3]), 'image/png', 'a.png');
  assert.equal(media.mediaId, 'media-999');
});

test('media service: mock upload labelled, inbound download dedupes + limits', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const projects = await app.call('GET', '/projects', undefined, token);
    const pid = projects.json[0].id;
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]).toString('base64'); // real PNG signature (Wave3 sniffing)
    const up = await app.call('POST', `/projects/${pid}/media/upload`,
      { filename: 'a.png', mimeType: 'image/png', base64: png }, token);
    assert.equal(up.status, 201);
    assert.equal(up.json.mock, true);
    assert.match(up.json.mediaId, /^mock_media_/);
    const bad = await app.call('POST', `/projects/${pid}/media/upload`,
      { filename: 'x.exe', mimeType: 'application/x-msdownload', base64: png }, token);
    assert.equal(bad.status, 400);
    const assets = await app.call('GET', '/media/assets', undefined, token);
    assert.equal(assets.json.length, 1);
  } finally { app.close(); }

  // Inbound download with fake Meta
  const fetchFn: FetchLike = async (url) => {
    if (url.endsWith('/media-in-1')) {
      return { status: 200, json: async () => ({ url: 'https://lookaside.fbsbx.com/dl', mime_type: 'image/jpeg', file_size: 4 }) };
    }
    return {
      status: 200, json: async () => ({}),
      arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0]).buffer, // JPEG magic (Wave3 sniffing)
      headers: { get: () => 'image/jpeg' },
    };
  };
  const { ctx, seeded } = liveContext(fetchFn);
  const first = await ctx.media.downloadInbound(seeded.tenant.id, seeded.project.id, 'media-in-1', 'owner@test.in');
  assert.equal(first.deduped, false);
  assert.equal(first.asset.sizeBytes, 4);
  const second = await ctx.media.downloadInbound(seeded.tenant.id, seeded.project.id, 'media-in-1', 'owner@test.in');
  assert.equal(second.deduped, true);
});

// ---------- 4. Audit + email ----------
test('audit API: tenant-scoped filters, facets, role gate', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const all = await app.call('GET', '/audit', undefined, token);
    assert.equal(all.status, 200);
    assert.ok(all.json.total >= 1, 'register audited');
    const filtered = await app.call('GET', '/audit?action=tenant.registered', undefined, token);
    assert.equal(filtered.json.total, 1);
    assert.equal(filtered.json.entries[0].action, 'tenant.registered');
    const facets = await app.call('GET', '/audit/facets', undefined, token);
    assert.ok(facets.json.actions.includes('tenant.registered'));
    const badDate = await app.call('GET', '/audit?from=nope', undefined, token);
    assert.equal(badDate.status, 400);
  } finally { app.close(); }
});

test('email: provider factory + reset email delivered via abstraction (no real send)', async () => {
  assert.equal(createEmailProvider('console').name, 'console');
  assert.equal(createEmailProvider('none').name, 'none');
  assert.throws(() => createEmailProvider('ses'), /requires EMAIL_FROM/);
  const msg = passwordResetEmail('a@b.in', 'https://x.in/reset?token=abc');
  assert.match(msg.text, /valid 1 hour/);

  const provider = new ConsoleEmailProvider();
  const config = loadConfig({ ...process.env, JWT_SECRET: 'test-secret' });
  const ctx = createContext(config);
  ctx.auth.emailProvider = provider;
  ctx.auth.publicBaseUrl = 'https://api.akspira.in';
  seedDemo(ctx);
  ctx.auth.requestPasswordReset('demo@akspira.local');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(provider.sent.length, 1);
  assert.match(provider.sent[0].text, /api\.akspira\.in\/reset-password\?token=/);
  // Unknown email: no mail, no enumeration
  ctx.auth.requestPasswordReset('nobody@x.in');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(provider.sent.length, 1);
});

// ---------- 5. Hardening ----------
test('hardening: security headers, CORS allowlist, body size 413', async () => {
  assert.equal(corsOrigin('https://app.akspira.in', []), '*');
  assert.equal(corsOrigin('https://app.akspira.in', ['https://app.akspira.in']), 'https://app.akspira.in');
  assert.equal(corsOrigin('https://evil.example', ['https://app.akspira.in']), null);

  const app = await startTestApp();
  try {
    const res = await fetch(`${app.base}/health`, { headers: { origin: 'https://app.akspira.in' } });
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    const healthJson = await res.json();
    assert.equal(healthJson.stage, 5);
    assert.equal(healthJson.version, '0.6.0');
    const big = await app.call('POST', '/auth/login', 'x'.repeat(1_100_000));
    assert.equal(big.status, 413);
  } finally { app.close(); }
});

test('hardening: webhook replay window ignores stale signed events', async () => {
  const app = await startTestApp();
  try {
    const secret = app.ctx.config.metaAppSecret;
    const staleTs = String(Math.floor(Date.now() / 1000) - 8 * 24 * 3600); // 8 days > 7d window
    const payload = {
      entry: [{ changes: [{ value: {
        metadata: { phone_number_id: 'demo-phone-number-id' },
        messages: [{ from: '919876543210', id: 'wamid.stale1', type: 'text', timestamp: staleTs, text: { body: 'hi' } }],
      } }] }],
    };
    const raw = JSON.stringify(payload);
    const sig = 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
    const r = await app.call('POST', '/webhook', raw, undefined, { 'x-hub-signature-256': sig });
    assert.equal(r.status, 200);
    assert.equal(r.json.results[0].stale, true);
  } finally { app.close(); }
});

test('hardening: idempotency-key replay on send + campaign create, conflict on different body', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const contacts = await app.call('GET', '/contacts', undefined, token);
    const contactId = contacts.json[0].id;
    await app.call('POST', '/flows/simulate', { contactId, text: 'hi' }, token); // open 24h window
    const headers = { 'idempotency-key': 'send-key-1' };
    const first = await app.call('POST', '/messages/send', { contactId, body: 'Hello' }, token, headers);
    assert.equal(first.status, 201);
    const replay = await app.call('POST', '/messages/send', { contactId, body: 'Hello' }, token, headers);
    assert.equal(replay.status, 201);
    assert.equal(replay.json.metaMessageId, first.json.metaMessageId, 'same response replayed, no second send');
    const conflictRes = await app.call('POST', '/messages/send', { contactId, body: 'Different' }, token, headers);
    assert.equal(conflictRes.status, 409);

    const templates = await app.call('GET', '/templates', undefined, token);
    const projects = await app.call('GET', '/projects', undefined, token);
    const cHeaders = { 'idempotency-key': 'camp-key-1' };
    const cBody = { projectId: projects.json[0].id, templateId: templates.json[0].id, name: 'Offer' };
    const c1 = await app.call('POST', '/campaigns', cBody, token, cHeaders);
    const c2 = await app.call('POST', '/campaigns', cBody, token, cHeaders);
    assert.equal(c1.json.id, c2.json.id, 'campaign not duplicated');
  } finally { app.close(); }
});

test('stage4 routes: onboarding config shape for FB.login UI', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const cfg = await app.call('GET', '/onboarding/config', undefined, token);
    assert.equal(cfg.status, 200);
    assert.equal(typeof cfg.json.configured, 'boolean');
    assert.ok('graphVersion' in cfg.json);
  } finally { app.close(); }
});
