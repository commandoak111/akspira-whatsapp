import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers.ts';
import { parseCsv, normalizeIndianMobile } from '../src/modules/contacts-csv.ts';

test('refresh rotation + reuse detection revokes family', async () => {
  const app = await startTestApp();
  try {
    const login = await app.call('POST', '/auth/login', { email: 'demo@akspira.local', password: 'demo-password' });
    assert.ok(login.json.refreshToken);
    const rotated = await app.call('POST', '/auth/refresh', { refreshToken: login.json.refreshToken });
    assert.equal(rotated.status, 200);
    assert.notEqual(rotated.json.refreshToken, login.json.refreshToken);
    assert.equal((await app.call('GET', '/me', undefined, rotated.json.token)).status, 200);
    // Successor used normally, then OLD token replay = theft, family revoked
    const rotated2 = await app.call('POST', '/auth/refresh', { refreshToken: rotated.json.refreshToken });
    assert.equal(rotated2.status, 200);
    const reuse = await app.call('POST', '/auth/refresh', { refreshToken: login.json.refreshToken });
    assert.equal(reuse.status, 401);
    assert.match(reuse.json.message, /reuse/);
    assert.equal((await app.call('POST', '/auth/refresh', { refreshToken: rotated2.json.refreshToken })).status, 401);
    // Logout revokes
    const login2 = await app.call('POST', '/auth/login', { email: 'demo@akspira.local', password: 'demo-password' });
    await app.call('POST', '/auth/logout', { refreshToken: login2.json.refreshToken });
    assert.equal((await app.call('POST', '/auth/refresh', { refreshToken: login2.json.refreshToken })).status, 401);
  } finally { app.close(); }
});

test('login rate limiting after 5 failures', async () => {
  const app = await startTestApp();
  try {
    await app.call('POST', '/auth/register', { tenantName: 'RL', email: 'rl@clinic.in', password: 'long-enough' });
    for (let i = 0; i < 5; i += 1) {
      assert.equal((await app.call('POST', '/auth/login', { email: 'rl@clinic.in', password: 'wrong-pass' })).status, 401);
    }
    const locked = await app.call('POST', '/auth/login', { email: 'rl@clinic.in', password: 'long-enough' });
    assert.equal(locked.status, 429);
    assert.equal(locked.json.error, 'login_rate_limited');
  } finally { app.close(); }
});

test('password reset: dev token, single-use, sessions revoked', async () => {
  const app = await startTestApp();
  try {
    // helpers config does not set DEV_MODE; enable on the live service
    app.ctx.auth.devMode = true;
    const login = await app.call('POST', '/auth/login', { email: 'demo@akspira.local', password: 'demo-password' });
    const req = await app.call('POST', '/auth/password-reset/request', { email: 'demo@akspira.local' });
    assert.ok(req.json.resetToken);
    // No enumeration for unknown email
    const unknown = await app.call('POST', '/auth/password-reset/request', { email: 'nobody@x.in' });
    assert.equal(unknown.json.ok, true);
    assert.equal(unknown.json.resetToken, null);
    assert.equal((await app.call('POST', '/auth/password-reset/confirm',
      { token: req.json.resetToken, newPassword: 'new-password-1' })).status, 200);
    // Single-use
    assert.equal((await app.call('POST', '/auth/password-reset/confirm',
      { token: req.json.resetToken, newPassword: 'another-pass-1' })).status, 401);
    // Old refresh session revoked, old password dead, new password works
    assert.equal((await app.call('POST', '/auth/refresh', { refreshToken: login.json.refreshToken })).status, 401);
    assert.equal((await app.call('POST', '/auth/login', { email: 'demo@akspira.local', password: 'demo-password' })).status, 401);
    assert.equal((await app.call('POST', '/auth/login', { email: 'demo@akspira.local', password: 'new-password-1' })).status, 200);
  } finally { app.close(); }
});

test('csv parse + Indian mobile normalisation', () => {
  assert.deepEqual(parseCsv('a,b\r\n"Priya, K","say ""hi"""\n'), [['a', 'b'], ['Priya, K', 'say "hi"']]);
  assert.equal(normalizeIndianMobile('9876543210'), '919876543210');
  assert.equal(normalizeIndianMobile('+91 98765 43210'), '919876543210');
  assert.equal(normalizeIndianMobile('09876543210'), '919876543210');
  assert.equal(normalizeIndianMobile('04423456789'), null); // landline-ish
  assert.equal(normalizeIndianMobile('12345'), null);
  assert.equal(normalizeIndianMobile('5876543210'), null); // not a mobile series
});

test('csv import: dedupe, errors, opt-in source required; export roundtrip', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const projectId = app.seeded.project.id;
    const csv = [
      'phone,name,tags,opt_in_source',
      '9811122222,Priya,lead;vip,clinic-visit',
      '+91 98222 33333,Arun,lead,website',
      '9811122222,Priya Again,lead,clinic-visit',
      '12345,Bad Number,lead,website',
      '9833344444,No Source,lead,',
      '9876543210,Demo Dupe,demo,seed',
    ].join('\n');
    const res = await app.call('POST', '/contacts/import', { projectId, csv }, token);
    assert.equal(res.status, 200);
    assert.equal(res.json.created, 2);
    assert.equal(res.json.skippedDuplicates, 2); // in-file dupe + seeded demo contact
    assert.equal(res.json.errors.length, 2);
    assert.match(res.json.errors[1].reason, /opt-in source/);
    const contacts = await app.call('GET', '/contacts?tag=vip', undefined, token);
    assert.equal(contacts.json.length, 1);
    assert.equal(contacts.json[0].optInSource, 'clinic-visit');

    const exported = await app.call('GET', `/contacts/export?projectId=${projectId}`, undefined, token);
    assert.match(exported.text, /^phone,name,tags,opted_in,opt_in_source,created_at/);
    assert.match(exported.text, /919811122222,Priya,lead;vip,true,clinic-visit/);
  } finally { app.close(); }
});

test('reports: category/day totals + wallet reconciliation', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    await app.call('POST', '/flows/simulate', { contactId: app.seeded.contact.id, text: 'hi' }, token);
    await app.call('POST', '/messages/template',
      { contactId: app.seeded.contact.id, templateId: app.seeded.templates.reminder.id }, token);
    const report = await app.call('GET', '/reports/summary', undefined, token);
    assert.equal(report.status, 200);
    assert.equal(report.json.messages.inbound, 5); // Wave3 seed: 4 demo threads + this simulate
    // WA-A2: mock dispatches are excluded from outbound/reports.
    assert.ok(report.json.messages.mock >= 2); // flow menu reply + template (mock)
    assert.equal(report.json.messages.byCategory.utility.sent, 0);
    assert.equal(report.json.messages.byCategory.utility.expectedSpendPaise, 0);
    assert.equal(report.json.wallet.topUpsPaise, 150_000); // dental Rs.1,000 + boutique Rs.500 demo top-ups
    assert.equal(report.json.reconciliation.reconciled, true);
    assert.equal(report.json.reconciliation.differencePaise, 0);
    assert.equal(report.json.contacts.total, 7); // Wave3 seed: 4 dental + 3 boutique demo contacts
    // Tenant isolation: other tenant sees empty report
    const regB = await app.call('POST', '/auth/register', { tenantName: 'B', email: 'b2@clinic.in', password: 'long-enough' });
    const reportB = await app.call('GET', '/reports/summary', undefined, regB.json.token);
    assert.equal(reportB.json.messages.outbound, 0);
    assert.equal(reportB.json.wallet.topUpsPaise, 0);
  } finally { app.close(); }
});
