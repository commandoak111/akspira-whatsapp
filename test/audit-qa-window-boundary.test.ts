/**
 * 24h service-window boundary (audit 2027-01-01 test plan + WA-A4):
 * +/-1s of 24h, inbound at the boundary, and the window clock must be
 * the Meta message timestamp — a replayed old inbound must not reopen
 * the window, and an older inbound must not move lastInboundAt backwards.
 * Injected clock for the webhook; fake fetch for sends. No network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { Store } from '../src/store/store.ts';
import { ContactsService } from '../src/modules/contacts.service.ts';
import { WalletService } from '../src/modules/wallet.service.ts';
import {
  MetaSendService, SERVICE_WINDOW_MS, isWithinServiceWindow,
} from '../src/modules/meta-send.service.ts';
import { MetaClient, type FetchLike } from '../src/modules/meta-client.ts';
import { WebhookService } from '../src/modules/webhook.service.ts';
import type { Contact } from '../src/store/types.ts';

const RATES = { service: 10, utility: 12, marketing: 86, authentication: 12 };
const APP_SECRET = 'audit-qa-app-secret';

function contactWith(lastInboundAt: string | null): Contact {
  return {
    id: 'c1', tenantId: 't1', projectId: 'p1', waId: '919000004001', name: null,
    tags: [], attributes: {}, optedIn: true, optedOutAt: null, lastInboundAt,
    flowState: { step: 'idle', data: {} }, createdAt: new Date(0).toISOString(),
  };
}

test('window boundary: 24h-1s inside, exactly 24h and 24h+1s outside', () => {
  const inbound = Date.UTC(2027, 0, 1, 0, 0, 0);
  const contact = contactWith(new Date(inbound).toISOString());
  assert.equal(isWithinServiceWindow(contact, new Date(inbound)), true);
  assert.equal(
    isWithinServiceWindow(contact, new Date(inbound + SERVICE_WINDOW_MS - 1000)), true);
  assert.equal(
    isWithinServiceWindow(contact, new Date(inbound + SERVICE_WINDOW_MS)), false,
    'exactly 24h after the last inbound the window is closed');
  assert.equal(
    isWithinServiceWindow(contact, new Date(inbound + SERVICE_WINDOW_MS + 1000)), false);
  assert.equal(isWithinServiceWindow(contactWith(null), new Date(inbound)), false);
  assert.equal(isWithinServiceWindow(contactWith('not-a-date'), new Date(inbound)), false);
});

function fixture(fetchBehaviour: () => { status: number; body: unknown }) {
  const store = new Store();
  const contacts = new ContactsService(store);
  const wallet = new WalletService(store, RATES, { freeServicePerMonth: 0 });
  let fetches = 0;
  const fetchFn: FetchLike = async () => {
    fetches += 1;
    const b = fetchBehaviour();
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
  const contact = contacts.createContact(tenantId, { projectId, waId: '919000004001' });
  return {
    store, contacts, wallet, sender, tenantId, projectId, contact,
    get fetches() { return fetches; },
  };
}

test('sendText just inside the window dispatches and debits', async () => {
  const f = fixture(() => ({ status: 200, body: { messages: [{ id: 'wamid.win1' }] } }));
  f.contact.lastInboundAt = new Date(Date.now() - SERVICE_WINDOW_MS + 60_000).toISOString();
  const before = f.wallet.balancePaise(f.projectId);
  const out = await f.sender.sendText(f.contact, 'Vanakkam');
  assert.equal(out.mock, false);
  assert.equal(f.fetches, 1);
  assert.equal(f.wallet.balancePaise(f.projectId), before - RATES.service);
});

test('sendText just outside the window is blocked before debit or dispatch', async () => {
  const f = fixture(() => ({ status: 200, body: { messages: [{ id: 'wamid.win2' }] } }));
  f.contact.lastInboundAt = new Date(Date.now() - SERVICE_WINDOW_MS - 1000).toISOString();
  const before = f.wallet.balancePaise(f.projectId);
  await assert.rejects(() => f.sender.sendText(f.contact, 'Vanakkam'),
    (e: unknown) => (e as { code?: string }).code === 'template_required');
  assert.equal(f.fetches, 0);
  assert.equal(f.wallet.balancePaise(f.projectId), before);
});

test('queued send crossing the boundary: Meta window_closed refunds the debit', async () => {
  const f = fixture(() => ({
    status: 400, body: { error: { code: 131047, message: 're-engagement required' } },
  }));
  f.contact.lastInboundAt = new Date(Date.now() - SERVICE_WINDOW_MS + 60_000).toISOString();
  const before = f.wallet.balancePaise(f.projectId);
  await assert.rejects(() => f.sender.sendText(f.contact, 'Vanakkam'),
    (e: unknown) => (e as { code?: string }).code === 'meta_window_closed');
  assert.equal(f.wallet.balancePaise(f.projectId), before, 'window_closed send is refunded');
});

/** Webhook fixture with a stub flow and an injected clock. */
function webhookFixture(nowMs: number) {
  const store = new Store();
  const contacts = new ContactsService(store);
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
  const flow = { handleInbound: async () => ({ replies: [] }) };
  const webhook = new WebhookService(
    store, contacts, flow as never, 'verify-token', APP_SECRET,
    { maxEventAgeSeconds: 7 * 24 * 3600, nowFn: () => nowMs });
  const deliver = async (messageId: string, from: string, timestampSec: number) => {
    const raw = JSON.stringify({
      entry: [{
        id: '999',
        changes: [{
          field: 'messages',
          value: {
            metadata: { phone_number_id: '12345' },
            messages: [{
              from, id: messageId, type: 'text',
              text: { body: 'hi' }, timestamp: String(timestampSec),
            }],
          },
        }],
      }],
    });
    const signature = `sha256=${createHmac('sha256', APP_SECRET).update(raw).digest('hex')}`;
    return webhook.handleEvent(raw, signature);
  };
  return { store, contacts, tenantId, projectId, deliver };
}

