import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startTestApp } from './helpers.ts';
import { createContext } from '../src/app.ts';
import { loadConfig, productionConfigProblems } from '../src/config.ts';
import { seedDemo } from '../src/seed.ts';
import { normalizePaymentReference } from '../src/modules/billing.service.ts';
import { MAX_PRODUCT_PRICE_PAISE } from '../src/modules/catalogue.service.ts';

/**
 * Senior-QA validation/billing pass:
 * type-confused JSON -> 400 (never 500), field caps, Meta template-name
 * format, symbol-only payment references, client provider fields ignored,
 * payment webhook amount required, onboarding exact phone match,
 * config NaN fallbacks + case-insensitive NODE_ENV.
 */

test('type-confused project/campaign/message/media input is 400, never 500', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const pid = app.seeded.project.id;
    const cid = app.seeded.contact.id;
    const tpl = (await app.call('GET', '/templates', undefined, token)).json[0];
    const cases: Array<[string, string, unknown]> = [
      ['POST', '/projects', { name: 123 }],
      ['POST', '/projects', { name: { x: 1 } }],
      ['POST', '/projects', { name: 'Ok', displayName: ['x'] }],
      ['POST', '/campaigns', { projectId: pid, templateId: tpl.id, name: 42 }],
      ['POST', '/campaigns', { projectId: pid, templateId: tpl.id, name: 'c', audienceTag: { t: 1 } }],
      ['POST', '/campaigns', { projectId: pid, templateId: tpl.id, name: 'c', scheduledAt: 12345 }],
      ['POST', '/campaigns', { projectId: pid, templateId: tpl.id, name: 'c', params: 'oops' }],
      ['POST', '/campaigns', { projectId: pid, templateId: tpl.id, name: 'c', params: [{ x: 1 }] }],
      ['POST', '/campaigns', { projectId: 7, templateId: tpl.id, name: 'c' }],
      ['POST', '/messages/send', { contactId: cid, body: 123 }],
      ['POST', '/messages/send', { contactId: cid, body: { text: 'hi' } }],
      ['POST', '/messages/send', { contactId: 99, body: 'hi' }],
      ['POST', '/messages/template', { contactId: cid, templateId: tpl.id, params: 'x' }],
      ['POST', '/messages/template', { contactId: cid, templateId: tpl.id, renderedBody: 5 }],
      ['POST', '/messages/media', { contactId: cid, kind: 'image', link: 123 }],
      ['POST', '/messages/media', { contactId: cid, kind: 'image', mediaId: {}, caption: [] }],
      ['POST', '/messages/media', { contactId: cid, kind: 7, link: 'https://x.in/a.jpg' }],
      ['POST', '/messages/interactive', { contactId: cid, body: 1, options: ['a'] }],
      ['POST', '/messages/interactive', { contactId: cid, body: 'pick', options: 'a' }],
      ['POST', '/messages/interactive', { contactId: cid, body: 'pick', options: [1] }],
      ['POST', '/messages/catalogue', { contactId: cid, body: {}, productIds: 'x' }],
      ['POST', '/messages/catalogue', { contactId: cid, productIds: [42] }],
      ['POST', `/projects/${pid}/media/upload`, { filename: 'a.jpg', mimeType: 123, base64: 'AAAA' }],
      ['POST', `/projects/${pid}/media/upload`, { filename: 1, mimeType: 'image/jpeg', base64: 'AAAA' }],
      ['POST', `/projects/${pid}/media/resumable-upload`, { filename: 'a.jpg', mimeType: {}, base64: 'AAAA' }],
      ['POST', `/projects/${pid}/media/download`, { mediaId: 123 }],
      ['POST', '/conversations/whatever/reply', { body: 123 }],
      ['POST', '/templates', { projectId: pid, name: 9, category: 'utility', body: 'hi' }],
      ['POST', '/products', { projectId: 3, retailerId: 'S1', name: 'x' }],
    ];
    for (const [method, path, body] of cases) {
      const r = await app.call(method, path, body, token);
      assert.equal(r.status, 400, `${method} ${path} ${JSON.stringify(body)} -> ${r.status} ${JSON.stringify(r.json)}`);
    }
  } finally { app.close(); }
});

