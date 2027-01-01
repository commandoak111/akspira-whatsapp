import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startTestApp } from './helpers.ts';
import { hashPassword } from '../src/core/password.ts';
import { dayInTimezone } from '../src/modules/reports.service.ts';

const sign = (raw: string, secret = 'test-app-secret') =>
  'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');

test('pilot: teammate invite create -> accept -> login role; revoke + reuse blocked', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login(); // demo tenant is Growth (3 users)
    const inv = await app.call('POST', '/users/invites',
      { email: 'Staff@Example.com', role: 'agent' }, token);
    assert.equal(inv.status, 201, JSON.stringify(inv.json));
    assert.equal(inv.json.invite.email, 'staff@example.com');
    assert.equal(inv.json.invite.status, 'pending');
    assert.ok(inv.json.inviteToken, 'token shown once to creating admin');
    // Duplicate pending invite blocked.
    assert.equal((await app.call('POST', '/users/invites',
      { email: 'staff@example.com', role: 'agent' }, token)).status, 409);
    // Wrong email cannot accept.
    assert.equal((await app.call('POST', '/auth/invites/accept',
      { token: inv.json.inviteToken, email: 'other@example.com', password: 'staff-password' })).status, 400);
    const accepted = await app.call('POST', '/auth/invites/accept',
      { token: inv.json.inviteToken, email: 'staff@example.com', password: 'staff-password' });
    assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
    assert.equal(accepted.json.user.role, 'agent');
    assert.equal(accepted.json.user.tenantId, app.seeded.tenant.id);
    // Single use: replaying the token fails.
    assert.equal((await app.call('POST', '/auth/invites/accept',
      { token: inv.json.inviteToken, password: 'staff-password' })).status, 401);
    // New teammate can login.
    const login = await app.call('POST', '/auth/login',
      { email: 'staff@example.com', password: 'staff-password' });
    assert.equal(login.status, 200);
    // Revoke flow.
    const inv2 = await app.call('POST', '/users/invites',
      { email: 'second@example.com', role: 'admin' }, token);
    assert.equal(inv2.status, 201);
    const revoked = await app.call('POST',
      `/users/invites/${inv2.json.invite.id}/revoke`, {}, token);
    assert.equal(revoked.json.status, 'revoked');
    assert.equal((await app.call('POST', '/auth/invites/accept',
      { token: inv2.json.inviteToken, password: 'second-password' })).status, 401);
    // Agent cannot invite or list invites.
    const agentToken = login.json.token as string;
    assert.equal((await app.call('POST', '/users/invites',
      { email: 'third@example.com', role: 'agent' }, agentToken)).status, 403);
    assert.equal((await app.call('GET', '/users/invites', undefined, agentToken)).status, 403);
  } finally { app.close(); }
});

test('pilot: invite quota counts pending invites (starter = 3 users)', async () => {
  const app = await startTestApp();
  try {
    const reg = await app.call('POST', '/auth/register',
      { tenantName: 'Solo Clinic', email: 'solo@example.com', password: 'solo-password' });
    const token = reg.json.token as string; // Starter trial, users quota 3 (owner + 2)
    assert.equal((await app.call('POST', '/users/invites', { email: 'h1@example.com', role: 'agent' }, token)).status, 201);
    assert.equal((await app.call('POST', '/users/invites', { email: 'h2@example.com', role: 'agent' }, token)).status, 201);
    const inv = await app.call('POST', '/users/invites',
      { email: 'helper@example.com', role: 'agent' }, token);
    assert.equal(inv.status, 402);
    assert.equal(inv.json.error, 'plan_quota_exceeded');
  } finally { app.close(); }
});

