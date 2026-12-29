import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers.ts';
import { loadConfig, productionConfigProblems } from '../src/config.ts';
import { createContext } from '../src/app.ts';
import { seedDemo } from '../src/seed.ts';
import { hashPassword } from '../src/core/password.ts';
import { WalletService, istMonthKey } from '../src/modules/wallet.service.ts';
import { Store } from '../src/store/store.ts';

/**
 * Wave2 backend regression tests (2026-12-28 overnight):
 * security highs (BUG-1/2/3/5/13/14/15/16), researched Meta rates +
 * free service allowance, campaign draft truth, onboarding completeness,
 * import dry-run, inbox search/filter.
 */

async function registerTenant(app: Awaited<ReturnType<typeof startTestApp>>, email: string) {
  const r = await app.call('POST', '/auth/register',
    { tenantName: `Biz ${email}`, email, password: 'long-enough' });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  const proj = await app.call('POST', '/projects', { name: 'Shop' }, r.json.token);
  assert.equal(proj.status, 201, JSON.stringify(proj.json));
  return { token: r.json.token as string, tenantId: r.json.tenant.id as string, projectId: proj.json.id as string };
}

async function makeAgent(app: Awaited<ReturnType<typeof startTestApp>>, tenantId: string, email = 'agent@wave2.in') {
  const id = app.ctx.store.id();
  app.ctx.store.users.set(id, {
    id, tenantId, email, passwordHash: hashPassword('agent-password'),
    role: 'agent', createdAt: app.ctx.store.now(),
  });
  const r = await app.call('POST', '/auth/login', { email, password: 'agent-password' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json.token as string;
}

test('wave2 BUG-1: phoneNumberId/wabaId claim format + cross-tenant uniqueness, validate-before-mutate', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    const pidA = app.seeded.project.id;
    const b = await registerTenant(app, 'claimer@wave2.in');

    const ok = await app.call('POST', `/projects/${pidA}/meta`,
      { phoneNumberId: '111222333444', wabaId: '999888777666' }, a);
    assert.equal(ok.status, 200, JSON.stringify(ok.json));

    // Another tenant claiming the same ids: 409, and NOTHING is written.
    const dupPhone = await app.call('POST', `/projects/${b.projectId}/meta`,
      { phoneNumberId: '111222333444', wabaId: '555444333222' }, b.token);
    assert.equal(dupPhone.status, 409);
    assert.equal(app.ctx.store.projects.get(b.projectId)?.phoneNumberId, null);
    assert.equal(app.ctx.store.projects.get(b.projectId)?.wabaId, null, 'validate-before-mutate: waba not saved either');

    const dupWaba = await app.call('POST', `/projects/${b.projectId}/meta`,
      { wabaId: '999888777666' }, b.token);
    assert.equal(dupWaba.status, 409);

    // Format: Graph-path injection / spaces / wrong types are 400.
    for (const bad of ['../evil', '123?fields=name', 'has space', 'a/b', 12345]) {
      const r = await app.call('POST', `/projects/${b.projectId}/meta`,
        { phoneNumberId: bad }, b.token);
      assert.equal(r.status, 400, `${String(bad)} -> ${r.status}`);
    }
    assert.equal(app.ctx.store.projects.get(b.projectId)?.phoneNumberId, null);

    // Re-claiming your OWN ids is fine; clearing frees them for others.
    assert.equal((await app.call('POST', `/projects/${pidA}/meta`,
      { phoneNumberId: '111222333444' }, a)).status, 200);
    assert.equal((await app.call('POST', `/projects/${pidA}/meta`,
      { phoneNumberId: null, wabaId: null }, a)).status, 200);
    assert.equal((await app.call('POST', `/projects/${b.projectId}/meta`,
      { phoneNumberId: '111222333444', wabaId: '999888777666' }, b.token)).status, 200);
  } finally { app.close(); }
});

