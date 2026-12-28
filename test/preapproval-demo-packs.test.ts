/**
 * Team A pre-Meta-approval: day-1 template/flow packs (dental/boutique/salon)
 * + rich idempotent demo seed. Mock only: no live sends, no network, no
 * secrets. Imported templates must stay pending for a real client; demo
 * self-approval is mock-seed-only and guarded.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DAY1_PACKS, importDay1Pack, parseDay1Pack, validateDay1Pack, type Day1Pack,
} from '../src/modules/day1-packs.ts';
import { TEMPLATE_PACK } from '../src/modules/template-pack.service.ts';
import { seedDemo } from '../src/seed.ts';
import { futureDateTime, startTestApp } from './helpers.ts';

const clone = (pack: Day1Pack): Day1Pack => JSON.parse(JSON.stringify(pack)) as Day1Pack;

test('day-1 packs: dental/boutique/salon validate, JSON round-trip, honest copy', () => {
  assert.deepEqual(Object.keys(DAY1_PACKS).sort(), ['boutique', 'dental', 'salon']);
  for (const pack of Object.values(DAY1_PACKS)) {
    assert.deepEqual(validateDay1Pack(pack), [], `${pack.id} must validate`);
    assert.deepEqual(parseDay1Pack(clone(pack)).id, pack.id, 'JSON pack import parses');
    assert.match(pack.sampleNote, /Sample\/demo/);
    assert.match(pack.suggestedSettings.businessName, /\(Demo\)/);
    assert.match(pack.suggestedSettings.reviewLink || '', /^https:\/\/example\.com\//);
    assert.ok(pack.guidedDemo.length >= 3, `${pack.id} carries a guided-demo script`);
    // Vertical templates sit on top of the generic pack, never collide with it.
    const generic = new Set(TEMPLATE_PACK.map((t) => t.name));
    assert.ok(pack.templates.every((t) => !generic.has(t.name)));
    for (const t of pack.templates) {
      if (t.category === 'marketing') assert.match(t.body, /\bSTOP\b/, `${t.name} needs STOP`);
      assert.equal(t.paramLabels.length, t.sampleParams.length);
    }
  }
  // Salon is a real pack (not a stub): booking services + rebook/package/bridal.
  assert.deepEqual(DAY1_PACKS.salon.templates.map((t) => t.name),
    ['rebook_reminder_offer', 'package_balance_reminder', 'bridal_enquiry_followup']);
  assert.ok(DAY1_PACKS.salon.suggestedSettings.services.some((s) => s.name === 'Bridal Trial'));
});

test('day-1 pack validation rejects unsafe or un-submittable packs', () => {
  const bad = (mutate: (p: Day1Pack) => void, pattern: RegExp) => {
    const pack = clone(DAY1_PACKS.salon);
    mutate(pack);
    const errors = validateDay1Pack(pack);
    assert.ok(errors.some((e) => pattern.test(e)), `expected ${pattern} in: ${errors.join('; ')}`);
    assert.throws(() => parseDay1Pack(pack), /Invalid day-1 pack/);
  };
  bad((p) => { p.templates[0].name = 'Rebook Reminder!'; }, /lowercase \+ underscore/);
  bad((p) => { p.templates[0].name = 'appointment_reminder'; }, /collides with the generic/);
  bad((p) => { p.templates[0].body = 'Vanakkam {{1}}, offer {{3}} only. Reply STOP to opt out.'; }, /sequential/);
  bad((p) => { p.templates[0].body = p.templates[0].body.replace(' Reply STOP to opt out.', ''); }, /STOP opt-out/);
  bad((p) => { p.templates[0].sampleParams = ['Anitha']; }, /sampleParams must match/);
  bad((p) => { p.templates.push({ ...p.templates[0] }); }, /duplicate template name/);
  bad((p) => { p.flow.steps = ['menu', 'teleport']; }, /flow\.steps/);
  bad((p) => { p.sampleNote = ''; }, /sampleNote is required/);
  bad((p) => { p.suggestedSettings.services[0].pricePaise = -1; }, /pricePaise/);
  bad((p) => { p.savedReplies.push({ ...p.savedReplies[0] }); }, /duplicate label/);
});

test('salon pack import: pending templates, no sample settings/products by default, idempotent', async () => {
  const app = await startTestApp();
  try {
    const tenantId = app.seeded.tenant.id;
    const project = app.ctx.contacts.createProject(tenantId, { name: 'Glow Salon' });
    const first = importDay1Pack(app.ctx, project, 'salon', { actorEmail: 'owner@salon.example' });
    // Generic 4 + salon 3, all pending (Meta has approved nothing).
    assert.equal(first.templates.created.length, TEMPLATE_PACK.length + 3);
    const templates = [...app.ctx.store.templates.values()].filter((t) => t.projectId === project.id);
    assert.equal(templates.length, 7);
    assert.ok(templates.every((t) => t.status === 'pending' && t.tenantId === tenantId));
    assert.equal(first.flow.created, true);
    assert.deepEqual(first.savedReplies.created, ['Bridal package', 'Weekend slots', 'Aftercare']);
    // Sample data is opt-in only: no products, settings untouched.
    assert.deepEqual(first.products.created, []);
    assert.equal(first.settingsApplied, false);
    const settings = app.ctx.settings.forProject(project);
    assert.equal(settings.businessName, 'Glow Salon');
    assert.deepEqual(settings.services, []);

    // Simulate Meta approving one template, then re-import: nothing is
    // created, overwritten or reset.
    const rebook = templates.find((t) => t.name === 'rebook_reminder_offer')!;
    rebook.status = 'approved';
    rebook.metaTemplateId = 'meta-tpl-1';
    const counts = () => ({
      templates: app.ctx.store.templates.size, flows: app.ctx.store.flows.size,
      replies: app.ctx.store.savedReplies.size, products: app.ctx.store.products.size,
    });
    const before = counts();
    const second = importDay1Pack(app.ctx, project, 'salon', { actorEmail: 'owner@salon.example' });
    assert.deepEqual(second.templates.created, []);
    assert.equal(second.templates.existing.length, 7);
    assert.equal(second.flow.created, false);
    assert.deepEqual(second.savedReplies.created, []);
    assert.deepEqual(counts(), before, 're-import is a no-op');
    assert.equal(rebook.status, 'approved', 'Meta approval state survives re-import');
    assert.equal(rebook.metaTemplateId, 'meta-tpl-1');
  } finally { app.close(); }
});

test('pack import guards: demo approval and sample settings need explicit opt-in', async () => {
  const app = await startTestApp();
  try {
    const project = app.ctx.contacts.createProject(app.seeded.tenant.id, { name: 'Guard Salon' });
    // Real-client import can never self-approve, and the failed call writes nothing.
    assert.throws(
      () => importDay1Pack(app.ctx, project, 'salon', { demoApprovedTemplateNames: ['rebook_reminder_offer'] }),
      /mock-demo only/);
    assert.equal([...app.ctx.store.templates.values()].filter((t) => t.projectId === project.id).length, 0);
    // Sample settings need owner confirmation outside the mock demo.
    assert.throws(
      () => importDay1Pack(app.ctx, project, 'salon', { applySuggestedSettings: true }),
      /ownerConfirmedSettings/);
    const applied = importDay1Pack(app.ctx, project, 'salon', {
      applySuggestedSettings: true, ownerConfirmedSettings: true, includeSampleProducts: true,
    });
    assert.equal(applied.settingsApplied, true);
    assert.equal(applied.products.created.length, 3);
    assert.ok(app.ctx.settings.forProject(project).services.some((s) => s.name === 'Haircut'));
    // Even with settings applied, templates stay pending for a real client.
    assert.ok([...app.ctx.store.templates.values()]
      .filter((t) => t.projectId === project.id).every((t) => t.status === 'pending'));
  } finally { app.close(); }
});

test('demo seed: rich dental+boutique, mock-labelled, second seed is a no-op', async () => {
  const app = await startTestApp();
  try {
    const { ctx, seeded } = app;
    assert.equal(ctx.store.projects.size, 2, 'dental + boutique; salon is an importable pack, not a seeded project');
    assert.deepEqual(seeded.day1Packs.dental.templates.created.length, 7); // generic 4 + dental 3
    assert.deepEqual(seeded.day1Packs.boutique.templates.created.length, 7);
    for (const project of ctx.store.projects.values()) {
      assert.match(project.phoneNumberId || '', /^demo-/);
      assert.match(project.wabaId || '', /^demo-/);
      assert.ok(!project.metaTokenEncrypted, 'mock only: no Meta token seeded');
      const settings = ctx.settings.forProject(project);
      assert.match(settings.businessName, /\(Demo\)/);
      assert.match(settings.reviewLink || '', /^https:\/\/example\.com\//);
    }
    const contacts = [...ctx.store.contacts.values()];
    assert.equal(contacts.length, 7);
    assert.ok(contacts.every((c) => c.optInSource === 'demo-seed' && /Demo/.test(c.name || '')));
    const flows = [...ctx.store.flows.values()];
    assert.equal(flows.length, 2);
    assert.ok(flows.every((f) => /\(Demo\)/.test(f.name) && ctx.store.flows.get(f.id) === f));
    const byName = (projectId: string, name: string) =>
      [...ctx.store.templates.values()].find((t) => t.projectId === projectId && t.name === name)!;
    // Both approval states demoed, honestly: some pending in each project.
    assert.equal(byName(seeded.project.id, 'cleaning_due_reminder').status, 'approved');
    assert.equal(byName(seeded.project.id, 'appointment_confirmation').status, 'pending');
    assert.equal(byName(seeded.project.id, 'post_treatment_care').status, 'pending');
    assert.equal(byName(seeded.boutique.project.id, 'new_collection_alert').status, 'approved');
    assert.equal(byName(seeded.boutique.project.id, 'order_ready_pickup').status, 'pending');

    const snapshot = () => ({
      tenants: ctx.store.tenants.size, projects: ctx.store.projects.size,
      contacts: ctx.store.contacts.size, templates: ctx.store.templates.size,
      flows: ctx.store.flows.size, products: ctx.store.products.size,
      replies: ctx.store.savedReplies.size, bookings: ctx.store.bookings.size,
      messages: ctx.store.messages.size,
      topUps: ctx.store.walletLedger.filter((e) => e.category === 'topup')
        .reduce((sum, e) => sum + e.amountPaise, 0),
    });
    const before = snapshot();
    assert.equal(before.topUps, 150_000, 'dental Rs.1,000 + boutique Rs.500 demo wallet');
    assert.equal(seedDemo(ctx), null, 'second seed returns null');
    assert.deepEqual(snapshot(), before, 'second seed duplicates nothing');
  } finally { app.close(); }
});

test('salon guided demo (mock): import pack, price list, booking via flow engine', async () => {
  const app = await startTestApp();
  try {
    const tenantId = app.seeded.tenant.id;
    const project = app.ctx.contacts.createProject(tenantId, { name: 'Akspira Salon (Demo)' });
    project.phoneNumberId = 'demo-salon-phone-number-id';
    project.wabaId = 'demo-salon-waba-id';
    importDay1Pack(app.ctx, project, 'salon', {
      actorEmail: 'demo@akspira.local', mockDemo: true,
      includeSampleProducts: true, applySuggestedSettings: true,
    });
    const contact = app.ctx.contacts.createContact(tenantId, {
      projectId: project.id, waId: '919000000301', name: 'Anitha Demo',
      tags: ['demo', 'rebook-due'], optInSource: 'demo-seed',
    });
    contact.lastInboundAt = app.ctx.store.now(); // open 24h window, as /flows/simulate does
    const menu = await app.ctx.flow.handleInbound(contact, 'hi');
    assert.match(menu.replies[0].body, /Akspira Salon \(Demo\)/);
    const prices = await app.ctx.flow.handleInbound(contact, 'price');
    assert.match(prices.replies[0].body, /Haircut — Rs.499/);
    assert.match(prices.replies[0].body, /Bridal Trial — Rs.999/);
    await app.ctx.flow.handleInbound(contact, 'book');
    await app.ctx.flow.handleInbound(contact, 'Anitha Demo');
    await app.ctx.flow.handleInbound(contact, '3'); // Facial
    const done = await app.ctx.flow.handleInbound(contact, futureDateTime(3));
    assert.ok(done.booking, 'mock booking created');
    assert.equal(done.booking?.serviceName, 'Facial');
    assert.equal(done.booking?.projectId, project.id);
  } finally { app.close(); }
});