test('pilot: agent campaigns read-only (create/preview/recipients blocked)', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const created = await app.call('POST', '/campaigns', {
      projectId: app.seeded.project.id, templateId: app.seeded.templates.offer.id,
      name: 'Festive', params: ['{{name}}'],
    }, token);
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const agentId = app.ctx.store.id();
    app.ctx.store.users.set(agentId, {
      id: agentId, tenantId: app.seeded.tenant.id, email: 'agent2@akspira.local',
      passwordHash: hashPassword('agent-password'), role: 'agent', createdAt: app.ctx.store.now(),
    });
    const agent = (await app.call('POST', '/auth/login',
      { email: 'agent2@akspira.local', password: 'agent-password' })).json.token as string;
    assert.equal((await app.call('GET', '/campaigns', undefined, agent)).status, 200);
    assert.equal((await app.call('POST', '/campaigns', {
      projectId: app.seeded.project.id, templateId: app.seeded.templates.offer.id, name: 'Nope',
    }, agent)).status, 403);
    assert.equal((await app.call('GET', `/campaigns/${created.json.id}/preview`, undefined, agent)).status, 403);
    assert.equal((await app.call('GET', `/campaigns/${created.json.id}/recipients`, undefined, agent)).status, 403);
    assert.equal((await app.call('POST', `/campaigns/${created.json.id}/send`, {}, agent)).status, 403);
  } finally { app.close(); }
});

test('pilot: template send from inbox outside 24h window pauses bot', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const contact = app.seeded.contact;
    contact.lastInboundAt = new Date(Date.now() - 48 * 3600_000).toISOString(); // window closed
    const conv = app.ctx.contacts.conversationFor(contact);
    // Free-form reply is blocked outside the window...
    const reply = await app.call('POST', `/conversations/${conv.id}/reply`,
      { body: 'hello?' }, token);
    assert.equal(reply.json.error, 'template_required');
    // ...but an approved template from the inbox works.
    const sent = await app.call('POST', `/conversations/${conv.id}/template`, {
      templateId: app.seeded.templates.reminder.id,
      params: ['Demo Customer', 'Akspira Dental Care', 'tomorrow 11 AM'],
    }, token);
    assert.equal(sent.status, 201, JSON.stringify(sent.json));
    assert.equal(sent.json.conversation.botPaused, true);
    assert.equal(sent.json.conversation.windowOpen, false);
    assert.ok(sent.json.message.body.includes('Demo Customer'));
    assert.equal(sent.json.message.templateId, app.seeded.templates.reminder.id);
    // Pending template cannot be sent from inbox.
    const pending = await app.call('POST', `/conversations/${conv.id}/template`, {
      templateId: app.seeded.templates.confirmation.id, params: ['x'],
    }, token);
    assert.equal(pending.json.error, 'template_not_approved');
  } finally { app.close(); }
});

test('pilot: failed-message retry centre lists, retries template, keeps audit original', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const contact = app.seeded.contact;
    const conv = app.ctx.contacts.conversationFor(contact);
    const failed = app.ctx.contacts.recordMessage({
      tenantId: app.seeded.tenant.id, projectId: app.seeded.project.id,
      conversationId: conv.id, contactId: contact.id, direction: 'out', type: 'template',
      body: 'Reminder for Demo Customer', category: 'utility', status: 'failed',
      metaMessageId: null, errorCode: '131047', errorMessage: 'Re-engagement message',
      templateId: app.seeded.templates.reminder.id,
      templateParams: ['Demo Customer', 'Akspira Dental Care', 'tomorrow 11 AM'],
    });
    const list = await app.call('GET', '/messages/failed', undefined, token);
    assert.equal(list.status, 200);
    assert.equal(list.json.length, 1);
    assert.equal(list.json[0].retryable, true);
    const retried = await app.call('POST', `/messages/${failed.id}/retry`, {}, token);
    assert.equal(retried.status, 201, JSON.stringify(retried.json));
    assert.equal(retried.json.message.status, 'mock'); // WA-A2 mock retry
    assert.equal(retried.json.message.retryOfId, failed.id);
    assert.equal(retried.json.retryCount, 1);
    // Original remains failed history with retry metadata.
    const original = app.ctx.store.messages.get(failed.id)!;
    assert.equal(original.status, 'failed');
    assert.equal(original.retryCount, 1);
    // Non-failed cannot be retried; cross-tenant is 404.
    assert.equal((await app.call('POST', `/messages/${retried.json.message.id}/retry`, {}, token)).status, 400);
    const other = await app.call('POST', '/auth/register',
      { tenantName: 'Other', email: 'other2@example.com', password: 'other-password' });
    assert.equal((await app.call('POST', `/messages/${failed.id}/retry`, {}, other.json.token)).status, 404);
    assert.equal((await app.call('GET', '/messages/failed', undefined, other.json.token)).json.length, 0);
  } finally { app.close(); }
});

