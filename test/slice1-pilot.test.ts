import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startTestApp } from './helpers.ts';
import { hashPassword } from '../src/core/password.ts';
import { loadConfig } from '../src/config.ts';

const sign = (raw: string, secret = 'test-app-secret') =>
  'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');

async function makeAgent(app: Awaited<ReturnType<typeof startTestApp>>, tenantId: string) {
  const agentId = app.ctx.store.id();
  app.ctx.store.users.set(agentId, {
    id: agentId, tenantId, email: 'agent@akspira.local',
    passwordHash: hashPassword('agent-password'), role: 'agent', createdAt: app.ctx.store.now(),
  });
  const r = await app.call('POST', '/auth/login', { email: 'agent@akspira.local', password: 'agent-password' });
  return r.json.token as string;
}

async function registerTenantB(app: Awaited<ReturnType<typeof startTestApp>>) {
  const r = await app.call('POST', '/auth/register',
    { tenantName: 'Other Clinic', email: 'other@example.com', password: 'other-password' });
  return { token: r.json.token as string, tenantId: r.json.tenant.id as string };
}

test('slice1: agent cannot export contacts, re-opt-in, create template, or simulate', async () => {
  const app = await startTestApp();
  try {
    const agent = await makeAgent(app, app.seeded.tenant.id);
    const contactId = app.seeded.contact.id;
    assert.equal((await app.call('GET', '/contacts/export', undefined, agent)).status, 403);
    assert.equal((await app.call('POST', `/contacts/${contactId}/opt-in`, {}, agent)).status, 403);
    assert.equal((await app.call('POST', '/templates',
      { projectId: app.seeded.project.id, name: 'x', category: 'utility', body: 'hi' }, agent)).status, 403);
    assert.equal((await app.call('POST', '/flows/simulate', { contactId, text: 'hi' }, agent)).status, 403);
    // Agent CAN still work the inbox and honour opt-out.
    assert.equal((await app.call('GET', '/conversations', undefined, agent)).status, 200);
    assert.equal((await app.call('POST', `/contacts/${contactId}/opt-out`, {}, agent)).status, 200);
  } finally { app.close(); }
});

test('slice1: client cannot self-approve a template (status downgraded server-side)', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const r = await app.call('POST', '/templates', {
      projectId: app.seeded.project.id, name: 'self_approved', category: 'marketing',
      body: 'offer!', status: 'approved',
    }, token);
    assert.equal(r.status, 201);
    assert.equal(r.json.status, 'pending');
    // And it cannot be sent until Meta approval lands via submit/sync.
    const send = await app.call('POST', '/messages/template',
      { contactId: app.seeded.contact.id, templateId: r.json.id }, token);
    assert.equal(send.json.error, 'template_not_approved');
  } finally { app.close(); }
});

test('slice1: unknown webhook phone_number_id is ignored, never routed to sole project', async () => {
  const app = await startTestApp();
  try {
    const raw = JSON.stringify({ entry: [{ changes: [{ value: {
      metadata: { phone_number_id: 'someone-elses-number' },
      messages: [{ from: '919000011111', id: 'wamid.unknown1', type: 'text', text: { body: 'hi' } }],
    } }] }] });
    const r = await app.call('POST', '/webhook', raw, undefined, { 'x-hub-signature-256': sign(raw) });
    assert.equal(r.status, 200);
    assert.equal(r.json.results[0].ignored, true);
    const token = await app.login();
    const contacts = await app.call('GET', '/contacts?search=9000011111', undefined, token);
    assert.equal(contacts.json.length, 0); // no contact created in the only project
  } finally { app.close(); }
});

test('slice1: simulator runs in production as dry-run; ALLOW_FLOW_SIMULATE=false disables', async () => {
  assert.equal(loadConfig({ NODE_ENV: 'production' }).allowFlowSimulate, true);
  assert.equal(loadConfig({ NODE_ENV: 'production', ALLOW_FLOW_SIMULATE: 'false' }).allowFlowSimulate, false);
  assert.equal(loadConfig({ NODE_ENV: 'development' }).allowFlowSimulate, true);
  const app = await startTestApp();
  try {
    app.ctx.config.allowFlowSimulate = false; // explicit opt-out
    const token = await app.login();
    const r = await app.call('POST', '/flows/simulate',
      { contactId: app.seeded.contact.id, text: 'hi' }, token);
    assert.equal(r.status, 404);
  } finally { app.close(); }
});

