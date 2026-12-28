import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers.ts';

async function freshProject(app: Awaited<ReturnType<typeof startTestApp>>, token: string) {
  const r = await app.call('POST', '/projects', { name: 'Demo Dental Clinic Chennai' }, token);
  assert.equal(r.status, 201, r.text);
  return r.json;
}

test('demo-seed: owner loads rich mock data, idempotent, no queue sends', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const project = await freshProject(app, token);
    const jobsBefore = app.ctx.queue.list().length;

    const r1 = await app.call('POST', `/projects/${project.id}/demo-seed`, {}, token);
    assert.equal(r1.status, 200, r1.text);
    assert.equal(r1.json.mock, true);
    assert.ok(r1.json.totals.contacts >= 12, JSON.stringify(r1.json.totals));
    assert.ok(r1.json.totals.conversations >= 8);
    assert.ok(r1.json.totals.bookings >= 6);
    assert.ok(r1.json.totals.products >= 1);
    assert.ok(r1.json.totals.campaigns >= 2);
    assert.ok(r1.json.totals.walletBalancePaise >= 100_000);
    assert.equal(app.ctx.queue.list().length, jobsBefore, 'no send jobs queued');

    const msgs = [...app.ctx.store.messages.values()].filter((m) => m.projectId === project.id);
    assert.ok(msgs.length >= 16);
    assert.ok(msgs.every((m) => m.metaMessageId === null), 'mock rows only');
    const bookings = [...app.ctx.store.bookings.values()].filter((b) => b.projectId === project.id);
    assert.ok(bookings.some((b) => b.status === 'completed'));
    assert.ok(bookings.some((b) => b.status === 'cancelled'));
    assert.ok(bookings.some((b) => b.status === 'confirmed'
      && new Date(b.appointmentAt).getTime() > Date.now() - 24 * 3600_000));
    const campaigns = [...app.ctx.store.campaigns.values()].filter((c) => c.projectId === project.id);
    assert.ok(campaigns.some((c) => c.status === 'sent' && c.recipientCount > 0));
    assert.ok(campaigns.some((c) => c.status === 'draft'));
    assert.ok([...app.ctx.store.savedReplies.values()]
      .some((s) => s.projectId === project.id && !s.deletedAt));

    // Second click: nothing new.
    const r2 = await app.call('POST', `/projects/${project.id}/demo-seed`, {}, token);
    assert.equal(r2.status, 200, r2.text);
    assert.deepEqual(r2.json.totals, r1.json.totals);
    assert.equal(r2.json.created.contacts, 0);
    assert.equal(r2.json.created.messages, 0);
    assert.equal(r2.json.created.bookings, 0);

    // Reset refreshes without duplicating.
    const r3 = await app.call('POST', `/projects/${project.id}/demo-seed`, { reset: true }, token);
    assert.equal(r3.status, 200, r3.text);
    assert.equal(r3.json.reset, true);
    assert.deepEqual(r3.json.totals, r1.json.totals);
  } finally { app.close(); }
});

test('demo-seed: connected project refused; unauthenticated refused', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const project = await freshProject(app, token);
    const row = app.ctx.store.projects.get(project.id)!;
    row.metaTokenEncrypted = 'encrypted-test-value';
    const r = await app.call('POST', `/projects/${project.id}/demo-seed`, {}, token);
    assert.equal(r.status, 403, r.text);
    assert.equal([...app.ctx.store.contacts.values()]
      .filter((c) => c.projectId === project.id).length, 0, 'nothing seeded');

    const anon = await app.call('POST', `/projects/${project.id}/demo-seed`, {});
    assert.equal(anon.status, 401);
  } finally { app.close(); }
});

test('demo-seed: starter-plan tenant (real register path) loads fully', async () => {
  const app = await startTestApp();
  try {
    const reg = await app.call('POST', '/auth/register',
      { tenantName: 'Akspira Demo Account', email: 'demo2@akspira.in', password: 'demo-password-123' });
    assert.equal(reg.status, 201, reg.text);
    const token = reg.json.token as string;
    const project = await freshProject(app, token);
    assert.equal(project.package, 'starter');
    // Simulate the live partial state from the failed clicks: the 3 pack
    // products persisted, contacts/bookings never created.
    for (const retailerId of ['DENTAL-CLEANING', 'DENTAL-CONSULT', 'DENTAL-WHITENING']) {
      const id = app.ctx.store.id();
      app.ctx.store.products.set(id, {
        id, tenantId: project.tenantId, projectId: project.id, retailerId,
        name: retailerId, description: '', pricePaise: 0, currency: 'INR',
        imageUrl: null, availability: 'in stock', active: true,
        createdAt: app.ctx.store.now(), updatedAt: app.ctx.store.now(),
      });
    }
    const r = await app.call('POST', `/projects/${project.id}/demo-seed`, {}, token);
    assert.equal(r.status, 200, r.text);
    assert.ok(r.json.totals.contacts >= 12, JSON.stringify(r.json.totals));
    assert.ok(r.json.totals.bookings >= 6);
    assert.ok(r.json.totals.products >= 3);
    const r2 = await app.call('POST', `/projects/${project.id}/demo-seed`, {}, token);
    assert.equal(r2.status, 200, r2.text);
    assert.deepEqual(r2.json.totals, r.json.totals);
  } finally { app.close(); }
});