test('wave2 BUG-2: env META_ACCESS_TOKEN only for platform-configured number', () => {
  const config = loadConfig({
    JWT_SECRET: 'x', META_ACCESS_TOKEN: 'env-token',
    META_PLATFORM_PHONE_NUMBER_ID: 'platform-phone-1', META_PLATFORM_WABA_ID: 'platform-waba-1',
  } as NodeJS.ProcessEnv);
  const ctx = createContext(config);
  const seeded = seedDemo(ctx)!;
  const project = seeded.project;

  project.phoneNumberId = 'someone-elses-number';
  project.wabaId = 'platform-waba-1';
  assert.equal(ctx.sender.clientFor(project), null, 'typed foreign id gets mock, never env token');

  project.phoneNumberId = 'platform-phone-1';
  project.wabaId = 'other-waba';
  assert.equal(ctx.sender.clientFor(project), null, 'waba mismatch blocks env token');

  project.wabaId = 'platform-waba-1';
  assert.ok(ctx.sender.clientFor(project), 'platform number + waba gets live client');

  // No platform binding configured at all: env token is never a fallback.
  const unbound = createContext(loadConfig({
    JWT_SECRET: 'x', META_ACCESS_TOKEN: 'env-token',
  } as NodeJS.ProcessEnv));
  const seeded2 = seedDemo(unbound)!;
  seeded2.project.phoneNumberId = 'platform-phone-1';
  assert.equal(unbound.sender.clientFor(seeded2.project), null);
  assert.equal(unbound.sender.liveMode, false);

  // Production guard refuses the unbound combination.
  const problems = productionConfigProblems({
    NODE_ENV: 'production', JWT_SECRET: 'x'.repeat(40), WEBHOOK_VERIFY_TOKEN: 'x'.repeat(20),
    META_APP_SECRET: 'x'.repeat(20), TOKEN_ENCRYPTION_KEY: 'x'.repeat(32),
    DATABASE_URL: 'postgres://x', REDIS_URL: 'redis://x', META_APP_ID: '1',
    META_EMBEDDED_SIGNUP_CONFIG_ID: '2', PUBLIC_BASE_URL: 'https://api.example.in',
    CORS_ORIGINS: 'https://app.example.in', SEED_DEMO: 'false',
    PLATFORM_ADMIN_EMAILS: 'owner@example.in', META_ACCESS_TOKEN: 'tok',
  } as NodeJS.ProcessEnv);
  assert.ok(problems.some((p) => p.includes('META_PLATFORM_PHONE_NUMBER_ID')), problems.join('; '));
});

test('wave2 BUG-3: platform-admin email cannot self-register / be invited / be created', async () => {
  const ctx = createContext(loadConfig({
    JWT_SECRET: 'x', PLATFORM_ADMIN_EMAILS: 'owner@akspira.example',
  } as NodeJS.ProcessEnv));
  assert.throws(
    () => ctx.auth.register({ tenantName: 'Evil', email: 'OWNER@akspira.example', password: 'long-enough' }),
    /reserved for the Akspira platform owner/);
  assert.equal(ctx.store.users.size, 0, 'no account created');
  // Internal seed path still works, then login is normal.
  const seeded = ctx.auth.register(
    { tenantName: 'Akspira', email: 'owner@akspira.example', password: 'long-enough' },
    { allowPlatformAdminEmail: true });
  assert.ok(seeded.token);
  assert.ok(ctx.auth.login('owner@akspira.example', 'long-enough').token);

  const app = await startTestApp(); // demo@akspira.local is platform admin here
  try {
    const a = await app.login();
    assert.equal((await app.call('POST', '/auth/register',
      { tenantName: 'Evil', email: 'demo@akspira.local', password: 'long-enough' })).status, 403);
    assert.equal((await app.call('POST', '/users/invites',
      { email: 'demo@akspira.local', role: 'agent' }, a)).status, 403);
    assert.equal((await app.call('POST', '/users',
      { email: 'demo@akspira.local', password: 'long-enough', role: 'agent' }, a)).status, 403);
  } finally { app.close(); }
});

