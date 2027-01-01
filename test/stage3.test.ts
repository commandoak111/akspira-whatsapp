import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, createContextAsync } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { seedDemo } from '../src/seed.ts';
import { Store } from '../src/store/store.ts';
import { buildUpsert, loadStoreFromPg, persistStoreToPg, rowToColumns, ENTITY_DEFS } from '../src/store/pg-sync.ts';
import type { PgPoolLike } from '../src/store/pg-store.ts';
import {
  buildButtonsPayload, buildCataloguePayload, buildListPayload, buildMediaPayload,
} from '../src/modules/meta-client.ts';
import { parseMessagingLimit } from '../src/modules/onboarding.service.ts';
import { redact } from '../src/core/logger.ts';
import { startTestApp } from './helpers.ts';

/** In-memory fake Postgres: understands our upserts, selects and migrations bookkeeping. */
function fakePool() {
  const tables = new Map<string, Map<string, Record<string, unknown>>>();
  const queries: Array<{ text: string; params: unknown[] }> = [];
  const table = (name: string) => {
    if (!tables.has(name)) tables.set(name, new Map());
    return tables.get(name)!;
  };
  const pool: PgPoolLike = {
    async query(text: string, params: unknown[] = []) {
      queries.push({ text, params });
      const t = text.trim().toLowerCase();
      if (['begin','commit','rollback'].includes(t) || t.startsWith('select pg_advisory') || t.startsWith('--') || t.startsWith('create table') || t.startsWith('alter table') || t.startsWith('create index') || t.startsWith('create extension')) {
        return { rows: [] };
      }
      if (t.startsWith('select name') && t.includes('from schema_migrations')) {
        return { rows: [...table('schema_migrations').values()] };
      }
      const insMig = t.match(/^insert into schema_migrations/);
      if (insMig) {
        table('schema_migrations').set(String(params[0]), { name: params[0], checksum: params[1] ?? null });
        return { rows: [] };
      }
      if (t.startsWith('update schema_migrations')) { const r=table('schema_migrations').get(String(params[1])); if(r) r.checksum=params[0]; return {rows:[]}; }
      const ins = text.match(/insert into (\w+) \(([^)]+)\) values/i);
      if (ins) {
        const cols = ins[2].split(',').map((c) => c.trim());
        const row: Record<string, unknown> = {};
        cols.forEach((c, i) => { row[c] = params[i]; });
        table(ins[1]).set(String(row.id), { ...(table(ins[1]).get(String(row.id)) || {}), ...row });
        return { rows: [row] };
      }
      const sel = t.match(/^select \* from (\w+)/);
      if (sel) return { rows: [...table(sel[1]).values()] };
      throw new Error(`fakePool: unhandled query: ${text.slice(0, 80)}`);
    },
    async end() { /* noop */ },
  };
  return { pool, tables, queries };
}

function testConfig(extra: Record<string, string> = {}) {
  return loadConfig({
    JWT_SECRET: 'test-secret', TOKEN_ENCRYPTION_KEY: 'test-encryption-key-123456',
    META_APP_ID: 'app-123', META_APP_SECRET: 'app-secret',
    META_EMBEDDED_SIGNUP_CONFIG_ID: 'cfg-456', PUBLIC_BASE_URL: 'https://api.example.in',
    ...extra,
  } as NodeJS.ProcessEnv);
}

