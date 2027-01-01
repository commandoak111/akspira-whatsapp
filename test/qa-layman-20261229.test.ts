import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers.ts';
import { hashPassword } from '../src/core/password.ts';
import { parseDateTime, isOptOutText } from '../src/modules/flow.engine.ts';
import { normalizePaymentReference } from '../src/modules/billing.service.ts';

/** QA layman pass 2026-12-29: API P1 regressions. */

async function makeUser(app: Awaited<ReturnType<typeof startTestApp>>,
  email: string, role: 'admin' | 'agent', tenantId = app.seeded.tenant.id) {
  const id = app.ctx.store.id();
  app.ctx.store.users.set(id, {
    id, tenantId, email, passwordHash: hashPassword('user-password'),
    role, createdAt: app.ctx.store.now(),
  });
  const login = await app.call('POST', '/auth/login', { email, password: 'user-password' });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return login.json.token as string;
}

test('qa1 campaign: scheduled pause/resume stays scheduled; empty blocked; retry cancelled blocked', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const projectId = app.seeded.project.id;
    await app.call('POST', '/contacts', { projectId, waId: '919000000301', tags: ['qa1'] }, token);
    const future = new Date(Date.now() + 3600_000).toISOString();
    const camp = await app.call('POST', '/campaigns', {
      projectId, templateId: app.seeded.templates.offer.id, name: 'Later QA',
      audienceTag: 'qa1', scheduledAt: future, params: ['{{name}}', '{{business}}', '20% off'],
    }, token);
    assert.equal(camp.status, 201, JSON.stringify(camp.json));
    const outBefore = [...app.ctx.store.messages.values()]
      .filter((m) => m.direction === 'out' && m.type === 'template').length;
    assert.equal((await app.call('POST', `/campaigns/${camp.json.id}/send`, {}, token)).json.status, 'scheduled');
    assert.equal((await app.call('POST', `/campaigns/${camp.json.id}/pause`, {}, token)).json.status, 'paused');
    const resumed = await app.call('POST', `/campaigns/${camp.json.id}/resume`, {}, token);
    assert.equal(resumed.json.status, 'scheduled', 'resume must not send a future campaign now');
    const recips = await app.call('GET', `/campaigns/${camp.json.id}/recipients`, undefined, token);
    assert.equal(recips.json.counts.queued, 1);
    assert.equal([...app.ctx.store.messages.values()]
      .filter((m) => m.direction === 'out' && m.type === 'template').length, outBefore,
    'nothing sent before scheduled time');

    // Cancel, then retrying its recipient is blocked.
    assert.equal((await app.call('POST', `/campaigns/${camp.json.id}/cancel`, {}, token)).json.status, 'cancelled');
    const recipientId = recips.json.recipients[0].id;
    const retry = await app.call('POST',
      `/campaigns/${camp.json.id}/recipients/${recipientId}/retry`, {}, token);
    assert.equal(retry.status, 400, JSON.stringify(retry.json));

    // Empty audience: send is blocked, campaign stays draft (not "sent").
    const empty = await app.call('POST', '/campaigns', {
      projectId, templateId: app.seeded.templates.offer.id, name: 'Nobody',
      audienceTag: 'no-such-tag-qa', params: ['{{name}}', '{{business}}', 'x'],
    }, token);
    const sendEmpty = await app.call('POST', `/campaigns/${empty.json.id}/send`, {}, token);
    assert.equal(sendEmpty.status, 400, JSON.stringify(sendEmpty.json));
    assert.match(sendEmpty.json.message, /audience is empty/i);
    const listed = await app.call('GET', '/campaigns', undefined, token);
    assert.equal(listed.json.find((c: any) => c.id === empty.json.id).status, 'draft');
  } finally { app.close(); }
});

