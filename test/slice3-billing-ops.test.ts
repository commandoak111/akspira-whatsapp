import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startTestApp } from './helpers.ts';
import { verifySnapshotRoundTrip, exportStoreSnapshot, restoreStoreSnapshot } from '../src/modules/backup.service.ts';
import { DirtyTracker, persistStoreToPg, ENTITY_DEFS } from '../src/store/pg-sync.ts';
import { S3MediaStorage } from '../src/modules/storage.service.ts';
import { createEmailProvider } from '../src/modules/email.service.ts';
import { loadConfig } from '../src/config.ts';

async function register(app: Awaited<ReturnType<typeof startTestApp>>, email: string, plan?: string) {
  const reg = await app.call('POST', '/auth/register',
    { tenantName: 'Biz', email, password: 'long-enough', ...(plan ? { plan } : {}) });
  assert.equal(reg.status, 201, JSON.stringify(reg.json));
  return reg;
}

test('slice3: register cannot self-select paid plan; starter trial; project package server-set', async () => {
  const app = await startTestApp();
  try {
    const reg = await register(app, 'selfupgrade@test.in', 'premium');
    assert.equal(reg.json.tenant.plan, 'starter');
    assert.equal(reg.json.tenant.subscriptionStatus, 'trial');
    assert.ok(reg.json.tenant.trialEndsAt);
    const proj = await app.call('POST', '/projects', { name: 'Shop', package: 'premium' }, reg.json.token);
    assert.equal(proj.status, 201);
    assert.equal(proj.json.package, 'starter');
    const billing = await app.call('GET', '/billing', undefined, reg.json.token);
    assert.equal(billing.json.plan, 'starter');
    assert.equal(billing.json.metaRatesVerified, false);
    assert.match(billing.json.metaRatesWarning, /UNVERIFIED/);
  } finally { app.close(); }
});

test('slice3: manual subscription order -> reference -> platform approve activates; tenant cannot self-approve', async () => {
  const app = await startTestApp();
  try {
    const reg = await register(app, 'manual@test.in');
    const token = reg.json.token;
    const order = await app.call('POST', '/billing/orders',
      { kind: 'subscription', plan: 'growth', amountPaise: 1 }, token); // client amount ignored
    assert.equal(order.status, 201);
    assert.equal(order.json.amountPaise, 499_900);
    assert.match(order.json.invoiceNumber, /^AKSP-\d{4}-\d{5}$/);
    // approve without reference -> 400; self-approve -> 403
    const admin = await app.login();
    assert.equal((await app.call('POST', `/billing/orders/${order.json.id}/approve`, {}, admin)).status, 400);
    assert.equal((await app.call('POST', `/billing/orders/${order.json.id}/reference`,
      { reference: 'UPI123456' }, token)).status, 200);
    assert.equal((await app.call('POST', `/billing/orders/${order.json.id}/approve`, {}, token)).status, 403);
    const approved = await app.call('POST', `/billing/orders/${order.json.id}/approve`, {}, admin);
    assert.equal(approved.status, 200);
    assert.equal(approved.json.status, 'paid');
    const billing = await app.call('GET', '/billing', undefined, token);
    assert.equal(billing.json.plan, 'growth');
    assert.equal(billing.json.subscriptionStatus, 'active');
    assert.ok(billing.json.currentPeriodEndsAt);
    // duplicate approve is a no-op (period not double-extended)
    const again = await app.call('POST', `/billing/orders/${order.json.id}/approve`, {}, admin);
    assert.equal(again.status, 200);
    const billing2 = await app.call('GET', '/billing', undefined, token);
    assert.equal(billing2.json.currentPeriodEndsAt, billing.json.currentPeriodEndsAt);
  } finally { app.close(); }
});

