import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startTestApp } from './helpers.ts';
import { ENTITY_DEFS } from '../src/store/pg-sync.ts';
import { checkWithinHours, defaultHours } from '../src/modules/business-settings.service.ts';
import { parseDateTime } from '../src/modules/flow.engine.ts';

type App = Awaited<ReturnType<typeof startTestApp>>;

/** Next non-Sunday date at given IST time, at least `days` ahead. Returns ISO + naive IST text. */
function slot(days: number, hourIst = 11, minute = 0, wantSunday = false) {
  const d = new Date(Date.now() + days * 86400_000);
  for (;;) {
    const ist = new Date(d.getTime() + 5.5 * 3600_000);
    const isSunday = ist.getUTCDay() === 0;
    if (isSunday === wantSunday) {
      const y = ist.getUTCFullYear(); const m = ist.getUTCMonth() + 1; const day = ist.getUTCDate();
      const iso = new Date(Date.UTC(y, m - 1, day, hourIst, minute) - 5.5 * 3600_000).toISOString();
      const text = `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')} ${hourIst}:${String(minute).padStart(2, '0')}`;
      return { iso, text };
    }
    d.setTime(d.getTime() + 86400_000);
  }
}

async function makeBusiness(app: App, opts: {
  email: string; tenantName: string; plan: 'starter' | 'growth';
  settings?: Record<string, unknown>; walletPaise?: number;
}) {
  const reg = await app.call('POST', '/auth/register', {
    tenantName: opts.tenantName, email: opts.email, password: 'long-enough', plan: opts.plan,
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.json));
  const token = reg.json.token as string;
  // Slice 3: plan is server-controlled — Growth via approved subscription
  // order (demo owner is platform admin in tests), never self-selected.
  if (opts.plan === 'growth') {
    const order = await app.call('POST', '/billing/orders',
      { kind: 'subscription', plan: 'growth', reference: `TEST-UPI-REF-${opts.email}` }, token);
    assert.equal(order.status, 201, JSON.stringify(order.json));
    const admin = await app.login();
    const approved = await app.call('POST', `/billing/orders/${order.json.id}/approve`, {}, admin);
    assert.equal(approved.status, 200, JSON.stringify(approved.json));
  }
  const proj = await app.call('POST', '/projects', { name: opts.tenantName }, token);
  assert.equal(proj.status, 201, JSON.stringify(proj.json));
  const projectId = proj.json.id as string;
  if (opts.settings) {
    const patched = await app.call('PATCH', `/projects/${projectId}/settings`, opts.settings, token);
    assert.equal(patched.status, 200, JSON.stringify(patched.json));
  }
  const topup = await app.call('POST', '/wallet/topup',
    { projectId, amountPaise: opts.walletPaise ?? 100_000, reference: `TEST-UPI-TOPUP-${opts.email}` }, token);
  assert.equal(topup.status, 201, JSON.stringify(topup.json));
  const admin2 = await app.login();
  const credited = await app.call('POST', `/billing/orders/${topup.json.order.id}/approve`, {}, admin2);
  assert.equal(credited.status, 200, JSON.stringify(credited.json));
  const contact = await app.call('POST', '/contacts',
    { projectId, waId: '919000011111', name: 'Priya', tags: ['vip'] }, token);
  assert.equal(contact.status, 201, JSON.stringify(contact.json));
  return { token, projectId, contactId: contact.json.id as string };
}

async function sim(app: App, token: string, contactId: string, text: string) {
  const r = await app.call('POST', '/flows/simulate', { contactId, text }, token);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
}

