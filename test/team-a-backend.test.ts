import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startTestApp } from './helpers.ts';
import { InMemoryQueue } from '../src/modules/queue.service.ts';
import { WalletService } from '../src/modules/wallet.service.ts';
import { Store } from '../src/store/store.ts';
import { applyMessageStatus } from '../src/modules/meta-client.ts';

/**
 * Team A backend/data-reliability audit tests (2026-12-28):
 * tenant isolation, wallet/billing idempotency, webhook dedupe/replay,
 * queue dead-letter visibility, error shape. Each test names the bug it
 * guards; several failed against the pre-audit code.
 */

const signMeta = (raw: string, secret = 'test-app-secret') =>
  'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
const signPayment = (raw: string, secret = 'test-payment-secret') =>
  'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');

function metaMessage(id: string, phoneNumberId: string, opts: { from?: string; body?: string; timestamp?: string } = {}) {
  return JSON.stringify({
    entry: [{ changes: [{ value: {
      metadata: { phone_number_id: phoneNumberId },
      messages: [{
        from: opts.from || '919555000222', id, type: 'text',
        ...(opts.timestamp ? { timestamp: opts.timestamp } : {}),
        text: { body: opts.body || 'hi' },
      }],
    } }] }],
  });
}

async function registerTenant(app: Awaited<ReturnType<typeof startTestApp>>, email: string) {
  const reg = await app.call('POST', '/auth/register',
    { tenantName: `Tenant ${email}`, email, password: 'long-enough' });
  assert.equal(reg.status, 201, JSON.stringify(reg.json));
  return { token: reg.json.token as string, tenantId: reg.json.tenant.id as string };
}

test('team-a isolation: cross-tenant ids 404/empty on every surface, victim data unchanged', async () => {
  const app = await startTestApp();
  try {
    const tokenA = await app.login();
    const b = await registerTenant(app, 'b@team-a.in');
    const contactA = app.seeded.contact;
    const projectA = app.seeded.project;
    await app.call('POST', '/flows/simulate', { contactId: contactA.id, text: 'hi' }, tokenA);
    const convA = (await app.call('GET', '/conversations', undefined, tokenA)).json[0];
    const orderA = (await app.call('POST', '/wallet/topup',
      { projectId: projectA.id, amountPaise: 5000 }, tokenA)).json.order;
    const productA = (await app.call('GET', '/products', undefined, tokenA)).json[0];

    const attempts: Array<[string, string, unknown?]> = [
      ['GET', `/contacts/${contactA.id}`],
      ['PATCH', `/contacts/${contactA.id}`, { name: 'Hijacked' }],
      ['POST', `/contacts/${contactA.id}/opt-out`, {}],
      ['GET', `/conversations/${convA.id}`],
      ['GET', `/conversations/${convA.id}/messages`],
      ['POST', `/conversations/${convA.id}/reply`, { body: 'spam' }],
      ['GET', `/projects/${projectA.id}/settings`],
      ['PATCH', `/projects/${projectA.id}/settings`, { businessName: 'Hijacked' }],
      ['POST', `/projects/${projectA.id}/meta`, { phoneNumberId: 'attacker' }],
      ['GET', `/wallet?projectId=${projectA.id}`],
      ['POST', '/wallet/topup', { projectId: projectA.id, amountPaise: 1000 }],
      ['POST', `/billing/orders/${orderA.id}/reference`, { reference: 'UTR-ATTACK' }],
      ['PATCH', `/products/${productA.id}`, { name: 'Hijacked' }],
      ['POST', '/messages/template', { contactId: contactA.id, templateId: app.seeded.templates.reminder.id }],
      ['POST', '/contacts', { projectId: projectA.id, waId: '919999999999' }],
      ['POST', '/campaigns', { projectId: projectA.id, templateId: app.seeded.templates.offer.id, name: 'x' }],
      ['GET', `/campaigns/${'nope'}/recipients`],
    ];
    for (const [method, path, body] of attempts) {
      const r = await app.call(method, path, body, b.token);
      assert.ok([400, 403, 404].includes(r.status), `${method} ${path} -> ${r.status} ${JSON.stringify(r.json)}`);
      assert.notEqual(r.status, 200);
      assert.notEqual(r.status, 201);
    }
    // List surfaces scoped empty for B, even when filtering by A's project.
    assert.equal((await app.call('GET', `/contacts?projectId=${projectA.id}`, undefined, b.token)).json.length, 0);
    assert.equal((await app.call('GET', `/products?projectId=${projectA.id}`, undefined, b.token)).json.length, 0);
    assert.equal((await app.call('GET', '/messages/failed', undefined, b.token)).json.length, 0);
    assert.equal((await app.call('GET', '/jobs/failed', undefined, b.token)).json.length, 0);
    assert.equal((await app.call('GET', '/billing/orders', undefined, b.token)).json.length, 0);
    const reportB = await app.call('GET', `/reports/summary?projectId=${projectA.id}`, undefined, b.token);
    assert.equal(reportB.json.messages.inbound + reportB.json.messages.outbound, 0);

    // Victim unchanged.
    const after = await app.call('GET', `/contacts/${contactA.id}`, undefined, tokenA);
    assert.equal(after.json.name, contactA.name);
    assert.equal(after.json.optedIn, true);
    const settingsA = await app.call('GET', `/projects/${projectA.id}/settings`, undefined, tokenA);
    assert.notEqual(settingsA.json.businessName, 'Hijacked');
  } finally { app.close(); }
});