test('slice3: wallet top-up order credits only after approval; no direct mint', async () => {
  const app = await startTestApp();
  try {
    const reg = await register(app, 'topup@test.in');
    const token = reg.json.token;
    const proj = await app.call('POST', '/projects', { name: 'Shop' }, token);
    const topup = await app.call('POST', '/wallet/topup',
      { projectId: proj.json.id, amountPaise: 50_000, reference: 'UPI-TOP-1' }, token);
    assert.equal(topup.status, 201);
    assert.equal(topup.json.balancePaise, 0);
    assert.equal(app.ctx.wallet.balancePaise(proj.json.id), 0);
    const admin = await app.login();
    await app.call('POST', `/billing/orders/${topup.json.order.id}/approve`, {}, admin);
    assert.equal(app.ctx.wallet.balancePaise(proj.json.id), 50_000);
    await app.call('POST', `/billing/orders/${topup.json.order.id}/approve`, {}, admin);
    assert.equal(app.ctx.wallet.balancePaise(proj.json.id), 50_000); // once only
  } finally { app.close(); }
});

test('slice3: duplicate provider webhook credits once; bad signature + amount mismatch never credit', async () => {
  const app = await startTestApp();
  try {
    const reg = await register(app, 'webhookpay@test.in');
    const token = reg.json.token;
    const proj = await app.call('POST', '/projects', { name: 'Shop' }, token);
    const order = await app.call('POST', '/billing/orders', {
      kind: 'wallet_topup', projectId: proj.json.id, amountPaise: 30_000,
      method: 'provider', provider: 'testpay',
    }, token);
    assert.equal(order.status, 201);
    const send = (payload: Record<string, unknown>, secret = 'test-payment-secret') => {
      const raw = JSON.stringify(payload);
      const sig = 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
      return app.call('POST', '/payments/webhook/testpay', raw, undefined, { 'x-payment-signature': sig });
    };
    // amount mismatch: recorded, no credit
    const mismatch = await send({ eventId: 'evt_bad_amt', orderId: order.json.id, status: 'paid', amountPaise: 1 });
    assert.equal(mismatch.json.result, 'amount_mismatch');
    assert.equal(app.ctx.wallet.balancePaise(proj.json.id), 0);
    // bad signature: 401
    assert.equal((await send({ eventId: 'evt_x', orderId: order.json.id, status: 'paid', amountPaise: 30_000 }, 'wrong')).status, 401);
    // good payment, then exact duplicate delivery
    const first = await send({ eventId: 'evt_1', orderId: order.json.id, status: 'paid', amountPaise: 30_000 });
    assert.equal(first.json.result, 'paid_applied');
    assert.equal(app.ctx.wallet.balancePaise(proj.json.id), 30_000);
    const dup = await send({ eventId: 'evt_1', orderId: order.json.id, status: 'paid', amountPaise: 30_000 });
    assert.equal(dup.json.duplicate, true);
    assert.equal(app.ctx.wallet.balancePaise(proj.json.id), 30_000);
    // different event, same order: already paid, still once
    const dup2 = await send({ eventId: 'evt_2', orderId: order.json.id, status: 'paid', amountPaise: 30_000 });
    assert.equal(dup2.json.result, 'already_paid');
    assert.equal(app.ctx.wallet.balancePaise(proj.json.id), 30_000);
  } finally { app.close(); }
});

test('slice3: suspended/unpaid cannot send or campaign; reactivate restores', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login(); // demo growth, wallet funded
    const projectId = app.seeded.project.id;
    const contactId = app.seeded.contact.id;
    const templateId = app.seeded.templates.reminder.id;
    const ok = await app.call('POST', '/messages/template', { contactId, templateId }, token);
    assert.equal(ok.status, 201);
    app.ctx.billing.suspend(app.seeded.tenant.id, 'demo@akspira.local', 'unpaid');
    const blocked = await app.call('POST', '/messages/template', { contactId, templateId }, token);
    assert.equal(blocked.status, 402);
    assert.equal(blocked.json.error, 'subscription_suspended');
    // Wave2: suspension blocks mutations immediately (reads + billing stay open).
    const campaign = await app.call('POST', '/campaigns',
      { projectId, templateId: app.seeded.templates.offer.id, name: 'Offer' }, token);
    assert.equal(campaign.status, 402);
    assert.equal(campaign.json.error, 'subscription_suspended');
    assert.equal((await app.call('GET', '/campaigns', undefined, token)).status, 200);
    const alerts = await app.call('GET', '/billing/alerts', undefined, token);
    assert.ok(alerts.json.some((a: any) => a.type === 'subscription_suspended' && a.severity === 'critical'));
    app.ctx.billing.reactivate(app.seeded.tenant.id, 'demo@akspira.local');
    assert.equal((await app.call('POST', '/messages/template', { contactId, templateId }, token)).status, 201);
  } finally { app.close(); }
});