test('slice2: two tenants, different settings, no copy leakage; defaults + pending pack', async () => {
  const app = await startTestApp();
  try {
    const salon = await makeBusiness(app, {
      email: 'salon@test.in', tenantName: 'Glow Salon', plan: 'growth',
      settings: {
        businessName: 'Glow Salon', location: '5, MG Road, Velachery',
        services: [{ name: 'Haircut', pricePaise: 30_000 }, { name: 'Facial', pricePaise: 99_900 }],
      },
    });
    const boutique = await makeBusiness(app, {
      email: 'boutique@test.in', tenantName: 'Sara Boutique', plan: 'growth',
      settings: {
        businessName: 'Sara Boutique', location: '9, Bazaar Street, Cuddalore',
        services: [{ name: 'Blouse Stitching', pricePaise: 45_000 }],
        language: 'en',
      },
    });

    // Defaults: Asia/Kolkata, generic, booking on for Growth.
    const st = await app.call('GET', `/projects/${salon.projectId}/settings`, undefined, salon.token);
    assert.equal(st.json.timezone, 'Asia/Kolkata');
    assert.equal(st.json.bookingEnabled, true);
    assert.equal(st.json.planAllowsBooking, true);
    assert.equal(st.json.humanHelpKeyword, 'human');

    // Template pack provisioned pending on project creation (4 templates).
    const templates = await app.call('GET', '/templates', undefined, salon.token);
    const pack = templates.json.filter((t: any) => t.projectId === salon.projectId);
    assert.deepEqual(pack.map((t: any) => t.name).sort(),
      ['appointment_confirmation', 'appointment_reminder', 'festive_offer', 'review_request']);
    assert.ok(pack.every((t: any) => t.status === 'pending'), 'pack must start pending, never self-approved');
    assert.ok(pack.find((t: any) => t.name === 'appointment_reminder').paramLabels.length >= 4);

    let r = await sim(app, salon.token, salon.contactId, 'hi');
    assert.match(r.replies[0].body, /Glow Salon/);
    assert.doesNotMatch(r.replies[0].body, /Dental|Sara/);
    r = await sim(app, salon.token, salon.contactId, 'Price List');
    assert.match(r.replies[0].body, /Haircut.*Rs\.300/);
    assert.doesNotMatch(r.replies[0].body, /Cleaning|Blouse/);
    r = await sim(app, salon.token, salon.contactId, 'Location & Timings');
    assert.match(r.replies[0].body, /Velachery/);

    r = await sim(app, boutique.token, boutique.contactId, 'hi');
    assert.match(r.replies[0].body, /Welcome to Sara Boutique/);
    r = await sim(app, boutique.token, boutique.contactId, 'price');
    assert.match(r.replies[0].body, /Blouse Stitching.*Rs\.450/);
    assert.doesNotMatch(r.replies[0].body, /Haircut|Dental/);

    // Cross-tenant settings access is 404.
    const cross = await app.call('GET', `/projects/${salon.projectId}/settings`, undefined, boutique.token);
    assert.equal(cross.status, 404);
  } finally { app.close(); }
});

test('slice2: Starter cannot enable booking/reminders (settings, flow, API); Growth can', async () => {
  const app = await startTestApp();
  try {
    const starter = await makeBusiness(app, {
      email: 'starter@test.in', tenantName: 'Reply Only Shop', plan: 'starter',
      settings: { services: [{ name: 'Consult', pricePaise: 0 }] },
    });
    const st = await app.call('GET', `/projects/${starter.projectId}/settings`, undefined, starter.token);
    assert.equal(st.json.bookingEnabled, false);
    assert.equal(st.json.remindersEnabled, false);
    assert.equal(st.json.planAllowsBooking, false);

    for (const patch of [{ bookingEnabled: true }, { remindersEnabled: true }, { reviewEnabled: true }]) {
      const r = await app.call('PATCH', `/projects/${starter.projectId}/settings`, patch, starter.token);
      assert.equal(r.status, 403, JSON.stringify(patch));
      assert.equal(r.json.error, 'plan_gate');
    }
    // Reply system still works; menu has no booking button.
    let r = await sim(app, starter.token, starter.contactId, 'hi');
    assert.ok(!r.replies[0].buttons.includes('Book Appointment'));
    assert.ok(r.replies[0].buttons.includes('Price List'));
    r = await sim(app, starter.token, starter.contactId, 'book');
    assert.match(r.replies[0].body, /Online booking ippo available illa/);
    // Direct booking API also gated.
    const direct = await app.call('POST', '/bookings', {
      projectId: starter.projectId, contactId: starter.contactId,
      serviceName: 'Consult', appointmentAt: slot(3).iso,
    }, starter.token);
    assert.equal(direct.status, 403);
    assert.equal(direct.json.error, 'plan_gate');

    const growth = await makeBusiness(app, {
      email: 'growth@test.in', tenantName: 'Growth Clinic', plan: 'growth',
      settings: { services: [{ name: 'Consult', pricePaise: 0 }] },
    });
    const ok = await app.call('PATCH', `/projects/${growth.projectId}/settings`,
      { bookingEnabled: true, remindersEnabled: true }, growth.token);
    assert.equal(ok.status, 200);
    assert.equal(ok.json.bookingEnabled, true);
    r = await sim(app, growth.token, growth.contactId, 'hi');
    assert.ok(r.replies[0].buttons.includes('Book Appointment'));
  } finally { app.close(); }
});

