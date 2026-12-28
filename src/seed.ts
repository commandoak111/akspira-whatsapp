import type { AppContext } from './app.ts';
import { importDay1Pack } from './modules/day1-packs.ts';
import type { Booking, Contact, Project, Template } from './store/types.ts';

/**
 * Demo seed (Wave3 rich demo + pre-approval day-1 packs): ONE demo tenant
 * with TWO mock projects — a dental clinic and a boutique, seeded through
 * the same importDay1Pack path a real day-1 setup uses (salon pack is
 * importable the same way; it is not a third seeded project) — so every
 * screen (inbox + saved
 * replies, bookings, templates, campaigns audience tags, catalogue,
 * reports) demos with realistic Tanglish data out of the box.
 *
 * Mock only: no Meta token, demo phone/waba ids, clearly-labelled Demo
 * contacts, sample prices/links. Never seeded in production (boot guard
 * requires SEED_DEMO=false there). Demo credentials are local-only
 * placeholders, documented in README.
 *
 * Saved-reply friendly: both projects carry complete settings
 * (businessName, priced services, timingsText, location, reviewLink) —
 * the inbox saved replies (Booking/Price/Timing/Location/Review) are
 * built from exactly these fields.
 *
 * Seeded outbound messages are category 'service' only, so wallet/report
 * reconciliation stays exact (inside the free service allowance; no fake
 * utility/marketing spend without a wallet debit). Seeded bookings are
 * inserted directly without reminder/review jobs — mock rows for the
 * calendar/list demo, never a live send.
 */

/** Next date at `hourIst`:00 IST, `daysAhead` out, optionally skipping Sundays. */
function slotIst(daysAhead: number, hourIst: number, skipSunday = true): string {
  const d = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  for (;;) {
    const ist = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
    if (!skipSunday || ist.getUTCDay() !== 0) {
      return new Date(Date.UTC(
        ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), hourIst, 0,
      ) - 5.5 * 60 * 60 * 1000).toISOString();
    }
    d.setTime(d.getTime() + 24 * 60 * 60 * 1000);
  }
}

