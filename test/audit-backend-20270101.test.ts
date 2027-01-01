import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { Store } from '../src/store/store.ts';
import { ContactsService, markDemoSeededProject } from '../src/modules/contacts.service.ts';
import { WalletService } from '../src/modules/wallet.service.ts';
import { MetaSendService, isWithinServiceWindow } from '../src/modules/meta-send.service.ts';
import { CampaignsService } from '../src/modules/campaigns.service.ts';
import { ReportsService } from '../src/modules/reports.service.ts';
import { BillingService } from '../src/modules/billing.service.ts';
import { WebhookService } from '../src/modules/webhook.service.ts';
import { FlowEngine } from '../src/modules/flow.engine.ts';
import { BusinessSettingsService } from '../src/modules/business-settings.service.ts';
import { BookingsService } from '../src/modules/bookings.service.ts';
import { InMemoryQueue, type JobQueue } from '../src/modules/queue.service.ts';
import { AuthService } from '../src/modules/auth.service.ts';
import { classifyMetaError, type MetaClient } from '../src/modules/meta-client.ts';
import { OnboardingService } from '../src/modules/onboarding.service.ts';
import { createContext } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';

const RATES = { service: 12, utility: 12, marketing: 86, authentication: 12 };

function harness(client: MetaClient | null, balancePaise = 100_000) {
  const store = new Store();
  const tenant = { id: store.id(), name: 'Biz', plan: 'growth' as const, createdAt: store.now() };
  store.tenants.set(tenant.id, tenant);
  const project = {
    id: store.id(), tenantId: tenant.id, name: 'Biz', package: 'growth' as const,
    wabaId: 'waba-1', phoneNumberId: 'phone-1', displayName: 'Biz', displayPhone: null,
    quality: 'green', messagingLimit: 1000, kycStatus: 'approved', createdAt: store.now(),
  };
  store.projects.set(project.id, project);
  const contacts = new ContactsService(store);
  const wallet = new WalletService(store, RATES);
  store.walletBalances.set(project.id, balancePaise);
  store.walletLedger.push({
    id: store.id(), tenantId: tenant.id, projectId: project.id, amountPaise: balancePaise,
    category: 'topup', reason: 'test topup', balanceAfterPaise: balancePaise,
    createdAt: store.now(), referenceId: 'test-topup',
  });
  const sender = new MetaSendService(store, contacts, wallet, { clientFactory: () => client });
  const contact = contacts.createContact(tenant.id, { projectId: project.id, waId: '919000000001', name: 'Cust' });
  contact.lastInboundAt = store.now();
  const template = {
    id: store.id(), tenantId: tenant.id, projectId: project.id, name: 'offer',
    category: 'marketing' as const, language: 'en', body: 'Hi {{1}}', status: 'approved' as const,
    createdAt: store.now(),
  };
  store.templates.set(template.id, template);
  return { store, tenant, project, contacts, wallet, sender, contact, template };
}

const liveClient = (impl: Partial<MetaClient> = {}): MetaClient => ({
  sendText: async () => ({ metaMessageId: 'wamid.1', raw: {} }),
  sendTemplate: async () => ({ metaMessageId: 'wamid.2', raw: {} }),
  ...impl,
} as MetaClient);

test('WA-A2 mock send: status mock, no debit, excluded from reports + quota', async () => {
  const h = harness(null);
  const before = h.wallet.balancePaise(h.project.id);
  const result = await h.sender.sendTemplate(h.contact, h.template, undefined, ['Cust']);
  assert.equal(result.mock, true);
  assert.equal(result.message.status, 'mock');
  assert.equal(result.costPaise, 0);
  assert.equal(h.wallet.balancePaise(h.project.id), before);
  const report = new ReportsService(h.store, RATES).summary(h.tenant.id);
  assert.equal(report.messages.outbound, 0);
  assert.equal(report.messages.mock, 1);
  assert.equal(report.reconciliation.expectedSpendPaise, 0);
  assert.equal(report.reconciliation.reconciled, true);
  assert.equal(new BillingService(h.store, h.wallet).usage(h.tenant.id).messagesThisMonth, 0);
});

