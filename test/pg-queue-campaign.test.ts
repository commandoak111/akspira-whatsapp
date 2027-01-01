import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers.ts';
import { PgRepository, buildInsert, buildTenantUpdate, rowMappers, type PgPoolLike } from '../src/store/pg-store.ts';
import { TokenBucket, backoffDelayMs, InMemoryQueue, createQueue, BullMqQueue } from '../src/modules/queue.service.ts';
import { runMigrations } from '../src/migrate.ts';

function fakePool(responder: (text: string, params?: unknown[]) => Array<Record<string, unknown>>) {
  const calls: Array<{ text: string; params?: unknown[] }> = [];
  const pool: PgPoolLike = {
    query: async (text, params) => { calls.push({ text, params }); return { rows: responder(text, params) }; },
  };
  return { pool, calls };
}

test('pg adapter: parameterised tenant-scoped queries + row mapping', async () => {
  const { pool, calls } = fakePool((text) => {
    if (text.includes('from contacts')) {
      return [{
        id: 'c1', tenant_id: 't1', project_id: 'p1', wa_id: '919876543210', name: 'Priya',
        tags: ['lead'], attributes: {}, opted_in: true, opted_out_at: null,
        last_inbound_at: new Date('2026-12-26T10:00:00Z'), opt_in_source: 'website',
        flow_state: { step: 'idle', data: {} }, created_at: new Date('2026-12-26T09:00:00Z'),
      }];
    }
    return [];
  });
  const repo = new PgRepository(pool);
  const contacts = await repo.listContacts('t1', { projectId: 'p1', tag: 'lead' });
  assert.equal(contacts[0].waId, '919876543210');
  assert.equal(contacts[0].lastInboundAt, '2026-12-26T10:00:00.000Z');
  assert.match(calls[0].text, /tenant_id = \$1/);
  assert.match(calls[0].text, /project_id = \$2/);
  assert.deepEqual(calls[0].params, ['t1', 'p1', 'lead']);
  assert.ok(!calls[0].text.includes('t1')); // never interpolated

  const ins = buildInsert('messages', { tenant_id: 't1', body: "x'); drop table users;--" });
  assert.equal(ins.text, 'insert into messages (tenant_id, body) values ($1, $2) returning *');
  assert.equal(ins.params[1], "x'); drop table users;--"); // stays a param

  const upd = buildTenantUpdate('contacts', 't1', 'c1', { name: 'New' });
  assert.match(upd.text, /where tenant_id = \$1 and id = \$2/);
  assert.deepEqual(upd.params, ['t1', 'c1', 'New']);

  const project = rowMappers.project({
    id: 'p1', tenant_id: 't1', name: 'Clinic', package: 'growth', waba_id: 'w1',
    phone_number_id: '123', meta_token_encrypted: 'v1.a.b.c', created_at: '2026-12-26T00:00:00Z',
  });
  assert.equal(project.metaTokenEncrypted, 'v1.a.b.c');
});

test('migration runner: applies pending in order, skips applied', async () => {
  const applied: string[] = [];
  const { pool, calls } = fakePool((text, params) => {
    if (text.startsWith('select name from schema_migrations')) return [{ name: '001_init.sql' }];
    if (text.startsWith('insert into schema_migrations')) applied.push(String(params?.[0]));
    return [];
  });
  const done = await runMigrations(pool);
  assert.deepEqual(done, ['002_stage2.sql', '003_stage3.sql', '004_stage4.sql', '005_slice1_inbox.sql', '006_slice2_business_flow.sql', '007_slice3_billing.sql', '008_pilot_hardening.sql', '009_wave3_hardening.sql', '010_wave4_catalog_unique.sql', '011_wave5_saved_replies.sql', '012_user_token_version.sql', '013_subscription_change_requests.sql']);
  assert.deepEqual(applied, ['002_stage2.sql', '003_stage3.sql', '004_stage4.sql', '005_slice1_inbox.sql', '006_slice2_business_flow.sql', '007_slice3_billing.sql', '008_pilot_hardening.sql', '009_wave3_hardening.sql', '010_wave4_catalog_unique.sql', '011_wave5_saved_replies.sql', '012_user_token_version.sql', '013_subscription_change_requests.sql']);
  assert.ok(calls.some((c) => c.text.includes('create table if not exists refresh_tokens')));
});

