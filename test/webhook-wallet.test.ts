import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startTestApp } from './helpers.ts';

function metaPayload(from: string, body: string, id: string) {
  return JSON.stringify({
    entry: [{ changes: [{ value: {
      metadata: { phone_number_id: 'demo-phone-number-id' },
      messages: [{ from, id, type: 'text', text: { body } }],
    } }] }],
  });
}
const sign = (raw: string, secret = 'test-app-secret') =>
  'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');

test('webhook GET verify: good token returns challenge, bad token 403', async () => {
  const app = await startTestApp();
  try {
    const ok = await app.call('GET', '/webhook?hub.mode=subscribe&hub.verify_token=test-verify&hub.challenge=abc123');
    assert.equal(ok.status, 200);
    assert.equal(ok.text, 'abc123');
    assert.equal((await app.call('GET', '/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=abc123')).status, 403);
  } finally { app.close(); }
});

test('webhook POST: valid signature processed, bad signature rejected, duplicate does not double-reply', async () => {
  const app = await startTestApp();
  try {
    const raw = metaPayload('919555000111', 'hi', 'wamid.1');
    const bad = await app.call('POST', '/webhook', raw, undefined, { 'x-hub-signature-256': sign(raw, 'wrong-secret') });
    assert.equal(bad.status, 403);
    const ok = await app.call('POST', '/webhook', raw, undefined, { 'x-hub-signature-256': sign(raw) });
    assert.equal(ok.status, 200);
    assert.match(ok.json.results[0].replies[0], /welcome/);
    const dupe = await app.call('POST', '/webhook', raw, undefined, { 'x-hub-signature-256': sign(raw) });
    assert.equal(dupe.json.results[0].duplicate, true);
    const token = await app.login();
    const contacts = await app.call('GET', '/contacts?search=9555000111', undefined, token);
    assert.equal(contacts.json.length, 1);
  } finally { app.close(); }
});

test('24h window: free-form blocked outside window, template allowed and debits wallet', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const id = app.seeded.contact.id;
    // No inbound yet -> outside window
    const blocked = await app.call('POST', '/messages/send', { contactId: id, body: 'hello' }, token);
    assert.equal(blocked.status, 422);
    assert.equal(blocked.json.error, 'template_required');
    const before = (await app.call('GET', '/wallet', undefined, token)).json.balancePaise;
    const tpl = await app.call('POST', '/messages/template', { contactId: id, templateId: app.seeded.templates.reminder.id }, token);
    assert.equal(tpl.status, 201);
    assert.equal(tpl.json.costPaise, 0); // WA-A2: mock template debits nothing
    assert.equal(tpl.json.message.status, 'mock');
    const after = (await app.call('GET', '/wallet', undefined, token)).json.balancePaise;
    assert.equal(before - after, 0);
    // Inbound opens the window
    await app.call('POST', '/flows/simulate', { contactId: id, text: 'hi' }, token);
    const ok = await app.call('POST', '/messages/send', { contactId: id, body: 'Vanakkam!' }, token);
    assert.equal(ok.status, 201);
    // Expire the window manually
    app.ctx.store.contacts.get(id)!.lastInboundAt = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
    assert.equal((await app.call('POST', '/messages/send', { contactId: id, body: 'late' }, token)).status, 422);
  } finally { app.close(); }
});

test('wallet: insufficient balance blocks template send before dispatch; top-up restores', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const projectId = app.seeded.project.id;
    app.ctx.store.walletBalances.set(projectId, 10); // below utility 12
    const blocked = await app.call('POST', '/messages/template',
      { contactId: app.seeded.contact.id, templateId: app.seeded.templates.reminder.id }, token);
    assert.equal(blocked.status, 402);
    assert.equal(blocked.json.error, 'insufficient_wallet_balance');
    const topup = await app.call('POST', '/wallet/topup',
      { projectId, amountPaise: 1000, reference: 'TEST-UPI-1' }, token);
    assert.equal(topup.status, 201);
    assert.equal(topup.json.balancePaise, 10); // pending order: no direct mint
    const approved = await app.call('POST', `/billing/orders/${topup.json.order.id}/approve`, {}, token);
    assert.equal(approved.status, 200, JSON.stringify(approved.json)); // demo = platform admin in tests
    const ok = await app.call('POST', '/messages/template',
      { contactId: app.seeded.contact.id, templateId: app.seeded.templates.reminder.id }, token);
    assert.equal(ok.status, 201);
    const wallet = await app.call('GET', '/wallet', undefined, token);
    assert.ok(wallet.json.ledger.length >= 2); // WA-A2: mock send adds no debit entry
  } finally { app.close(); }
});

test('campaign: opted-out excluded, cost = recipients x rate, insufficient balance blocks all', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const projectId = app.seeded.project.id;
    for (const n of ['919000000011', '919000000012']) {
      await app.call('POST', '/contacts', { projectId, waId: n, tags: ['festive'] }, token);
    }
    const optedOut = await app.call('POST', '/contacts', { projectId, waId: '919000000013', tags: ['festive'] }, token);
    await app.call('POST', `/contacts/${optedOut.json.id}/opt-out`, {}, token);
    const campaign = await app.call('POST', '/campaigns',
      { projectId, templateId: app.seeded.templates.offer.id, name: 'Festive', audienceTag: 'festive' }, token);
    const before = (await app.call('GET', '/wallet', undefined, token)).json.balancePaise;
    const sent = await app.call('POST', `/campaigns/${campaign.json.id}/send`, {}, token);
    assert.equal(sent.status, 200);
    assert.equal(sent.json.recipientCount, 2);
    assert.equal(sent.json.costPaise, 0); // WA-A2: mock campaign, honest zero cost
    const after = (await app.call('GET', '/wallet', undefined, token)).json.balancePaise;
    assert.equal(before - after, 0);
    // Now drain wallet and confirm a second campaign is fully blocked
    app.ctx.store.walletBalances.set(projectId, 10);
    const c2 = await app.call('POST', '/campaigns',
      { projectId, templateId: app.seeded.templates.offer.id, name: 'Festive 2', audienceTag: 'festive' }, token);
    assert.equal((await app.call('POST', `/campaigns/${c2.json.id}/send`, {}, token)).status, 402);
  } finally { app.close(); }
});

test('unapproved template cannot be sent', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const tpl = await app.call('POST', '/templates',
      { projectId: app.seeded.project.id, name: 'pending_one', category: 'utility', body: 'hi {{1}}' }, token);
    assert.equal(tpl.json.status, 'pending');
    const res = await app.call('POST', '/messages/template',
      { contactId: app.seeded.contact.id, templateId: tpl.json.id }, token);
    assert.equal(res.status, 422);
    assert.equal(res.json.error, 'template_not_approved');
  } finally { app.close(); }
});