test('WA-A3 demo-credit guard in dispatch: live + demo-seeded refused on inbox path', async () => {
  const h = harness(liveClient());
  markDemoSeededProject(h.project);
  const before = h.wallet.balancePaise(h.project.id);
  await assert.rejects(() => h.sender.sendText(h.contact, 'hi'),
    (e: unknown) => (e as { code?: string }).code === 'demo_seeded_project');
  await assert.rejects(() => h.sender.sendTemplate(h.contact, h.template, undefined, ['Cust']),
    (e: unknown) => (e as { code?: string }).code === 'demo_seeded_project');
  assert.equal(h.wallet.balancePaise(h.project.id), before);
  assert.equal([...h.store.messages.values()].filter((m) => m.direction === 'out').length, 0);
});

test('WA-A4 24h window runs from message timestamp, never backwards', async () => {
  const h = harness(null);
  h.contact.lastInboundAt = null;
  const flow = { handleInbound: async () => ({ replies: [] }) };
  const webhook = new WebhookService(h.store, h.contacts, flow as never, 'verify', 'secret',
    { maxEventAgeSeconds: 7 * 24 * 3600 });
  const send = async (id: string, tsSec: number) => {
    const body = JSON.stringify({ entry: [{ changes: [{ value: {
      metadata: { phone_number_id: 'phone-1' },
      messages: [{ from: '919000000001', id, type: 'text', text: { body: 'hi' }, timestamp: String(tsSec) }],
    } }] }] });
    const sig = `sha256=${createHmac('sha256', 'secret').update(body).digest('hex')}`;
    await webhook.handleEvent(body, sig);
  };
  const nowSec = Math.floor(Date.now() / 1000);
  await send('wamid.old', nowSec - 25 * 3600); // replayed old inbound
  assert.equal(isWithinServiceWindow(h.contact), false);
  await send('wamid.new', nowSec - 60);
  assert.equal(isWithinServiceWindow(h.contact), true);
  const opened = h.contact.lastInboundAt;
  await send('wamid.older', nowSec - 3600); // must not move window backwards
  assert.equal(h.contact.lastInboundAt, opened);
});

test('WA-A5 campaign reservation: debit upfront, no double debit, cancel releases', async () => {
  const h = harness(liveClient(), 172); // exactly 2 marketing messages
  const contact2 = h.contacts.createContact(h.tenant.id, { projectId: h.project.id, waId: '919000000002' });
  void contact2;
  const jobs: Array<Record<string, unknown>> = [];
  const queue: JobQueue = {
    add: async (name, data) => {
      jobs.push(data);
      return { id: String(data.recipientId), name, data, runAt: new Date().toISOString(), status: 'scheduled' };
    },
    process: () => undefined,
    list: () => [],
  };
  const campaigns = new CampaignsService(h.store, h.contacts, h.sender, h.wallet, queue, RATES);
  const campaign = campaigns.createCampaign(h.tenant.id,
    { projectId: h.project.id, templateId: h.template.id, name: 'Promo' });
  await campaigns.sendCampaign(h.tenant.id, campaign.id);
  assert.equal(jobs.length, 2);
  assert.equal(h.wallet.balancePaise(h.project.id), 0); // fully reserved upfront
  // Concurrent drain attempt now fails instead of stranding recipients.
  assert.throws(() => h.wallet.debitMessage(h.tenant.id, h.project.id, 'marketing', 'other'),
    (e: unknown) => (e as { code?: string }).code === 'insufficient_wallet_balance');
  const recips = campaigns.recipients(h.tenant.id, campaign.id);
  await campaigns.processRecipient({ tenantId: h.tenant.id, recipientId: recips[0].id });
  assert.equal(recips[0].status, 'sent');
  assert.equal(recips[0].costPaise, 86);
  assert.equal(h.wallet.balancePaise(h.project.id), 0); // prepaid: no second debit
  campaigns.cancelCampaign(h.tenant.id, campaign.id);
  assert.equal(recips[1].status, 'cancelled');
  assert.equal(h.wallet.balancePaise(h.project.id), 86); // hold released
});