test('slice2: booking double-booking, outside-hours, capacity, cancel frees slot, reschedule', async () => {
  const app = await startTestApp();
  try {
    const biz = await makeBusiness(app, {
      email: 'book@test.in', tenantName: 'Bookable Salon', plan: 'growth',
      settings: { services: [{ name: 'Haircut', pricePaise: 30_000 }], slotDurationMinutes: 30, slotCapacity: 1 },
    });
    const create = (appointmentAt: string) => app.call('POST', '/bookings', {
      projectId: biz.projectId, contactId: biz.contactId, serviceName: 'Haircut', appointmentAt,
    }, biz.token);

    const first = await create(slot(3, 11).iso);
    assert.equal(first.status, 201, JSON.stringify(first.json));
    assert.equal(first.json.serviceName, 'Haircut');
    assert.ok(first.json.endsAt > first.json.appointmentAt);

    const overlap = await create(slot(3, 11, 15).iso);
    assert.equal(overlap.status, 409);
    assert.match(overlap.json.message, /Slot full/);

    const adjacent = await create(slot(3, 11, 30).iso);
    assert.equal(adjacent.status, 201, 'back-to-back slot must be allowed');

    const late = await create(slot(3, 21).iso);
    assert.equal(late.status, 422);
    assert.equal(late.json.error, 'outside_hours');
    const sunday = await create(slot(3, 11, 0, true).iso);
    assert.equal(sunday.status, 422);
    assert.match(sunday.json.message, /Sunday/);
    const past = await create(new Date(Date.now() - 3600_000).toISOString());
    assert.equal(past.status, 400);

    // Capacity 2: second overlapping allowed, third rejected.
    await app.call('PATCH', `/projects/${biz.projectId}/settings`, { slotCapacity: 2 }, biz.token);
    assert.equal((await create(slot(6, 11).iso)).status, 201);
    assert.equal((await create(slot(6, 11).iso)).status, 201);
    assert.equal((await create(slot(6, 11).iso)).status, 409);
    await app.call('PATCH', `/projects/${biz.projectId}/settings`, { slotCapacity: 1 }, biz.token);

    // Cancel frees the slot; list filters work.
    const cancelled = await app.call('POST', `/bookings/${first.json.id}/cancel`, {}, biz.token);
    assert.equal(cancelled.json.status, 'cancelled');
    assert.ok(cancelled.json.cancelledAt);
    assert.equal((await create(slot(3, 11).iso)).status, 201);
    const list = await app.call('GET', `/bookings?projectId=${biz.projectId}&status=cancelled`, undefined, biz.token);
    assert.equal(list.json.length, 1);

    // Reschedule: to a free slot ok, into an occupied slot 409, cancelled 400.
    const moved = await app.call('POST', `/bookings/${adjacent.json.id}/reschedule`,
      { appointmentAt: slot(5, 12).iso }, biz.token);
    assert.equal(moved.status, 200, JSON.stringify(moved.json));
    assert.equal(moved.json.appointmentAt, slot(5, 12).iso);
    assert.ok(moved.json.previousAppointmentAt);
    const clash = await app.call('POST', `/bookings/${adjacent.json.id}/reschedule`,
      { appointmentAt: slot(3, 11).iso }, biz.token);
    assert.equal(clash.status, 409);
    const badReschedule = await app.call('POST', `/bookings/${first.json.id}/reschedule`,
      { appointmentAt: slot(6, 11).iso }, biz.token);
    assert.equal(badReschedule.status, 400);
  } finally { app.close(); }
});