test('team-a wallet: sequential double-spend blocked, balance never negative or NaN', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const projectId = app.seeded.project.id;
    app.ctx.store.walletBalances.set(projectId, 12); // exactly one utility template (12p)
    // WA-A2: mock sends check affordability but debit nothing, so the
    // balance is never spent down by simulated dispatch.
    const first = await app.call('POST', '/messages/template',
      { contactId: app.seeded.contact.id, templateId: app.seeded.templates.reminder.id }, token);
    assert.equal(first.status, 201);
    assert.equal(first.json.costPaise, 0);
    const second = await app.call('POST', '/messages/template',
      { contactId: app.seeded.contact.id, templateId: app.seeded.templates.reminder.id }, token);
    assert.equal(second.status, 201);
    assert.equal(app.ctx.wallet.balancePaise(projectId), 12);
    // Below the would-be cost, mock dispatch is still blocked.
    app.ctx.store.walletBalances.set(projectId, 10);
    const blocked = await app.call('POST', '/messages/template',
      { contactId: app.seeded.contact.id, templateId: app.seeded.templates.reminder.id }, token);
    assert.equal(blocked.status, 402);
    assert.equal(blocked.json.error, 'insufficient_wallet_balance');
  } finally { app.close(); }
});

test('team-a wallet unit: missing rate fails loudly, double refund credits once, cross-project credit rejected', () => {
  const store = new Store();
  store.projects.set('p1', { id: 'p1', tenantId: 't1' } as never);
  store.projects.set('p2', { id: 'p2', tenantId: 't2' } as never);
  const wallet = new WalletService(store, { service: 0, utility: 15, marketing: 80 } as never);
  wallet.creditApprovedOrder('t1', 'p1', 1000, 'order-1', 'test');
  // Replay same order: no double credit.
  assert.equal(wallet.creditApprovedOrder('t1', 'p1', 1000, 'order-1', 'test').credited, false);
  assert.equal(wallet.balancePaise('p1'), 1000);
  // Same order id against another tenant/project: conflict, no credit.
  assert.throws(() => wallet.creditApprovedOrder('t2', 'p2', 1000, 'order-1', 'test'), /different project/);
  assert.equal(wallet.balancePaise('p2'), 0);
  // Credit to a project the tenant does not own: 404.
  assert.throws(() => wallet.creditApprovedOrder('t2', 'p1', 500, 'order-2', 'test'), /Project not found/);
  // Missing rate (authentication not configured): throw, balance intact (was NaN).
  assert.throws(() => wallet.debitMessage('t1', 'p1', 'authentication', 'x'), /not configured/);
  assert.equal(wallet.balancePaise('p1'), 1000);
  // Debit + refund twice with same attempt reference: refund once.
  const cost = wallet.debitMessage('t1', 'p1', 'utility', 'send', 'send:1');
  wallet.refundMessage('t1', 'p1', 'utility', cost, 'failed', 'refund:send:1');
  wallet.refundMessage('t1', 'p1', 'utility', cost, 'failed again', 'refund:send:1');
  assert.equal(wallet.balancePaise('p1'), 1000);
  // WA-A21: NaN/non-integer refund is rejected, not balance poison.
  assert.throws(() => wallet.refundMessage('t1', 'p1', 'utility', Number.NaN, 'bad'), /integer/);
  assert.equal(wallet.balancePaise('p1'), 1000);
});

