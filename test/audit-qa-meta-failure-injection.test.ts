/**
 * WA-Q4 / WA-A6 (audit 2027-01-01): Meta failure injection through
 * send + campaign + wallet.
 *
 * Intended post-fix policy (written against it; see report for which of
 * these fail on the unfixed code):
 * - Definite not-sent (4xx incl. 429): refund exactly once; 429 stays
 *   retryable so the queue retries, other 4xx are permanent.
 * - Unknown outcome (timeout / connection reset / 5xx / 200 without a
 *   message id): Meta may have accepted the message, so the debit is
 *   KEPT, the message is recorded 'unknown' (never 'sent', never
 *   auto-retried), and campaign recipients are not re-queued.
 * Minimal env only; fetch is a fake, no network, no real Meta.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store/store.ts';
import { ContactsService } from '../src/modules/contacts.service.ts';
import { WalletService } from '../src/modules/wallet.service.ts';
import { MetaSendService } from '../src/modules/meta-send.service.ts';
import { CampaignsService } from '../src/modules/campaigns.service.ts';
import { MetaClient, type FetchLike } from '../src/modules/meta-client.ts';
import { InMemoryQueue } from '../src/modules/queue.service.ts';

const RATES = { service: 10, utility: 12, marketing: 86, authentication: 12 };
const MARKETING_COST = RATES.marketing;

type FetchBehaviour =
  | { status: number; body: unknown }
  | { throw: Error };

function fixture(behaviour: () => FetchBehaviour) {
  const store = new Store();
  const contacts = new ContactsService(store);
  const wallet = new WalletService(store, RATES, { freeServicePerMonth: 0 });
  const calls: string[] = [];
  const fetchFn: FetchLike = async (url) => {
    calls.push(url);
    const b = behaviour();
    if ('throw' in b) throw b.throw;
    return { status: b.status, json: async () => b.body };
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
    language: 'en', body: 'Offer for {{1}}', status: 'approved' as const,
    createdAt: store.now(), updatedAt: store.now(),
  };
  store.templates.set(template.id, template);
  const contact = contacts.createContact(tenantId, { projectId, waId: '919000002001' });
  const queue = new InMemoryQueue();
  const campaigns = new CampaignsService(store, contacts, sender, wallet, queue, RATES);
  queue.process('campaign.send', (data) => campaigns.processRecipient(data));
  return { store, contacts, wallet, sender, campaigns, tenantId, projectId, template, contact, calls };
}

function refunds(f: ReturnType<typeof fixture>): number {
  return f.store.walletLedger.filter(
    (e) => e.category === 'adjustment' && e.amountPaise > 0).length;
}
function lastMessage(f: ReturnType<typeof fixture>) {
  return [...f.store.messages.values()].at(-1);
}
function errorCode(e: unknown): string {
  return (e as { code?: string })?.code || '';
}

test('Q4 429 rate-limit: retryable, refunded exactly once, message failed', async () => {
  const f = fixture(() => ({
    status: 429, body: { error: { code: 131056, message: 'pair rate limit' } },
  }));
  const before = f.wallet.balancePaise(f.projectId);
  await assert.rejects(
    () => f.sender.sendTemplate(f.contact, f.template, undefined, ['Priya']),
    (e: unknown) => errorCode(e) === 'meta_retryable');
  assert.equal(f.wallet.balancePaise(f.projectId), before);
  assert.equal(refunds(f), 1);
  assert.equal(lastMessage(f)?.status, 'failed');
  assert.equal(lastMessage(f)?.errorCode, '131056');
});

test('Q4 400 invalid number: permanent, refunded exactly once', async () => {
  const f = fixture(() => ({
    status: 400, body: { error: { code: 131026, message: 'undeliverable' } },
  }));
  const before = f.wallet.balancePaise(f.projectId);
  await assert.rejects(
    () => f.sender.sendTemplate(f.contact, f.template, undefined, ['Priya']),
    (e: unknown) => errorCode(e) === 'meta_invalid_number');
  assert.equal(f.wallet.balancePaise(f.projectId), before);
  assert.equal(refunds(f), 1);
  assert.equal(lastMessage(f)?.status, 'failed');
});

test('Q4/A6 500 from Meta: unknown outcome, debit kept, not auto-retryable', async () => {
  const f = fixture(() => ({ status: 500, body: { error: { message: 'internal' } } }));
  const before = f.wallet.balancePaise(f.projectId);
  await assert.rejects(
    () => f.sender.sendTemplate(f.contact, f.template, undefined, ['Priya']),
    (e: unknown) => errorCode(e) !== 'meta_retryable');
  assert.equal(f.wallet.balancePaise(f.projectId), before - MARKETING_COST,
    'unknown outcome must keep the debit (Meta may have accepted)');
  assert.equal(refunds(f), 0);
  assert.equal(lastMessage(f)?.status, 'unknown');
});

test('Q4/A6 timeout after accept: unknown, debit kept, no duplicate on retry path', async () => {
  const timeout = new Error('The operation was aborted due to timeout');
  timeout.name = 'TimeoutError';
  const f = fixture(() => ({ throw: timeout }));
  const before = f.wallet.balancePaise(f.projectId);
  await assert.rejects(
    () => f.sender.sendTemplate(f.contact, f.template, undefined, ['Priya']),
    (e: unknown) => errorCode(e) !== 'meta_retryable');
  assert.equal(f.calls.length, 1, 'exactly one dispatch attempt');
  assert.equal(f.wallet.balancePaise(f.projectId), before - MARKETING_COST);
  assert.equal(refunds(f), 0);
  assert.equal(lastMessage(f)?.status, 'unknown');
});

test('Q4/A6 ECONNRESET mid-send: not marked sent, unknown, debit kept', async () => {
  const reset = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
  const f = fixture(() => ({ throw: reset }));
  const before = f.wallet.balancePaise(f.projectId);
  await assert.rejects(
    () => f.sender.sendTemplate(f.contact, f.template, undefined, ['Priya']),
    (e: unknown) => errorCode(e) !== 'meta_retryable');
  assert.equal(f.wallet.balancePaise(f.projectId), before - MARKETING_COST);
  assert.notEqual(lastMessage(f)?.status, 'sent');
  assert.equal(lastMessage(f)?.status, 'unknown');
});

test('Q4/A6 HTTP 200 without message id: unknown outcome, debit kept', async () => {
  const f = fixture(() => ({ status: 200, body: { messages: [] } }));
  const before = f.wallet.balancePaise(f.projectId);
  await assert.rejects(
    () => f.sender.sendTemplate(f.contact, f.template, undefined, ['Priya']),
    (e: unknown) => errorCode(e) !== 'meta_retryable');
  assert.equal(f.wallet.balancePaise(f.projectId), before - MARKETING_COST);
  assert.equal(lastMessage(f)?.status, 'unknown');
});

test('Q4 campaign 429: recipient re-queued, refund once, retry debits once net', async () => {
  let attempt = 0;
  const f = fixture(() => {
    attempt += 1;
    return attempt === 1
      ? { status: 429, body: { error: { code: 130429, message: 'throughput limit' } } }
      : { status: 200, body: { messages: [{ id: 'wamid.auditqa1' }] } };
  });
  const campaign = f.campaigns.createCampaign(f.tenantId, {
    projectId: f.projectId, templateId: f.template.id, name: 'Retry probe',
  });
  campaign.status = 'sending';
  const recipient = {
    id: f.store.id(), tenantId: f.tenantId, campaignId: campaign.id,
    contactId: f.contact.id, messageId: null, status: 'queued' as const,
    costPaise: 0, error: null, params: ['Priya'],
    createdAt: f.store.now(), updatedAt: f.store.now(),
  };
  f.store.campaignRecipients.set(recipient.id, recipient);
  const before = f.wallet.balancePaise(f.projectId);

  await assert.rejects(
    () => f.campaigns.processRecipient({ tenantId: f.tenantId, recipientId: recipient.id }),
    (e: unknown) => errorCode(e) === 'meta_retryable');
  assert.equal(recipient.status, 'queued', 'retryable failure returns recipient to queue');
  assert.equal(f.wallet.balancePaise(f.projectId), before, 'first attempt refunded');
  assert.equal(refunds(f), 1);

  await f.campaigns.processRecipient({ tenantId: f.tenantId, recipientId: recipient.id });
  assert.equal(recipient.status, 'sent');
  assert.equal(recipient.costPaise, MARKETING_COST);
  assert.equal(f.wallet.balancePaise(f.projectId), before - MARKETING_COST,
    'two dispatches, exactly one net debit');
  assert.equal(f.calls.length, 2);
});

test('Q4/A6 campaign timeout: recipient not re-queued for auto-retry, debit kept', async () => {
  const timeout = new Error('The operation was aborted due to timeout');
  timeout.name = 'TimeoutError';
  const f = fixture(() => ({ throw: timeout }));
  const campaign = f.campaigns.createCampaign(f.tenantId, {
    projectId: f.projectId, templateId: f.template.id, name: 'Unknown probe',
  });
  campaign.status = 'sending';
  const recipient = {
    id: f.store.id(), tenantId: f.tenantId, campaignId: campaign.id,
    contactId: f.contact.id, messageId: null, status: 'queued' as const,
    costPaise: 0, error: null, params: ['Priya'],
    createdAt: f.store.now(), updatedAt: f.store.now(),
  };
  f.store.campaignRecipients.set(recipient.id, recipient);
  const before = f.wallet.balancePaise(f.projectId);

  // May resolve or throw a non-retryable error; must not throw meta_retryable
  // (the queue would redispatch and double-message the customer).
  await f.campaigns.processRecipient({ tenantId: f.tenantId, recipientId: recipient.id })
    .catch((e: unknown) => {
      assert.notEqual(errorCode(e), 'meta_retryable');
    });
  assert.notEqual(recipient.status, 'queued', 'unknown outcome must not auto-retry');
  assert.equal(f.wallet.balancePaise(f.projectId), before - MARKETING_COST);
  assert.equal(refunds(f), 0);
});