test('caps: tenant/project/campaign/template/product fields', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const pid = app.seeded.project.id;
    const tpl = (await app.call('GET', '/templates', undefined, token)).json[0];
    const long = (n: number) => 'x'.repeat(n);
    const cases: Array<[string, string, unknown, string | undefined]> = [
      ['POST', '/auth/register', { tenantName: long(201), email: 'cap@test.in', password: 'password-1' }, undefined],
      ['POST', '/projects', { name: long(201) }, token],
      ['POST', '/projects', { name: 'Ok', displayName: long(201) }, token],
      ['POST', '/campaigns', { projectId: pid, templateId: tpl.id, name: long(201) }, token],
      ['POST', '/campaigns', { projectId: pid, templateId: tpl.id, name: 'c', audienceTag: long(51) }, token],
      ['POST', '/campaigns', { projectId: pid, templateId: tpl.id, name: 'c', params: Array(21).fill('v') }, token],
      ['POST', '/templates', { projectId: pid, name: 'a'.repeat(513), category: 'utility', body: 'hi' }, token],
      ['POST', '/templates', { projectId: pid, name: 'ok_name', category: 'utility', body: long(1025) }, token],
      ['POST', '/products', { projectId: pid, retailerId: long(101), name: 'x' }, token],
      ['POST', '/products', { projectId: pid, retailerId: 'CAP1', name: long(201) }, token],
      ['POST', '/products', { projectId: pid, retailerId: 'CAP2', name: 'x', description: long(2001) }, token],
      ['POST', '/products', { projectId: pid, retailerId: 'CAP3', name: 'x', imageUrl: `https://x.in/${long(2048)}` }, token],
      ['POST', '/products', { projectId: pid, retailerId: 'CAP4', name: 'x', pricePaise: MAX_PRODUCT_PRICE_PAISE + 1 }, token],
      ['POST', '/messages/send', { contactId: app.seeded.contact.id, body: long(4097) }, token],
    ];
    for (const [method, path, body, tok] of cases) {
      const r = await app.call(method, path, body, tok);
      assert.equal(r.status, 400, `${method} ${path} -> ${r.status} ${JSON.stringify(r.json)}`);
    }
    // At-cap product price is accepted; PATCH over cap is rejected atomically.
    const ok = await app.call('POST', '/products',
      { projectId: pid, retailerId: 'CAP-OK', name: 'At cap', pricePaise: MAX_PRODUCT_PRICE_PAISE }, token);
    assert.equal(ok.status, 201, JSON.stringify(ok.json));
    const patch = await app.call('PATCH', `/products/${ok.json.id}`,
      { pricePaise: MAX_PRODUCT_PRICE_PAISE + 1 }, token);
    assert.equal(patch.status, 400);
    const after = (await app.call('GET', '/products', undefined, token)).json
      .find((p: any) => p.id === ok.json.id);
    assert.equal(after.pricePaise, MAX_PRODUCT_PRICE_PAISE);
  } finally { app.close(); }
});

test('template name must be Meta format (lowercase/digits/underscore)', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const pid = app.seeded.project.id;
    for (const name of ['Order Update', 'order-update', 'OrderUpdate', 'order.update', 'order!', 'ऑर्डर']) {
      const r = await app.call('POST', '/templates',
        { projectId: pid, name, category: 'utility', body: 'hi' }, token);
      assert.equal(r.status, 400, `${name} -> ${r.status}`);
      assert.match(r.json.message, /lowercase/);
    }
    const ok = await app.call('POST', '/templates',
      { projectId: pid, name: 'order_update_2', category: 'utility', body: 'hi' }, token);
    assert.equal(ok.status, 201, JSON.stringify(ok.json));
  } finally { app.close(); }
});

test('billing: symbol-only reference rejected on create and submit', async () => {
  assert.equal(normalizePaymentReference('!!!'), '');
  assert.equal(normalizePaymentReference(' -_/- '), '');
  assert.equal(normalizePaymentReference(' utr-9001 '), 'UTR9001');
  const app = await startTestApp();
  try {
    const token = await app.login();
    const pid = app.seeded.project.id;
    for (const reference of ['!!!', '---', '₹₹₹', '...']) {
      const r = await app.call('POST', '/billing/orders',
        { kind: 'wallet_topup', projectId: pid, amountPaise: 10_000, reference }, token);
      assert.equal(r.status, 400, `${reference} -> ${r.status} ${JSON.stringify(r.json)}`);
    }
    const order = (await app.call('POST', '/billing/orders',
      { kind: 'wallet_topup', projectId: pid, amountPaise: 10_000 }, token)).json;
    const bad = await app.call('POST', `/billing/orders/${order.id}/reference`,
      { reference: '***' }, token);
    assert.equal(bad.status, 400);
    const good = await app.call('POST', `/billing/orders/${order.id}/reference`,
      { reference: 'UTR-123456' }, token);
    assert.equal(good.status, 200, JSON.stringify(good.json));
  } finally { app.close(); }
});

