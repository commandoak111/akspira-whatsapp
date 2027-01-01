import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startTestApp } from './helpers.ts';
import { Store } from '../src/store/store.ts';
import {
  ENTITY_DEFS, loadStoreFromPg, persistStoreToPg, rowToColumns,
} from '../src/store/pg-sync.ts';
import { seedDemoProject } from '../src/modules/demo-seed.service.ts';

/**
 * Senior-backend QA fixes (2026-12-31):
 * 1 refresh-token FK insert order, 2 wallet reload = ledger sum,
 * 3 template duplicate 409, 4 campaign resend reuses recipient row,
 * 5 demo-seeded project cannot connect Meta / demo credit non-spendable,
 * 6 test-send cannot manufacture consent, 7 webhook batch isolation.
 */

const signMeta = (raw: string, secret = 'test-app-secret') =>
  'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');

test('qa1 pg-sync: refresh rotation persists old->new replaced_by FK (two-pass)', async () => {
  const store = new Store();
  const base = {
    userId: 'u1', tenantId: 't1', familyId: 'fam-1',
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    createdAt: store.now(),
  };
  // Map order is the bug: old row first, mutated to point at the new row
  // that Postgres has not seen yet.
  store.refreshTokens.set('hash-old', {
    ...base, id: 'rt-old', tokenHash: 'hash-old',
    revokedAt: store.now(), replacedById: 'rt-new',
  });
  store.refreshTokens.set('hash-new', {
    ...base, id: 'rt-new', tokenHash: 'hash-new',
    revokedAt: store.now(), replacedById: 'rt-newer',
  });
  store.refreshTokens.set('hash-newer', {
    ...base, id: 'rt-newer', tokenHash: 'hash-newer',
    revokedAt: null, replacedById: null,
  });

  const table = new Map<string, Record<string, unknown>>();
  const writes: Array<{ id: unknown; replacedBy: unknown }> = [];
  const pool = {
    async query(text: string, params: unknown[] = []) {
      const ins = text.match(/insert into (\w+) \(([^)]+)\) values/i);
      assert.ok(ins, `unexpected query: ${text}`);
      assert.equal(ins[1], 'refresh_tokens');
      const cols = ins[2].split(',').map((c) => c.trim());
      const row: Record<string, unknown> = {};
      cols.forEach((c, i) => { row[c] = params[i]; });
      // Enforce the real FK: replaced_by_id must already exist.
      if (row.replaced_by_id != null && row.replaced_by_id !== row.id
        && !table.has(String(row.replaced_by_id))) {
        const err = new Error('insert or update on table "refresh_tokens" violates '
          + 'foreign key constraint') as Error & { code: string };
        err.code = '23503';
        throw err;
      }
      writes.push({ id: row.id, replacedBy: row.replaced_by_id ?? null });
      table.set(String(row.id), { ...(table.get(String(row.id)) || {}), ...row });
      return { rows: [] };
    },
  };

  await persistStoreToPg(pool as never, store);
  assert.equal(table.size, 3);
  assert.equal(table.get('rt-old')!.replaced_by_id, 'rt-new');
  assert.equal(table.get('rt-new')!.replaced_by_id, 'rt-newer');
  // Successors were inserted (pass 1, link nulled) before links were set.
  const firstNew = writes.findIndex((w) => w.id === 'rt-new' && w.replacedBy === null);
  const linkOld = writes.findIndex((w) => w.id === 'rt-old' && w.replacedBy === 'rt-new');
  assert.ok(firstNew >= 0 && linkOld > firstNew, JSON.stringify(writes));
});

test('qa2 pg-sync: wallet reload balance is ledger sum, not last balanceAfter snapshot', async () => {
  const ledger = [
    // Same-instant / out-of-order rows: last snapshot (999999) is a lie
    // left by a racing writer; signed amounts are the truth.
    { id: 'l1', tenant_id: 't1', project_id: 'p1', amount_paise: 100_000, category: 'topup', reason: 'topup', balance_after_paise: 100_000, created_at: '2026-12-31T00:00:00.000Z', reference_id: 'o1' },
    { id: 'l2', tenant_id: 't1', project_id: 'p1', amount_paise: -86, category: 'marketing', reason: 'send', balance_after_paise: 999_999, created_at: '2026-12-31T00:00:00.000Z', reference_id: null },
    { id: 'l3', tenant_id: 't1', project_id: 'p1', amount_paise: -12, category: 'utility', reason: 'send', balance_after_paise: 5, created_at: '2026-12-31T00:00:01.000Z', reference_id: null },
    { id: 'l4', tenant_id: 't1', project_id: 'p2', amount_paise: 500, category: 'topup', reason: 'topup', balance_after_paise: 123, created_at: '2026-12-31T00:00:00.000Z', reference_id: 'o2' },
  ];
  const pool = {
    async query(text: string) {
      return { rows: text.includes('from wallet_ledger') ? ledger : [] };
    },
  };
  const fresh = new Store();
  fresh.walletBalances.set('p1', 777); // stale in-memory value must be replaced
  await loadStoreFromPg(pool as never, fresh);
  assert.equal(fresh.walletBalances.get('p1'), 100_000 - 86 - 12);
  assert.equal(fresh.walletBalances.get('p2'), 500);
});

