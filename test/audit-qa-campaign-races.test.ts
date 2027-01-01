/**
 * WA-Q5 / WA-A15 (audit 2027-01-01): campaign pause/resume/cancel races
 * with in-flight sends, via a gated fake fetch (deterministic interleavings,
 * no real timers beyond microtask settling).
 *
 * Intended invariants: exactly-once dispatch + debit per recipient;
 * pause/cancel during queueing stops queueing the rest of the audience;
 * double send/resume cannot double-queue.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store/store.ts';
import { ContactsService } from '../src/modules/contacts.service.ts';
import { WalletService } from '../src/modules/wallet.service.ts';
import { MetaSendService } from '../src/modules/meta-send.service.ts';
import { CampaignsService } from '../src/modules/campaigns.service.ts';
import { MetaClient, type FetchLike } from '../src/modules/meta-client.ts';
import type { Job, JobOptions, JobQueue } from '../src/modules/queue.service.ts';

const RATES = { service: 10, utility: 12, marketing: 86, authentication: 12 };

/** Recording queue: optionally gates the first add(), optionally auto-processes. */
class GatedQueue implements JobQueue {
  jobs: Array<{ name: string; data: Record<string, unknown> }> = [];
  handler: ((data: Record<string, unknown>) => Promise<void>) | null = null;
  gateFirstAdd: Promise<void> | null = null;
  private adds = 0;
  private autoProcess: boolean;
  constructor(autoProcess = true) { this.autoProcess = autoProcess; }
  async add(name: string, data: Record<string, unknown>, _opts?: JobOptions): Promise<Job> {
    this.adds += 1;
    if (this.adds === 1 && this.gateFirstAdd) await this.gateFirstAdd;
    this.jobs.push({ name, data });
    if (this.autoProcess && this.handler) {
      const handler = this.handler;
      queueMicrotask(() => { void handler(data).catch(() => undefined); });
    }
    return {
      id: `job_${this.adds}`, name, data,
      runAt: new Date().toISOString(), status: 'scheduled', attempts: 0,
    };
  }
  process(_name: string, handler: (data: Record<string, unknown>) => Promise<void>): void {
    this.handler = handler;
  }
  list(): Job[] { return []; }
}

function fixture(opts: { autoProcess?: boolean } = {}) {
  const store = new Store();
  const contacts = new ContactsService(store);
  const wallet = new WalletService(store, RATES, { freeServicePerMonth: 0 });
  let dispatchGate: Promise<void> | null = null;
  let dispatches = 0;
  const fetchFn: FetchLike = async () => {
    dispatches += 1;
    const n = dispatches;
    if (dispatchGate) await dispatchGate;
    return { status: 200, json: async () => ({ messages: [{ id: `wamid.race${n}` }] }) };
  };
  const sender = new MetaSendService(store, contacts, wallet, {
    clientFactory: () => new MetaClient({
      accessToken: 'audit-qa-token', phoneNumberId: '12345', fetchFn,
    }),
  });
  const tenantId = store.id();
  const projectId = store.id();
  store.tenants.set(tenantId, {
    id: tenantId, name: 'Audit QA', plan: 'growth', createdAt: store.now(),
  });
  store.projects.set(projectId, {
    id: projectId, tenantId, name: 'Audit QA Project', package: 'growth',
    wabaId: '999', phoneNumberId: '12345', displayName: null, displayPhone: null,
    quality: 'green', messagingLimit: 1000, kycStatus: 'verified', createdAt: store.now(),
  });
  wallet.creditApprovedOrder(tenantId, projectId, 100_000, `audit-qa-topup-${projectId}`, 'test');
  const template = {
    id: store.id(), tenantId, projectId, name: 'audit_offer', category: 'marketing' as const,
    language: 'en', body: 'Offer', status: 'approved' as const,
    createdAt: store.now(), updatedAt: store.now(),
  };
  store.templates.set(template.id, template);
  const queue = new GatedQueue(opts.autoProcess ?? true);
  const campaigns = new CampaignsService(store, contacts, sender, wallet, queue, RATES);
  queue.process('campaign.send', (data) => campaigns.processRecipient(data));

  const addContact = (waId: string) =>
    contacts.createContact(tenantId, { projectId, waId, tags: ['race'] });
  const makeCampaign = (scheduledAt?: string) => campaigns.createCampaign(tenantId, {
    projectId, templateId: template.id, name: 'Race probe', audienceTag: 'race', scheduledAt,
  });
  const makeRecipient = (campaignId: string, contactId: string) => {
    const recipient = {
      id: store.id(), tenantId, campaignId, contactId,
      messageId: null, status: 'queued' as const, costPaise: 0, error: null,
      params: [] as string[], createdAt: store.now(), updatedAt: store.now(),
    };
    store.campaignRecipients.set(recipient.id, recipient);
    return recipient;
  };
  return {
    store, contacts, wallet, campaigns, queue, tenantId, projectId, template,
    addContact, makeCampaign, makeRecipient,
    get dispatches() { return dispatches; },
    gateDispatch() {
      let release!: () => void;
      dispatchGate = new Promise<void>((r) => { release = r; });
      return () => { dispatchGate = null; release(); };
    },
  };
}