test('pilot: campaign recipient retry re-queues failed recipient', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const created = await app.call('POST', '/campaigns', {
      projectId: app.seeded.project.id, templateId: app.seeded.templates.offer.id,
      name: 'Retry offer', params: ['{{name}}', 'Akspira Dental Care', '20% off'],
    }, token);
    const campaignId = created.json.id as string;
    const recipient = {
      id: app.ctx.store.id(), tenantId: app.seeded.tenant.id, campaignId,
      contactId: app.seeded.contact.id, messageId: null, status: 'failed' as const,
      costPaise: 0, error: 'Meta timeout', params: ['Demo Customer', 'Akspira Dental Care', '20% off'],
      createdAt: app.ctx.store.now(), updatedAt: app.ctx.store.now(),
    };
    app.ctx.store.campaignRecipients.set(recipient.id, recipient);
    const retried = await app.call('POST',
      `/campaigns/${campaignId}/recipients/${recipient.id}/retry`, {}, token);
    assert.equal(retried.status, 200, JSON.stringify(retried.json));
    assert.equal(retried.json.status, 'mock'); // WA-A2 mock dispatch drains inline
    assert.ok(retried.json.messageId);
    // Sent recipient cannot be retried again.
    assert.equal((await app.call('POST',
      `/campaigns/${campaignId}/recipients/${recipient.id}/retry`, {}, token)).status, 400);
  } finally { app.close(); }
});

test('pilot: IST report day buckets + CSV export (admin only)', async () => {
  assert.equal(dayInTimezone('2026-01-01T19:00:00.000Z', 'Asia/Kolkata'), '2026-01-02');
  assert.equal(dayInTimezone('2026-01-01T19:00:00.000Z', 'UTC'), '2026-01-01');
  const app = await startTestApp();
  try {
    const token = await app.login();
    const contact = app.seeded.contact;
    const conv = app.ctx.contacts.conversationFor(contact);
    const msg = app.ctx.contacts.recordMessage({
      tenantId: app.seeded.tenant.id, projectId: app.seeded.project.id,
      conversationId: conv.id, contactId: contact.id, direction: 'in', type: 'text',
      body: 'late night enquiry', category: 'service', status: 'received', metaMessageId: 'wamid.ist',
    });
    msg.createdAt = '2026-01-01T19:00:00.000Z'; // 2026-01-02 00:30 IST
    const summary = await app.call('GET', '/reports/summary', undefined, token);
    assert.equal(summary.json.range.timezone, 'Asia/Kolkata');
    assert.equal(summary.json.messages.byDay['2026-01-02']?.inbound, 1);
    assert.equal(summary.json.messages.byDay['2026-01-01'], undefined);
    const csv = await app.call('GET', '/reports/export.csv', undefined, token);
    assert.equal(csv.status, 200);
    assert.ok(csv.text.includes('meta,timezone,Asia/Kolkata'));
    assert.ok(csv.text.includes('day,2026-01-02'));
    assert.ok(csv.text.includes('reconciliationDifferencePaise'));
  } finally { app.close(); }
});

test('pilot: quality webhook updates project + alerts wire into dashboard/billing', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    app.seeded.project.phoneNumberId = '1234567890';
    app.seeded.project.wabaId = 'waba-1';
    const payload = JSON.stringify({
      entry: [{
        id: 'waba-1',
        changes: [{
          field: 'phone_number_quality_update',
          value: {
            metadata: { phone_number_id: '1234567890' },
            quality_rating: 'RED', current_limit: 'TIER_250',
          },
        }],
      }],
    });
    const res = await app.call('POST', '/webhook', payload, undefined,
      { 'x-hub-signature-256': sign(payload) });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(app.seeded.project.quality, 'red');
    assert.equal(app.seeded.project.messagingLimit, 250);
    const dash = await app.call('GET', '/dashboard', undefined, token);
    const types = (dash.json.billingAlerts as Array<{ type: string }>).map((a) => a.type);
    assert.ok(types.includes('quality_low'), JSON.stringify(types));
    assert.ok(types.includes('messaging_limit_low'));
    const alerts = await app.call('GET', '/billing/alerts', undefined, token);
    assert.ok((alerts.json as Array<{ type: string }>).some((a) => a.type === 'quality_low'));
  } finally { app.close(); }
});