test('qa3 templates: duplicate name+language in a project is 409, not a persist 503', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const { tenant, project } = app.seeded;
    const input = {
      projectId: project.id, name: 'qa_offer', category: 'marketing',
      language: 'en', body: 'Offer {{1}}', paramLabels: ['name'],
    };
    const first = await app.call('POST', '/templates', input, token);
    assert.equal(first.status, 201, first.text);

    const dup = await app.call('POST', '/templates',
      { ...input, body: 'Different body {{1}}' }, token);
    assert.equal(dup.status, 409, dup.text);
    assert.match(JSON.stringify(dup.json), /already exists/);
    assert.equal([...app.ctx.store.templates.values()]
      .filter((t) => t.projectId === project.id && t.name === 'qa_offer').length, 1,
      'duplicate row must not linger in memory poisoning later persists');

    // Same name, different language is a different Meta template: allowed.
    const ta = await app.call('POST', '/templates', { ...input, language: 'ta' }, token);
    assert.equal(ta.status, 201, ta.text);
    // Same name+language in a different project: allowed.
    const other = app.ctx.contacts.createProject(tenant.id, { name: 'QA Other Project' });
    const otherTpl = app.ctx.campaigns.createTemplate(tenant.id, { ...input, projectId: other.id });
    assert.equal(otherTpl.name, 'qa_offer');
  } finally { app.close(); }
});

test('qa4 campaigns: resend reuses failed/skipped recipient rows (unique campaign+contact)', async () => {
  const app = await startTestApp();
  try {
    const { tenant, project, templates } = app.seeded;
    const mk = (waId: string, name: string) => app.ctx.contacts.createContact(tenant.id, {
      projectId: project.id, waId, name, tags: ['qa-resend'], optInSource: 'qa-test',
    });
    const a = mk('919111110001', 'Resend A');
    const b = mk('919111110002', 'Resend B');
    const campaign = app.ctx.campaigns.createCampaign(tenant.id, {
      projectId: project.id, templateId: templates.offer.id,
      name: 'QA resend', audienceTag: 'qa-resend',
      params: ['{{name}}', 'QA Biz', '20% off'],
    });
    // Previous attempt left terminal recipient rows; campaign paused.
    const failedId = app.ctx.store.id();
    const skippedId = app.ctx.store.id();
    app.ctx.store.campaignRecipients.set(failedId, {
      id: failedId, tenantId: tenant.id, campaignId: campaign.id, contactId: a.id,
      messageId: 'old-message', status: 'failed', costPaise: 86,
      error: 'Meta down', createdAt: app.ctx.store.now(), updatedAt: app.ctx.store.now(),
    });
    app.ctx.store.campaignRecipients.set(skippedId, {
      id: skippedId, tenantId: tenant.id, campaignId: campaign.id, contactId: b.id,
      messageId: null, status: 'skipped', costPaise: 0,
      error: 'Opted out before send', createdAt: app.ctx.store.now(), updatedAt: app.ctx.store.now(),
    });
    campaign.status = 'paused';

    const sent = await app.ctx.campaigns.sendCampaign(tenant.id, campaign.id);
    const recips = app.ctx.campaigns.recipients(tenant.id, campaign.id);
    assert.equal(recips.length, 2, 'no second row per campaign+contact');
    assert.deepEqual(recips.map((r) => r.id).sort(), [failedId, skippedId].sort(),
      'existing recipient rows are reused, ids stable');
    assert.ok(recips.every((r) => r.status === 'mock' && r.messageId && r.error === null), // WA-A2 mock
      JSON.stringify(recips));
    assert.equal(sent.recipientCount, 2);
  } finally { app.close(); }
});

