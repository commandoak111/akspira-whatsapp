import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Store } from '../src/store/store.ts';
import { AuthService, publicUser } from '../src/modules/auth.service.ts';
import { createContext, createHandler } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';

// Platform root hardening: root = PLATFORM_ADMIN_EMAILS email + owner
// role, recomputed server-side per request (never a JWT claim).
// /platform/* summaries carry counts/plan/status only.

const CLAIM = 'claim-code-root-123';

test('isPlatformRoot: listed email + owner role only; guard 403 code', () => {
  const auth = new AuthService(new Store(), 'test-secret-test-secret', {
    platformAdminEmails: ['Root@Example.com'], platformOwnerClaimCode: CLAIM,
  });
  assert.equal(auth.isPlatformRoot({ email: 'root@example.com', role: 'owner' }), true);
  assert.equal(auth.isPlatformRoot({ email: 'ROOT@example.com', role: 'owner' }), true);
  // Listed email as teammate must never be root.
  assert.equal(auth.isPlatformRoot({ email: 'root@example.com', role: 'admin' }), false);
  assert.equal(auth.isPlatformRoot({ email: 'root@example.com', role: 'agent' }), false);
  assert.equal(auth.isPlatformRoot({ email: 'other@example.com', role: 'owner' }), false);
  assert.equal(auth.isPlatformRoot(null), false);
  assert.equal(auth.isPlatformRoot(undefined), false);
  assert.throws(() => auth.requirePlatformRoot({ email: 'other@example.com', role: 'owner' }),
    (e: Error & { status?: number; code?: string }) =>
      e.status === 403 && e.code === 'platform_root_required');
  auth.requirePlatformRoot({ email: 'root@example.com', role: 'owner' }); // no throw
  assert.equal(auth.claimCodeConfigured, true);
  assert.equal(new AuthService(new Store(), 's').claimCodeConfigured, false);
  // Standalone publicUser never grants the flag by default.
  const u = { id: '1', tenantId: 't', email: 'root@example.com', passwordHash: 'x', role: 'owner' as const, createdAt: 'now' };
  assert.equal(publicUser(u).platformRoot, false);
  assert.equal(auth.publicUser(u).platformRoot, true);
  assert.equal('passwordHash' in auth.publicUser(u), false);
});

test('claim register + root login: flag true, audited, claim code never logged/returned', () => {
  const store = new Store();
  const auth = new AuthService(store, 'test-secret-test-secret', {
    platformAdminEmails: ['root@example.com'], platformOwnerClaimCode: CLAIM,
  });
  // Wrong/absent claim: blocked, no account minted.
  assert.throws(() => auth.register({ tenantName: 'Akspira', email: 'root@example.com', password: 'strong-pass-1' }),
    (e: Error & { status?: number }) => e.status === 403);
  assert.throws(() => auth.register({ tenantName: 'Akspira', email: 'root@example.com', password: 'strong-pass-1', claimCode: 'wrong' }),
    (e: Error & { status?: number }) => e.status === 403);
  assert.equal(store.users.size, 0);

  const r = auth.register({ tenantName: 'Akspira', email: 'root@example.com', password: 'strong-pass-1', claimCode: CLAIM });
  assert.equal(r.user.platformRoot, true);
  assert.equal(JSON.stringify(r).includes(CLAIM), false);
  const claimed = store.audit.filter((a) => a.action === 'platform.root_claimed');
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].actor, 'root@example.com');
  assert.equal(JSON.stringify(store.audit).includes(CLAIM), false);

  // Normal tenant: flag false everywhere, no root audit.
  const n = auth.register({ tenantName: 'Shop', email: 'shop@example.com', password: 'strong-pass-1' });
  assert.equal(n.user.platformRoot, false);
  const nLogin = auth.login('shop@example.com', 'strong-pass-1');
  assert.equal(nLogin.user.platformRoot, false);
  assert.equal(store.audit.some((a) => a.action.startsWith('platform.') && a.actor === 'shop@example.com'), false);

  // Failed root login audited; successful root login audited + flag.
  assert.throws(() => auth.login('root@example.com', 'wrong-pass-1', '203.0.113.9'),
    (e: Error & { status?: number }) => e.status === 401);
  assert.equal(store.audit.filter((a) => a.action === 'platform.root_login_failed').length, 1);
  const login = auth.login('root@example.com', 'strong-pass-1', '203.0.113.9');
  assert.equal(login.user.platformRoot, true);
  assert.equal(store.audit.filter((a) => a.action === 'platform.root_login').length, 1);
  // Refresh keeps the (recomputed) flag.
  assert.equal(auth.refresh(login.refreshToken).user.platformRoot, true);
  // Root flag is not baked into the JWT.
  const payload = JSON.parse(Buffer.from(login.token.split('.')[1], 'base64url').toString());
  assert.equal('platformRoot' in payload, false);
});