test('slice3: trial expiry suspends and blocks sends', async () => {
  const app = await startTestApp();
  try {
    const reg = await register(app, 'trialexp@test.in');
    const tenant = app.ctx.store.tenants.get(reg.json.tenant.id)!;
    tenant.trialEndsAt = new Date(Date.now() - 1000).toISOString();
    assert.equal(app.ctx.billing.effectiveStatus(tenant), 'suspended');
    assert.throws(() => app.ctx.billing.assertCanSend(tenant.id), /suspended/);
  } finally { app.close(); }
});

test('slice3: plan quotas enforced (users, contacts, templates, projects, campaigns, messages)', async () => {
  const app = await startTestApp();
  try {
    const reg = await register(app, 'quota@test.in'); // starter: users 3, projects 1
    const token = reg.json.token;
    for (const e of ['a1@quota.test.in','a2@quota.test.in']) {
      assert.equal((await app.call('POST', '/users', { email: e, password: 'long-enough', role: 'agent' }, token)).status, 201);
    }
    const invite = await app.call('POST', '/users',
      { email: 'agent@quota.test.in', password: 'long-enough', role: 'agent' }, token);
    assert.equal(invite.status, 402);
    assert.equal(invite.json.error, 'plan_quota_exceeded');
    const proj = await app.call('POST', '/projects', { name: 'One' }, token);
    assert.equal(proj.status, 201);
    assert.equal((await app.call('POST', '/projects', { name: 'Two' }, token)).status, 402);

    // Shrink quotas via direct catalog manipulation is not possible; use
    // usage prefill to hit contacts/templates/messages/campaign limits.
    const tenantId = reg.json.tenant.id;
    for (let i = 0; i < 5000; i += 1) {
      app.ctx.store.contacts.set(`c${i}`, {
        id: `c${i}`, tenantId, projectId: proj.json.id, waId: `9190000${String(i).padStart(5, '0')}`,
        name: null, tags: [], attributes: {}, optedIn: true, optedOutAt: null,
        lastInboundAt: null, flowState: { step: 'idle', data: {} }, createdAt: app.ctx.store.now(),
      });
    }
    assert.throws(() => app.ctx.contacts.createContact(tenantId,
      { projectId: proj.json.id, waId: '919111122222' }), /contacts quota/);
    for (let i = 0; i < 20; i += 1) {
      app.ctx.store.templates.set(`t${i}`, {
        id: `t${i}`, tenantId, projectId: proj.json.id, name: `tpl${i}`, category: 'utility',
        language: 'en', body: 'hi', status: 'pending', createdAt: app.ctx.store.now(),
      });
    }
    assert.throws(() => app.ctx.campaigns.createTemplate(tenantId,
      { projectId: proj.json.id, name: 'one-more', category: 'utility', body: 'hi' }), /templates quota/);
    // messages quota: starter 10000/month
    for (let i = 0; i < 10000; i += 1) {
      app.ctx.store.messages.set(`m${i}`, {
        id: `m${i}`, tenantId, projectId: proj.json.id, conversationId: 'x', contactId: 'c0',
        direction: 'out', type: 'text', body: 'hi', category: 'service', status: 'sent',
        metaMessageId: null, createdAt: app.ctx.store.now(),
      });
    }
    assert.throws(() => app.ctx.billing.assertMessageQuota(tenantId, 1), /messagesPerMonth quota/);
    // campaigns quota: starter 0/month (reply-only, no campaigns)
    for (let i = 0; i < 0; i += 1) {
      app.ctx.store.campaigns.set(`camp${i}`, {
        id: `camp${i}`, tenantId, projectId: proj.json.id, templateId: 't0', name: `c${i}`,
        audienceTag: null, status: 'sent', recipientCount: 1, costPaise: 0,
        scheduledAt: null, createdAt: app.ctx.store.now(),
      });
    }
    assert.throws(() => app.ctx.billing.assertCampaignQuota(tenantId), /campaignsPerMonth quota/);
  } finally { app.close(); }
});

