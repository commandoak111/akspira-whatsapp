import type { AppContext } from './app.ts';

/** Demo seed: one tenant/project so the booking flow can be tried immediately.
 *  Slice 2: the dental demo is just business SETTINGS on the generic flow —
 *  a new tenant gets generic defaults, never this copy.
 *  Demo credentials are local-only placeholders, documented in README. */
export function seedDemo(ctx: AppContext) {
  if (ctx.store.tenants.size > 0) return null;
  const { tenant, user } = ctx.auth.register({
    tenantName: 'Akspira Dental Care (Demo)', email: 'demo@akspira.local',
    password: 'demo-password', plan: 'growth',
  });
  // Demo-only server-side assignment (not an API path): Growth + active.
  ctx.billing.assignPlan(tenant.id, 'growth', 'seed', { status: 'active', periodDays: 3650 });
  const project = ctx.contacts.createProject(tenant.id, { name: 'Akspira Dental Care' });
  project.phoneNumberId = 'demo-phone-number-id';
  project.displayPhone = '+91 90000 00000';
  ctx.wallet.creditApprovedOrder(tenant.id, project.id, 100_000, 'seed-demo-topup', 'seed'); // Rs.1,000 demo wallet

  // Dental demo configuration via per-project settings (generic flow engine).
  ctx.settings.update(tenant.id, project.id, {
    businessName: 'Akspira Dental Care (Demo)',
    greeting: 'Vanakkam! Akspira Dental Care (Demo) ku welcome nga. Eppadi help pannanum?',
    services: [
      { name: 'Cleaning', pricePaise: 99_900 },
      { name: 'Filling', pricePaise: 150_000 },
      { name: 'Root Canal', pricePaise: 450_000 },
      { name: 'Braces Consultation', pricePaise: 0 },
    ],
    location: '12, 2nd Avenue, Anna Nagar, Chennai 600040',
    timingsText: 'Open 10 AM-8 PM, Sunday holiday. (Sample demo)',
    hours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: '10:00', close: '20:00', closed: day === 0 })),
    timezone: 'Asia/Kolkata',
    bookingEnabled: true, remindersEnabled: true, reviewEnabled: true,
    slotDurationMinutes: 30, slotCapacity: 1,
    humanHelpKeyword: 'human', language: 'tanglish',
  }, 'seed');

  // Default template pack (pending), then demo-only: mark reminder/review/
  // offer approved so the local demo can exercise sends. Real tenants stay
  // pending until Meta approves.
  const pack = ctx.templatePack.provision(project);
  const byName = (name: string) => [...pack.created, ...pack.existing].find((t) => t.name === name)!;
  const reminder = byName('appointment_reminder');
  const review = byName('review_request');
  const offer = byName('festive_offer');
  const confirmation = byName('appointment_confirmation');
  for (const t of [reminder, review, offer]) t.status = 'approved';

  ctx.store.flows.set(ctx.store.id(), {
    id: ctx.store.id(), tenantId: tenant.id, projectId: project.id,
    name: 'Generic booking flow', triggerKeywords: ['hi', 'menu', 'book', 'price', 'location'],
    definition: { steps: ['menu', 'name', 'service', 'datetime', 'confirm', 'reminder', 'review'] },
    active: true,
  });
  ctx.catalogue.createProduct(tenant.id, {
    projectId: project.id, retailerId: 'DENTAL-CLEANING', name: 'Teeth Cleaning',
    description: 'Ultrasonic cleaning + polish (sample)', pricePaise: 99_900,
  });
  ctx.catalogue.createProduct(tenant.id, {
    projectId: project.id, retailerId: 'DENTAL-CONSULT', name: 'Braces Consultation',
    description: 'Free first consultation (sample)', pricePaise: 0,
  });
  const contact = ctx.contacts.createContact(tenant.id, {
    projectId: project.id, waId: '919876543210', name: 'Demo Customer', tags: ['demo'],
  });
  return { tenant, user, project, contact, templates: { reminder, review, offer, confirmation } };
}