test('wave2 BUG-13: agent cannot read billing/wallet/users/reports/jobs; dashboard redacted', async () => {
  const app = await startTestApp();
  try {
    const agent = await makeAgent(app, app.seeded.tenant.id);
    for (const path of ['/billing', '/billing/orders', '/billing/alerts', '/wallet', '/users', '/reports/summary', '/jobs',
      `/projects/${app.seeded.project.id}/onboarding/status`,
      `/projects/${app.seeded.project.id}/onboarding/completeness`]) {
      const r = await app.call('GET', path, undefined, agent);
      assert.equal(r.status, 403, `agent GET ${path} -> ${r.status}`);
    }
    const dash = await app.call('GET', '/dashboard', undefined, agent);
    assert.equal(dash.status, 200);
    assert.equal(dash.json.walletBalancePaise, null);
    assert.deepEqual(dash.json.billingAlerts, []);
    // Agent inbox work still works.
    assert.equal((await app.call('GET', '/conversations', undefined, agent)).status, 200);
    // Campaign list for agents carries no audience/cost preview fields.
    const camps = await app.call('GET', '/campaigns', undefined, agent);
    assert.equal(camps.status, 200);
    for (const c of camps.json) assert.equal(c.previewCostPaise, undefined);
  } finally { app.close(); }
});

test('wave2 BUG-5: JWT role rechecked from store; deleted user 401; suspension blocks mutations not billing', async () => {
  const app = await startTestApp();
  try {
    const b = await registerTenant(app, 'demote@wave2.in');
    assert.equal((await app.call('GET', '/billing', undefined, b.token)).status, 200);
    // Demote owner -> agent in the store: old token loses owner rights now.
    const user = [...app.ctx.store.users.values()].find((u) => u.email === 'demote@wave2.in')!;
    user.role = 'agent';
    assert.equal((await app.call('GET', '/billing', undefined, b.token)).status, 403);
    assert.equal((await app.call('GET', '/audit', undefined, b.token)).status, 403);
    assert.equal((await app.call('GET', '/conversations', undefined, b.token)).status, 200);
    // Deleted user: token dies immediately.
    app.ctx.store.users.delete(user.id);
    assert.equal((await app.call('GET', '/conversations', undefined, b.token)).status, 401);

    // Suspension: mutations 402, reads + billing payment path stay open.
    const token = await app.login();
    app.ctx.billing.suspend(app.seeded.tenant.id, 'demo@akspira.local', 'unpaid');
    const mutate = await app.call('POST', '/contacts',
      { projectId: app.seeded.project.id, waId: '919111122222' }, token);
    assert.equal(mutate.status, 402);
    assert.equal(mutate.json.error, 'subscription_suspended');
    assert.equal((await app.call('GET', '/contacts', undefined, token)).status, 200);
    const order = await app.call('POST', '/billing/orders',
      { kind: 'subscription', plan: 'growth' }, token);
    assert.equal(order.status, 201, JSON.stringify(order.json));
    app.ctx.billing.reactivate(app.seeded.tenant.id, 'demo@akspira.local');
    assert.equal((await app.call('POST', '/contacts',
      { projectId: app.seeded.project.id, waId: '919111122222' }, token)).status, 201);
  } finally { app.close(); }
});