async function startRootApp() {
  const config = loadConfig({
    JWT_SECRET: 'test-secret', WEBHOOK_VERIFY_TOKEN: 'test-verify',
    META_APP_SECRET: 'test-app-secret', PLATFORM_ADMIN_EMAILS: 'root@example.com',
    PLATFORM_OWNER_CLAIM_CODE: CLAIM, PAYMENT_WEBHOOK_SECRET: 'test-payment-secret',
  } as NodeJS.ProcessEnv);
  const ctx = createContext(config);
  const server = createServer(createHandler(ctx));
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* text */ }
    return { status: res.status, json, text };
  };
  return { ctx, call, close: () => { server.closeAllConnections(); server.close(); } };
}

test('platform routes: anon 401, non-root 403, root safe summaries, suspended root still in', async () => {
  const app = await startRootApp();
  try {
    // Anon: 401 on both routes and unknown platform paths.
    for (const p of ['/platform/status', '/platform/tenants', '/platform/nope']) {
      assert.equal((await app.call('GET', p)).status, 401, p);
    }
    assert.equal((await app.call('GET', '/platform/status', undefined, 'garbage-token')).status, 401);

    // Root claims via register; flag in register/login/me.
    const root = await app.call('POST', '/auth/register',
      { tenantName: 'Akspira', email: 'root@example.com', password: 'strong-pass-1', claimCode: CLAIM });
    assert.equal(root.status, 201, root.text);
    assert.equal(root.json.user.platformRoot, true);
    const rootToken = root.json.token as string;
    const rootLogin = await app.call('POST', '/auth/login', { email: 'root@example.com', password: 'strong-pass-1' });
    assert.equal(rootLogin.json.user.platformRoot, true);
    const rootMe = await app.call('GET', '/me', undefined, rootToken);
    assert.equal(rootMe.json.user.platformRoot, true);

    // Normal tenant owner: flag false, platform 403 (incl. unknown path/method).
    const shop = await app.call('POST', '/auth/register',
      { tenantName: 'Secret Shop', email: 'shop@example.com', password: 'strong-pass-1' });
    assert.equal(shop.json.user.platformRoot, false);
    const shopToken = shop.json.token as string;
    assert.equal((await app.call('GET', '/me', undefined, shopToken)).json.user.platformRoot, false);
    for (const [m, p] of [['GET', '/platform/status'], ['GET', '/platform/tenants'],
      ['GET', '/platform/nope'], ['POST', '/platform/status']] as const) {
      const r = await app.call(m, p, m === 'POST' ? {} : undefined, shopToken);
      assert.equal(r.status, 403, `${m} ${p}`);
      assert.equal(r.json.error, 'platform_root_required');
    }
    assert.ok(app.ctx.store.audit.some((a) =>
      a.action === 'platform.root_access_denied' && a.actor === 'shop@example.com'));

    // Seed sensitive rows that must never leak through platform summaries.
    const shopTenant = app.ctx.store.tenants.get(shop.json.tenant.id)!;
    const proj = app.ctx.contacts.createProject(shopTenant.id, { name: 'Shop Project' });
    proj.metaTokenEncrypted = 'ENCRYPTED-TOKEN-SECRET-VALUE';
    proj.wabaId = 'waba-secret-id'; proj.phoneNumberId = 'phone-secret-id';
    app.ctx.contacts.createContact(shopTenant.id,
      { projectId: proj.id, waId: '919999988888', name: 'Private Customer', optInSource: 'test' });
    // Expired trial -> reported suspended with reason.
    shopTenant.trialEndsAt = new Date(Date.now() - 1000).toISOString();

    const status = await app.call('GET', '/platform/status', undefined, rootToken);
    assert.equal(status.status, 200, status.text);
    assert.deepEqual(Object.keys(status.json).sort(),
      ['claimCodeConfigured', 'connectedProjects', 'projects', 'rootEmail',
        'suspendedTenants', 'tenants', 'users', 'version']);
    assert.equal(status.json.rootEmail, 'root@example.com');
    assert.equal(status.json.tenants, 2);
    assert.equal(status.json.users, 2);
    assert.equal(status.json.projects, 1);
    assert.equal(status.json.connectedProjects, 1);
    assert.equal(status.json.suspendedTenants, 1);
    assert.equal(status.json.claimCodeConfigured, true);

    const tenants = await app.call('GET', '/platform/tenants', undefined, rootToken);
    assert.equal(tenants.status, 200, tenants.text);
    assert.equal(tenants.json.length, 2);
    const shopRow = tenants.json.find((t: any) => t.id === shopTenant.id);
    assert.deepEqual(Object.keys(shopRow).sort(),
      ['createdAt', 'id', 'name', 'plan', 'projects', 'subscriptionStatus', 'suspendedReason', 'users']);
    assert.equal(shopRow.plan, 'starter');
    assert.equal(shopRow.subscriptionStatus, 'suspended');
    assert.equal(shopRow.suspendedReason, 'trial_expired');
    assert.equal(shopRow.users, 1);
    assert.equal(shopRow.projects, 1);
    const rootRow = tenants.json.find((t: any) => t.id === root.json.tenant.id);
    assert.equal(rootRow.suspendedReason, null);

    // No secrets / customer data / other-tenant emails in either payload.
    for (const payload of [status.text, tenants.text]) {
      for (const secret of [CLAIM, 'ENCRYPTED-TOKEN-SECRET-VALUE', 'waba-secret-id',
        'phone-secret-id', '919999988888', 'Private Customer', 'shop@example.com',
        'passwordHash', 'metaTokenEncrypted']) {
        assert.equal(payload.includes(secret), false, `leaked ${secret}`);
      }
    }
    // Root access audited for both routes.
    const accesses = app.ctx.store.audit.filter((a) => a.action === 'platform.root_access');
    assert.deepEqual(accesses.map((a) => a.detail).sort(),
      ['GET /platform/status', 'GET /platform/tenants']);
    assert.ok(accesses.every((a) => a.actor === 'root@example.com'));

    // Unknown platform route: root gets 404 (guard passed, no route).
    assert.equal((await app.call('GET', '/platform/nope', undefined, rootToken)).status, 404);

    // Suspended root workspace: platform + login still work, normal
    // mutations still blocked (exemption is scoped to /platform + billing).
    const rootTenant = app.ctx.store.tenants.get(root.json.tenant.id)!;
    rootTenant.subscriptionStatus = 'suspended';
    rootTenant.suspendedReason = 'suspended_by_platform';
    assert.equal((await app.call('GET', '/platform/status', undefined, rootToken)).status, 200);
    assert.equal((await app.call('GET', '/platform/tenants', undefined, rootToken)).status, 200);
    const relogin = await app.call('POST', '/auth/login', { email: 'root@example.com', password: 'strong-pass-1' });
    assert.equal(relogin.status, 200);
    assert.equal(relogin.json.user.platformRoot, true);
    assert.equal((await app.call('POST', '/projects', { name: 'Nope' }, rootToken)).status, 402);
    rootTenant.subscriptionStatus = 'trial';
    rootTenant.suspendedReason = null;
  } finally { app.close(); }
});