test('slice2: flow booking conflict reprompts, human keyword pauses bot for staff', async () => {
  const app = await startTestApp();
  try {
    const biz = await makeBusiness(app, {
      email: 'flow@test.in', tenantName: 'Flow Salon', plan: 'growth',
      settings: {
        services: [{ name: 'Haircut', pricePaise: 30_000 }],
        humanHelpKeyword: 'agent',
      },
    });
    // Occupy the slot first via API.
    const taken = slot(3, 11);
    const pre = await app.call('POST', '/bookings', {
      projectId: biz.projectId, contactId: biz.contactId, serviceName: 'Haircut', appointmentAt: taken.iso,
    }, biz.token);
    assert.equal(pre.status, 201);

    await sim(app, biz.token, biz.contactId, 'book');
    await sim(app, biz.token, biz.contactId, 'Priya');
    let r = await sim(app, biz.token, biz.contactId, '1');
    assert.match(r.replies[0].body, /Haircut select/);
    r = await sim(app, biz.token, biz.contactId, taken.text);
    assert.match(r.replies[0].body, /available illa/);
    assert.equal(r.booking, undefined);
    r = await sim(app, biz.token, biz.contactId, slot(3, 12).text);
    assert.match(r.replies[0].body, /Confirmed nga, Priya/);
    assert.ok(r.booking?.id);

    // Human keyword: bot pauses, thread flagged for staff, then silence.
    r = await sim(app, biz.token, biz.contactId, 'agent');
    assert.equal(r.humanHandoff, true);
    assert.match(r.replies[0].body, /team-ku connect/);
    const convs = await app.call('GET', `/conversations?projectId=${biz.projectId}`, undefined, biz.token);
    assert.equal(convs.json[0].botPaused, true);
    r = await sim(app, biz.token, biz.contactId, 'hi');
    assert.deepEqual(r.replies, []);
  } finally { app.close(); }
});