test('pg-sync: buildUpsert is parameterised, rowToColumns snake_cases + json-encodes', () => {
  const def = ENTITY_DEFS.find((d) => d.table === 'contacts')!;
  const cols = rowToColumns(def, {
    id: 'c1', tenantId: 't1', waId: "9199'; drop table contacts;--",
    tags: ['vip'], flowState: { step: 'idle', data: {} }, optedIn: true,
  });
  assert.equal(cols.tenant_id, 't1');
  assert.equal(cols.flow_state, '{"step":"idle","data":{}}');
  const q = buildUpsert('contacts', cols);
  assert.match(q.text, /insert into contacts \(/);
  assert.match(q.text, /on conflict \(id\) do update set/);
  assert.ok(!q.text.includes('drop table'), 'user input must stay a param');
  assert.ok(q.params.includes("9199'; drop table contacts;--"));
});

test('pg-sync: persist -> load round-trip restores store incl. wallet + dedupe', async () => {
  const { pool, tables } = fakePool();
  const ctx = createContext(testConfig());
  const seeded = seedDemo(ctx)!;
  const count = await persistStoreToPg(pool, ctx.store);
  assert.ok(count > 10, `expected many rows persisted, got ${count}`);
  assert.equal(tables.get('tenants')!.size, 1);
  assert.equal(tables.get('products')!.size, 6); // Wave3 seed: 3 dental + 3 boutique

  const fresh = new Store();
  const loaded = await loadStoreFromPg(pool, fresh);
  assert.equal(loaded, count);
  assert.equal(fresh.tenants.get(seeded.tenant.id)?.name, seeded.tenant.name);
  assert.equal(fresh.contacts.get(seeded.contact.id)?.waId, '919876543210');
  assert.deepEqual(fresh.contacts.get(seeded.contact.id)?.tags, ['demo', 'regular']);
  assert.equal(fresh.walletBalances.get(seeded.project.id), 100_000);
  assert.equal(fresh.products.size, 6);
});

test('createContextAsync with DATABASE_URL pool: migrations + hydrate + persist on mutation', async () => {
  const { pool, tables } = fakePool();
  const ctx = await createContextAsync(testConfig(), { pgPool: pool });
  assert.ok(ctx.persister, 'persister attached');
  assert.equal(tables.get('schema_migrations')!.size, 13, '001..013 applied');
  const seeded = seedDemo(ctx)!;
  await ctx.persister!.persist();
  assert.equal(tables.get('projects')!.size, 2); // dental + boutique demo projects

  // Second context (simulating worker) hydrates the same state from PG.
  const workerCtx = await createContextAsync(testConfig(), { pgPool: pool });
  assert.equal(workerCtx.store.projects.get(seeded.project.id)?.name, 'Akspira Dental Care');
  assert.equal(workerCtx.wallet.balancePaise(seeded.project.id), 100_000);
  const ready = await workerCtx.ready();
  assert.equal(ready.store, 'postgres');
});

test('onboarding: embedded signup code -> token -> WABA -> register -> subscribe -> complete', async () => {
  const calls: string[] = [];
  const fakeFetch = async (url: string, init: { method: string }) => {
    calls.push(`${init.method} ${url}`);
    const json = async () => {
      if (url.includes('/oauth/access_token')) return { access_token: 'biz-token-xyz' };
      if (url.includes('/phone_numbers')) return { data: [{
        id: 'phone-1', display_phone_number: '+91 90000 11111', verified_name: 'Akspira Dental',
        quality_rating: 'GREEN', messaging_limit_tier: 'TIER_1K', status: 'PENDING',
      }] };
      if (url.includes('/register')) return { success: true };
      if (url.includes('/subscribed_apps')) return { success: true };
      if (url.includes('/waba-1')) return { id: 'waba-1', name: 'Akspira Dental' };
      return {};
    };
    return { status: 200, json };
  };
  const ctx = createContext(testConfig(), { metaFetchFn: fakeFetch });
  const seeded = seedDemo(ctx)!;
  const status = await ctx.onboarding.completeEmbeddedSignup(
    seeded.tenant.id, seeded.project.id,
    { code: 'signup-code', wabaId: 'waba-1', phoneNumberId: 'phone-1', pin: '123456' }, 'owner@test');
  assert.equal(status.onboardingStatus, 'complete');
  assert.equal(status.metaConnected, true);
  assert.equal(status.displayPhone, '+91 90000 11111');
  assert.equal(status.messagingLimit, 1000);
  assert.equal(status.quality, 'green');
  // Token stored encrypted, never plaintext, never in status payload.
  const project = ctx.store.projects.get(seeded.project.id)!;
  assert.ok(project.metaTokenEncrypted?.startsWith('v1.'));
  assert.ok(!JSON.stringify(status).includes('biz-token-xyz'));
  // WA-A14: code + secret travel in the POST body, never the URL.
  assert.ok(calls.some((c) => c.startsWith('POST ') && c.includes('/oauth/access_token') && !c.includes('code=')));
  assert.ok(calls.some((c) => c.endsWith('/phone-1/register')));
  assert.ok(calls.some((c) => c.endsWith('/waba-1/subscribed_apps')));
});

test('onboarding: bad PIN / missing config fail clearly; messaging limit parsing', async () => {
  assert.equal(parseMessagingLimit('TIER_250'), 250);
  assert.equal(parseMessagingLimit('TIER_10K'), 10000);
  assert.equal(parseMessagingLimit('TIER_100000'), 100000);
  assert.equal(parseMessagingLimit(undefined), 250);
  const noCfg = createContext(loadConfig({ JWT_SECRET: 'x' } as NodeJS.ProcessEnv));
  const seeded = seedDemo(noCfg)!;
  await assert.rejects(
    () => noCfg.onboarding.completeEmbeddedSignup(seeded.tenant.id, seeded.project.id, { code: 'c', wabaId: 'w' }, 'a'),
    /META_APP_ID/);
  assert.equal(noCfg.onboarding.signupConfig().configured, false);
});

test('media/interactive/catalogue payload builders follow Meta shapes', () => {
  const img = buildMediaPayload('9199', 'image', { link: 'https://x.in/a.jpg', caption: 'Hi' }) as any;
  assert.equal(img.type, 'image');
  assert.deepEqual(img.image, { link: 'https://x.in/a.jpg', caption: 'Hi' });
  const doc = buildMediaPayload('9199', 'document', { id: 'm1', filename: 'bill.pdf' }) as any;
  assert.deepEqual(doc.document, { id: 'm1', filename: 'bill.pdf' });
  assert.throws(() => buildMediaPayload('9199', 'audio', {}), /link or a media id/);

  const btn = buildButtonsPayload('9199', 'Menu?', ['Price', 'Book', 'Location', 'Extra']) as any;
  assert.equal(btn.interactive.action.buttons.length, 3);
  const list = buildListPayload('9199', 'Pick', 'Choose', [{ id: 'a', title: 'Cleaning' }]) as any;
  assert.equal(list.interactive.type, 'list');
  assert.equal(list.interactive.action.sections[0].rows[0].title, 'Cleaning');

  const cat = buildCataloguePayload('9199', 'Browse', 'cat-1') as any;
  assert.equal(cat.interactive.type, 'catalog_message');
  const one = buildCataloguePayload('9199', 'This one', 'cat-1', ['SKU-1']) as any;
  assert.equal(one.interactive.type, 'product');
  assert.equal(one.interactive.action.product_retailer_id, 'SKU-1');
  const many = buildCataloguePayload('9199', 'These', 'cat-1', ['SKU-1', 'SKU-2']) as any;
  assert.equal(many.interactive.type, 'product_list');
});

test('sendMedia/sendInteractive/sendCatalogue: mock dispatch, window + opt-out rules', async () => {
  const ctx = createContext(testConfig());
  const seeded = seedDemo(ctx)!;
  const contact = seeded.contact;
  // Outside window first.
  await assert.rejects(() => ctx.sender.sendMedia(contact, 'image', { link: 'https://x.in/a.jpg' }), /24-hour/);
  contact.lastInboundAt = ctx.store.now();
  const media = await ctx.sender.sendMedia(contact, 'image', { link: 'https://x.in/a.jpg', caption: 'Offer' });
  assert.equal(media.mock, true);
  assert.equal(media.message.type, 'image');
  assert.equal(media.message.mediaUrl, 'https://x.in/a.jpg');
  const inter = await ctx.sender.sendInteractive(contact, 'Menu?', ['Price', 'Book']);
  assert.equal(inter.message.type, 'interactive');
  await assert.rejects(() => ctx.sender.sendCatalogue(contact, 'Browse', ['DENTAL-CLEANING']), /catalogId/);
  seeded.project.catalogId = 'cat-1';
  const cat = await ctx.sender.sendCatalogue(contact, 'Browse', ['DENTAL-CLEANING']);
  assert.equal(cat.message.type, 'catalogue');
  ctx.contacts.setOptIn(seeded.tenant.id, contact.id, false);
  await assert.rejects(() => ctx.sender.sendInteractive(contact, 'Menu?', ['Price']), /opted out/);
});

test('products CRUD: validation, duplicate SKU conflict, tenant isolation', async () => {
  const ctx = createContext(testConfig());
  const seeded = seedDemo(ctx)!;
  assert.equal(ctx.catalogue.listProducts(seeded.tenant.id, seeded.project.id).length, 3); // dental catalogue
  assert.throws(() => ctx.catalogue.createProduct(seeded.tenant.id, {
    projectId: seeded.project.id, retailerId: 'DENTAL-CLEANING', name: 'Dup',
  }), /already exists/);
  assert.throws(() => ctx.catalogue.createProduct(seeded.tenant.id, {
    projectId: seeded.project.id, retailerId: 'X', name: 'Bad price', pricePaise: -5,
  }), /pricePaise/);
  const other = ctx.auth.register({ tenantName: 'Other', email: 'o@test.in', password: 'long-enough' });
  const product = ctx.catalogue.listProducts(seeded.tenant.id, seeded.project.id)[0]; // dental product
  assert.throws(() => ctx.catalogue.getProduct(other.tenant.id, product.id), /not found/i);
  const updated = ctx.catalogue.updateProduct(seeded.tenant.id, product.id, { availability: 'out of stock' });
  assert.equal(updated.availability, 'out of stock');
  const sel = ctx.catalogue.cataloguePayload(seeded.tenant.id, seeded.project.id, '9199', 'Browse', [product.id]);
  assert.deepEqual(sel.retailerIds, [product.retailerId]);
});

test('flow menu now sends interactive; webhook list_reply + media inbound recorded', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const contactId = app.seeded.contact.id;
    const sim = await app.call('POST', '/flows/simulate', { contactId, text: 'hi' }, token);
    assert.equal(sim.status, 200);
    const msgs = [...app.ctx.store.messages.values()].filter((m) => m.direction === 'out');
    assert.ok(msgs.some((m) => m.type === 'interactive'), 'menu should be interactive buttons');
    // HTTP routes: products, media, onboarding status, health/ready/legal
    const products = await app.call('GET', `/products?projectId=${app.seeded.project.id}`, undefined, token);
    assert.equal(products.json.length, 3); // dental catalogue (boutique has its own 3)
    const media = await app.call('POST', '/messages/media',
      { contactId, kind: 'document', link: 'https://x.in/bill.pdf', filename: 'bill.pdf' }, token);
    assert.equal(media.status, 201);
    const status = await app.call('GET', `/projects/${app.seeded.project.id}/onboarding/status`, undefined, token);
    assert.equal(status.json.onboardingStatus, 'not_started');
    const health = await app.call('GET', '/health');
    assert.equal(health.json.stage, 5);
    assert.equal(health.json.version, '0.6.0');
    const ready = await app.call('GET', '/ready');
    assert.equal(ready.json.store, 'in-memory');
    const privacy = await app.call('GET', '/privacy');
    assert.match(privacy.text, /Privacy Policy/);
    const terms = await app.call('GET', '/terms');
    assert.match(terms.text, /Terms of Service/);
  } finally { app.close(); }
});

test('logger redact hides secrets recursively', () => {
  const out = redact({ accessToken: 'abc', nested: { password: 'x', ok: 1 }, pin: '123456' }) as any;
  assert.equal(out.accessToken, '[redacted]');
  assert.equal(out.nested.password, '[redacted]');
  assert.equal(out.nested.ok, 1);
  assert.equal(out.pin, '[redacted]');
});