test('wave2 BUG-4/14: login IP bucket, wrong-typed auth fields are 400, reset tokens invalidate', async () => {
  const app = await startTestApp();
  try {
    for (const [path, body] of [
      ['/auth/login', { email: 123, password: 'x' }],
      ['/auth/refresh', { refreshToken: 123 }],
      ['/auth/logout', { refreshToken: 123 }],
      ['/auth/password-reset/request', { email: 123 }],
      ['/auth/password-reset/confirm', { token: 123, newPassword: 'long-enough' }],
      ['/auth/invites/accept', { token: 'x', password: 123 }],
    ] as Array<[string, unknown]>) {
      const r = await app.call('POST', path, body);
      assert.equal(r.status, 400, `${path} -> ${r.status} ${JSON.stringify(r.json)}`);
    }
    const a = await app.login();
    assert.equal((await app.call('POST', '/users/invites', { email: 123, role: 'agent' }, a)).status, 400);
    assert.equal((await app.call('POST', '/users', { email: 123, password: 'long-enough', role: 'agent' }, a)).status, 400);
  } finally { app.close(); }

  // Per-IP credential stuffing: 30 failures across accounts lock the IP.
  const ctx = createContext(loadConfig({ JWT_SECRET: 'x' } as NodeJS.ProcessEnv));
  seedDemo(ctx);
  for (let i = 0; i < 30; i += 1) {
    assert.throws(() => ctx.auth.login(`nobody${i}@x.in`, 'wrong-password', '203.0.113.9'), /Invalid email/);
  }
  assert.throws(
    () => ctx.auth.login('demo@akspira.local', 'demo-password', '203.0.113.9'),
    /Too many failed logins/);
  assert.ok(ctx.auth.login('demo@akspira.local', 'demo-password', '198.51.100.2').token,
    'different IP is not locked');

  // Reset: only the latest token works.
  const dev = createContext(loadConfig({ JWT_SECRET: 'x', DEV_MODE: 'true' } as NodeJS.ProcessEnv));
  seedDemo(dev);
  const first = dev.auth.requestPasswordReset('demo@akspira.local', '203.0.113.1');
  const second = dev.auth.requestPasswordReset('demo@akspira.local', '203.0.113.1');
  assert.ok(first.resetToken && second.resetToken && first.resetToken !== second.resetToken);
  assert.throws(() => dev.auth.resetPassword(first.resetToken!, 'new-password-1'), /Invalid or already-used/);
  assert.deepEqual(dev.auth.resetPassword(second.resetToken!, 'new-password-1'), { ok: true });
});

test('wave2 BUG-15/16: reports CSV formula neutralised; webhook verify timing-safe path', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    // Invalid timezone is rejected (400) before any CSV is built, so a
    // formula-shaped timezone can never land in a spreadsheet cell.
    const csv = await app.call('GET',
      `/reports/export.csv?timezone=${encodeURIComponent('=2+5+cmd')}`, undefined, a);
    assert.equal(csv.status, 400);
    assert.ok(!/(^|,)=2\+5/m.test(csv.text), 'no live formula cell');

    const good = await fetch(`${app.base}/webhook?hub.mode=subscribe&hub.verify_token=test-verify&hub.challenge=abc123`);
    assert.equal(good.status, 200);
    assert.equal(await good.text(), 'abc123');
    for (const bad of ['test-verifx', 'x', 'test-verify-extra-long-token-value']) {
      const r = await fetch(`${app.base}/webhook?hub.mode=subscribe&hub.verify_token=${bad}&hub.challenge=abc123`);
      assert.equal(r.status, 403, bad);
      await r.text();
    }
  } finally { app.close(); }
});

test('wave2 rates: researched milli-paise defaults, whole-paise debit, unverified by default', () => {
  const cfg = loadConfig({} as NodeJS.ProcessEnv);
  assert.deepEqual(cfg.messageRatesMilliPaise,
    { service: 11_500, utility: 11_500, marketing: 86_310, authentication: 11_500 });
  assert.deepEqual(cfg.messageRatesPaise,
    { service: 12, utility: 12, marketing: 86, authentication: 12 });
  assert.equal(cfg.metaGstRatePercent, 18);
  assert.equal(cfg.freeServiceMessagesPerMonth, 1000);
  assert.equal(cfg.metaRatesVerified, false, 'must stay unverified until Karuna confirms');
  const custom = loadConfig({ META_RATE_MARKETING_MILLI_PAISE: '90000' } as NodeJS.ProcessEnv);
  assert.equal(custom.messageRatesPaise.marketing, 90);
});