test('slice2: parameterised reminder/review jobs; cancelled/rescheduled stale jobs never send', async () => {
  const app = await startTestApp();
  try {
    const biz = await makeBusiness(app, {
      email: 'jobs@test.in', tenantName: 'Job Salon', plan: 'growth',
      settings: {
        businessName: 'Job Salon', location: '1, Test Street',
        services: [{ name: 'Haircut', pricePaise: 30_000 }],
        reviewLink: 'https://g.page/r/job-salon/review',
      },
    });
    // Simulate Meta approval of the pack (webhook test covers the real path).
    for (const t of app.ctx.store.templates.values()) {
      if (t.projectId === biz.projectId) t.status = 'approved';
    }
    const created = await app.call('POST', '/bookings', {
      projectId: biz.projectId, contactId: biz.contactId, serviceName: 'Haircut',
      appointmentAt: slot(3, 11).iso,
    }, biz.token);
    assert.equal(created.status, 201);
    const jobs = app.ctx.queue.list().filter((j) => j.data.bookingId === created.json.id);
    assert.deepEqual(jobs.map((j) => j.name).sort(), ['appointment.reminder', 'appointment.review-request']);
    assert.ok(jobs.every((j) => j.data.appointmentAt === created.json.appointmentAt));

    const handlers = (app.ctx.queue as any).handlers as Map<string, (d: any) => Promise<void>>;
    const reminderJob = jobs.find((j) => j.name === 'appointment.reminder')!;
    const reviewJob = jobs.find((j) => j.name === 'appointment.review-request')!;
    const sentBodies = () => [...app.ctx.store.messages.values()]
      .filter((m) => m.projectId === biz.projectId && m.direction === 'out').map((m) => m.body);

    await handlers.get('appointment.reminder')!(reminderJob.data);
    assert.ok(sentBodies().some((b) => /Priya/.test(b) && /Job Salon/.test(b) && /Haircut/.test(b)),
      `reminder params rendered: ${sentBodies().join(' | ')}`);
    await handlers.get('appointment.review-request')!(reviewJob.data);
    assert.ok(sentBodies().some((b) => b.includes('https://g.page/r/job-salon/review')),
      'review params include review link');

    // Cancel -> stale reminder job must not send again.
    const before = sentBodies().length;
    await app.call('POST', `/bookings/${created.json.id}/cancel`, {}, biz.token);
    await handlers.get('appointment.reminder')!(reminderJob.data);
    assert.equal(sentBodies().length, before);

    // Reschedule -> old-time job stale, new-time job sends.
    const second = await app.call('POST', '/bookings', {
      projectId: biz.projectId, contactId: biz.contactId, serviceName: 'Haircut',
      appointmentAt: slot(4, 11).iso,
    }, biz.token);
    const oldJob = app.ctx.queue.list()
      .filter((j) => j.data.bookingId === second.json.id && j.name === 'appointment.reminder')[0];
    await app.call('POST', `/bookings/${second.json.id}/reschedule`, { appointmentAt: slot(5, 11).iso }, biz.token);
    const before2 = sentBodies().length;
    await handlers.get('appointment.reminder')!(oldJob.data);
    assert.equal(sentBodies().length, before2, 'stale pre-reschedule job must not send');
    const newJob = app.ctx.queue.list()
      .filter((j) => j.data.bookingId === second.json.id && j.name === 'appointment.reminder')
      .find((j) => j.data.appointmentAt === slot(5, 11).iso)!;
    assert.ok(newJob, 'reschedule queues a fresh reminder job');
    await handlers.get('appointment.reminder')!(newJob.data);
    assert.equal(sentBodies().length, before2 + 1);
  } finally { app.close(); }
});

test('slice2: template-status webhook syncs approval/rejection, unknown WABA ignored', async () => {
  const app = await startTestApp();
  try {
    const biz = await makeBusiness(app, {
      email: 'hook@test.in', tenantName: 'Hook Salon', plan: 'growth',
    });
    await app.call('POST', `/projects/${biz.projectId}/meta`, { wabaId: 'waba-hook-1' }, biz.token);
    const sign = (raw: string) => 'sha256=' + createHmac('sha256', 'test-app-secret').update(raw).digest('hex');
    const payload = (wabaId: string, name: string, event: string, reason?: string) => JSON.stringify({
      entry: [{ id: wabaId, changes: [{ field: 'message_template_status_update', value: {
        event, message_template_id: 12345, message_template_name: name,
        message_template_language: 'en', ...(reason ? { reason } : {}),
      } }] }],
    });

    let raw = payload('waba-hook-1', 'appointment_reminder', 'APPROVED');
    let r = await app.call('POST', '/webhook', raw, undefined, { 'x-hub-signature-256': sign(raw) });
    assert.equal(r.status, 200);
    assert.equal(r.json.results[0].matched, true);
    assert.equal(r.json.results[0].status, 'approved');

    raw = payload('waba-hook-1', 'festive_offer', 'REJECTED', 'Promotional content in utility category');
    r = await app.call('POST', '/webhook', raw, undefined, { 'x-hub-signature-256': sign(raw) });
    assert.equal(r.json.results[0].status, 'rejected');

    // Unknown WABA must not touch this tenant's templates.
    raw = payload('waba-someone-else', 'review_request', 'APPROVED');
    r = await app.call('POST', '/webhook', raw, undefined, { 'x-hub-signature-256': sign(raw) });
    assert.equal(r.json.results[0].matched, false);

    const templates = await app.call('GET', '/templates', undefined, biz.token);
    const byName = (n: string) => templates.json.find((t: any) => t.name === n);
    assert.equal(byName('appointment_reminder').status, 'approved');
    assert.equal(byName('appointment_reminder').metaTemplateId, '12345');
    assert.equal(byName('festive_offer').status, 'rejected');
    assert.match(byName('festive_offer').rejectionReason, /Promotional/);
    assert.equal(byName('review_request').status, 'pending');
  } finally { app.close(); }
});