test('root revocation is immediate: demotion or email removal kills platform + billing approve', async () => {
  const app = await startRootApp();
  try {
    const root = await app.call('POST', '/auth/register',
      { tenantName: 'Akspira', email: 'root@example.com', password: 'strong-pass-1', claimCode: CLAIM });
    const rootToken = root.json.token as string;
    const shop = await app.call('POST', '/auth/register',
      { tenantName: 'Shop', email: 'shop@example.com', password: 'strong-pass-1' });
    const shopToken = shop.json.token as string;

    // Shop creates a subscription order + reference for root to approve.
    const order = await app.call('POST', '/billing/orders',
      { kind: 'subscription', plan: 'growth' }, shopToken);
    assert.equal(order.status, 201, order.text);
    const ref = await app.call('POST', `/billing/orders/${order.json.id}/reference`,
      { reference: 'UPI-REF-1' }, shopToken);
    assert.equal(ref.status, 200, ref.text);
    // Non-root cannot self-approve.
    assert.equal((await app.call('POST', `/billing/orders/${order.json.id}/approve`, {}, shopToken)).status, 403);

    const rootUser = [...app.ctx.store.users.values()].find((u) => u.email === 'root@example.com')!;
    // Demote root to agent: same JWT, platform + approve now 403, flag false.
    rootUser.role = 'agent';
    assert.equal((await app.call('GET', '/platform/status', undefined, rootToken)).status, 403);
    assert.equal((await app.call('GET', '/me', undefined, rootToken)).json.user.platformRoot, false);
    assert.equal((await app.call('POST', `/billing/orders/${order.json.id}/approve`, {}, rootToken)).status, 403);
    assert.equal((await app.call('POST', '/billing/admin/suspend',
      { tenantId: shop.json.tenant.id }, rootToken)).status, 403);
    rootUser.role = 'owner';
    assert.equal((await app.call('GET', '/platform/status', undefined, rootToken)).status, 200);

    // Remove email from the allowlist (env change + restart equivalent):
    // root powers gone even though account + JWT are untouched.
    const saved = app.ctx.auth.platformAdminEmails;
    app.ctx.auth.platformAdminEmails = [];
    assert.equal((await app.call('GET', '/platform/tenants', undefined, rootToken)).status, 403);
    assert.equal((await app.call('GET', '/me', undefined, rootToken)).json.user.platformRoot, false);
    app.ctx.auth.platformAdminEmails = saved;

    // Restored root can approve; order activates exactly once.
    const approved = await app.call('POST', `/billing/orders/${order.json.id}/approve`, {}, rootToken);
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.json.status, 'paid');
  } finally { app.close(); }
});
