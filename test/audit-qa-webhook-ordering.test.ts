/**
 * Webhook ordering (audit 2027-01-01 test plan): status permutations,
 * partial/malformed batches, duplicate interleave, missing-timestamp
 * behaviour pinned, cross-project status isolation.
 * Stub flow + injected clock; signatures computed locally. No network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { Store } from '../src/store/store.ts';
import { ContactsService } from '../src/modules/contacts.service.ts';
import { WebhookService } from '../src/modules/webhook.service.ts';

const APP_SECRET = 'audit-qa-app-secret';
const NOW_MS = Date.UTC(2027, 0, 2, 12, 0, 0);
const NOW_SEC = Math.floor(NOW_MS / 1000);

function fixture() {
  const store = new Store();
  const contacts = new ContactsService(store);
  const tenantId = store.id();
  store.tenants.set(tenantId, {
    id: tenantId, name: 'Audit QA', plan: 'growth', createdAt: store.now(),
  });
  const addProject = (phoneNumberId: string) => {
    const projectId = store.id();
    store.projects.set(projectId, {
      id: projectId, tenantId, name: `Project ${phoneNumberId}`, package: 'growth',
      wabaId: `waba-${phoneNumberId}`, phoneNumberId, displayName: null, displayPhone: null,
      quality: 'green', messagingLimit: 1000, kycStatus: 'verified', createdAt: store.now(),
    });
    return projectId;
  };
  const projectId = addProject('12345');
  const otherProjectId = addProject('67890');
  const flowCalls: string[] = [];
  let failOn: string | null = null;
  const flow = {
    handleInbound: async (_contact: unknown, body: string) => {
      flowCalls.push(body);
      if (failOn && body === failOn) throw new Error('flow boom');
      return { replies: [] };
    },
  };
  const webhook = new WebhookService(
    store, contacts, flow as never, 'verify-token', APP_SECRET,
    { maxEventAgeSeconds: 7 * 24 * 3600, nowFn: () => NOW_MS });

  const deliverRaw = async (payload: unknown) => {
    const raw = JSON.stringify(payload);
    const signature = `sha256=${createHmac('sha256', APP_SECRET).update(raw).digest('hex')}`;
    return webhook.handleEvent(raw, signature);
  };
  const statusPayload = (
    metaMessageId: string, status: string,
    opts: { phoneNumberId?: string; timestamp?: string } = {},
  ) => ({
    entry: [{
      id: 'waba-12345',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: opts.phoneNumberId || '12345' },
          statuses: [{
            id: metaMessageId, status, recipient_id: '919000005001',
            ...(opts.timestamp === undefined
              ? { timestamp: String(NOW_SEC) }
              : opts.timestamp ? { timestamp: opts.timestamp } : {}),
            ...(status === 'failed'
              ? { errors: [{ code: 131026, title: 'undeliverable' }] } : {}),
          }],
        },
      }],
    }],
  });
  const messagePayload = (
    messages: Array<{ id: string; from: string; body: string; timestamp?: string }>,
    phoneNumberId = '12345',
  ) => ({
    entry: [{
      id: 'waba-12345',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: phoneNumberId },
          messages: messages.map((m) => ({
            from: m.from, id: m.id, type: 'text', text: { body: m.body },
            ...(m.timestamp === undefined ? { timestamp: String(NOW_SEC) } : {}),
          })),
        },
      }],
    }],
  });
  const addOutbound = (metaMessageId: string, ownerProjectId = projectId) => {
    const contact = contacts.createContact(tenantId, {
      projectId: ownerProjectId, waId: `919000005${metaMessageId.length}${store.messages.size}`,
    });
    const conv = contacts.conversationFor(contact);
    return contacts.recordMessage({
      tenantId, projectId: ownerProjectId, conversationId: conv.id, contactId: contact.id,
      direction: 'out', type: 'template', body: 'offer', category: 'marketing',
      status: 'sent', metaMessageId,
    });
  };
  return {
    store, contacts, tenantId, projectId, otherProjectId,
    deliverRaw, statusPayload, messagePayload, addOutbound, flowCalls,
    setFailOn(body: string | null) { failOn = body; },
  };
}

function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)])
      .map((rest) => [item, ...rest]));
}

test('status permutations: sent/delivered/read in any order end at read', async () => {
  for (const order of permutations(['sent', 'delivered', 'read'])) {
    const f = fixture();
    const msg = f.addOutbound('wamid.perm');
    for (const status of order) {
      await f.deliverRaw(f.statusPayload('wamid.perm', status));
    }
    assert.equal(msg.status, 'read', `order ${order.join('>')} must end at read`);
  }
});

test('failed is terminal both ways: no downgrade of delivered, no resurrection', async () => {
  const deliveredFirst = fixture();
  const m1 = deliveredFirst.addOutbound('wamid.f1');
  await deliveredFirst.deliverRaw(deliveredFirst.statusPayload('wamid.f1', 'delivered'));
  await deliveredFirst.deliverRaw(deliveredFirst.statusPayload('wamid.f1', 'failed'));
  assert.equal(m1.status, 'delivered');

  const failedFirst = fixture();
  const m2 = failedFirst.addOutbound('wamid.f2');
  await failedFirst.deliverRaw(failedFirst.statusPayload('wamid.f2', 'failed'));
  await failedFirst.deliverRaw(failedFirst.statusPayload('wamid.f2', 'delivered'));
  await failedFirst.deliverRaw(failedFirst.statusPayload('wamid.f2', 'read'));
  assert.equal(m2.status, 'failed');
  assert.equal(m2.errorCode, '131026');
});

test('duplicate inbound interleaved with statuses: flow runs exactly once', async () => {
  const f = fixture();
  const msg = f.addOutbound('wamid.dup-status');
  const inbound = f.messagePayload([{ id: 'wamid.dup-in', from: '919000005011', body: 'hi' }]);
  await f.deliverRaw(inbound);
  await f.deliverRaw(f.statusPayload('wamid.dup-status', 'delivered'));
  const dup = await f.deliverRaw(inbound);
  await f.deliverRaw(f.statusPayload('wamid.dup-status', 'read'));
  assert.deepEqual(f.flowCalls, ['hi']);
  assert.equal(msg.status, 'read');
  assert.equal(
    (dup.results[0] as { duplicate?: boolean }).duplicate, true);
  const inboundRows = [...f.store.messages.values()]
    .filter((m) => m.direction === 'in' && m.metaMessageId === 'wamid.dup-in');
  assert.equal(inboundRows.length, 1);
});

test('partial batch: poison message does not starve batch-mates, retry completes it', async () => {
  const f = fixture();
  f.setFailOn('boom');
  const payload = f.messagePayload([
    { id: 'wamid.poison', from: '919000005021', body: 'boom' },
    { id: 'wamid.fine', from: '919000005022', body: 'hello' },
  ]);
  await assert.rejects(() => f.deliverRaw(payload), /flow boom/);
  assert.deepEqual(f.flowCalls, ['boom', 'hello'],
    'second message processed despite the first throwing');

  f.setFailOn(null);
  await f.deliverRaw(payload); // Meta retry of the same delivery
  assert.deepEqual(f.flowCalls, ['boom', 'hello', 'boom'],
    'retry reprocesses only the failed message');
  const inboundRows = [...f.store.messages.values()].filter((m) => m.direction === 'in');
  assert.equal(inboundRows.length, 2, 'no duplicate inbound rows after retry');
});

test('malformed/partial entries resolve without creating phantom state', async () => {
  const f = fixture();
  const out = await f.deliverRaw({
    entry: [
      {},
      { id: 'waba-12345', changes: [{}] },
      {
        id: 'waba-12345',
        changes: [{
          field: 'messages',
          value: {
            metadata: { phone_number_id: '12345' },
            statuses: [{ id: 'wamid.unknown', status: 'delivered', timestamp: String(NOW_SEC) }],
          },
        }],
      },
      {
        id: 'waba-unknown',
        changes: [{
          field: 'messages',
          value: {
            metadata: { phone_number_id: '00000' },
            messages: [{
              from: '919000005031', id: 'wamid.stranger', type: 'text',
              text: { body: 'hi' }, timestamp: String(NOW_SEC),
            }],
          },
        }],
      },
    ],
  });
  assert.equal(out.ok, true);
  assert.equal(f.flowCalls.length, 0, 'unknown phone_number_id never reaches the flow');
  assert.equal(
    [...f.store.contacts.values()].some((c) => c.waId === '919000005031'), false,
    'no contact created in the wrong project');
  const statusResult = out.results.find((r) => r.type === 'status');
  assert.equal(statusResult?.matched, false);
});

test('missing timestamp is pinned fail-open (dedupe + monotonic status still bound it)', async () => {
  const f = fixture();
  const msg = f.addOutbound('wamid.nots');
  await f.deliverRaw(f.statusPayload('wamid.nots', 'delivered', { timestamp: '' }));
  assert.equal(msg.status, 'delivered');
  await f.deliverRaw(f.messagePayload(
    [{ id: 'wamid.nots-in', from: '919000005041', body: 'hi', timestamp: '' }]));
  assert.deepEqual(f.flowCalls, ['hi']);
});

test('stale status beyond the replay window is ignored', async () => {
  const f = fixture();
  const msg = f.addOutbound('wamid.stale');
  const staleSec = String(NOW_SEC - 8 * 24 * 3600);
  const out = await f.deliverRaw(
    f.statusPayload('wamid.stale', 'read', { timestamp: staleSec }));
  assert.equal(msg.status, 'sent');
  assert.equal((out.results[0] as { stale?: boolean }).stale, true);
});

test('status delivered to another project does not touch this project message', async () => {
  const f = fixture();
  const msg = f.addOutbound('wamid.cross', f.projectId);
  const out = await f.deliverRaw(f.statusPayload(
    'wamid.cross', 'read', { phoneNumberId: '67890' }));
  assert.equal(msg.status, 'sent');
  assert.equal((out.results[0] as { matched?: boolean }).matched, false);
});