test('qa5 demo-seeded: flagged, connect refused 409, demo credit non-spendable when live', async () => {
  const app = await startTestApp();
  try {
    const { tenant } = app.seeded;
    const project = app.ctx.contacts.createProject(tenant.id, { name: 'QA Demo Clinic' });
    app.ctx.settings.ensure(project);
    const result = seedDemoProject(
      { store: app.ctx.store, templatePack: app.ctx.templatePack, savedReplies: app.ctx.savedReplies,
        catalogue: app.ctx.catalogue, settings: app.ctx.settings,
        contacts: app.ctx.contacts, wallet: app.ctx.wallet },
      project, { actorEmail: 'owner@qa.in' });
    assert.equal(result.demoSeeded, true);
    assert.ok((project as { demoSeededAt?: string }).demoSeededAt, 'flag marked on project');
    assert.ok(result.totals.walletBalancePaise >= 100_000);

    // The flag is in-memory only: it must never reach Postgres as an
    // unknown column.
    const projectDef = ENTITY_DEFS.find((d) => d.table === 'projects')!;
    const cols = rowToColumns(projectDef, project as unknown as Record<string, unknown>);
    assert.equal('demo_seeded_at' in cols, false);

    // Connect gate: clear 409. Still detected after the flag is lost
    // (Postgres reload) via ledger/contact/audit evidence.
    delete (project as { demoSeededAt?: string }).demoSeededAt;
    assert.equal(app.ctx.contacts.isDemoSeeded(project), true, 're-derived from durable evidence');
    assert.throws(
      () => app.ctx.contacts.assertCanConnectMeta(tenant.id, project.id),
      (e: Error & { status?: number; code?: string }) =>
        e.status === 409 && e.code === 'demo_seeded_project' && /fresh project/.test(e.message));

    // A fresh non-demo project passes the same gate. (New tenant: the
    // seeded growth tenant is at its 3-project quota after the demo one.)
    const real = app.ctx.auth.register({
      tenantName: 'QA Real Clinic', email: 'real@qa.in', password: 'long-enough',
    });
    const fresh = app.ctx.contacts.createProject(real.tenant.id, { name: 'QA Real Clinic' });
    assert.equal(app.ctx.contacts.assertCanConnectMeta(real.tenant.id, fresh.id).id, fresh.id);

    // Defence-in-depth: if a demo project somehow looks live (connected
    // before the guard / direct DB edit), campaign + test sends refuse
    // and the demo credit is untouched.
    const template = [...app.ctx.store.templates.values()]
      .find((t) => t.projectId === project.id && t.name === 'cleaning_due_reminder')!;
    assert.equal(template.status, 'approved');
    const campaign = app.ctx.campaigns.createCampaign(tenant.id, {
      projectId: project.id, templateId: template.id,
      name: 'QA demo spend', audienceTag: 'cleaning-due', params: ['{{name}}', project.name],
    });
    const demoContact = [...app.ctx.store.contacts.values()]
      .find((c) => c.projectId === project.id && c.optedIn)!;
    project.phoneNumberId = '123456789012345';
    project.metaTokenEncrypted = 'encrypted-test-value';
    const balanceBefore = app.ctx.wallet.balancePaise(project.id);
    await assert.rejects(
      app.ctx.campaigns.sendCampaign(tenant.id, campaign.id),
      (e: Error & { status?: number; code?: string }) =>
        e.status === 409 && e.code === 'demo_seeded_project');
    await assert.rejects(
      app.ctx.campaigns.testSendToSelf(tenant.id, campaign.id, { contactId: demoContact.id }),
      (e: Error & { status?: number }) => e.status === 409);
    assert.equal(app.ctx.wallet.balancePaise(project.id), balanceBefore, 'demo credit not spent');
    assert.equal(app.ctx.campaigns.recipients(tenant.id, campaign.id).length, 0);
  } finally { app.close(); }
});