test('qa1 campaign: send-from-paused re-queues queued recipients', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const projectId = app.seeded.project.id;
    const contact = (await app.call('POST', '/contacts',
      { projectId, waId: '919000000302', tags: ['qa2'] }, token)).json;
    const camp = (await app.call('POST', '/campaigns', {
      projectId, templateId: app.seeded.templates.offer.id, name: 'Paused QA',
      audienceTag: 'qa2', params: ['{{name}}', '{{business}}', '20% off'],
    }, token)).json;
    // Simulate: queued, then paused, original job already fired/no-opped.
    const campaign = app.ctx.store.campaigns.get(camp.id)!;
    campaign.status = 'paused';
    const recipient = {
      id: app.ctx.store.id(), tenantId: app.seeded.tenant.id, campaignId: camp.id,
      contactId: contact.id, messageId: null, status: 'queued' as const,
      costPaise: 0, error: null, params: ['QA', 'Biz', '20% off'],
      createdAt: app.ctx.store.now(), updatedAt: app.ctx.store.now(),
    };
    app.ctx.store.campaignRecipients.set(recipient.id, recipient);
    const sent = await app.call('POST', `/campaigns/${camp.id}/send`, {}, token);
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    assert.equal(recipient.status, 'mock', 'queued recipient must be re-queued and mock-dispatched (WA-A2)');
  } finally { app.close(); }
});

test('qa2 settings: PATCH atomic, strict types, partial hours merge existing days', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const pid = app.seeded.project.id;
    const before = (await app.call('GET', `/projects/${pid}/settings`, undefined, token)).json;
    const tueBefore = before.hours.find((h: any) => h.day === 2);

    // Half-valid patch saves NOTHING.
    const bad = await app.call('PATCH', `/projects/${pid}/settings`,
      { businessName: 'Should Not Save', slotCapacity: '2' }, token);
    assert.equal(bad.status, 400);
    let now = (await app.call('GET', `/projects/${pid}/settings`, undefined, token)).json;
    assert.equal(now.businessName, before.businessName);

    // No coercion: string/null/number where boolean/string belongs.
    for (const patch of [
      { bookingEnabled: 'false' }, { remindersEnabled: 0 }, { reviewEnabled: null },
      { greeting: null }, { location: 123 }, { businessName: null },
      { timezone: null }, { language: 42 }, { slotDurationMinutes: '30' },
      { hours: [{ day: 1, closed: 'yes' }] }, { hours: [{ day: '1', open: '09:00' }] },
      { services: [{ name: 'X', pricePaise: '500' }] },
    ]) {
      const r = await app.call('PATCH', `/projects/${pid}/settings`, patch, token);
      assert.equal(r.status, 400, `${JSON.stringify(patch)} -> ${r.status}`);
    }
    now = (await app.call('GET', `/projects/${pid}/settings`, undefined, token)).json;
    assert.equal(now.businessName, before.businessName);
    assert.equal(now.bookingEnabled, before.bookingEnabled);

    // Partial hours: patching Monday only keeps every other day as-is.
    const patched = await app.call('PATCH', `/projects/${pid}/settings`,
      { hours: [{ day: 1, open: '09:00', close: '21:00' }] }, token);
    assert.equal(patched.status, 200, JSON.stringify(patched.json));
    assert.deepEqual(patched.json.hours.find((h: any) => h.day === 1),
      { day: 1, open: '09:00', close: '21:00', closed: false });
    assert.deepEqual(patched.json.hours.find((h: any) => h.day === 2), tueBefore,
      'Tuesday must not reset when only Monday is patched');
    assert.equal(patched.json.hours.find((h: any) => h.day === 0).closed, true);

    // Partial day fields merge too: closing Tuesday keeps its times.
    const closedTue = await app.call('PATCH', `/projects/${pid}/settings`,
      { hours: [{ day: 2, closed: true }] }, token);
    const tue = closedTue.json.hours.find((h: any) => h.day === 2);
    assert.equal(tue.closed, true);
    assert.equal(tue.open, tueBefore.open);
    assert.equal(tue.close, tueBefore.close);
  } finally { app.close(); }
});