test('WA-A6 unknown outcome: debit kept, status unknown, no retry', async () => {
  const failing = liveClient({
    sendTemplate: async () => { throw classifyMetaError(500, { error: { message: 'oops' } }); },
  });
  const h = harness(failing);
  const before = h.wallet.balancePaise(h.project.id);
  await assert.rejects(() => h.sender.sendTemplate(h.contact, h.template, undefined, ['Cust']),
    (e: unknown) => (e as { code?: string }).code === 'meta_unknown');
  assert.equal(before - h.wallet.balancePaise(h.project.id), 86); // debit kept
  const msg = [...h.store.messages.values()].find((m) => m.direction === 'out')!;
  assert.equal(msg.status, 'unknown');
  await assert.rejects(() => h.sender.retryFailed(h.tenant.id, msg.id, 'owner@test'),
    /only failed messages can be retried/);
  // Campaign recipient: unknown is terminal, hold kept, job does not throw.
  const queue = new InMemoryQueue();
  const campaigns = new CampaignsService(h.store, h.contacts, h.sender, h.wallet, queue, RATES);
  queue.process('campaign.send', (data) => campaigns.processRecipient(data));
  const campaign = campaigns.createCampaign(h.tenant.id,
    { projectId: h.project.id, templateId: h.template.id, name: 'Promo' });
  const balBeforeCampaign = h.wallet.balancePaise(h.project.id);
  await campaigns.sendCampaign(h.tenant.id, campaign.id);
  const recip = campaigns.recipients(h.tenant.id, campaign.id)[0];
  assert.equal(recip.status, 'unknown');
  assert.equal(balBeforeCampaign - h.wallet.balancePaise(h.project.id), 86);
});

test('WA-A7 per-contact mutex serialises; WA-A13 STOP confirmation never throws', async () => {
  const h = harness(null);
  const order: string[] = [];
  const first = h.contacts.withContactLock(h.contact.id, async () => {
    order.push('first-start');
    await new Promise((r) => setTimeout(r, 30));
    order.push('first-end');
  });
  const second = h.contacts.withContactLock(h.contact.id, async () => { order.push('second'); });
  await Promise.all([first, second]);
  assert.deepEqual(order, ['first-start', 'first-end', 'second']);

  const settings = new BusinessSettingsService(h.store, h.contacts);
  const queue = new InMemoryQueue();
  const bookings = new BookingsService(h.store, h.contacts, settings, queue);
  const throwingSender = { sendText: async () => { throw new Error('wallet empty'); } };
  const flow = new FlowEngine(h.store, h.contacts, throwingSender as never, queue, settings, bookings);
  const result = await flow.handleInbound(h.contact, 'STOP');
  assert.equal(result.optedOut, true);
  assert.equal(h.contact.optedIn, false);
});

test('WA-A10 refresh grace: 60s and once per link', () => {
  let now = 1_700_000_000_000;
  const auth = new AuthService(new Store(), 'test-secret-test-secret', { nowFn: () => now });
  const reg = auth.register({ tenantName: 'Biz', email: 'a@test.in', password: 'strong-pass-1' });
  const rotated = auth.refresh(reg.refreshToken);
  now += 30_000;
  const grace = auth.refresh(reg.refreshToken); // lost response, within 60s
  assert.ok(grace.refreshToken);
  assert.notEqual(grace.refreshToken, rotated.refreshToken);
  // Second replay of the same old token: no longer grace — family revoked.
  assert.throws(() => auth.refresh(reg.refreshToken), /reuse detected/);

  let now2 = 1_700_000_000_000;
  const auth2 = new AuthService(new Store(), 'test-secret-test-secret', { nowFn: () => now2 });
  const reg2 = auth2.register({ tenantName: 'Biz', email: 'b@test.in', password: 'strong-pass-1' });
  auth2.refresh(reg2.refreshToken);
  now2 += 61_000; // beyond the 60s grace
  assert.throws(() => auth2.refresh(reg2.refreshToken), /reuse detected/);
});