test('token bucket pacing + backoff policy', () => {
  let now = 0;
  const bucket = new TokenBucket({ capacity: 2, refillPerMinute: 60, nowFn: () => now });
  assert.equal(bucket.reserve('t1'), 0);
  assert.equal(bucket.reserve('t1'), 0);
  assert.equal(bucket.reserve('t1'), 1000); // 60/min => 1 token/sec
  assert.equal(bucket.reserve('t1'), 2000);
  assert.equal(bucket.reserve('t2'), 0); // per-tenant isolation
  now += 3000;
  assert.equal(bucket.tryConsume('t1'), true);
  assert.equal(backoffDelayMs(1, 1000), 1000);
  assert.equal(backoffDelayMs(2, 1000), 2000);
  assert.equal(backoffDelayMs(3, 1000), 4000);
  assert.equal(backoffDelayMs(99, 1000), 60_000);
});

test('in-memory queue retries with backoff then succeeds / fails', async () => {
  const queue = new InMemoryQueue();
  let tries = 0;
  queue.process('flaky', async () => { tries += 1; if (tries < 3) throw new Error('boom'); });
  const job = await queue.add('flaky', {}, { attempts: 3, backoffBaseMs: 1 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(tries, 3);
  assert.equal(job.status, 'done');

  const queue2 = new InMemoryQueue();
  queue2.process('always-fail', async () => { throw new Error('nope'); });
  const job2 = await queue2.add('always-fail', {}, { attempts: 2, backoffBaseMs: 1 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(job2.status, 'failed');
  assert.equal(job2.error, 'nope');
  assert.ok(createQueue('redis://localhost:6379') instanceof BullMqQueue);
  assert.ok(createQueue(null) instanceof InMemoryQueue);
});

test('campaign execution: recipients tracked, pause/cancel, opt-out at send skipped', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const projectId = app.seeded.project.id;
    for (const n of ['919000000021', '919000000022', '919000000023']) {
      await app.call('POST', '/contacts', { projectId, waId: n, tags: ['promo'] }, token);
    }
    const campaign = await app.call('POST', '/campaigns',
      { projectId, templateId: app.seeded.templates.offer.id, name: 'Promo', audienceTag: 'promo' }, token);
    const sent = await app.call('POST', `/campaigns/${campaign.json.id}/send`, {}, token);
    assert.equal(sent.json.status, 'sent');
    const recips = await app.call('GET', `/campaigns/${campaign.json.id}/recipients`, undefined, token);
    assert.equal(recips.json.counts.mock, 3); // WA-A2: mock dispatch, honest status
    assert.ok(recips.json.recipients.every((r: any) => r.messageId && r.costPaise === 0));

    // Scheduled campaign -> pause -> cancel; recipients cancelled, nothing sent
    const future = new Date(Date.now() + 3600_000).toISOString();
    const c2 = await app.call('POST', '/campaigns',
      { projectId, templateId: app.seeded.templates.offer.id, name: 'Later', audienceTag: 'promo', scheduledAt: future }, token);
    const queued = await app.call('POST', `/campaigns/${c2.json.id}/send`, {}, token);
    assert.equal(queued.json.status, 'scheduled');
    assert.equal((await app.call('POST', `/campaigns/${c2.json.id}/pause`, {}, token)).json.status, 'paused');
    assert.equal((await app.call('POST', `/campaigns/${c2.json.id}/cancel`, {}, token)).json.status, 'cancelled');
    const recips2 = await app.call('GET', `/campaigns/${c2.json.id}/recipients`, undefined, token);
    assert.equal(recips2.json.counts.cancelled, 3);
  } finally { app.close(); }
});

test('campaign recipient who opts out after queueing is skipped, not charged', async () => {
  const app = await startTestApp();
  try {
    const { ctx, seeded } = app;
    const contact = ctx.contacts.createContact(seeded.tenant.id,
      { projectId: seeded.project.id, waId: '919000000099', tags: ['late'] });
    const campaign = ctx.campaigns.createCampaign(seeded.tenant.id,
      { projectId: seeded.project.id, templateId: seeded.templates.offer.id, name: 'Late', audienceTag: 'late' });
    // Queue manually so we can opt out before the worker runs
    campaign.status = 'sending';
    const recipient = {
      id: ctx.store.id(), tenantId: seeded.tenant.id, campaignId: campaign.id,
      contactId: contact.id, messageId: null, status: 'queued' as const,
      costPaise: 0, error: null, createdAt: ctx.store.now(), updatedAt: ctx.store.now(),
    };
    ctx.store.campaignRecipients.set(recipient.id, recipient);
    ctx.contacts.setOptIn(seeded.tenant.id, contact.id, false);
    const before = ctx.wallet.balancePaise(seeded.project.id);
    await ctx.campaigns.processRecipient({ recipientId: recipient.id });
    assert.equal(recipient.status, 'skipped');
    assert.equal(ctx.wallet.balancePaise(seeded.project.id), before);
  } finally { app.close(); }
});