test('qa3 billing: payment reference globally unique (normalised); root assign validated atomically', async () => {
  assert.equal(normalizePaymentReference(' utr-9001 '), 'UTR9001');
  const app = await startTestApp();
  try {
    const a = await app.call('POST', '/auth/register',
      { tenantName: 'A Shop', email: 'qa-a@example.com', password: 'a-password-1' });
    const aToken = a.json.token as string;
    const aProject = (await app.call('POST', '/projects', { name: 'A' }, aToken)).json;
    const topup = await app.call('POST', '/wallet/topup',
      { projectId: aProject.id, amountPaise: 50_000, reference: 'UTR-9001' }, aToken);
    assert.equal(topup.status, 201, JSON.stringify(topup.json));

    // Same tenant + same kind + same normalised reference = idempotent.
    const again = await app.call('POST', '/wallet/topup',
      { projectId: aProject.id, amountPaise: 50_000, reference: 'utr 9001' }, aToken);
    assert.equal(again.status, 201);
    assert.equal(again.json.order.id, topup.json.order.id);

    // Same tenant, different kind = clash.
    const crossKind = await app.call('POST', '/billing/orders',
      { kind: 'subscription', plan: 'growth', reference: 'UTR9001' }, aToken);
    assert.equal(crossKind.status, 409, JSON.stringify(crossKind.json));

    // Another tenant reusing the reference = clash, on create and on submit.
    const b = await app.call('POST', '/auth/register',
      { tenantName: 'B Shop', email: 'qa-b@example.com', password: 'b-password-1' });
    const bToken = b.json.token as string;
    const crossTenant = await app.call('POST', '/billing/orders',
      { kind: 'subscription', plan: 'growth', reference: 'utr-9001' }, bToken);
    assert.equal(crossTenant.status, 409);
    const bOrder = (await app.call('POST', '/billing/orders',
      { kind: 'subscription', plan: 'growth' }, bToken)).json;
    const submit = await app.call('POST', `/billing/orders/${bOrder.id}/reference`,
      { reference: ' UTR 9001 ' }, bToken);
    assert.equal(submit.status, 409);

    // Root assign: invalid status/periodDays rejected, tenant untouched.
    const root = await app.login();
    const tenantA = app.ctx.store.tenants.get(a.json.tenant.id)!;
    const planBefore = tenantA.plan;
    for (const body of [
      { tenantId: tenantA.id, plan: 'premium', status: 'bogus' },
      { tenantId: tenantA.id, plan: 'premium', status: 'active', periodDays: 0 },
      { tenantId: tenantA.id, plan: 'premium', status: 'active', periodDays: 1.5 },
      { tenantId: tenantA.id, plan: 'premium', status: 'active', periodDays: '30' },
      { tenantId: tenantA.id, plan: 'premium', status: null },
    ]) {
      const r = await app.call('POST', '/billing/admin/assign', body, root);
      assert.equal(r.status, 400, `${JSON.stringify(body)} -> ${r.status} ${JSON.stringify(r.json)}`);
      assert.equal(tenantA.plan, planBefore, 'failed assign must not mutate the tenant');
    }
    const ok = await app.call('POST', '/billing/admin/assign',
      { tenantId: tenantA.id, plan: 'growth', status: 'active', periodDays: 30 }, root);
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(tenantA.plan, 'growth');
  } finally { app.close(); }
});

test('qa4 agent: cannot create opted-in contact or send templates; campaign list strips cost/audience', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const projectId = app.seeded.project.id;
    await app.call('POST', '/campaigns', {
      projectId, templateId: app.seeded.templates.offer.id, name: 'Agent view',
      params: ['{{name}}', '{{business}}', 'x'],
    }, token);
    const agent = await makeUser(app, 'qa-agent@akspira.local', 'agent');

    const created = await app.call('POST', '/contacts',
      { projectId, waId: '919000000303', name: 'Agent Added' }, agent);
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal(created.json.optedIn, false, 'agent cannot assert opt-in consent');

    assert.equal((await app.call('POST', '/messages/template',
      { contactId: app.seeded.contact.id, templateId: app.seeded.templates.reminder.id },
      agent)).status, 403);
    const conv = app.ctx.contacts.conversationFor(app.seeded.contact);
    assert.equal((await app.call('POST', `/conversations/${conv.id}/template`,
      { templateId: app.seeded.templates.reminder.id, params: ['a', 'b', 'c'] },
      agent)).status, 403);

    const camps = await app.call('GET', '/campaigns', undefined, agent);
    assert.equal(camps.status, 200);
    assert.ok(camps.json.length > 0);
    for (const c of camps.json) {
      assert.equal('recipientCount' in c, false);
      assert.equal('costPaise' in c, false);
      assert.equal(c.previewCostPaise, undefined);
      assert.equal(c.previewRecipientCount, undefined);
    }
    // Owner still sees them.
    const ownerCamps = await app.call('GET', '/campaigns', undefined, token);
    assert.ok(ownerCamps.json.every((c: any) => 'recipientCount' in c && 'costPaise' in c));
  } finally { app.close(); }
});