test('wave2 wallet: free service allowance counting, refund restores slot, IST month rollover', () => {
  const store = new Store();
  store.projects.set('p1', { id: 'p1', tenantId: 't1' } as never);
  let now = new Date('2026-12-15T10:00:00Z').getTime();
  const wallet = new WalletService(store,
    { service: 12, utility: 12, marketing: 86, authentication: 12 },
    { nowFn: () => now, freeServicePerMonth: 2 });
  wallet.creditApprovedOrder('t1', 'p1', 1000, 'order-1', 'test');

  assert.equal(wallet.debitMessage('t1', 'p1', 'service', 'reply 1', 'send:1'), 0);
  assert.equal(wallet.debitMessage('t1', 'p1', 'service', 'reply 2', 'send:2'), 0);
  assert.equal(wallet.balancePaise('p1'), 1000, 'free replies do not debit');
  assert.deepEqual(
    (({ usedThisMonth, remainingFree, nextServiceCostPaise }) =>
      ({ usedThisMonth, remainingFree, nextServiceCostPaise }))(wallet.serviceAllowance('p1')),
    { usedThisMonth: 2, remainingFree: 0, nextServiceCostPaise: 12 });
  assert.equal(wallet.debitMessage('t1', 'p1', 'service', 'reply 3', 'send:3'), 12);
  assert.equal(wallet.balancePaise('p1'), 988);

  // Failed free dispatch refunds the slot (Rs.0 adjustment), idempotently.
  wallet.refundMessage('t1', 'p1', 'service', 0, 'dispatch failed', 'refund:send:1');
  wallet.refundMessage('t1', 'p1', 'service', 0, 'dispatch failed', 'refund:send:1');
  assert.equal(wallet.serviceUsedThisMonth('p1'), 2, '3 used - 1 refunded');
  assert.equal(wallet.balancePaise('p1'), 988);

  // Next IST month: allowance resets.
  now = new Date('2026-12-31T19:00:00Z').getTime(); // 2027-01-01 00:30 IST
  assert.equal(istMonthKey(now), '2027-01');
  assert.equal(wallet.serviceAllowance('p1').remainingFree, 2);
  assert.equal(wallet.debitMessage('t1', 'p1', 'service', 'jan reply', 'send:4'), 0);
});

test('wave2 campaign draft truth: create/list/preview agree, GST + unverified warning exposed', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    const created = await app.call('POST', '/campaigns', {
      projectId: app.seeded.project.id, templateId: app.seeded.templates.offer.id, name: 'Festive',
    }, a);
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal(created.json.recipientCount, 3, 'draft count is real, not 0 (3 opted-in dental demo contacts; opted-out excluded)');
    assert.equal(created.json.costPaise, 258); // 3 x 86p

    const list = await app.call('GET', '/campaigns', undefined, a);
    const row = list.json.find((c: any) => c.id === created.json.id);
    assert.equal(row.previewRecipientCount, 3);
    assert.equal(row.previewCostPaise, 258);
    assert.equal(row.previewUnitCostPaise, 86);
    assert.equal(row.walletSufficient, true);
    assert.equal(row.metaRatesVerified, false);

    const preview = await app.call('GET', `/campaigns/${created.json.id}/preview`, undefined, a);
    assert.equal(preview.json.unitCostMilliPaise, 86_310);
    assert.equal(preview.json.totalCostMilliPaise, 258_930); // 3 x 86,310
    assert.equal(preview.json.gstRatePercent, 18);
    assert.equal(preview.json.ratesExcludingGst, true);
    assert.equal(preview.json.totalCostWithGstPaise, 306); // 258.93p * 1.18 = 305.54p, rounded
    assert.match(preview.json.metaRatesWarning, /NOT verified/);

    const wallet = await app.call('GET', '/wallet', undefined, a);
    assert.equal(wallet.json.metaRatesMilliPaise.marketing, 86_310);
    assert.equal(wallet.json.serviceAllowance.freePerMonth, 1000);
    const billing = await app.call('GET', '/billing', undefined, a);
    assert.equal(billing.json.metaRatesVerified, false);
    assert.match(billing.json.metaRatesWarning, /UNVERIFIED/);
  } finally { app.close(); }
});