test('slice3: concurrent debits never overdraw', async () => {
  const app = await startTestApp();
  try {
    const projectId = app.seeded.project.id;
    const tenantId = app.seeded.tenant.id;
    app.ctx.store.walletBalances.set(projectId, 120); // utility = 12p
    // WA-A2: seeded project is mock — sends debit nothing and never
    // overdraw. Live debit concurrency is covered by wallet unit tests
    // + WA-A5 campaign reservation tests.
    const attempts = await Promise.allSettled(Array.from({ length: 40 }, () =>
      app.ctx.sender.sendTemplate(app.seeded.contact, app.seeded.templates.reminder)));
    const ok = attempts.filter((a) => a.status === 'fulfilled').length;
    assert.equal(ok, 40);
    assert.equal(app.ctx.wallet.balancePaise(projectId), 120);
    assert.ok(app.ctx.wallet.balancePaise(projectId) >= 0);
    void tenantId;
  } finally { app.close(); }
});

test('slice3: low-balance alerts API + dashboard', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    app.ctx.store.walletBalances.set(app.seeded.project.id, 500); // Rs.5 < Rs.200 threshold
    const alerts = await app.call('GET', '/billing/alerts', undefined, token);
    assert.ok(alerts.json.some((a: any) => a.type === 'wallet_low'));
    const dash = await app.call('GET', '/dashboard', undefined, token);
    assert.ok(dash.json.billingAlerts.some((a: any) => a.type === 'wallet_low'));
    app.ctx.store.walletBalances.set(app.seeded.project.id, 0);
    const alerts2 = await app.call('GET', '/billing/alerts', undefined, token);
    assert.ok(alerts2.json.some((a: any) => a.type === 'wallet_empty' && a.severity === 'critical'));
  } finally { app.close(); }
});

test('slice3: /ready fails when DB check fails (simulated), passes in-memory', async () => {
  const app = await startTestApp();
  try {
    const okReady = await app.call('GET', '/ready');
    assert.equal(okReady.status, 200);
    assert.equal(okReady.json.checks.store, 'in-memory');
    app.ctx.persister = {
      persist: async () => undefined,
      reload: async () => undefined,
      check: async () => { throw new Error('connection refused'); },
      close: async () => undefined,
    };
    const down = await app.call('GET', '/ready');
    assert.equal(down.status, 503);
    assert.equal(down.json.ok, false);
    assert.match(down.json.checks.store, /down/);
    app.ctx.persister = null;
  } finally { app.close(); }
});

test('slice3: persist failure turns mutating success into 503', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    app.ctx.persister = {
      persist: async () => { throw new Error('db down'); },
      reload: async () => undefined,
      check: async () => { throw new Error('db down'); },
      close: async () => undefined,
    };
    const res = await app.call('POST', '/contacts',
      { projectId: app.seeded.project.id, waId: '919222233333' }, token);
    assert.equal(res.status, 503);
    assert.equal(res.json.error, 'persistence_failed');
    app.ctx.persister = null;
    const ok = await app.call('POST', '/contacts',
      { projectId: app.seeded.project.id, waId: '919222244444' }, token);
    assert.equal(ok.status, 201);
  } finally { app.close(); }
});