test('WA-A11 claim code: expiry, lockout, single-use', () => {
  const mk = (expiresAt: number | null) => new AuthService(new Store(), 'test-secret-test-secret', {
    platformAdminEmails: ['root@test.in'], platformOwnerClaimCode: 'claim-123',
    platformOwnerClaimExpiresAt: expiresAt, nowFn: () => 1_700_000_000_000,
  });
  assert.throws(() => mk(1_600_000_000_000).register(
    { tenantName: 'Akspira', email: 'root@test.in', password: 'strong-pass-1', claimCode: 'claim-123' }),
  /reserved/);
  const auth = mk(null);
  for (let i = 0; i < 5; i++) {
    assert.throws(() => auth.register(
      { tenantName: 'Akspira', email: 'root@test.in', password: 'strong-pass-1', claimCode: 'wrong' }));
  }
  assert.throws(() => auth.register(
    { tenantName: 'Akspira', email: 'root@test.in', password: 'strong-pass-1', claimCode: 'claim-123' }),
  (e: unknown) => (e as { code?: string }).code === 'claim_rate_limited');
  const auth2 = mk(null);
  auth2.register({ tenantName: 'Akspira', email: 'root@test.in', password: 'strong-pass-1', claimCode: 'claim-123' });
  // Single-use: the same code cannot claim again (audit-row durable).
  assert.throws(() => auth2.register(
    { tenantName: 'Again', email: 'root@test.in', password: 'strong-pass-2', claimCode: 'claim-123' }));
});

test('WA-A15 pause during queueing stops further queue adds', async () => {
  const h = harness(null);
  h.contacts.createContact(h.tenant.id, { projectId: h.project.id, waId: '919000000002' });
  h.contacts.createContact(h.tenant.id, { projectId: h.project.id, waId: '919000000003' });
  let adds = 0;
  let campaigns: CampaignsService;
  const queue: JobQueue = {
    add: async (name, data) => {
      adds += 1;
      if (adds === 1) campaigns.pauseCampaign(h.tenant.id, String(data.campaignId));
      return { id: String(data.recipientId), name, data, runAt: new Date().toISOString(), status: 'scheduled' };
    },
    process: () => undefined,
    list: () => [],
  };
  campaigns = new CampaignsService(h.store, h.contacts, h.sender, h.wallet, queue, RATES);
  const campaign = campaigns.createCampaign(h.tenant.id, {
    projectId: h.project.id, templateId: h.template.id, name: 'Later',
    scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
  });
  await campaigns.sendCampaign(h.tenant.id, campaign.id);
  assert.equal(adds, 1); // paused mid-loop: remaining recipients not queued
  assert.equal(campaign.status, 'paused');
  assert.equal(campaigns.recipients(h.tenant.id, campaign.id)
    .filter((r) => r.status === 'queued').length, 3);
  await campaigns.resumeCampaign(h.tenant.id, campaign.id);
  assert.equal(adds, 1 + 3); // resume queues every queued recipient
  assert.equal(campaign.status, 'scheduled');
});

test('WA-A1 api role registers no queue workers with Redis; worker role does', () => {
  const mkQueue = () => {
    const registered: string[] = [];
    const queue: JobQueue = {
      add: async (name, data) => ({ id: 'j1', name, data, runAt: new Date().toISOString(), status: 'scheduled' }),
      process: (name) => { registered.push(name); },
      list: () => [],
    };
    return { queue, registered };
  };
  const base = { JWT_SECRET: 'x'.repeat(40), REDIS_URL: 'redis://127.0.0.1:6379' };
  const api = mkQueue();
  createContext(loadConfig({ ...base, PROCESS_ROLE: 'api' }), { queue: api.queue });
  assert.deepEqual(api.registered, []);
  const worker = mkQueue();
  createContext(loadConfig({ ...base, PROCESS_ROLE: 'worker' }), { queue: worker.queue });
  assert.equal(worker.registered.length, 3);
});

test('WA-A14 PIN validated before exchange; secret never in URL', async () => {
  const h = harness(null);
  const calls: Array<{ url: string; body?: string }> = [];
  const onboarding = new OnboardingService(h.store, h.contacts, {
    appId: 'app-1', appSecret: 'shh-secret', configId: 'cfg-1',
    tokenEncryptionKey: 'k'.repeat(32),
    fetchFn: async (url, init) => {
      calls.push({ url, body: init.body as string });
      return { status: 200, json: async () => ({ access_token: 'tok' }) };
    },
  });
  await assert.rejects(() => onboarding.completeEmbeddedSignup(h.tenant.id, h.project.id,
    { code: 'code-1', wabaId: 'waba-1', pin: '12' }, 'owner@test'), /6 digits/);
  assert.equal(calls.length, 0); // code not burned, nothing exchanged
  await onboarding.exchangeCode('code-1');
  assert.ok(!calls[0].url.includes('shh-secret') && !calls[0].url.includes('code-1'));
  assert.ok(calls[0].body?.includes('shh-secret'));
});