test('wave2 onboarding completeness: fresh vs demo project, tenant isolation', async () => {
  const app = await startTestApp();
  try {
    const b = await registerTenant(app, 'fresh@wave2.in');
    const fresh = await app.call('GET', `/projects/${b.projectId}/onboarding/completeness`, undefined, b.token);
    assert.equal(fresh.status, 200, JSON.stringify(fresh.json));
    assert.equal(fresh.json.readyToSend, false);
    assert.equal(fresh.json.requiredTotal, 6);
    assert.equal(fresh.json.requiredDone, 1); // project only
    const byKey = Object.fromEntries(fresh.json.steps.map((s: any) => [s.key, s.done]));
    assert.deepEqual(
      [byKey.business_settings, byKey.meta_connected, byKey.template_approved, byKey.contacts_added, byKey.wallet_funded],
      [false, false, false, false, false]);
    assert.ok(fresh.json.nextStep);

    const a = await app.login();
    const demo = await app.call('GET',
      `/projects/${app.seeded.project.id}/onboarding/completeness`, undefined, a);
    assert.equal(demo.json.requiredDone, 5, JSON.stringify(demo.json.steps));
    assert.equal(demo.json.readyToSend, false, 'Meta not connected in demo');
    // status embeds completeness too
    const status = await app.call('GET',
      `/projects/${app.seeded.project.id}/onboarding/status`, undefined, a);
    assert.equal(status.json.completeness.percentComplete, 83);

    // Cross-tenant: 404, no data.
    const cross = await app.call('GET',
      `/projects/${app.seeded.project.id}/onboarding/completeness`, undefined, b.token);
    assert.equal(cross.status, 404);
  } finally { app.close(); }
});

test('wave2 contacts import dry-run: row errors, no writes, real import matches plan', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    const projectId = app.seeded.project.id;
    const csv = [
      'phone,name,tags,opt_in_source',
      '9811122222,Priya,lead;vip,clinic-visit',
      '9822233333,Arun,lead,website',
      '9811122222,Priya Again,lead,clinic-visit',
      '12345,Bad Number,lead,website',
      '9833344444,No Source,lead,',
    ].join('\n');
    const before = (await app.call('GET', '/contacts', undefined, a)).json.length;
    const dry = await app.call('POST', '/contacts/import', { projectId, csv, dryRun: true }, a);
    assert.equal(dry.status, 200, JSON.stringify(dry.json));
    assert.equal(dry.json.dryRun, true);
    assert.equal(dry.json.created, 0);
    assert.equal(dry.json.wouldCreate, 2);
    assert.equal(dry.json.skippedDuplicates, 1);
    assert.equal(dry.json.skipped, 1, 'alias for older UI');
    assert.equal(dry.json.totalRows, 5);
    assert.equal(dry.json.errors.length, 2);
    assert.equal(dry.json.errors[0].row, 5);
    assert.match(dry.json.errors[1].reason, /opt-in source/);
    assert.equal((await app.call('GET', '/contacts', undefined, a)).json.length, before,
      'dry-run wrote nothing');

    const real = await app.call('POST', '/contacts/import', { projectId, csv }, a);
    assert.equal(real.json.created, dry.json.wouldCreate);
    assert.equal(real.json.skippedDuplicates, dry.json.skippedDuplicates);
    assert.deepEqual(real.json.errors, dry.json.errors);

    const tags = await app.call('GET', `/contacts/tags?projectId=${projectId}`, undefined, a);
    assert.ok(tags.json.some((t: any) => t.tag === 'vip' && t.count === 1), JSON.stringify(tags.json));
    assert.ok(tags.json.some((t: any) => t.tag === 'lead' && t.count === 2));
  } finally { app.close(); }
});