test('billing: client provider fields ignored/server-set; webhook amount required', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const pid = app.seeded.project.id;
    const balanceBefore = app.ctx.wallet.balancePaise(pid);
    const order = (await app.call('POST', '/billing/orders', {
      kind: 'wallet_topup', projectId: pid, amountPaise: 7_000,
      method: 'provider', provider: 'razorpay', providerOrderId: 'pay_client_chosen',
    }, token)).json;
    assert.equal(order.method, 'manual');
    assert.equal(order.provider, null);
    assert.equal(order.providerOrderId, null);
    // Client-claimed method='provider' must not skip the reference rule.
    const approve = await app.call('POST', `/billing/orders/${order.id}/approve`, {}, token);
    assert.equal(approve.status, 400, JSON.stringify(approve.json));

    const send = (payload: Record<string, unknown>) => {
      const raw = JSON.stringify(payload);
      const sig = 'sha256=' + createHmac('sha256', 'test-payment-secret').update(raw).digest('hex');
      return app.call('POST', '/payments/webhook/razorpay', raw, undefined,
        { 'x-payment-signature': sig });
    };
    // The client-chosen providerOrderId settles nothing.
    const squat = await send({ eventId: 'ev-squat', providerOrderId: 'pay_client_chosen', status: 'paid', amountPaise: 7_000 });
    assert.equal(squat.json.result, 'order_not_found');
    // Paid without amount / with string amount: 400, no credit.
    assert.equal((await send({ eventId: 'ev-noamt', orderId: order.id, status: 'paid' })).status, 400);
    assert.equal((await send({ eventId: 'ev-stramt', orderId: order.id, status: 'paid', amountPaise: '7000' })).status, 400);
    assert.equal(app.ctx.wallet.balancePaise(pid), balanceBefore);
    // Corrected redelivery of the same eventId still applies (not deduped).
    const paid = await send({ eventId: 'ev-noamt', orderId: order.id, status: 'paid', amountPaise: 7_000 });
    assert.equal(paid.json.result, 'paid_applied', JSON.stringify(paid.json));
    assert.equal(app.ctx.wallet.balancePaise(pid), balanceBefore + 7_000);
    const stored = app.ctx.store.billingOrders.get(order.id)!;
    assert.equal(stored.method, 'provider'); // server-set by webhook
    assert.equal(stored.provider, 'razorpay');
  } finally { app.close(); }
});

function onboardingCtx(numbers: Array<Record<string, unknown>>) {
  const fakeFetch = async (url: string) => ({
    status: 200,
    json: async () => {
      if (url.includes('/oauth/access_token')) return { access_token: 'biz-token' };
      if (url.includes('/phone_numbers')) return { data: numbers };
      if (url.includes('/register') || url.includes('/subscribed_apps')) return { success: true };
      if (url.includes('/waba-1')) return { id: 'waba-1', name: 'Biz' };
      return {};
    },
  });
  const ctx = createContext(loadConfig({
    JWT_SECRET: 'test-secret', META_APP_ID: 'app-1', META_APP_SECRET: 'app-secret',
    META_EMBEDDED_SIGNUP_CONFIG_ID: 'cfg-1', TOKEN_ENCRYPTION_KEY: 'test-encryption-key-1234',
  } as NodeJS.ProcessEnv), { metaFetchFn: fakeFetch as never });
  const seeded = seedDemo(ctx)!;
  const project = ctx.contacts.createProject(seeded.tenant.id, { name: 'Onboarding QA' });
  return { ctx, seeded, project };
}
const num = (id: string) => ({
  id, display_phone_number: '+91 90000 11111', verified_name: 'Biz',
  quality_rating: 'GREEN', messaging_limit_tier: 'TIER_1K', status: 'CONNECTED',
});