export function seedDemo(ctx: AppContext) {
  if (ctx.store.tenants.size > 0) return null;
  const { tenant, user } = ctx.auth.register({
    tenantName: 'Akspira Dental Care (Demo)', email: 'demo@akspira.local',
    password: 'demo-password', plan: 'growth',
  }, { allowPlatformAdminEmail: true }); // internal seed only; public register blocks admin emails
  // Demo-only server-side assignment (not an API path): Growth + active.
  ctx.billing.assignPlan(tenant.id, 'growth', 'seed', { status: 'active', periodDays: 3650 });

  const addContact = (project: Project, waId: string, name: string, tags: string[]): Contact =>
    ctx.contacts.createContact(tenant.id, {
      projectId: project.id, waId, name, tags, optInSource: 'demo-seed',
    });

  const addBooking = (
    project: Project, contact: Contact, serviceName: string,
    appointmentAt: string, status: Booking['status'], durationMinutes: number,
  ): Booking => {
    const booking: Booking = {
      id: ctx.store.id(), tenantId: tenant.id, projectId: project.id, contactId: contact.id,
      customerName: contact.name || 'Demo Customer',
      treatment: serviceName, serviceName,
      appointmentAt,
      endsAt: new Date(new Date(appointmentAt).getTime() + durationMinutes * 60_000).toISOString(),
      status, createdAt: ctx.store.now(), updatedAt: ctx.store.now(),
      cancelledAt: status === 'cancelled' ? ctx.store.now() : null,
      rescheduledAt: null, previousAppointmentAt: null,
    };
    ctx.store.bookings.set(booking.id, booking);
    return booking;
  };

  /** One mock inbox thread: inbound question + service reply (see header). */
  const addThread = (project: Project, contact: Contact, inbound: string, reply: string,
    opts: { unread?: boolean; botPaused?: boolean } = {}) => {
    const conv = ctx.contacts.conversationFor(contact);
    contact.lastInboundAt = ctx.store.now();
    ctx.contacts.recordMessage({
      tenantId: tenant.id, projectId: project.id, conversationId: conv.id, contactId: contact.id,
      direction: 'in', type: 'text', body: inbound, category: 'service',
      status: 'received', metaMessageId: null,
    });
    ctx.contacts.recordMessage({
      tenantId: tenant.id, projectId: project.id, conversationId: conv.id, contactId: contact.id,
      direction: 'out', type: 'text', body: reply, category: 'service',
      status: 'sent', metaMessageId: null,
    });
    conv.unreadCount = opts.unread ? 1 : 0;
    if (opts.botPaused) { conv.botPaused = true; conv.botPausedBy = 'demo@akspira.local'; conv.assignedTo = 'demo@akspira.local'; }
    return conv;
  };

  // ---------------------------------------------------------------- dental
  const project = ctx.contacts.createProject(tenant.id, { name: 'Akspira Dental Care' });
  project.phoneNumberId = 'demo-phone-number-id';
  project.wabaId = 'demo-dental-waba-id';
  project.displayPhone = '+91 90000 00000';
  ctx.wallet.creditApprovedOrder(tenant.id, project.id, 100_000, 'seed-demo-topup', 'seed'); // Rs.1,000 demo wallet

  // Day-1 dental pack (mock demo): sample settings/products applied,
  // cleaning_due_reminder demo-approved; every other vertical template
  // stays pending. Generic pack: reminder/review/offer demo-approved so
  // the local demo can exercise sends, confirmation stays pending to show
  // that state honestly. Real tenants stay pending until Meta approves.
  const dentalPack = importDay1Pack(ctx, project, 'dental', {
    actorEmail: 'demo@akspira.local', mockDemo: true,
    demoApprovedTemplateNames: ['cleaning_due_reminder'],
    includeSampleProducts: true, applySuggestedSettings: true,
  });
  const templateByName = (projectId: string, name: string): Template =>
    [...ctx.store.templates.values()].find((t) => t.projectId === projectId && t.name === name)!;
  const reminder = templateByName(project.id, 'appointment_reminder');
  const review = templateByName(project.id, 'review_request');
  const offer = templateByName(project.id, 'festive_offer');
  const confirmation = templateByName(project.id, 'appointment_confirmation');
  const cleaningDue = templateByName(project.id, 'cleaning_due_reminder');
  for (const t of [reminder, review, offer]) t.status = 'approved';

  const contact = addContact(project, '919876543210', 'Demo Customer', ['demo', 'regular']);
  const priya = addContact(project, '919000000101', 'Priya Demo', ['demo', 'cleaning-due', 'regular']);
  const arun = addContact(project, '919000000102', 'Arun Demo', ['demo', 'braces']);
  const meena = addContact(project, '919000000103', 'Meena Demo', ['demo', 'cleaning-due']);
  ctx.contacts.setOptIn(tenant.id, meena.id, false); // demo STOP state: campaigns must exclude her

  addThread(project, priya,
    'Vanakkam, cleaning ku evlo charge nga?',
    'Vanakkam Priya! Cleaning Rs.999 dhaan nga, 30 mins aagum. Book pannalama?',
    { unread: true });
  addThread(project, arun,
    'Braces consultation free ah? Saturday varalama?',
    'Aama nga, first consultation free. Saturday 11 AM slot irukku, peru sollunga book panren.',
    { botPaused: true }); // human-handoff demo state

  const dentalBookings = [
    addBooking(project, priya, 'Cleaning', slotIst(2, 11), 'confirmed', 30),
    addBooking(project, arun, 'Braces Consultation', slotIst(4, 12), 'confirmed', 30),
    addBooking(project, contact, 'Cleaning', slotIst(-3, 11), 'completed', 30),
    addBooking(project, meena, 'Filling', slotIst(3, 16), 'cancelled', 45),
  ];

  // --------------------------------------------------------------- boutique
  const boutique = ctx.contacts.createProject(tenant.id, { name: 'Akspira Boutique (Demo)' });
  boutique.phoneNumberId = 'demo-boutique-phone-number-id';
  boutique.wabaId = 'demo-boutique-waba-id';
  boutique.displayPhone = '+91 90000 00001';
  ctx.wallet.creditApprovedOrder(tenant.id, boutique.id, 50_000, 'seed-demo-boutique-topup', 'seed'); // Rs.500 demo wallet

  // Day-1 boutique pack (mock demo), same rules as dental above:
  // new_collection_alert demo-approved, order_ready_pickup stays pending.
  const boutiquePack = importDay1Pack(ctx, boutique, 'boutique', {
    actorEmail: 'demo@akspira.local', mockDemo: true,
    demoApprovedTemplateNames: ['new_collection_alert'],
    includeSampleProducts: true, applySuggestedSettings: true,
  });
  for (const name of ['appointment_confirmation', 'appointment_reminder', 'festive_offer']) {
    templateByName(boutique.id, name).status = 'approved';
  } // review_request stays pending here (opposite of dental: both states demoed)
  const newCollection = templateByName(boutique.id, 'new_collection_alert');

  const divya = addContact(boutique, '919000000201', 'Divya Demo', ['demo', 'new-collection', 'regular']);
  const kavitha = addContact(boutique, '919000000202', 'Kavitha Demo', ['demo', 'stitching']);
  const revathi = addContact(boutique, '919000000203', 'Revathi Demo', ['demo', 'new-collection']);

  addThread(boutique, divya,
    'New saree collection vandhurukka nga? Price range?',
    'Vandhurukku nga! Festive sarees Rs.1,499 la irundhu start aagudhu. Trial session book pannalama?',
    { unread: true });
  addThread(boutique, kavitha,
    'Blouse stitching evlo naal aagum?',
    '3 days la ready aagidum nga, Rs.600. Measurement ku store ku vaanga illa trial slot book pannunga.');

  const boutiqueBookings = [
    addBooking(boutique, divya, 'Saree Trial Session', slotIst(1, 17, false), 'confirmed', 45),
    addBooking(boutique, kavitha, 'Blouse Stitching', slotIst(3, 11, false), 'confirmed', 30),
    addBooking(boutique, revathi, 'Alteration', slotIst(-2, 12, false), 'completed', 15),
  ];

  return {
    tenant, user, project, contact,
    templates: { reminder, review, offer, confirmation, cleaningDue },
    boutique: {
      project: boutique,
      contacts: { divya, kavitha, revathi },
      templates: { newCollection },
      bookings: boutiqueBookings,
    },
    dentalContacts: { priya, arun, meena },
    dentalBookings,
    day1Packs: { dental: dentalPack, boutique: boutiquePack },
  };
}
