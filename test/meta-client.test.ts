import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { seedDemo } from '../src/seed.ts';
import { encryptSecret, decryptSecret } from '../src/core/crypto-box.ts';
import {
  MetaClient, MetaApiError, classifyMetaError, buildTemplatePayload,
  applyMessageStatus, mapTemplateStatus, type FetchLike,
} from '../src/modules/meta-client.ts';

function fakeFetch(responses: Array<{ status: number; body: unknown }>) {
  const calls: Array<{ url: string; method: string; headers: Record<string, string>; body: any }> = [];
  const fetchFn: FetchLike = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: typeof init.body === 'string' && init.body ? JSON.parse(init.body) : init.body });
    const next = responses.shift() || { status: 200, body: {} };
    return { status: next.status, json: async () => next.body };
  };
  return { calls, fetchFn };
}

test('crypto-box: AES-256-GCM roundtrip, tamper and wrong key rejected', () => {
  const key = 'test-encryption-key-material-123';
  const enc = encryptSecret('EAAG-demo-token', key);
  assert.match(enc, /^v1\./);
  assert.ok(!enc.includes('EAAG'));
  assert.equal(decryptSecret(enc, key), 'EAAG-demo-token');
  const parts = enc.split('.');
  parts[3] = Buffer.from('tampered-ciphertext').toString('base64url');
  assert.throws(() => decryptSecret(parts.join('.'), key));
  assert.throws(() => decryptSecret(enc, 'wrong-key-material-456789'));
  assert.throws(() => encryptSecret('x', 'short'));
});

test('meta client: sendText/sendTemplate Graph shape with Bearer token', async () => {
  const { calls, fetchFn } = fakeFetch([
    { status: 200, body: { messages: [{ id: 'wamid.100' }] } },
    { status: 200, body: { messages: [{ id: 'wamid.101' }] } },
  ]);
  const client = new MetaClient({ accessToken: 'tok', phoneNumberId: '12345', wabaId: '999', fetchFn });
  const a = await client.sendText('919876543210', 'Vanakkam');
  assert.equal(a.metaMessageId, 'wamid.100');
  assert.equal(calls[0].url, 'https://graph.facebook.com/v25.0/12345/messages');
  assert.equal(calls[0].headers.authorization, 'Bearer tok');
  assert.deepEqual(calls[0].body, {
    messaging_product: 'whatsapp', recipient_type: 'individual', to: '919876543210',
    type: 'text', text: { body: 'Vanakkam', preview_url: false },
  });
  await client.sendTemplate('919876543210', 'appointment_reminder', 'en', ['Priya', 'Cleaning']);
  assert.deepEqual(calls[1].body.template, {
    name: 'appointment_reminder', language: { code: 'en' },
    components: [{ type: 'body', parameters: [{ type: 'text', text: 'Priya' }, { type: 'text', text: 'Cleaning' }] }],
  });
  assert.deepEqual(buildTemplatePayload('91', 't', 'ta').template, { name: 't', language: { code: 'ta' } });
});

test('meta errors: classification retryable vs permanent', () => {
  const cases: Array<[number, unknown, string, boolean]> = [
    [429, { error: { code: 131056, message: 'pair rate limit' } }, 'rate_limit', true],
    [400, { error: { code: 131047, message: 'window closed' } }, 'window_closed', false],
    [400, { error: { code: 131026, message: 'undeliverable' } }, 'invalid_number', false],
    [400, { error: { code: 132001, message: 'template not exist' } }, 'template_not_approved', false],
    [401, { error: { code: 190, message: 'token expired' } }, 'auth', false],
    [500, { error: { message: 'oops' } }, 'server', false], // WA-A6: unknown outcome, not auto-retryable
  ];
  for (const [status, payload, kind, retryable] of cases) {
    const e = classifyMetaError(status, payload);
    assert.equal(e.kind, kind);
    assert.equal(e.retryable, retryable);
  }
  assert.equal(mapTemplateStatus('APPROVED'), 'approved');
  assert.equal(mapTemplateStatus('PENDING'), 'pending');
  assert.equal(mapTemplateStatus('REJECTED'), 'rejected');
});

test('applyMessageStatus: no downgrade, failed records error', () => {
  const msg: { status: string; errorCode?: string | null; errorMessage?: string | null } = { status: 'sent' };
  assert.equal(applyMessageStatus(msg, 'read'), true);
  assert.equal(applyMessageStatus(msg, 'delivered'), false); // out-of-order, keep read
  assert.equal(msg.status, 'read');
  const failed = { status: 'sent', errorCode: null as string | null, errorMessage: null as string | null };
  applyMessageStatus(failed, 'failed', [{ code: 131026, message: 'not on WhatsApp' }]);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.errorCode, '131026');
});