test('slice1: /jobs and inbox are tenant-scoped (cross-tenant = empty/404)', async () => {
  const app = await startTestApp();
  try {
    const tokenA = await app.login();
    // Tenant A activity: inbound + booking creates reminder/review jobs.
    await app.call('POST', '/flows/simulate', { contactId: app.seeded.contact.id, text: 'hi' }, tokenA);
    const convsA = (await app.call('GET', '/conversations', undefined, tokenA)).json;
    assert.equal(convsA.length, 5); // Wave3 seed: 4 demo threads + this simulate
    const jobsA = (await app.call('GET', '/jobs', undefined, tokenA)).json;
    assert.ok(Array.isArray(jobsA));

    const b = await registerTenantB(app);
    const jobsB = (await app.call('GET', '/jobs', undefined, b.token)).json;
    assert.equal(jobsB.length, 0);
    assert.equal((await app.call('GET', '/conversations', undefined, b.token)).json.length, 0);
    const convId = convsA.find((c: any) => c.contactName === 'Demo Customer').id;
    assert.equal((await app.call('GET', `/conversations/${convId}`, undefined, b.token)).status, 404);
    assert.equal((await app.call('GET', `/conversations/${convId}/messages`, undefined, b.token)).status, 404);
    assert.equal((await app.call('PATCH', `/conversations/${convId}`, { status: 'closed' }, b.token)).status, 404);
    assert.equal((await app.call('POST', `/conversations/${convId}/reply`, { body: 'hi' }, b.token)).status, 404);
    assert.equal((await app.call('POST', `/conversations/${convId}/handoff`, { paused: true }, b.token)).status, 404);
    // Jobs payload must not carry raw data blobs.
    for (const j of jobsA) assert.equal('data' in j, false);
  } finally { app.close(); }
});

test('slice1: inbox unread, assign, human reply pauses bot, resume, close/reopen', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const contactId = app.seeded.contact.id;
    await app.call('POST', '/flows/simulate', { contactId, text: 'hi' }, token);
    let conv = (await app.call('GET', '/conversations', undefined, token)).json[0];
    assert.equal(conv.unreadCount, 1);
    assert.equal(conv.contactName, 'Demo Customer');
    assert.ok(conv.lastMessagePreview);

    const read = await app.call('POST', `/conversations/${conv.id}/read`, {}, token);
    assert.equal(read.json.unreadCount, 0);

    const assigned = await app.call('PATCH', `/conversations/${conv.id}`, { assignedTo: 'me' }, token);
    assert.equal(assigned.json.assignedTo, 'demo@akspira.local');
    const badAssign = await app.call('PATCH', `/conversations/${conv.id}`,
      { assignedTo: 'outsider@example.com' }, token);
    assert.equal(badAssign.status, 400);

    // Human reply: sent, thread claimed, bot paused.
    const reply = await app.call('POST', `/conversations/${conv.id}/reply`,
      { body: 'Vanakkam, naan staff pesuren' }, token);
    assert.equal(reply.status, 201);
    assert.equal(reply.json.conversation.botPaused, true);

    // While paused, inbound is recorded but bot stays silent.
    const paused = await app.call('POST', '/flows/simulate', { contactId, text: 'Price List' }, token);
    assert.equal(paused.json.botPaused, true);
    assert.equal(paused.json.replies.length, 0);
    conv = (await app.call('GET', '/conversations', undefined, token)).json[0];
    assert.equal(conv.unreadCount, 1);

    // STOP still honoured while paused; START re-opts-in but bot remains paused.
    const stop = await app.call('POST', '/flows/simulate', { contactId, text: 'STOP' }, token);
    assert.equal(stop.json.optedOut, true);
    await app.call('POST', '/flows/simulate', { contactId, text: 'START' }, token);

    // Resume bot -> flow replies again.
    const resumed = await app.call('POST', `/conversations/${conv.id}/handoff`, { paused: false }, token);
    assert.equal(resumed.json.botPaused, false);
    const again = await app.call('POST', '/flows/simulate', { contactId, text: 'hi' }, token);
    assert.ok(again.json.replies.length > 0);

    // Close, then new inbound reopens the same thread.
    await app.call('PATCH', `/conversations/${conv.id}`, { status: 'closed' }, token);
    await app.call('POST', '/flows/simulate', { contactId, text: 'hi' }, token);
    const after = (await app.call('GET', '/conversations', undefined, token)).json;
    assert.equal(after.length, 5); // 4 seeded demo threads + this one, reopened in place
    assert.equal(after.find((c: any) => c.id === conv.id).status, 'open');
  } finally { app.close(); }
});

test('slice1: refresh rotates tokens; old refresh token reuse is rejected', async () => {
  const app = await startTestApp();
  try {
    const login = await app.call('POST', '/auth/login',
      { email: 'demo@akspira.local', password: 'demo-password' });
    assert.ok(login.json.token && login.json.refreshToken);
    const refreshed = await app.call('POST', '/auth/refresh', { refreshToken: login.json.refreshToken });
    assert.equal(refreshed.status, 200);
    assert.ok(refreshed.json.token);
    assert.notEqual(refreshed.json.refreshToken, login.json.refreshToken);
    // New access token works.
    assert.equal((await app.call('GET', '/me', undefined, refreshed.json.token)).status, 200);
    // Successor used, then reusing the rotated-out token fails (theft).
    assert.equal((await app.call('POST', '/auth/refresh', { refreshToken: refreshed.json.refreshToken })).status, 200);
    const reuse = await app.call('POST', '/auth/refresh', { refreshToken: login.json.refreshToken });
    assert.equal(reuse.status, 401);
    // Logout revokes.
    const login2 = await app.call('POST', '/auth/login',
      { email: 'demo@akspira.local', password: 'demo-password' });
    await app.call('POST', '/auth/logout', { refreshToken: login2.json.refreshToken });
    assert.equal((await app.call('POST', '/auth/refresh',
      { refreshToken: login2.json.refreshToken })).status, 401);
  } finally { app.close(); }
});