test('A4 fresh inbound sets lastInboundAt from the message timestamp', async () => {
  const nowMs = Date.UTC(2027, 0, 2, 12, 0, 0);
  const f = webhookFixture(nowMs);
  const messageTsSec = Math.floor(nowMs / 1000) - 3600; // sent 1h before receipt
  await f.deliver('wamid.in1', '919000004011', messageTsSec);
  const contact = f.contacts.findByWaId(f.projectId, '919000004011')!;
  assert.equal(contact.lastInboundAt, new Date(messageTsSec * 1000).toISOString(),
    'window clock is the message time, not server receipt time');
});

test('A4 replayed inbound older than 24h does not reopen the window', async () => {
  const nowMs = Date.UTC(2027, 0, 2, 12, 0, 0);
  const f = webhookFixture(nowMs);
  const oldTsSec = Math.floor(nowMs / 1000) - 25 * 3600; // inside 7d replay window
  await f.deliver('wamid.in2', '919000004012', oldTsSec);
  const contact = f.contacts.findByWaId(f.projectId, '919000004012')!;
  assert.equal(contact.lastInboundAt, new Date(oldTsSec * 1000).toISOString(),
    'window clock stays at the old message time, not receipt time');
  assert.equal(isWithinServiceWindow(contact, new Date(nowMs)), false,
    'a 25h-old inbound must not grant a fresh 24h window');
});

test('A4 older inbound never moves lastInboundAt backwards', async () => {
  const nowMs = Date.UTC(2027, 0, 2, 12, 0, 0);
  const f = webhookFixture(nowMs);
  const newerSec = Math.floor(nowMs / 1000) - 60;
  const olderSec = Math.floor(nowMs / 1000) - 7200;
  await f.deliver('wamid.in3', '919000004013', newerSec);
  await f.deliver('wamid.in4', '919000004013', olderSec);
  const contact = f.contacts.findByWaId(f.projectId, '919000004013')!;
  assert.equal(contact.lastInboundAt, new Date(newerSec * 1000).toISOString());
});