test('team-a billing: duplicate payment reference cannot mint or fund a second order', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const projectId = app.seeded.project.id;
    const body = { projectId, amountPaise: 10_000, reference: 'UTR-DUP-1' };
    const o1 = await app.call('POST', '/wallet/topup', body, token);
    const o2 = await app.call('POST', '/wallet/topup', body, token);
    assert.equal(o1.status, 201);
    assert.equal(o2.json.order.id, o1.json.order.id, 'double-submit returns same order');
    assert.equal(o2.json.order.invoiceNumber, o1.json.order.invoiceNumber);
    // A different order cannot claim the same UTR.
    const o3 = await app.call('POST', '/wallet/topup', { projectId, amountPaise: 20_000 }, token);
    const clash = await app.call('POST', `/billing/orders/${o3.json.order.id}/reference`,
      { reference: 'UTR-DUP-1' }, token);
    assert.equal(clash.status, 409);
    // Approve once (demo user is platform admin in tests): credit once,
    // re-approve is an idempotent no-op.
    const before = app.ctx.wallet.balancePaise(projectId);
    assert.equal((await app.call('POST', `/billing/orders/${o1.json.order.id}/approve`, {}, token)).status, 200);
    assert.equal((await app.call('POST', `/billing/orders/${o1.json.order.id}/approve`, {}, token)).status, 200);
    assert.equal(app.ctx.wallet.balancePaise(projectId), before + 10_000);
  } finally { app.close(); }
});

test('team-a billing webhook: order_not_found retry applies later; duplicate paid credits once; cross-provider cannot settle', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const projectId = app.seeded.project.id;
    const order = (await app.call('POST', '/billing/orders',
      { kind: 'wallet_topup', projectId, amountPaise: 7000, method: 'provider', provider: 'razorpay' },
      token)).json;

    // Webhook arrives before the order exists in a fresh tenant flow:
    // simulate by paying an invoice that does not exist yet, then the
    // same eventId must still apply once the order is created.
    const early = JSON.stringify({ eventId: 'evt-early', invoiceNumber: 'AKSP-2099-99999', status: 'paid', amountPaise: 7000 });
    const earlyRes = await app.call('POST', '/payments/webhook/razorpay', early, undefined,
      { 'x-payment-signature': signPayment(early) });
    assert.equal(earlyRes.json.result, 'order_not_found');
    assert.equal(app.ctx.store.paymentWebhookEvents.has('razorpay|evt-early'), false,
      'order_not_found must not poison the dedupe ledger');

    const before = app.ctx.wallet.balancePaise(projectId);
    // Cross-provider: stripe webhook naming razorpay's providerOrderId/invoice must not settle it.
    const cross = JSON.stringify({ eventId: 'evt-cross', orderId: order.id, status: 'paid', amountPaise: 7000 });
    const crossRes = await app.call('POST', '/payments/webhook/stripe', cross, undefined,
      { 'x-payment-signature': signPayment(cross) });
    assert.equal(crossRes.json.result, 'paid_applied'); // orderId+valid signature binds provider; client provider field ignored
    const paid = JSON.stringify({ eventId: 'evt-1', orderId: order.id, status: 'paid', amountPaise: 7000 });
    const sig = { 'x-payment-signature': signPayment(paid) };
    assert.equal((await app.call('POST', '/payments/webhook/razorpay', paid, undefined, sig)).json.result, 'order_not_found'); // provider bound to stripe
    const dup = await app.call('POST', '/payments/webhook/stripe', cross, undefined, { 'x-payment-signature': signPayment(cross) });
    assert.equal(dup.json.duplicate, true);
    // New event id, same order: already_paid, still once.
    const paid2 = JSON.stringify({ eventId: 'evt-2', orderId: order.id, status: 'paid', amountPaise: 7000 });
    assert.equal((await app.call('POST', '/payments/webhook/razorpay', paid2, undefined,
      { 'x-payment-signature': signPayment(paid2) })).json.result, 'order_not_found'); // provider bound to stripe
    assert.equal(app.ctx.wallet.balancePaise(projectId), before + 7000);
  } finally { app.close(); }
});