test('onboarding: exact phone match, never silently the first number', async () => {
  // Wanted id absent from WABA list -> reject, project untouched.
  {
    const { ctx, seeded, project } = onboardingCtx([num('phone-1'), num('phone-2')]);
    await assert.rejects(
      () => ctx.onboarding.completeEmbeddedSignup(seeded.tenant.id, project.id,
        { code: 'c', wabaId: 'waba-1', phoneNumberId: 'phone-9' }, 'owner@test'),
      /not found on this WABA/);
    const p = ctx.store.projects.get(project.id)!;
    assert.equal(p.phoneNumberId, null);
    assert.equal(p.metaTokenEncrypted ?? null, null);
    assert.notEqual(p.onboardingStatus, 'failed');
  }
  // No wanted id + multiple numbers -> must choose, no silent first.
  {
    const { ctx, seeded, project } = onboardingCtx([num('phone-1'), num('phone-2')]);
    await assert.rejects(
      () => ctx.onboarding.completeEmbeddedSignup(seeded.tenant.id, project.id,
        { code: 'c', wabaId: 'waba-1' }, 'owner@test'),
      /multiple phone numbers/);
    assert.equal(ctx.store.projects.get(project.id)!.phoneNumberId, null);
  }
  // Exact second number is the one connected.
  {
    const { ctx, seeded, project } = onboardingCtx([num('phone-1'), num('phone-2')]);
    const status = await ctx.onboarding.completeEmbeddedSignup(seeded.tenant.id, project.id,
      { code: 'c', wabaId: 'waba-1', phoneNumberId: 'phone-2' }, 'owner@test');
    assert.equal(status.onboardingStatus, 'complete');
    assert.equal(status.phoneNumberId, 'phone-2');
  }
  // Exactly one number + no wanted id is unambiguous and connects.
  {
    const { ctx, seeded, project } = onboardingCtx([num('phone-1')]);
    const status = await ctx.onboarding.completeEmbeddedSignup(seeded.tenant.id, project.id,
      { code: 'c', wabaId: 'waba-1' }, 'owner@test');
    assert.equal(status.phoneNumberId, 'phone-1');
  }
});

test('config: numeric NaN falls back (never NaN), NODE_ENV case-insensitive', () => {
  const cfg = loadConfig({
    NODE_ENV: ' Production ', PORT: 'banana', BROADCAST_RATE_PER_MINUTE: 'x',
    WEBHOOK_MAX_EVENT_AGE_SECONDS: 'NaN', TRIAL_DAYS: 'soon',
    LOW_BALANCE_THRESHOLD_PAISE: '', META_GST_RATE_PERCENT: 'abc',
    META_FREE_SERVICE_PER_MONTH: 'many', META_RATE_MARKETING_MILLI_PAISE: 'banana',
    META_RATE_UTILITY_PAISE: 'oops', ALLOW_FLOW_SIMULATE: 'true',
  } as NodeJS.ProcessEnv);
  assert.equal(cfg.nodeEnv, 'production');
  assert.equal(cfg.allowFlowSimulate, true); // production simulator = dry-run, still available
  assert.equal(cfg.port, 4174);
  assert.equal(cfg.broadcastRatePerMinute, 60);
  assert.equal(cfg.webhookMaxEventAgeSeconds, 7 * 24 * 3600);
  assert.equal(cfg.trialDays, 14);
  assert.equal(cfg.lowBalanceThresholdPaise, 20_000);
  assert.equal(cfg.metaGstRatePercent, 18);
  assert.equal(cfg.freeServiceMessagesPerMonth, 1000);
  for (const v of [...Object.values(cfg.messageRatesMilliPaise),
    ...Object.values(cfg.messageRatesPaise), ...Object.values(cfg.walletDebitRatesPaise)]) {
    assert.ok(Number.isFinite(v), `rate must be finite, got ${v}`);
  }
  // Production guard: case-insensitive trigger + numeric typos fail boot.
  const problems = productionConfigProblems({
    NODE_ENV: 'PRODUCTION', PORT: 'banana', META_RATE_MARKETING_PAISE: 'x',
    TRIAL_DAYS: '99999',
  } as NodeJS.ProcessEnv);
  assert.ok(problems.some((p) => p.startsWith('JWT_SECRET')), problems.join('; '));
  assert.ok(problems.some((p) => p.startsWith('PORT must be a number')), problems.join('; '));
  assert.ok(problems.some((p) => p.startsWith('META_RATE_MARKETING_PAISE must be a number')), problems.join('; '));
  assert.ok(problems.some((p) => p.startsWith('TRIAL_DAYS must be between')), problems.join('; '));
  assert.deepEqual(productionConfigProblems({ NODE_ENV: 'Development' } as NodeJS.ProcessEnv), []);
});