test('qa5 flow: invalid dates never roll over; STOP. / stop please opt out', async () => {
  for (const bad of [
    '31/02/2027 10:30 AM', '29/02/2027 10:30', '2027-02-31 10:30',
    '2027-13-01 10:30', '28/12/2027 25:30', '28/12/2027 10:60',
    '28/12/2027 13:30 PM', '2027-02-31T10:30:00Z', '2027-04-31',
  ]) {
    assert.equal(parseDateTime(bad), null, `${bad} must be rejected, not rolled over`);
  }
  assert.ok(parseDateTime('29/02/2028 10:30 AM'), 'leap day is valid');
  assert.ok(parseDateTime('28/12/2027 10:30 AM'));
  assert.equal(isOptOutText('stop.'), true);
  assert.equal(isOptOutText('stop please'), true);
  assert.equal(isOptOutText('please stop!'), true);
  assert.equal(isOptOutText('please stop sending offers'), false);

  const app = await startTestApp();
  try {
    const token = await app.login();
    const priya = app.seeded.dentalContacts.priya;
    const arun = app.seeded.dentalContacts.arun;
    const r1 = await app.call('POST', '/flows/simulate',
      { contactId: priya.id, text: 'STOP.' }, token);
    assert.equal(r1.json.optedOut, true, JSON.stringify(r1.json));
    assert.equal(app.ctx.store.contacts.get(priya.id)!.optedIn, false);
    const r2 = await app.call('POST', '/flows/simulate',
      { contactId: arun.id, text: 'stop please' }, token);
    assert.equal(r2.json.optedOut, true);
    assert.equal(app.ctx.store.contacts.get(arun.id)!.optedIn, false);
  } finally { app.close(); }
});

test('qa6 templates: reserved purpose/name blocked, paramLabels mismatch rejected, provision quota+language', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const projectId = app.seeded.project.id;
    for (const body of [
      { projectId, name: 'my_reminder', category: 'utility', body: 'Hi {{1}}', purpose: 'reminder' },
      { projectId, name: 'appointment_reminder', category: 'utility', body: 'Hi {{1}}' },
      { projectId, name: 'mismatch', category: 'utility', body: 'Hi {{1}} {{2}}', paramLabels: ['name'] },
      { projectId, name: 'gap', category: 'utility', body: 'Hi {{2}}', paramLabels: ['a', 'b'] },
      { projectId, name: 'badlang', category: 'utility', body: 'Hi', language: 'english!' },
      { projectId, name: 'badlabels', category: 'utility', body: 'Hi {{1}}', paramLabels: 'name' },
    ]) {
      const r = await app.call('POST', '/templates', body, token);
      assert.equal(r.status, 400, `${JSON.stringify(body)} -> ${r.status} ${JSON.stringify(r.json)}`);
    }
    const ok = await app.call('POST', '/templates', {
      projectId, name: 'qa_custom', category: 'utility',
      body: 'Hi {{1}}, see you at {{2}}', paramLabels: ['name', 'time'], purpose: 'custom',
    }, token);
    assert.equal(ok.status, 201, JSON.stringify(ok.json));
    assert.equal(ok.json.purpose, 'custom');

    // Provision: language validated (type + format).
    for (const language of ['xx!', 123, null, '']) {
      const r = await app.call('POST', `/projects/${projectId}/template-pack/provision`,
        { language }, token);
      assert.equal(r.status, 400, `language ${JSON.stringify(language)} -> ${r.status}`);
    }

    // Preview safety: legacy paramLabels shorter than body placeholders
    // still renders fully (no raw {{n}} to customers).
    const offer = app.ctx.store.templates.get(app.seeded.templates.offer.id)!;
    offer.paramLabels = ['customer name'];
    const camp = (await app.call('POST', '/campaigns', {
      projectId, templateId: offer.id, name: 'Preview QA',
      params: ['{{name}}', '{{business}}', '20% off'],
    }, token)).json;
    const preview = await app.call('GET', `/campaigns/${camp.id}/preview`, undefined, token);
    assert.equal(preview.status, 200);
    assert.ok(preview.json.sample.length > 0);
    for (const s of preview.json.sample) {
      assert.equal(s.params.length, 3);
      assert.ok(!s.renderedBody.includes('{{'), s.renderedBody);
    }
  } finally { app.close(); }

  // Provision quota: Starter = 20 templates; packs en+ta+hi+te+kn = 20,
  // a sixth language pack (4 more) must 402 and create nothing.
  const app2 = await startTestApp();
  try {
    const reg = await app2.call('POST', '/auth/register',
      { tenantName: 'Quota Shop', email: 'qa-quota@example.com', password: 'quota-password' });
    const token = reg.json.token as string;
    const project = (await app2.call('POST', '/projects', { name: 'Quota' }, token)).json;
    const ta = await app2.call('POST', `/projects/${project.id}/template-pack/provision`,
      { language: 'ta' }, token);
    assert.equal(ta.status, 200, JSON.stringify(ta.json));
    for (const lang of ['hi','te','kn']) assert.equal((await app2.call('POST', `/projects/${project.id}/template-pack/provision`, { language: lang }, token)).status, 200);
    const hi = await app2.call('POST', `/projects/${project.id}/template-pack/provision`,
      { language: 'ml' }, token);
    assert.equal(hi.status, 402, JSON.stringify(hi.json));
    assert.equal([...app2.ctx.store.templates.values()]
      .filter((t) => t.tenantId === reg.json.tenant.id && t.language === 'ml').length, 0,
    'quota-blocked provision creates no partial pack');
  } finally { app2.close(); }
});