const tick = () => new Promise<void>((r) => setImmediate(r));

test('Q5 duplicate processRecipient delivery: exactly one dispatch + debit', async () => {
  const f = fixture();
  const contact = f.addContact('919000003001');
  const campaign = f.makeCampaign();
  campaign.status = 'sending';
  const recipient = f.makeRecipient(campaign.id, contact.id);
  const before = f.wallet.balancePaise(f.projectId);
  const release = f.gateDispatch();

  const first = f.campaigns.processRecipient({ tenantId: f.tenantId, recipientId: recipient.id });
  await tick();
  assert.equal(recipient.status, 'sending');
  await f.campaigns.processRecipient({ tenantId: f.tenantId, recipientId: recipient.id });
  release();
  await first;

  assert.equal(f.dispatches, 1);
  assert.equal(recipient.status, 'sent');
  assert.equal(f.wallet.balancePaise(f.projectId), before - RATES.marketing);
});

test('Q5 pause during in-flight send: in-flight completes, rest wait, resume sends once', async () => {
  const f = fixture();
  const c1 = f.addContact('919000003011');
  const c2 = f.addContact('919000003012');
  const campaign = f.makeCampaign();
  campaign.status = 'sending';
  const r1 = f.makeRecipient(campaign.id, c1.id);
  const r2 = f.makeRecipient(campaign.id, c2.id);
  const before = f.wallet.balancePaise(f.projectId);
  const release = f.gateDispatch();

  const inFlight = f.campaigns.processRecipient({ tenantId: f.tenantId, recipientId: r1.id });
  await tick();
  f.campaigns.pauseCampaign(f.tenantId, campaign.id);
  await f.campaigns.processRecipient({ tenantId: f.tenantId, recipientId: r2.id });
  assert.equal(r2.status, 'queued', 'paused campaign must not dispatch queued recipients');
  release();
  await inFlight;
  assert.equal(r1.status, 'sent');
  assert.equal(f.dispatches, 1);
  assert.equal(f.wallet.balancePaise(f.projectId), before - RATES.marketing);

  await f.campaigns.resumeCampaign(f.tenantId, campaign.id);
  assert.equal(r2.status, 'sent');
  assert.equal(f.dispatches, 2, 'resume dispatched the waiting recipient exactly once');
  assert.equal(f.wallet.balancePaise(f.projectId), before - 2 * RATES.marketing);

  await assert.rejects(() => f.campaigns.resumeCampaign(f.tenantId, campaign.id),
    /only paused can resume/);
  assert.equal(f.dispatches, 2, 'double resume dispatched nothing extra');
});