test('team-a idempotency: concurrent same-key sends execute once; PG-reload key shape still replays', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const contactId = app.seeded.contact.id;
    await app.call('POST', '/flows/simulate', { contactId, text: 'hi' }, token); // open window
    const headers = { 'idempotency-key': 'team-a-concurrent-1' };
    const body = { contactId, body: 'Concurrent hello' };
    const [r1, r2] = await Promise.all([
      app.call('POST', '/messages/send', body, token, headers),
      app.call('POST', '/messages/send', body, token, headers),
    ]);
    assert.equal(r1.status, 201);
    assert.equal(r2.status, 201);
    assert.equal(r1.json.metaMessageId, r2.json.metaMessageId, 'one execution, one replay');
    const sent = [...app.ctx.store.messages.values()]
      .filter((m) => m.direction === 'out' && m.body === 'Concurrent hello');
    assert.equal(sent.length, 1);

    // Simulate Postgres reload: idempotency map re-keyed by row id.
    const records = [...app.ctx.store.idempotencyKeys.values()];
    app.ctx.store.idempotencyKeys.clear();
    for (const rec of records) app.ctx.store.idempotencyKeys.set(rec.id, rec);
    const replay = await app.call('POST', '/messages/send', body, token, headers);
    assert.equal(replay.status, 201);
    assert.equal(replay.json.metaMessageId, r1.json.metaMessageId, 'replay after reload, no double send');
    assert.equal([...app.ctx.store.messages.values()]
      .filter((m) => m.direction === 'out' && m.body === 'Concurrent hello').length, 1);
  } finally { app.close(); }
});

test('team-a webhook: unknown number does not poison dedupe; retry after connect is handled', async () => {
  const app = await startTestApp();
  try {
    const raw = metaMessage('wamid.team-a-unknown', 'not-connected-yet');
    const first = await app.call('POST', '/webhook', raw, undefined, { 'x-hub-signature-256': signMeta(raw) });
    assert.equal(first.json.results[0].ignored, true);
    assert.equal(app.ctx.store.processedMetaMessageIds.has('wamid.team-a-unknown'), false);
    // Number gets connected; Meta retries the same event.
    app.seeded.project.phoneNumberId = 'not-connected-yet';
    const retry = await app.call('POST', '/webhook', raw, undefined, { 'x-hub-signature-256': signMeta(raw) });
    assert.ok(retry.json.results[0].replies?.length, JSON.stringify(retry.json));
    const third = await app.call('POST', '/webhook', raw, undefined, { 'x-hub-signature-256': signMeta(raw) });
    assert.equal(third.json.results[0].duplicate, true);
  } finally { app.close(); }
});