test('wave2 inbox search/filter: message-body search, assignment, bot-paused, unread, limit', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    const pid = app.seeded.project.id;
    const mk = (waId: string, name: string, body: string) => {
      const contact = app.ctx.contacts.createContact(app.seeded.tenant.id,
        { projectId: pid, waId, name, optInSource: 'test' });
      contact.lastInboundAt = app.ctx.store.now();
      const conv = app.ctx.contacts.conversationFor(contact);
      app.ctx.contacts.recordMessage({
        tenantId: app.seeded.tenant.id, projectId: pid, conversationId: conv.id,
        contactId: contact.id, direction: 'in', type: 'text', body,
        category: 'service', status: 'received', metaMessageId: null,
      });
      return { contact, conv };
    };
    const one = mk('919111100001', 'Asha', 'price for root canal please');
    const two = mk('919111100002', 'Bala', 'unique-needle-xyz enquiry');
    app.ctx.contacts.updateConversation(app.seeded.tenant.id, one.conv.id,
      { assignedTo: 'demo@akspira.local', botPaused: true }, 'demo@akspira.local');
    app.ctx.contacts.markConversationRead(app.seeded.tenant.id, one.conv.id);

    const byBody = await app.call('GET', '/conversations?search=unique-needle-xyz', undefined, a);
    assert.deepEqual(byBody.json.map((c: any) => c.id), [two.conv.id]);
    const byName = await app.call('GET', '/conversations?search=asha', undefined, a);
    assert.deepEqual(byName.json.map((c: any) => c.id), [one.conv.id]);
    const mine = await app.call('GET', '/conversations?assignedTo=me', undefined, a);
    // Wave3 seed also has a bot-paused thread assigned to the demo owner.
    assert.ok(mine.json.some((c: any) => c.id === one.conv.id));
    assert.ok(!mine.json.some((c: any) => c.id === two.conv.id));
    const unassigned = await app.call('GET', '/conversations?assignedTo=unassigned', undefined, a);
    assert.ok(unassigned.json.some((c: any) => c.id === two.conv.id));
    assert.ok(!unassigned.json.some((c: any) => c.id === one.conv.id));
    const paused = await app.call('GET', '/conversations?botPaused=true', undefined, a);
    assert.ok(paused.json.some((c: any) => c.id === one.conv.id));
    assert.ok(!paused.json.some((c: any) => c.id === two.conv.id));
    const unread = await app.call('GET', '/conversations?unreadOnly=true', undefined, a);
    assert.ok(unread.json.some((c: any) => c.id === two.conv.id));
    assert.ok(!unread.json.some((c: any) => c.id === one.conv.id));
    const limited = await app.call('GET', '/conversations?limit=1&offset=0', undefined, a);
    assert.equal(limited.json.length, 1);

    // Tenant isolation on search.
    const b = await registerTenant(app, 'inbox@wave2.in');
    const cross = await app.call('GET', '/conversations?search=unique-needle-xyz', undefined, b.token);
    assert.equal(cross.json.length, 0);
  } finally { app.close(); }
});

test('wave2 reports: date validation, byDay excludes failed, range filter works', async () => {
  const app = await startTestApp();
  try {
    const a = await app.login();
    assert.equal((await app.call('GET', '/reports/summary?from=not-a-date', undefined, a)).status, 400);
    assert.equal((await app.call('GET',
      '/reports/summary?from=2027-01-02&to=2027-01-01', undefined, a)).status, 400);
    const empty = await app.call('GET',
      '/reports/summary?from=2020-01-01T00:00:00Z&to=2020-01-31T00:00:00Z', undefined, a);
    assert.equal(empty.status, 200);
    assert.equal(empty.json.messages.outbound, 0);
    assert.equal(empty.json.range.from, '2020-01-01T00:00:00Z');

    // Failed outbound lands in byDay.failed, not byDay.outbound.
    const contact = app.seeded.contact;
    const conv = app.ctx.contacts.conversationFor(contact);
    app.ctx.contacts.recordMessage({
      tenantId: app.seeded.tenant.id, projectId: app.seeded.project.id,
      conversationId: conv.id, contactId: contact.id, direction: 'out', type: 'template',
      body: 'failed one', category: 'utility', status: 'failed', metaMessageId: null,
    });
    const summary = await app.call('GET', '/reports/summary', undefined, a);
    const days = Object.values(summary.json.messages.byDay) as Array<any>;
    assert.equal(days.reduce((n, d) => n + d.failed, 0), 1);
    assert.equal(days.reduce((n, d) => n + d.outbound, 0), summary.json.messages.outbound);
  } finally { app.close(); }
});