test('qa6 test-send: arbitrary number cannot manufacture consent; existing opted-in only', async () => {
  const app = await startTestApp();
  try {
    const { tenant, project, templates } = app.seeded;
    const campaign = app.ctx.campaigns.createCampaign(tenant.id, {
      projectId: project.id, templateId: templates.offer.id,
      name: 'QA test-send', audienceTag: 'regular',
      params: ['{{name}}', 'QA Biz', '20% off'],
    });
    const balanceBefore = app.ctx.wallet.balancePaise(project.id);
    const contactsBefore = app.ctx.store.contacts.size;

    // Unknown number: refused, no contact created, no debit.
    await assert.rejects(
      app.ctx.campaigns.testSendToSelf(tenant.id, campaign.id,
        { waId: '919999990001', name: 'Stranger' }),
      /existing opted-in contact/);
    assert.equal(app.ctx.store.contacts.size, contactsBefore, 'no consent manufactured');
    assert.equal(app.ctx.contacts.findByWaId(project.id, '919999990001'), undefined);
    assert.equal(app.ctx.wallet.balancePaise(project.id), balanceBefore);

    // Existing but opted-out contact: refused by waId and by contactId.
    const optedOut = app.ctx.contacts.createContact(tenant.id, {
      projectId: project.id, waId: '919999990002', name: 'Opted Out', optInSource: 'qa-test',
    });
    app.ctx.contacts.setOptIn(tenant.id, optedOut.id, false);
    await assert.rejects(
      app.ctx.campaigns.testSendToSelf(tenant.id, campaign.id, { waId: optedOut.waId }),
      /not opted in/);
    await assert.rejects(
      app.ctx.campaigns.testSendToSelf(tenant.id, campaign.id, { contactId: optedOut.id }),
      /not opted in/);
    assert.equal(app.ctx.wallet.balancePaise(project.id), balanceBefore);

    // Existing opted-in contact (formatted number) still test-sends.
    const owner = app.ctx.contacts.createContact(tenant.id, {
      projectId: project.id, waId: '919999990003', name: 'Owner', optInSource: 'qa-test',
    });
    const ok = await app.ctx.campaigns.testSendToSelf(tenant.id, campaign.id,
      { waId: '+91 99999 90003' });
    assert.equal(ok.contactId, owner.id);
    assert.equal(ok.mock, true);
    assert.equal(app.ctx.wallet.balancePaise(project.id), balanceBefore, 'WA-A2: mock test-send debits nothing');
  } finally { app.close(); }
});

test('qa7 webhook: flow error on one message does not starve the rest of the batch', async () => {
  const app = await startTestApp();
  try {
    const badFrom = '919555110001';
    const goodFrom = '919555110002';
    const raw = JSON.stringify({
      entry: [{ changes: [{ value: {
        metadata: { phone_number_id: 'demo-phone-number-id' },
        messages: [
          { from: badFrom, id: 'wamid.qa7-bad', type: 'text', text: { body: 'hi' } },
          { from: goodFrom, id: 'wamid.qa7-good', type: 'text', text: { body: 'hi' } },
        ],
      } }] }],
    });
    const original = app.ctx.flow.handleInbound.bind(app.ctx.flow);
    let failBad = true;
    const seen: string[] = [];
    app.ctx.flow.handleInbound = async (...args: Parameters<typeof original>) => {
      seen.push(args[0].waId);
      if (failBad && args[0].waId === badFrom) throw new Error('transient flow failure');
      return original(...args);
    };

    // First delivery: error surfaces (500 -> Meta retries) BUT the good
    // message behind the failing one was still processed.
    const first = await app.call('POST', '/webhook', raw, undefined,
      { 'x-hub-signature-256': signMeta(raw) });
    assert.equal(first.status, 500, first.text);
    assert.deepEqual(seen, [badFrom, goodFrom], 'batch continued past the flow error');
    assert.equal(app.ctx.store.processedMetaMessageIds.has('wamid.qa7-bad'), false,
      'failed message un-marked for retry');
    assert.equal(app.ctx.store.processedMetaMessageIds.has('wamid.qa7-good'), true);
    const inbound = [...app.ctx.store.messages.values()]
      .filter((m) => m.direction === 'in' && m.metaMessageId?.startsWith('wamid.qa7-'));
    assert.equal(inbound.length, 2, 'both inbound messages recorded once');

    // Meta retry with the flow fixed: bad answers, good is a duplicate.
    failBad = false;
    const retry = await app.call('POST', '/webhook', raw, undefined,
      { 'x-hub-signature-256': signMeta(raw) });
    assert.equal(retry.status, 200, retry.text);
    assert.ok(retry.json.results[0].replies?.length, JSON.stringify(retry.json));
    assert.equal(retry.json.results[1].duplicate, true);
    const inboundAfter = [...app.ctx.store.messages.values()]
      .filter((m) => m.direction === 'in' && m.metaMessageId?.startsWith('wamid.qa7-'));
    assert.equal(inboundAfter.length, 2, 'retry does not double-record');
  } finally { app.close(); }
});