test('slice2: campaign preview (recipients/params/cost) + test-send-to-self mock + send params', async () => {
  const app = await startTestApp();
  try {
    const biz = await makeBusiness(app, {
      email: 'camp@test.in', tenantName: 'Camp Salon', plan: 'growth',
      settings: { businessName: 'Camp Salon', services: [{ name: 'Haircut', pricePaise: 30_000 }] },
    });
    // One opted-out contact in the same audience.
    const out = await app.call('POST', '/contacts',
      { projectId: biz.projectId, waId: '919000022222', name: 'Meena', tags: ['vip'] }, biz.token);
    await app.call('POST', `/contacts/${out.json.id}/opt-out`, {}, biz.token);
    // Meta approval simulated for the offer template.
    const offer = [...app.ctx.store.templates.values()]
      .find((t) => t.projectId === biz.projectId && t.name === 'festive_offer')!;
    offer.status = 'approved';

    const campaign = await app.call('POST', '/campaigns', {
      projectId: biz.projectId, templateId: offer.id, name: 'Pongal offer',
      audienceTag: 'vip', params: ['{{name}}', '{{business}}', '20% off haircut this week'],
    }, biz.token);
    assert.equal(campaign.status, 201, JSON.stringify(campaign.json));

    const preview = await app.call('GET', `/campaigns/${campaign.json.id}/preview`, undefined, biz.token);
    assert.equal(preview.status, 200);
    assert.equal(preview.json.totalContacts, 2);
    assert.equal(preview.json.recipientCount, 1);
    assert.equal(preview.json.excludedOptedOut, 1);
    assert.equal(preview.json.unitCostPaise, 86); // marketing 86.31p researched, rounded
    assert.equal(preview.json.totalCostPaise, 86);
    assert.equal(preview.json.walletSufficient, true);
    assert.equal(preview.json.canSend, true);
    assert.deepEqual(preview.json.sample[0].params, ['Priya', 'Camp Salon', '20% off haircut this week']);
    assert.match(preview.json.sample[0].renderedBody, /Vanakkam Priya! Special offer from Camp Salon: 20% off/);

    await app.call('POST', '/contacts', { projectId: biz.projectId, waId: '919123456789', name: 'Owner', optedIn: true, optInSource: 'test' }, biz.token);
    // Test-send to owner's own number: mock dispatch, flagged, params resolved.
    const walletBefore = (await app.call('GET', `/wallet?projectId=${biz.projectId}`, undefined, biz.token)).json.balancePaise;
    const testSend = await app.call('POST', `/campaigns/${campaign.json.id}/test-send`,
      { waId: '919123456789', name: 'Owner' }, biz.token);
    assert.equal(testSend.status, 200, JSON.stringify(testSend.json));
    assert.equal(testSend.json.mock, true);
    assert.match(testSend.json.renderedBody, /Vanakkam Owner!/);
    assert.match(testSend.json.note, /Mock dispatch/);
    const walletAfter = (await app.call('GET', `/wallet?projectId=${biz.projectId}`, undefined, biz.token)).json.balancePaise;
    assert.equal(walletBefore - walletAfter, 0); // WA-A2: mock test-send debits nothing

    // Real campaign send stores resolved params per recipient.
    const sent = await app.call('POST', `/campaigns/${campaign.json.id}/send`, {}, biz.token);
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    const recips = await app.call('GET', `/campaigns/${campaign.json.id}/recipients`, undefined, biz.token);
    assert.equal(recips.json.recipients.length, 1);
    assert.deepEqual(recips.json.recipients[0].params, ['Priya', 'Camp Salon', '20% off haircut this week']);
    assert.equal(recips.json.recipients[0].status, 'mock'); // WA-A2
  } finally { app.close(); }
});

