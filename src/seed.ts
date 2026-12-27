import type { AppContext } from './app.ts';

/** Demo seed: one tenant/project so the dental flow can be tried immediately.
 *  Demo credentials are local-only placeholders, documented in README. */
export function seedDemo(ctx: AppContext) {
  if (ctx.store.tenants.size > 0) return null;
  const { tenant, user } = ctx.auth.register({
    tenantName: 'Akspira Dental Care (Demo)', email: 'demo@akspira.local',
    password: 'demo-password', plan: 'growth',
  });
  const project = ctx.contacts.createProject(tenant.id, { name: 'Akspira Dental Care', package: 'growth' });
  project.phoneNumberId = 'demo-phone-number-id';
  project.displayPhone = '+91 90000 00000';
  ctx.wallet.topUp(tenant.id, project.id, 100_000, 'seed'); // Rs.1,000 demo wallet
  const reminder = ctx.campaigns.createTemplate(tenant.id, {
    projectId: project.id, name: 'appointment_reminder', category: 'utility',
    body: 'Vanakkam {{1}}, reminder: your {{2}} appointment is at {{3}}. Reply STOP to opt out.',
    status: 'approved',
  });
  const review = ctx.campaigns.createTemplate(tenant.id, {
    projectId: project.id, name: 'review_request', category: 'utility',
    body: 'Thanks for visiting {{1}}! Please rate your experience: {{2}}',
    status: 'approved',
  });
  const offer = ctx.campaigns.createTemplate(tenant.id, {
    projectId: project.id, name: 'festive_offer', category: 'marketing',
    body: 'Vanakkam {{1}}! Festive offer at Akspira Dental Care. Reply STOP to opt out.',
    status: 'approved',
  });
  ctx.store.flows.set(ctx.store.id(), {
    id: ctx.store.id(), tenantId: tenant.id, projectId: project.id,
    name: 'Dental booking flow', triggerKeywords: ['hi', 'menu', 'book', 'price', 'location'],
    definition: { steps: ['menu', 'name', 'treatment', 'datetime', 'confirm', 'reminder', 'review'] },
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
  return { tenant, user, project, contact, templates: { reminder, review, offer } };
}
