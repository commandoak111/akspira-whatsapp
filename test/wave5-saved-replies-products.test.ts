/**
 * Wave5 extra depth:
 *  - saved replies CRUD: tenant+project scoped, creator-or-admin edit,
 *    soft delete, label uniqueness, validation, audit trail, pg entity
 *  - products: soft delete + SKU re-create, catalogue readiness issues
 *  - audit facets endpoint contract (UI dropdowns) + agent gating
 *  - migration 011 shape, CORS DELETE, backup snapshot round-trip
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { startTestApp } from './helpers.ts';
import { hashPassword } from '../src/core/password.ts';
import { ENTITY_DEFS } from '../src/store/pg-sync.ts';
import { exportStoreSnapshot, restoreStoreSnapshot } from '../src/modules/backup.service.ts';

async function makeAgent(app: Awaited<ReturnType<typeof startTestApp>>, tenantId: string,
  email = 'agent@akspira.local') {
  const id = app.ctx.store.id();
  app.ctx.store.users.set(id, {
    id, tenantId, email,
    passwordHash: hashPassword('agent-password'), role: 'agent', createdAt: app.ctx.store.now(),
  });
  const r = await app.call('POST', '/auth/login', { email, password: 'agent-password' });
  return r.json.token as string;
}

async function registerTenantB(app: Awaited<ReturnType<typeof startTestApp>>) {
  const r = await app.call('POST', '/auth/register',
    { tenantName: 'Other Clinic', email: 'other@example.com', password: 'other-password' });
  assert.equal(r.status, 201);
  const proj = await app.call('POST', '/projects', { name: 'Other Project' }, r.json.token);
  return { token: r.json.token as string, projectId: proj.json.id as string };
}

test('wave5 saved replies: seeded per project, CRUD + validation + audit', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const pid = app.seeded.project.id;
    const seeded = await app.call('GET', `/saved-replies?projectId=${pid}`, undefined, token);
    assert.equal(seeded.status, 200);
    assert.deepEqual(seeded.json.map((r: any) => r.label), ['Offer', 'Pain advice', 'Reports']);
    assert.ok(seeded.json.every((r: any) => r.projectId === pid && r.createdBy === 'demo@akspira.local'));
    // Boutique replies do not leak into the dental project list.
    const boutique = await app.call('GET',
      `/saved-replies?projectId=${app.seeded.boutique.project.id}`, undefined, token);
    assert.deepEqual(boutique.json.map((r: any) => r.label), ['New collection', 'Delivery']);

    const created = await app.call('POST', '/saved-replies',
      { projectId: pid, label: 'Parking', body: 'Parking clinic pinnadi irukku nga.' }, token);
    assert.equal(created.status, 201);
    assert.equal(created.json.sortOrder, 3, 'appended after seeded replies');

    // Validation + duplicate label (case-insensitive) + missing project.
    assert.equal((await app.call('POST', '/saved-replies',
      { projectId: pid, label: 'parking', body: 'dup' }, token)).status, 409);
    assert.equal((await app.call('POST', '/saved-replies',
      { projectId: pid, label: '', body: 'x' }, token)).status, 400);
    assert.equal((await app.call('POST', '/saved-replies',
      { projectId: pid, label: 'x'.repeat(41), body: 'x' }, token)).status, 400);
    assert.equal((await app.call('POST', '/saved-replies',
      { projectId: pid, label: 'Long', body: 'x'.repeat(2001) }, token)).status, 400);
    assert.equal((await app.call('POST', '/saved-replies',
      { label: 'NoProject', body: 'x' }, token)).status, 400);

    const patched = await app.call('PATCH', `/saved-replies/${created.json.id}`,
      { body: 'Parking clinic pinnadiye irukku nga, free dhaan.' }, token);
    assert.equal(patched.status, 200);
    assert.match(patched.json.body, /free dhaan/);
    // Rejected patch mutates nothing.
    assert.equal((await app.call('PATCH', `/saved-replies/${created.json.id}`,
      { label: 'Offer' }, token)).status, 409);
    const after = await app.call('GET', `/saved-replies?projectId=${pid}`, undefined, token);
    assert.equal(after.json.find((r: any) => r.id === created.json.id).label, 'Parking');

    const deleted = await app.call('DELETE', `/saved-replies/${created.json.id}`, undefined, token);
    assert.equal(deleted.status, 200);
    assert.ok(deleted.json.deletedAt, 'soft delete timestamp returned');
    const list = await app.call('GET', `/saved-replies?projectId=${pid}`, undefined, token);
    assert.ok(!list.json.some((r: any) => r.id === created.json.id), 'deleted reply hidden');
    assert.equal((await app.call('DELETE', `/saved-replies/${created.json.id}`, undefined, token)).status, 404);
    // Label is free again after soft delete.
    assert.equal((await app.call('POST', '/saved-replies',
      { projectId: pid, label: 'Parking', body: 'Meendum add panniyachu.' }, token)).status, 201);

    const audit = await app.call('GET', '/audit?action=saved_reply&limit=50', undefined, token);
    const actions = audit.json.entries.map((e: any) => e.action);
    for (const a of ['saved_reply.created', 'saved_reply.updated', 'saved_reply.deleted']) {
      assert.ok(actions.includes(a), `audit has ${a}`);
    }
  } finally { app.close(); }
});

test('wave5 saved replies: agent reads/adds, only creator-or-admin edits; tenant isolation', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const pid = app.seeded.project.id;
    const agent = await makeAgent(app, app.seeded.tenant.id);
    const agent2 = await makeAgent(app, app.seeded.tenant.id, 'agent2@akspira.local');

    assert.equal((await app.call('GET', `/saved-replies?projectId=${pid}`, undefined, agent)).status, 200);
    const mine = await app.call('POST', '/saved-replies',
      { projectId: pid, label: 'Agent note', body: 'Agent create panna reply.' }, agent);
    assert.equal(mine.status, 201);
    assert.equal(mine.json.createdBy, 'agent@akspira.local');
    // Creator edits own; another agent cannot; owner can.
    assert.equal((await app.call('PATCH', `/saved-replies/${mine.json.id}`,
      { body: 'Edited by creator.' }, agent)).status, 200);
    assert.equal((await app.call('PATCH', `/saved-replies/${mine.json.id}`,
      { body: 'Hijack' }, agent2)).status, 403);
    assert.equal((await app.call('DELETE', `/saved-replies/${mine.json.id}`, undefined, agent2)).status, 403);
    // Agent cannot edit/delete the owner's seeded reply.
    const seeded = (await app.call('GET', `/saved-replies?projectId=${pid}`, undefined, agent)).json;
    const offer = seeded.find((r: any) => r.label === 'Offer');
    assert.equal((await app.call('PATCH', `/saved-replies/${offer.id}`, { body: 'x' }, agent)).status, 403);
    assert.equal((await app.call('DELETE', `/saved-replies/${offer.id}`, undefined, agent)).status, 403);
    assert.equal((await app.call('DELETE', `/saved-replies/${mine.json.id}`, undefined, token)).status, 200);

    // Cross-tenant: list/create/patch/delete are 404 and data stays intact.
    const b = await registerTenantB(app);
    assert.equal((await app.call('GET', `/saved-replies?projectId=${pid}`, undefined, b.token)).status, 404);
    assert.equal((await app.call('POST', '/saved-replies',
      { projectId: pid, label: 'Evil', body: 'x' }, b.token)).status, 404);
    assert.equal((await app.call('PATCH', `/saved-replies/${offer.id}`, { body: 'x' }, b.token)).status, 404);
    assert.equal((await app.call('DELETE', `/saved-replies/${offer.id}`, undefined, b.token)).status, 404);
    const own = await app.call('GET', `/saved-replies?projectId=${b.projectId}`, undefined, b.token);
    assert.deepEqual(own.json, []);
    const still = await app.call('GET', `/saved-replies?projectId=${pid}`, undefined, token);
    assert.ok(still.json.some((r: any) => r.id === offer.id && r.label === 'Offer'));
    // Unauthenticated is 401.
    assert.equal((await app.call('GET', `/saved-replies?projectId=${pid}`)).status, 401);
  } finally { app.close(); }
});

test('wave5 products: soft delete, SKU re-create, agent gating, readiness', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const pid = app.seeded.project.id;
    const agent = await makeAgent(app, app.seeded.tenant.id);

    const created = await app.call('POST', '/products',
      { projectId: pid, retailerId: 'WAVE5-TEST', name: 'Wave5 Test Item', pricePaise: 12300 }, token);
    assert.equal(created.status, 201);
    // Agent: read-only (create/patch/delete/sync stay owner/admin).
    assert.equal((await app.call('GET', `/products?projectId=${pid}`, undefined, agent)).status, 200);
    assert.equal((await app.call('DELETE', `/products/${created.json.id}`, undefined, agent)).status, 403);
    assert.equal((await app.call('PATCH', `/products/${created.json.id}`,
      { name: 'Hijack' }, agent)).status, 403);

    const deleted = await app.call('DELETE', `/products/${created.json.id}`, undefined, token);
    assert.equal(deleted.status, 200);
    assert.ok(deleted.json.deletedAt);
    assert.equal(deleted.json.active, false);
    const list = await app.call('GET', `/products?projectId=${pid}`, undefined, token);
    assert.ok(!list.json.some((p: any) => p.id === created.json.id), 'deleted product hidden');
    assert.equal((await app.call('PATCH', `/products/${created.json.id}`,
      { name: 'Zombie' }, token)).status, 404);
    assert.equal((await app.call('DELETE', `/products/${created.json.id}`, undefined, token)).status, 404);
    // Same SKU can be re-created after soft delete.
    const recreated = await app.call('POST', '/products',
      { projectId: pid, retailerId: 'WAVE5-TEST', name: 'Wave5 Test Item v2', pricePaise: 12400,
        description: 'With description', imageUrl: 'https://example.com/item.jpg' }, token);
    assert.equal(recreated.status, 201);
    assert.notEqual(recreated.json.id, created.json.id);

    // Readiness: seeded dental project is mock (no catalogId/token) -> not
    // ready, with the exact blockers named; per-product warnings present.
    const ready = await app.call('GET', `/projects/${pid}/catalog/readiness`, undefined, token);
    assert.equal(ready.status, 200);
    assert.equal(ready.json.ready, false);
    assert.equal(ready.json.catalogId, null);
    assert.equal(ready.json.metaConnected, false);
    const codes = ready.json.issues.map((i: any) => i.code);
    assert.ok(codes.includes('catalog_not_linked'));
    assert.ok(codes.includes('meta_not_connected'));
    assert.ok(codes.includes('missing_image'), 'seeded products have no image');
    assert.ok(codes.includes('never_synced'));
    assert.ok(ready.json.active >= 4 && ready.json.total === ready.json.active);
    // The re-created product has image+description: no such warnings for it.
    assert.ok(!ready.json.issues.some((i: any) =>
      i.productId === recreated.json.id && (i.code === 'missing_image' || i.code === 'missing_description')));
    // Agent may view readiness (read-only, like sync-report); cross-tenant 404.
    assert.equal((await app.call('GET', `/projects/${pid}/catalog/readiness`, undefined, agent)).status, 200);
    const b = await registerTenantB(app);
    assert.equal((await app.call('GET', `/projects/${pid}/catalog/readiness`, undefined, b.token)).status, 404);
    assert.equal((await app.call('DELETE', `/products/${recreated.json.id}`, undefined, b.token)).status, 404);
    // Empty project readiness names no_products.
    const empty = await app.call('GET', `/projects/${b.projectId}/catalog/readiness`, undefined, b.token);
    assert.ok(empty.json.issues.some((i: any) => i.code === 'no_products' && i.severity === 'error'));

    const audit = await app.call('GET', '/audit?action=product.deleted', undefined, token);
    assert.ok(audit.json.entries.some((e: any) => e.detail.includes('WAVE5-TEST')));
  } finally { app.close(); }
});

test('wave5 audit facets: distinct actors/actions, tenant-scoped, agent 403', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const agent = await makeAgent(app, app.seeded.tenant.id);
    await app.call('POST', '/saved-replies',
      { projectId: app.seeded.project.id, label: 'Facet probe', body: 'x' }, token);
    const facets = await app.call('GET', '/audit/facets', undefined, token);
    assert.equal(facets.status, 200);
    assert.ok(facets.json.actors.includes('demo@akspira.local'));
    assert.ok(facets.json.actions.includes('saved_reply.created'));
    assert.deepEqual(facets.json.actions, [...facets.json.actions].sort(), 'sorted for dropdowns');
    assert.equal(new Set(facets.json.actors).size, facets.json.actors.length, 'distinct actors');
    assert.equal((await app.call('GET', '/audit/facets', undefined, agent)).status, 403);
    assert.equal((await app.call('GET', '/audit', undefined, agent)).status, 403);
    const b = await registerTenantB(app);
    const bFacets = await app.call('GET', '/audit/facets', undefined, b.token);
    assert.ok(!bFacets.json.actions.includes('saved_reply.created'), 'no cross-tenant facet leak');
  } finally { app.close(); }
});

test('wave5 persistence shape: migration 011, pg entity, CORS DELETE, backup round-trip', async () => {
  const sql = await readFile(new URL('../db/migrations/011_wave5_saved_replies.sql', import.meta.url), 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS saved_replies/);
  assert.match(sql, /saved_replies_project_label_unique[\s\S]*WHERE deleted_at IS NULL/);
  assert.match(sql, /ALTER TABLE products ADD COLUMN IF NOT EXISTS deleted_at/);
  assert.match(sql, /products_project_retailer_live_unique[\s\S]*WHERE deleted_at IS NULL/);
  assert.ok(ENTITY_DEFS.some((d) => d.table === 'saved_replies' && d.collection === 'savedReplies'));

  const app = await startTestApp();
  try {
    const res = await fetch(`${app.base}/saved-replies`, { method: 'OPTIONS' });
    assert.match(res.headers.get('access-control-allow-methods') || '', /DELETE/);

    const snapshot = exportStoreSnapshot(app.ctx.store);
    assert.ok(snapshot.collections.savedReplies.length >= 5, 'seeded replies in snapshot');
    const restored = restoreStoreSnapshot(snapshot);
    assert.equal(restored.savedReplies.size, app.ctx.store.savedReplies.size);
    const labels = [...restored.savedReplies.values()].map((r) => r.label).sort();
    assert.deepEqual(labels, ['Delivery', 'New collection', 'Offer', 'Pain advice', 'Reports']);
  } finally { app.close(); }
});