test('qa7 products: PATCH atomic, availability/active strict', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const projectId = app.seeded.project.id;
    const product = (await app.call('POST', '/products', {
      projectId, retailerId: 'QA-1', name: 'QA Product', pricePaise: 10_000,
    }, token)).json;
    assert.ok(product.id);

    for (const patch of [
      { name: 'Should Not Save', availability: 'gone' },
      { active: 'false' }, { active: 0 }, { active: null },
      { availability: 'in-stock' }, { pricePaise: '100' }, { name: 42 },
    ]) {
      const r = await app.call('PATCH', `/products/${product.id}`, patch, token);
      assert.equal(r.status, 400, `${JSON.stringify(patch)} -> ${r.status}`);
    }
    const after = (await app.call('GET', `/products?projectId=${projectId}`, undefined, token)).json
      .find((p: any) => p.id === product.id);
    assert.equal(after.name, 'QA Product', 'half-valid PATCH saves nothing');
    assert.equal(after.active, true);
    assert.equal(after.availability, 'in stock');

    const ok = await app.call('PATCH', `/products/${product.id}`,
      { active: false, availability: 'out of stock' }, token);
    assert.equal(ok.status, 200);
    assert.equal(ok.json.active, false);
    assert.equal(ok.json.availability, 'out of stock');

    assert.equal((await app.call('POST', '/products', {
      projectId, retailerId: 'QA-2', name: 'Bad', availability: 'maybe',
    }, token)).status, 400);
  } finally { app.close(); }
});

test('qa8 limits: NaN defaults, audit clamp, reports invalid timezone 400', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const contacts = await app.call('GET', '/contacts?limit=abc&offset=xyz', undefined, token);
    assert.equal(contacts.status, 200);
    assert.ok(contacts.json.length > 0, 'NaN limit must not empty the list');
    const convs = await app.call('GET', '/conversations?limit=abc', undefined, token);
    assert.equal(convs.status, 200);
    assert.ok(convs.json.length > 0);
    const failed = await app.call('GET', '/messages/failed?limit=abc', undefined, token);
    assert.equal(failed.status, 200);
    assert.ok(Array.isArray(failed.json));

    const audit = await app.call('GET', '/audit?limit=999999', undefined, token);
    assert.equal(audit.status, 200);
    assert.ok(audit.json.entries.length <= 500);
    assert.equal((await app.call('GET', '/audit?limit=abc&offset=abc', undefined, token)).status, 200);

    assert.equal((await app.call('GET', '/reports/summary?timezone=Not/AZone', undefined, token)).status, 400);
    assert.equal((await app.call('GET', '/reports/export.csv?timezone=Not/AZone', undefined, token)).status, 400);
    assert.equal((await app.call('GET', '/reports/summary?timezone=Asia/Kolkata', undefined, token)).status, 200);
  } finally { app.close(); }
});