test('slice2: settings validation + Tamil language basics + confirmation template params', async () => {
  const app = await startTestApp();
  try {
    const biz = await makeBusiness(app, {
      email: 'valid@test.in', tenantName: 'Valid Salon', plan: 'growth',
      settings: { services: [{ name: 'Haircut', pricePaise: 30_000 }] },
    });
    for (const patch of [
      { timezone: 'Not/AZone' },
      { hours: [{ day: 1, open: '20:00', close: '10:00' }] },
      { humanHelpKeyword: 'stop' },
      { language: 'xx' },
      { services: [{ name: 'X', pricePaise: -5 }] },
      { slotCapacity: 0 },
      { reviewLink: 'http://insecure.example' },
    ]) {
      const r = await app.call('PATCH', `/projects/${biz.projectId}/settings`, patch, biz.token);
      assert.equal(r.status, 400, `${JSON.stringify(patch)} -> ${JSON.stringify(r.json)}`);
    }

    await app.call('PATCH', `/projects/${biz.projectId}/settings`, { language: 'ta' }, biz.token);
    let r = await sim(app, biz.token, biz.contactId, 'hi');
    assert.match(r.replies[0].body, /வணக்கம்/);
    await app.call('PATCH', `/projects/${biz.projectId}/settings`, { language: 'tanglish' }, biz.token);

    // Approved confirmation template is used with booking params.
    const confirmation = [...app.ctx.store.templates.values()]
      .find((t) => t.projectId === biz.projectId && t.name === 'appointment_confirmation')!;
    confirmation.status = 'approved';
    await app.call('PATCH', `/projects/${biz.projectId}/settings`,
      { location: '3, Temple Street' }, biz.token);
    await sim(app, biz.token, biz.contactId, 'book');
    await sim(app, biz.token, biz.contactId, 'Priya');
    await sim(app, biz.token, biz.contactId, 'Haircut');
    r = await sim(app, biz.token, biz.contactId, slot(3, 11).text);
    assert.match(r.replies[0].body, /Vanakkam Priya, your booking at Valid Salon is confirmed: Haircut on/);
    assert.match(r.replies[0].body, /Temple Street/);
    const msgs = [...app.ctx.store.messages.values()]
      .filter((m) => m.projectId === biz.projectId && m.type === 'template');
    assert.equal(msgs.length, 1);
  } finally { app.close(); }
});

test('slice2: hours/timezone helpers + pg-sync settings entity', () => {
  const settings = { hours: defaultHours(), timezone: 'Asia/Kolkata' };
  // Monday 2026-12-28 11:00 IST inside hours; 21:00 outside; Sunday closed.
  assert.equal(checkWithinHours(settings, parseDateTime('2026-12-28 11:00')!, 30).ok, true);
  assert.equal(checkWithinHours(settings, parseDateTime('2026-12-28 21:00')!, 30).ok, false);
  assert.equal(checkWithinHours(settings, parseDateTime('2026-12-27 11:00')!, 30).ok, false); // Sunday
  assert.equal(checkWithinHours(settings, parseDateTime('2026-12-28 19:45')!, 30).ok, false); // ends after close
  // Naive parse is IST: 11:00 IST = 05:30 UTC.
  assert.equal(parseDateTime('2026-12-28 11:00')!.toISOString(), '2026-12-28T05:30:00.000Z');
  assert.equal(parseDateTime('28/12/2026 10:30 AM')!.toISOString(), '2026-12-28T05:00:00.000Z');

  const def = ENTITY_DEFS.find((d) => d.table === 'project_settings');
  assert.ok(def, 'project_settings must persist to Postgres');
  assert.deepEqual(def!.jsonFields, ['services', 'hours']);
});
