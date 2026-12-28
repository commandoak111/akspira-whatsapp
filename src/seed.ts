import type { AppContext } from './app.ts';
import type { Booking, Contact, Project } from './store/types.ts';

/**
 * Demo seed (Wave3 rich demo): ONE demo tenant with TWO mock projects —
 * a dental clinic and a boutique — so every screen (inbox + saved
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

  ctx.settings.update(tenant.id, project.id, {
    businessName: 'Akspira Dental Care (Demo)',
    greeting: 'Vanakkam! Akspira Dental Care (Demo) ku welcome nga. Eppadi help pannanum?',
    services: [
      { name: 'Cleaning', pricePaise: 99_900, durationMinutes: 30, description: 'Ultrasonic cleaning + polish' },
      { name: 'Filling', pricePaise: 150_000, durationMinutes: 45, description: 'Tooth-coloured filling' },
      { name: 'Root Canal', pricePaise: 450_000, durationMinutes: 60, description: 'Single-visit RCT + crown guidance' },
      { name: 'Braces Consultation', pricePaise: 0, durationMinutes: 30, description: 'Free first consultation' },
      { name: 'Teeth Whitening', pricePaise: 799_900, durationMinutes: 60, description: 'In-clinic whitening session' },
    ],
    location: '12, 2nd Avenue, Anna Nagar, Chennai 600040',
    timingsText: 'Open Mon-Sat 10 AM-8 PM, Sunday holiday. (Sample demo)',
    hours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: '10:00', close: '20:00', closed: day === 0 })),
    timezone: 'Asia/Kolkata',
    bookingEnabled: true, remindersEnabled: true, reviewEnabled: true,
    slotDurationMinutes: 30, slotCapacity: 1,
    humanHelpKeyword: 'human', language: 'tanglish',
    reviewLink: 'https://example.com/akspira-dental-demo-review',
  }, 'seed');

  // Default template pack (pending), then demo-only: mark reminder/review/
  // offer approved so the local demo can exercise sends. Confirmation stays
  // pending to show that state honestly. Real tenants stay pending until
  // Meta approves.
  const pack = ctx.templatePack.provision(project);
  const byName = (name: string) => [...pack.created, ...pack.existing].find((t) => t.name === name)!;
  const reminder = byName('appointment_reminder');
  const review = byName('review_request');
  const offer = byName('festive_offer');
  const confirmation = byName('appointment_confirmation');
  for (const t of [reminder, review, offer]) t.status = 'approved';
  const cleaningDue = ctx.campaigns.createTemplate(tenant.id, {
    projectId: project.id, name: 'cleaning_due_reminder', category: 'marketing',
    body: 'Vanakkam {{1}}! {{2}} la unga 6-month cleaning due aagiduchu. Indha week book panna special price. Reply STOP to opt out.',
    paramLabels: ['customer name', 'business name'],
  }, { initialStatus: 'approved' }); // demo-only self-approval; API-created templates stay pending

  ctx.store.flows.set(ctx.store.id(), {
    id: ctx.store.id(), tenantId: tenant.id, projectId: project.id,
    name: 'Generic booking flow', triggerKeywords: ['hi', 'menu', 'book', 'price', 'location'],
    definition: { steps: ['menu', 'name', 'service', 'datetime', 'confirm', 'reminder', 'review'] },
    active: true,
  });
  for (const p of [
    { retailerId: 'DENTAL-CLEANING', name: 'Teeth Cleaning', description: 'Ultrasonic cleaning + polish (sample)', pricePaise: 99_900 },
    { retailerId: 'DENTAL-CONSULT', name: 'Braces Consultation', description: 'Free first consultation (sample)', pricePaise: 0 },
    { retailerId: 'DENTAL-WHITENING', name: 'Teeth Whitening', description: 'In-clinic whitening session (sample)', pricePaise: 799_900 },
  ]) ctx.catalogue.createProduct(tenant.id, { projectId: project.id, ...p });

  // Wave5: team-shared saved replies (server-side) demoed in the inbox.
  for (const r of [
    { label: 'Offer', body: 'Vanakkam nga! Indha week cleaning ku special offer irukku. Book panna indha message-ke reply pannunga.' },
    { label: 'Pain advice', body: 'Vali adhigama irundha, warm salt water la vaai koppalichuttu paarunga nga. Vali korayalana clinic ku vandhurunga, doctor paathuruvaanga.' },
    { label: 'Reports', body: 'Unga report ready nga. Clinic ku vandhu collect pannikalam, illa indha number-ke photo anupava?' },
  ]) ctx.savedReplies.create(tenant.id, { email: 'demo@akspira.local', role: 'owner' },
    { projectId: project.id, ...r });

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

  ctx.settings.update(tenant.id, boutique.id, {
    businessName: 'Akspira Boutique (Demo)',
    greeting: 'Vanakkam! Akspira Boutique (Demo) ku welcome nga. New collection paakalaama, illa stitching/trial booking venuma?',
    services: [
      { name: 'Blouse Stitching', pricePaise: 60_000, durationMinutes: 30, description: 'Lining blouse, 3-day delivery' },
      { name: 'Churidar Stitching', pricePaise: 90_000, durationMinutes: 30, description: 'Full set stitching' },
      { name: 'Saree Trial Session', pricePaise: 0, durationMinutes: 45, description: 'Free in-store trial with stylist help' },
      { name: 'Alteration', pricePaise: 20_000, durationMinutes: 15, description: 'Same-day small alterations' },
    ],
    location: '45, Gandhi Road, Velachery, Chennai 600042',
    timingsText: 'Open all days 10 AM-9 PM. (Sample demo)',
    hours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: '10:00', close: '21:00', closed: false })),
    timezone: 'Asia/Kolkata',
    bookingEnabled: true, remindersEnabled: true, reviewEnabled: true,
    slotDurationMinutes: 30, slotCapacity: 2,
    humanHelpKeyword: 'human', language: 'tanglish',
    reviewLink: 'https://example.com/akspira-boutique-demo-review',
  }, 'seed');

  const boutiquePack = ctx.templatePack.provision(boutique);
  const boutiqueByName = (name: string) =>
    [...boutiquePack.created, ...boutiquePack.existing].find((t) => t.name === name)!;
  for (const t of [boutiqueByName('appointment_confirmation'),
    boutiqueByName('appointment_reminder'), boutiqueByName('festive_offer')]) {
    t.status = 'approved';
  } // review_request stays pending here (opposite of dental: both states demoed)
  const newCollection = ctx.campaigns.createTemplate(tenant.id, {
    projectId: boutique.id, name: 'new_collection_alert', category: 'marketing',
    body: 'Vanakkam {{1}}! {{2}} la new festive collection vandhurukku: {{3}} Reply STOP to opt out.',
    paramLabels: ['customer name', 'business name', 'offer text'],
  }, { initialStatus: 'approved' });
  ctx.campaigns.createTemplate(tenant.id, {
    projectId: boutique.id, name: 'order_ready_pickup', category: 'utility',
    body: 'Vanakkam {{1}}, unga order {{2}} la ready nga. Store timings kulla vandhu collect pannunga.',
    paramLabels: ['customer name', 'business name'],
  }); // pending: shows the Meta-approval waiting state

  ctx.store.flows.set(ctx.store.id(), {
    id: ctx.store.id(), tenantId: tenant.id, projectId: boutique.id,
    name: 'Generic booking flow', triggerKeywords: ['hi', 'menu', 'book', 'price', 'location', 'collection'],
    definition: { steps: ['menu', 'name', 'service', 'datetime', 'confirm', 'reminder', 'review'] },
    active: true,
  });
  for (const p of [
    { retailerId: 'BOUTIQUE-SAREE-001', name: 'Festive Silk Saree (Sample)', description: 'Sample catalogue item — colours in store', pricePaise: 499_900 },
    { retailerId: 'BOUTIQUE-KURTI-001', name: 'Cotton Kurti Set (Sample)', description: 'Sample catalogue item — sizes S-XXL', pricePaise: 149_900 },
    { retailerId: 'BOUTIQUE-BLOUSE-STITCH', name: 'Blouse Stitching', description: 'Lining blouse, 3-day delivery (sample)', pricePaise: 60_000 },
  ]) ctx.catalogue.createProduct(tenant.id, { projectId: boutique.id, ...p });

  for (const r of [
    { label: 'New collection', body: 'Vanakkam nga! New festive collection vandhurukku. Store ku vandhu paarunga, trial session free dhaan.' },
    { label: 'Delivery', body: 'Unga order ready nga. Store timings kulla vandhu collect pannikalam. Address venumna sollunga, anupuren.' },
  ]) ctx.savedReplies.create(tenant.id, { email: 'demo@akspira.local', role: 'owner' },
    { projectId: boutique.id, ...r });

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
  };
}