function liveContext(responses: Array<{ status: number; body: unknown }>) {
  const { calls, fetchFn } = fakeFetch(responses);
  const config = loadConfig({
    ...process.env, JWT_SECRET: 'test-jwt-secret', META_ACCESS_TOKEN: 'env-token', META_PLATFORM_PHONE_NUMBER_ID: '12345', META_PLATFORM_WABA_ID: '999',
    TOKEN_ENCRYPTION_KEY: 'test-encryption-key-material-123',
  } as NodeJS.ProcessEnv);
  const ctx = createContext(config, { metaFetchFn: fetchFn });
  const seeded = seedDemo(ctx)!;
  seeded.project.phoneNumberId = '12345';
  seeded.project.wabaId = '999';
  return { ctx, seeded, calls };
}

test('live send via fake fetch: template debits, failure refunds wallet', async () => {
  const ok = liveContext([{ status: 200, body: { messages: [{ id: 'wamid.live1' }] } }]);
  const before = ok.ctx.wallet.balancePaise(ok.seeded.project.id);
  const sent = await ok.ctx.sender.sendTemplate(ok.seeded.contact, ok.seeded.templates.reminder, undefined, ['Demo', 'Cleaning', 'tomorrow']);
  assert.equal(sent.mock, false);
  assert.equal(sent.metaMessageId, 'wamid.live1');
  assert.equal(before - ok.ctx.wallet.balancePaise(ok.seeded.project.id), 12); // utility 11.5p rounded
  assert.match(sent.message.body, /Demo/);

  const bad = liveContext([{ status: 400, body: { error: { code: 131026, message: 'undeliverable' } } }]);
  const balBefore = bad.ctx.wallet.balancePaise(bad.seeded.project.id);
  await assert.rejects(
    () => bad.ctx.sender.sendTemplate(bad.seeded.contact, bad.seeded.templates.reminder),
    (e: unknown) => e instanceof Error && (e as { code?: string }).code === 'meta_invalid_number');
  assert.equal(bad.ctx.wallet.balancePaise(bad.seeded.project.id), balBefore); // refunded
  const failed = [...bad.ctx.store.messages.values()].find((m) => m.status === 'failed');
  assert.equal(failed?.errorCode, '131026');
});

test('template sync: list upserts by name+language, submit creates pending', async () => {
  const { ctx, seeded, calls } = liveContext([
    { status: 200, body: { data: [
      { name: 'appointment_reminder', language: 'en', category: 'UTILITY', status: 'APPROVED',
        components: [{ type: 'BODY', text: 'Updated reminder {{1}}' }] },
      { name: 'new_offer', language: 'ta', category: 'MARKETING', status: 'PENDING',
        components: [{ type: 'BODY', text: 'Offer {{1}}' }] },
    ] } },
    { status: 200, body: { id: 'tpl_1', status: 'PENDING' } },
  ]);
  const tenantId = seeded.tenant.id;
  const synced = await ctx.templateSync.syncFromMeta(tenantId, seeded.project.id);
  assert.equal(calls[0].url, 'https://graph.facebook.com/v25.0/999/message_templates?limit=100');
  assert.equal(synced.created, 1);
  assert.equal(synced.updated, 1);
  assert.equal(seeded.templates.reminder.body, 'Updated reminder {{1}}');
  const offer = ctx.campaigns.listTemplates(tenantId).find((t) => t.name === 'new_offer')!;
  assert.equal(offer.status, 'pending');
  assert.equal(offer.language, 'ta');

  const draft = ctx.campaigns.createTemplate(tenantId, {
    projectId: seeded.project.id, name: 'festive_ta', category: 'marketing', language: 'ta', body: 'Vanakkam {{1}}',
  });
  const submitted = await ctx.templateSync.submitToMeta(tenantId, draft.id);
  assert.equal(submitted.metaId, 'tpl_1');
  assert.equal(calls[1].body.category, 'MARKETING');
  assert.equal(draft.status, 'pending');
});

test('mock mode default: no token => no fetch, sync fails clearly', async () => {
  const config = loadConfig({ ...process.env, JWT_SECRET: 'x' } as NodeJS.ProcessEnv);
  delete (config as { metaAccessToken?: string | null }).metaAccessToken;
  config.metaAccessToken = null;
  const ctx = createContext(config, { metaFetchFn: async () => { throw new Error('must not be called'); } });
  const seeded = seedDemo(ctx)!;
  const sent = await ctx.sender.sendTemplate(seeded.contact, seeded.templates.reminder);
  assert.equal(sent.mock, true);
  await assert.rejects(() => ctx.templateSync.syncFromMeta(seeded.tenant.id, seeded.project.id), /Meta not connected/);
  assert.ok(MetaApiError);
});