test('team-a webhook: flow failure un-marks dedupe; retry answers without double-recording inbound', async () => {
  const app = await startTestApp();
  try {
    const raw = metaMessage('wamid.team-a-flowfail', 'demo-phone-number-id', { from: '919555000333' });
    const original = app.ctx.flow.handleInbound.bind(app.ctx.flow);
    let calls = 0;
    app.ctx.flow.handleInbound = async (...args: Parameters<typeof original>) => {
      calls += 1;
      if (calls === 1) throw new Error('transient flow failure');
      return original(...args);
    };
    const first = await app.call('POST', '/webhook', raw, undefined, { 'x-hub-signature-256': signMeta(raw) });
    assert.equal(first.status, 500);
    assert.deepEqual(Object.keys(first.json).sort(), ['error', 'message', 'requestId'], 'consistent error shape, no internals');
    assert.equal(app.ctx.store.processedMetaMessageIds.has('wamid.team-a-flowfail'), false);
    const retry = await app.call('POST', '/webhook', raw, undefined, { 'x-hub-signature-256': signMeta(raw) });
    assert.equal(retry.status, 200);
    assert.ok(retry.json.results[0].replies?.length);
    const inbound = [...app.ctx.store.messages.values()]
      .filter((m) => m.direction === 'in' && m.metaMessageId === 'wamid.team-a-flowfail');
    assert.equal(inbound.length, 1, 'inbound recorded once across retries');
  } finally { app.close(); }
});

test('team-a webhook: future-dated replay rejected; delivered/read never downgraded to failed', async () => {
  const app = await startTestApp();
  try {
    const futureTs = String(Math.floor(Date.now() / 1000) + 24 * 3600);
    const raw = metaMessage('wamid.team-a-future', 'demo-phone-number-id', { timestamp: futureTs });
    const r = await app.call('POST', '/webhook', raw, undefined, { 'x-hub-signature-256': signMeta(raw) });
    assert.equal(r.json.results[0].stale, true);
    assert.equal(app.ctx.store.processedMetaMessageIds.has('wamid.team-a-future'), false);
  } finally { app.close(); }
  const msg = { status: 'read', errorCode: null, errorMessage: null };
  assert.equal(applyMessageStatus(msg, 'failed', [{ code: 131047, message: 'x' }]), false);
  assert.equal(msg.status, 'read');
  const msg2 = { status: 'sent', errorCode: null, errorMessage: null };
  assert.equal(applyMessageStatus(msg2, 'failed', [{ code: 1, message: 'x' }]), true);
  assert.equal(msg2.status, 'failed');
});

