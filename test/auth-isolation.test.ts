import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers.ts';

test('health + demo login + me', async () => {
  const app = await startTestApp();
  try {
    assert.equal((await app.call('GET', '/health')).status, 200);
    const bad = await app.call('POST', '/auth/login', { email: 'demo@akspira.local', password: 'wrong-password' });
    assert.equal(bad.status, 401);
    const token = await app.login();
    const me = await app.call('GET', '/me', undefined, token);
    assert.equal(me.status, 200);
    assert.equal(me.json.user.role, 'owner');
    assert.equal((await app.call('GET', '/me')).status, 401);
    assert.equal((await app.call('GET', '/me', undefined, 'garbage.token.here')).status, 401);
  } finally { app.close(); }
});

test('register validation + duplicate email', async () => {
  const app = await startTestApp();
  try {
    assert.equal((await app.call('POST', '/auth/register', { tenantName: 'X', email: 'bad', password: 'long-enough' })).status, 400);
    assert.equal((await app.call('POST', '/auth/register', { tenantName: 'X', email: 'a@b.in', password: 'short' })).status, 400);
    const ok = await app.call('POST', '/auth/register', { tenantName: 'Salon One', email: 'owner@salon.in', password: 'long-enough' });
    assert.equal(ok.status, 201);
    assert.equal((await app.call('POST', '/auth/register', { tenantName: 'Y', email: 'owner@salon.in', password: 'long-enough' })).status, 409);
  } finally { app.close(); }
});

test('tenant isolation: cross-tenant contact/project/wallet access fails', async () => {
  const app = await startTestApp();
  try {
    const tokenA = await app.login();
    const regB = await app.call('POST', '/auth/register', { tenantName: 'Other Clinic', email: 'b@clinic.in', password: 'long-enough' });
    const tokenB = regB.json.token;
    const contactId = app.seeded.contact.id;
    const projectId = app.seeded.project.id;
    assert.equal((await app.call('GET', `/contacts/${contactId}`, undefined, tokenA)).status, 200);
    assert.equal((await app.call('GET', `/contacts/${contactId}`, undefined, tokenB)).status, 404);
    assert.equal((await app.call('PATCH', `/contacts/${contactId}`, { name: 'Hacked' }, tokenB)).status, 404);
    assert.equal((await app.call('GET', `/wallet?projectId=${projectId}`, undefined, tokenB)).status, 404);
    assert.equal((await app.call('POST', '/contacts', { projectId, waId: '919000000001' }, tokenB)).status, 404);
    const listB = await app.call('GET', '/contacts', undefined, tokenB);
    assert.equal(listB.json.length, 0);
    const dashB = await app.call('GET', '/dashboard', undefined, tokenB);
    assert.equal(dashB.json.contacts, 0);
  } finally { app.close(); }
});

test('contacts CRUD, tags, opt-out/in', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const created = await app.call('POST', '/contacts', { projectId: app.seeded.project.id, waId: '+91 98111 22222', name: 'Priya', tags: ['lead'] }, token);
    assert.equal(created.status, 201);
    assert.equal(created.json.waId, '919811122222');
    const dupe = await app.call('POST', '/contacts', { projectId: app.seeded.project.id, waId: '919811122222' }, token);
    assert.equal(dupe.json.id, created.json.id);
    const patched = await app.call('PATCH', `/contacts/${created.json.id}`, { tags: ['lead', 'vip'] }, token);
    assert.deepEqual(patched.json.tags, ['lead', 'vip']);
    const out = await app.call('POST', `/contacts/${created.json.id}/opt-out`, {}, token);
    assert.equal(out.json.optedIn, false);
    const back = await app.call('POST', `/contacts/${created.json.id}/opt-in`, {}, token);
    assert.equal(back.json.optedIn, true);
    assert.equal((await app.call('POST', '/contacts', { projectId: app.seeded.project.id, waId: '123' }, token)).status, 400);
  } finally { app.close(); }
});