test('slice3: dirty-tracking persist only upserts changed rows; transactional lock path', async () => {
  const app = await startTestApp();
  try {
    const queries: string[] = [];
    const client = {
      query: async (text: string) => { queries.push(text); return { rows: [] }; },
      release: () => undefined,
    };
    const pool = {
      query: async (text: string) => { queries.push(text); return { rows: [] }; },
      connect: async () => client,
    };
    const tracker = new DirtyTracker();
    const first = await persistStoreToPg(pool as never, app.ctx.store, tracker);
    assert.ok(first > 0);
    assert.ok(queries.includes('begin'));
    assert.ok(queries.some((q) => q.includes('pg_advisory_xact_lock')));
    assert.ok(queries.includes('commit'));
    queries.length = 0;
    const second = await persistStoreToPg(pool as never, app.ctx.store, tracker);
    assert.equal(second, 0); // nothing dirty
    app.ctx.store.auditLog(app.seeded.tenant.id, 'test', 'dirty.check', 'x');
    const third = await persistStoreToPg(pool as never, app.ctx.store, tracker);
    assert.equal(third, 1); // only the new audit row
    assert.ok(ENTITY_DEFS.some((d) => d.table === 'billing_orders'));
  } finally { app.close(); }
});

test('slice3: backup/restore smoke round-trip + checksum tamper detection', async () => {
  const app = await startTestApp();
  try {
    const result = verifySnapshotRoundTrip(app.ctx.store);
    assert.equal(result.ok, true);
    assert.equal(result.counts.tenants, app.ctx.store.tenants.size);
    const snapshot = exportStoreSnapshot(app.ctx.store);
    const restored = restoreStoreSnapshot(JSON.parse(JSON.stringify(snapshot)));
    assert.equal(restored.walletBalances.get(app.seeded.project.id),
      app.ctx.wallet.balancePaise(app.seeded.project.id));
    const tampered = JSON.parse(JSON.stringify(snapshot));
    tampered.collections.tenants[0].name = 'Tampered';
    assert.throws(() => restoreStoreSnapshot(tampered), /checksum/);
  } finally { app.close(); }
});

test('slice3: S3 + email adapters mock-safe (injected fetch, SigV4 signed)', async () => {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const s3 = new S3MediaStorage({
    bucket: 'akspira-media', region: 'ap-south-1',
    accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'test-secret',
    fetchFn: async (url, init) => {
      calls.push({ url, headers: init.headers });
      return {
        ok: true, status: 200,
        arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer as ArrayBuffer,
        text: async () => '',
      };
    },
  });
  await s3.put('tenant/project/file.jpg', new Uint8Array([1, 2, 3]), 'image/jpeg');
  assert.match(calls[0].url, /akspira-media\.s3\.ap-south-1\.amazonaws\.com\/tenant\/project\/file\.jpg/);
  assert.match(calls[0].headers.authorization, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\//);
  assert.deepEqual([...(await s3.get('tenant/project/file.jpg'))!], [1, 2, 3]);

  const sent: string[] = [];
  const email = createEmailProvider('http', {
    apiKey: 'test-key', from: 'support@akspira.in',
    fetchFn: async (_url, init) => { sent.push(init.body); return { ok: true, status: 200, text: async () => '{}' }; },
  });
  const r = await email.send({ to: 'a@test.in', subject: 'Hi', text: 'Vanakkam' });
  assert.equal(r.delivered, true);
  assert.match(sent[0], /support@akspira\.in/);
  assert.throws(() => createEmailProvider('http', {}), /requires EMAIL_API_KEY/);
  assert.throws(() => createEmailProvider('ses', {}), /requires EMAIL_FROM/);
});

test('slice3: configurable Meta rates from env', () => {
  const cfg = loadConfig({ META_RATE_MARKETING_PAISE: '95', META_RATES_VERIFIED: 'true' } as NodeJS.ProcessEnv);
  assert.equal(cfg.messageRatesPaise.marketing, 95);
  assert.equal(cfg.metaRatesVerified, true);
});