test('qa9 team: quota counts pending on direct create + accept; admin cannot mint admin', async () => {
  const app = await startTestApp();
  try {
    const owner = await app.login(); // demo Growth: users quota 6
    // Owner creates an admin (2 users), admin cannot mint another admin.
    const adminCreated = await app.call('POST', '/users',
      { email: 'qa-admin@akspira.local', password: 'admin-password', role: 'admin' }, owner);
    assert.equal(adminCreated.status, 201, JSON.stringify(adminCreated.json));
    const admin = (await app.call('POST', '/auth/login',
      { email: 'qa-admin@akspira.local', password: 'admin-password' })).json.token as string;
    assert.equal((await app.call('POST', '/users',
      { email: 'qa-admin2@akspira.local', password: 'admin-password', role: 'admin' }, admin)).status, 403);
    assert.equal((await app.call('POST', '/users/invites',
      { email: 'qa-admin3@akspira.local', role: 'admin' }, admin)).status, 403);
    for (const e of ['qa-f1@akspira.local','qa-f2@akspira.local','qa-f3@akspira.local']) {
      assert.equal((await app.call('POST', '/users', { email: e, password: 'agent-password', role: 'agent' }, owner)).status, 201);
    }
    // Admin inviting an agent is fine (pending invite = 6th seat).
    const invite = await app.call('POST', '/users/invites',
      { email: 'qa-agent2@akspira.local', role: 'agent' }, admin);
    assert.equal(invite.status, 201, JSON.stringify(invite.json));
    // Direct create now exceeds quota because the pending invite counts.
    const direct = await app.call('POST', '/users',
      { email: 'qa-direct@akspira.local', password: 'direct-password', role: 'agent' }, owner);
    assert.equal(direct.status, 402, JSON.stringify(direct.json));
    // Accepting the pending invite fits exactly (6 users).
    const accepted = await app.call('POST', '/auth/invites/accept',
      { token: invite.json.inviteToken, password: 'agent-password' });
    assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
  } finally { app.close(); }

  // Accept-time quota: team filled after the invite was sent -> 402.
  const app2 = await startTestApp();
  try {
    const reg = await app2.call('POST', '/auth/register',
      { tenantName: 'Fill Shop', email: 'qa-fill@example.com', password: 'fill-password' });
    const token = reg.json.token as string;
    app2.ctx.billing.assignPlan(reg.json.tenant.id, 'growth', 'test',
      { status: 'active', periodDays: 30 }); // users quota 6
    const invite = await app2.call('POST', '/users/invites',
      { email: 'qa-late@akspira.local', role: 'agent' }, token);
    assert.equal(invite.status, 201, JSON.stringify(invite.json));
    // Fill the remaining seats directly in the store (race/downgrade sim).
    for (let i = 1; i <= 5; i += 1) await makeUser(app2, `qa-fill${i}@akspira.local`, 'agent', reg.json.tenant.id);
    const accepted = await app2.call('POST', '/auth/invites/accept',
      { token: invite.json.inviteToken, password: 'late-password' });
    assert.equal(accepted.status, 402, JSON.stringify(accepted.json));
  } finally { app2.close(); }
});

test('qa10 token revocation: access token dies on logout and on password reset', async () => {
  const app = await startTestApp();
  try {
    const login = await app.call('POST', '/auth/login',
      { email: 'demo@akspira.local', password: 'demo-password' });
    assert.equal((await app.call('GET', '/me', undefined, login.json.token)).status, 200);
    await app.call('POST', '/auth/logout', { refreshToken: login.json.refreshToken });
    assert.equal((await app.call('GET', '/me', undefined, login.json.token)).status, 401,
      'access token must not survive logout');
    assert.equal((await app.call('POST', '/auth/refresh',
      { refreshToken: login.json.refreshToken })).status, 401);

    const login2 = await app.call('POST', '/auth/login',
      { email: 'demo@akspira.local', password: 'demo-password' });
    assert.equal(login2.status, 200);
    assert.equal((await app.call('GET', '/me', undefined, login2.json.token)).status, 200);
    app.ctx.auth.devMode = true;
    const req = await app.call('POST', '/auth/password-reset/request',
      { email: 'demo@akspira.local' });
    assert.ok(req.json.resetToken);
    assert.equal((await app.call('POST', '/auth/password-reset/confirm',
      { token: req.json.resetToken, newPassword: 'new-demo-password' })).status, 200);
    assert.equal((await app.call('GET', '/me', undefined, login2.json.token)).status, 401,
      'access token must not survive password reset');
    const login3 = await app.call('POST', '/auth/login',
      { email: 'demo@akspira.local', password: 'new-demo-password' });
    assert.equal(login3.status, 200);
    assert.equal((await app.call('GET', '/me', undefined, login3.json.token)).status, 200);
  } finally { app.close(); }
});