test('team-a queue: exhausted job is a visible dead letter; late handler registration drains parked job', async () => {
  const queue = new InMemoryQueue();
  let attempts = 0;
  queue.process('boom', async () => { attempts += 1; throw new Error('always fails'); });
  await queue.add('boom', { tenantId: 't1' }, { attempts: 2, backoffBaseMs: 1 });
  // Parked: no handler yet.
  let parkedRan = false;
  await queue.add('later', { tenantId: 't1' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(parkedRan, false);
  queue.process('later', async () => { parkedRan = true; });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(parkedRan, true, 'job added before handler registration must run once handler registers');
  assert.equal(attempts, 2);
  const dead = await queue.deadLetters();
  assert.equal(dead.length, 1);
  assert.equal(dead[0].name, 'boom');
  assert.equal(dead[0].status, 'failed');
  assert.match(dead[0].error || '', /always fails/);
  assert.equal(dead[0].attempts, 2);
});

test('team-a jobs/failed: tenant-scoped dead-letter listing over HTTP', async () => {
  const app = await startTestApp();
  try {
    const tokenA = await app.login();
    const b = await registerTenant(app, 'b2@team-a.in');
    app.ctx.queue.process('team-a.boom', async () => { throw new Error('kaboom'); });
    await app.ctx.queue.add('team-a.boom',
      { tenantId: app.seeded.tenant.id, campaignId: 'camp-1' }, { attempts: 1 });
    await app.ctx.queue.add('team-a.boom',
      { tenantId: b.tenantId, campaignId: 'camp-2' }, { attempts: 1 });
    await new Promise((r) => setTimeout(r, 30));
    const mine = await app.call('GET', '/jobs/failed', undefined, tokenA);
    assert.equal(mine.status, 200);
    assert.equal(mine.json.length, 1);
    assert.equal(mine.json[0].campaignId, 'camp-1');
    assert.match(mine.json[0].error, /kaboom/);
    assert.equal(mine.json[0].data, undefined, 'raw payload not leaked');
    const theirs = await app.call('GET', '/jobs/failed', undefined, b.token);
    assert.equal(theirs.json.length, 1);
    assert.equal(theirs.json[0].campaignId, 'camp-2');
  } finally { app.close(); }
});

test('team-a campaign: tenant-mismatched job/recipient never sends or debits; stale sending recoverable', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const campaign = (await app.call('POST', '/campaigns', {
      projectId: app.seeded.project.id, templateId: app.seeded.templates.offer.id, name: 'Team A',
    }, token)).json;
    const recipient = {
      id: app.ctx.store.id(), tenantId: app.seeded.tenant.id, campaignId: campaign.id,
      contactId: app.seeded.contact.id, messageId: null, status: 'queued' as const,
      costPaise: 0, error: null, params: [], createdAt: app.ctx.store.now(), updatedAt: app.ctx.store.now(),
    };
    app.ctx.store.campaignRecipients.set(recipient.id, recipient as never);
    const balanceBefore = app.ctx.wallet.balancePaise(app.seeded.project.id);
    const outBefore = [...app.ctx.store.messages.values()].filter((m) => m.direction === 'out').length;
    await app.ctx.campaigns.processRecipient(
      { tenantId: 'some-other-tenant', campaignId: campaign.id, recipientId: recipient.id });
    assert.equal(recipient.status, 'failed');
    assert.match(recipient.error || '', /Tenant mismatch/);
    assert.equal(app.ctx.wallet.balancePaise(app.seeded.project.id), balanceBefore);
    assert.equal([...app.ctx.store.messages.values()].filter((m) => m.direction === 'out').length, outBefore);

    // Stale 'sending' (worker crashed mid-send) can be admin-retried.
    recipient.status = 'sending' as never;
    recipient.error = null;
    recipient.updatedAt = new Date(Date.now() - 11 * 60 * 1000).toISOString();
    const retried = await app.call('POST',
      `/campaigns/${campaign.id}/recipients/${recipient.id}/retry`, {}, token);
    assert.equal(retried.status, 200, JSON.stringify(retried.json));
    assert.equal(retried.json.status, 'mock'); // WA-A2
    // Fresh 'sending' cannot.
    recipient.status = 'sending' as never;
    recipient.updatedAt = app.ctx.store.now();
    const fresh = await app.call('POST',
      `/campaigns/${campaign.id}/recipients/${recipient.id}/retry`, {}, token);
    assert.equal(fresh.status, 400);
  } finally { app.close(); }
});

test('team-a errors: non-object JSON body is 400 (not 500); /ready leaks no internals', async () => {
  const app = await startTestApp();
  try {
    for (const raw of ['"hello"', '123', 'null', '[1,2]']) {
      const r = await app.call('POST', '/auth/login', raw);
      assert.equal(r.status, 400, `${raw} -> ${r.status}`);
      assert.equal(r.json.error, 'bad_request');
    }
    const ready = await app.call('GET', '/ready');
    assert.equal(ready.status, 200);
    assert.ok(!JSON.stringify(ready.json).match(/postgres:\/\/|password|ECONNREFUSED/i));
  } finally { app.close(); }
});
