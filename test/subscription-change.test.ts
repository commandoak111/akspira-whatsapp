import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers.ts';

test('subscription: owner requests, admin view-only, agent blocked, root approves upgrade', async () => {
  const app = await startTestApp();
  try {
    const reg = await app.call('POST', '/auth/register', { tenantName: 'Clinic', email: 'owner@clinic.test', password: 'long-enough' });
    const owner = reg.json.token;
    // same plan + invalid rejected
    assert.equal((await app.call('POST', '/billing/change-requests', { requestedPlan: 'starter' }, owner)).status, 400);
    assert.equal((await app.call('POST', '/billing/change-requests', { requestedPlan: 'gold' }, owner)).status, 400);
    const req = await app.call('POST', '/billing/change-requests', { requestedPlan: 'growth', note: 'Need booking' }, owner);
    assert.equal(req.status, 201); assert.equal(req.json.direction, 'upgrade'); assert.equal(req.json.status, 'pending');
    // duplicate pending conflict; plan unchanged until approval
    assert.equal((await app.call('POST', '/billing/change-requests', { requestedPlan: 'premium' }, owner)).status, 409);
    assert.equal((await app.call('GET', '/billing', undefined, owner)).json.plan, 'starter');
    // admin view, cannot request; agent no billing access
    await app.call('POST', '/users', { email: 'admin@clinic.test', password: 'long-enough', role: 'admin' }, owner);
    await app.call('POST', '/users', { email: 'agent@clinic.test', password: 'long-enough', role: 'agent' }, owner);
    const admin = (await app.call('POST', '/auth/login', { email: 'admin@clinic.test', password: 'long-enough' })).json.token;
    const agent = (await app.call('POST', '/auth/login', { email: 'agent@clinic.test', password: 'long-enough' })).json.token;
    assert.equal((await app.call('GET', '/billing/change-requests', undefined, admin)).status, 200);
    assert.equal((await app.call('POST', '/billing/change-requests', { requestedPlan: 'premium' }, admin)).status, 403);
    assert.equal((await app.call('GET', '/billing', undefined, agent)).status, 403);
    assert.equal((await app.call('GET', '/platform/subscription-requests', undefined, owner)).status, 403);
    // root queue + approve
    const root = await app.login();
    const queue = await app.call('GET', '/platform/subscription-requests', undefined, root);
    assert.equal(queue.status, 200); assert.ok(queue.json.some((r: any) => r.id === req.json.id));
    assert.equal((await app.call('POST', `/platform/subscription-requests/${req.json.id}/approve`, {}, root)).status, 200);
    const billing = await app.call('GET', '/billing', undefined, owner);
    assert.equal(billing.json.plan, 'growth'); assert.equal(billing.json.subscriptionStatus, 'active');
    assert.equal(billing.json.catalog[0].quotas.campaignsPerMonth, 0);
    assert.ok(app.ctx.store.audit.some((a) => a.action === 'billing.plan_change_approved'));
    // decided again conflict
    assert.equal((await app.call('POST', `/platform/subscription-requests/${req.json.id}/approve`, {}, root)).status, 409);
  } finally { app.close(); }
});

test('subscription: downgrade request rejected by root keeps plan; owner can cancel', async () => {
  const app = await startTestApp();
  try {
    const owner = await app.login(); // seeded growth + root tenant owner
    const req = await app.call('POST', '/billing/change-requests', { requestedPlan: 'starter' }, owner);
    assert.equal(req.status, 201); assert.equal(req.json.direction, 'downgrade');
    assert.equal((await app.call('POST', `/platform/subscription-requests/${req.json.id}/reject`, { reason: 'Payment pending' }, owner)).status, 200);
    assert.equal((await app.call('GET', '/billing', undefined, owner)).json.plan, 'growth');
    const req2 = await app.call('POST', '/billing/change-requests', { requestedPlan: 'premium' }, owner);
    assert.equal((await app.call('POST', `/billing/change-requests/${req2.json.id}/cancel`, {}, owner)).status, 200);
    assert.equal((await app.call('GET', '/billing', undefined, owner)).json.plan, 'growth');
  } finally { app.close(); }
});