test('Q5 cancel during in-flight send: queued cancelled, in-flight settles once', async () => {
  const f = fixture();
  const c1 = f.addContact('919000003021');
  const c2 = f.addContact('919000003022');
  const campaign = f.makeCampaign();
  campaign.status = 'sending';
  const r1 = f.makeRecipient(campaign.id, c1.id);
  const r2 = f.makeRecipient(campaign.id, c2.id);
  const before = f.wallet.balancePaise(f.projectId);
  const release = f.gateDispatch();

  const inFlight = f.campaigns.processRecipient({ tenantId: f.tenantId, recipientId: r1.id });
  await tick();
  f.campaigns.cancelCampaign(f.tenantId, campaign.id);
  assert.equal(r2.status, 'cancelled');
  release();
  await inFlight;

  assert.equal(r1.status, 'sent', 'already-dispatched message settles as sent');
  assert.equal(campaign.status, 'cancelled', 'settling must not resurrect a cancelled campaign');
  assert.equal(f.dispatches, 1);
  assert.equal(f.wallet.balancePaise(f.projectId), before - RATES.marketing);
});

test('Q5/A15 cancel during queueing loop stops queueing the rest of the audience', async () => {
  const f = fixture({ autoProcess: false });
  f.addContact('919000003031');
  f.addContact('919000003032');
  f.addContact('919000003033');
  const future = new Date(Date.now() + 3600_000).toISOString();
  const campaign = f.makeCampaign(future);

  let releaseAdd!: () => void;
  f.queue.gateFirstAdd = new Promise<void>((r) => { releaseAdd = r; });
  const sending = f.campaigns.sendCampaign(f.tenantId, campaign.id);
  await tick();
  assert.equal(campaign.status, 'scheduled');
  f.campaigns.cancelCampaign(f.tenantId, campaign.id);
  releaseAdd();
  await sending;

  assert.equal(campaign.status, 'cancelled');
  assert.equal(f.queue.jobs.length, 1,
    'queueing must stop after cancel instead of queueing the whole audience');
  const recipients = [...f.store.campaignRecipients.values()]
    .filter((r) => r.campaignId === campaign.id);
  assert.ok(recipients.every((r) => r.status === 'cancelled'),
    'no recipient is left queued for a cancelled campaign');
  assert.equal(f.dispatches, 0);
});

test('Q5 double sendCampaign concurrently: second rejected, audience queued once', async () => {
  const f = fixture();
  f.addContact('919000003041');
  f.addContact('919000003042');
  const campaign = f.makeCampaign();
  const before = f.wallet.balancePaise(f.projectId);

  let releaseAdd!: () => void;
  f.queue.gateFirstAdd = new Promise<void>((r) => { releaseAdd = r; });
  const first = f.campaigns.sendCampaign(f.tenantId, campaign.id);
  await tick();
  await assert.rejects(() => f.campaigns.sendCampaign(f.tenantId, campaign.id),
    /only draft\/scheduled\/paused can be sent/);
  releaseAdd();
  await first;

  const recipients = [...f.store.campaignRecipients.values()]
    .filter((r) => r.campaignId === campaign.id);
  assert.equal(recipients.length, 2);
  assert.ok(recipients.every((r) => r.status === 'sent'));
  assert.equal(f.dispatches, 2);
  assert.equal(f.wallet.balancePaise(f.projectId), before - 2 * RATES.marketing);
});

test('Q5 double resume concurrently: second rejected, recipients sent once', async () => {
  const f = fixture();
  const c1 = f.addContact('919000003051');
  const c2 = f.addContact('919000003052');
  const campaign = f.makeCampaign();
  campaign.status = 'paused';
  const r1 = f.makeRecipient(campaign.id, c1.id);
  const r2 = f.makeRecipient(campaign.id, c2.id);
  const before = f.wallet.balancePaise(f.projectId);

  let releaseAdd!: () => void;
  f.queue.gateFirstAdd = new Promise<void>((r) => { releaseAdd = r; });
  const first = f.campaigns.resumeCampaign(f.tenantId, campaign.id);
  await tick();
  await assert.rejects(() => f.campaigns.resumeCampaign(f.tenantId, campaign.id),
    /only paused can resume/);
  releaseAdd();
  await first;

  assert.equal(r1.status, 'sent');
  assert.equal(r2.status, 'sent');
  assert.equal(f.dispatches, 2);
  assert.equal(f.wallet.balancePaise(f.projectId), before - 2 * RATES.marketing);
});
