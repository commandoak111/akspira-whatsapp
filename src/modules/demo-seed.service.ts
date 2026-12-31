import { forbidden } from '../core/errors.ts';
import type { Store } from '../store/store.ts';
import type { Booking, Campaign, Contact, Project } from '../store/types.ts';
import {
  isDemoSeededProject, markDemoSeededProject, type ContactsService,
} from './contacts.service.ts';
import { importDay1Pack, type Day1PackDeps } from './day1-packs.ts';
import type { WalletService } from './wallet.service.ts';

/**
 * One-click demo data feeding (owner-only route in app.ts).
 *
 * Seeds a rich, clearly-labelled MOCK dental demo into an existing
 * not-connected project: contacts, inbox threads, bookings, products,
 * campaigns, saved replies (via the day-1 dental pack), a demo wallet
 * top-up and report-generating messages. It NEVER sends WhatsApp:
 * every row is inserted directly, outbound messages are category
 * 'service' mock rows with no Meta id, and no queue job is created.
 *
 * Idempotent by demo keys (fixed waIds, campaign names, product SKUs,
 * wallet referenceId, exact message bodies, contact+service+status
 * bookings): clicking again creates nothing new. `reset: true`
 * refreshes demo booking dates + unread state in place instead of
 * deleting rows (Postgres sync cannot propagate hard deletes).
 *
 * Guard: a project with a real Meta token, completed onboarding, or
 * non-demo WABA/phone ids is refused — demo data must never pollute
 * a live client project. Demo/test-named tenants may seed a project
 * that merely has ids recorded, but a stored token always blocks.
 *
 * The reverse direction is guarded too: seeding marks the project
 * demo-seeded (in-memory flag + durable ledger/contact/audit evidence,
 * see contacts.service isDemoSeededProject) BEFORE any row is written,
 * so even a half-finished seed can never afterwards be connected to a
 * real WhatsApp number and spend the mock Rs.1,000 credit on real
 * sends. Connect paths must refuse via assertCanConnectMeta; campaign
 * sends additionally refuse when a demo project somehow looks live.
 */

export interface DemoSeedDeps extends Day1PackDeps {
  contacts: ContactsService;
  wallet: WalletService;
}

export interface DemoSeedResult {
  mock: true;
  /** Always true: this project is now demo-only and cannot connect Meta. */
  demoSeeded: true;
  note: string;
  created: Record<string, number>;
  totals: Record<string, number>;
  reset: boolean;
}

const PEOPLE: Array<{ name: string; tags: string[]; optedIn?: boolean }> = [
  { name: 'Priya Sharma (Demo)', tags: ['demo', 'regular', 'cleaning-due'] },
  { name: 'Arun Kumar (Demo)', tags: ['demo', 'braces'] },
  { name: 'Meena Rani (Demo)', tags: ['demo', 'cleaning-due'], optedIn: false },
  { name: 'Karthik Raja (Demo)', tags: ['demo', 'regular'] },
  { name: 'Divya Lakshmi (Demo)', tags: ['demo', 'whitening'] },
  { name: 'Vijay Anand (Demo)', tags: ['demo', 'root-canal'] },
  { name: 'Anitha Devi (Demo)', tags: ['demo', 'regular'] },
  { name: 'Suresh Babu (Demo)', tags: ['demo', 'filling'] },
  { name: 'Kavitha Nair (Demo)', tags: ['demo', 'cleaning-due'] },
  { name: 'Rajesh Pillai (Demo)', tags: ['demo', 'braces'] },
  { name: 'Deepa Murugan (Demo)', tags: ['demo', 'regular'] },
  { name: 'Mohan Das (Demo)', tags: ['demo', 'new-patient'] },
];

/** [personIndex, inbound, reply, unread] — Tanglish demo threads. */
const THREADS: Array<[number, string, string, boolean]> = [
  [0, 'Vanakkam, cleaning ku evlo charge nga?', 'Vanakkam Priya! Cleaning ₹999 dhaan nga, 30 mins aagum. Book pannalama?', true],
  [1, 'Braces consultation free ah? Saturday varalama?', 'Aama nga, first consultation free. Saturday 11 AM slot irukku, peru sollunga book panren.', false],
  [3, 'Enakku pallu vali romba adhigam, inniki appointment kidaikuma?', 'Aiyo, sorry nga. Inniki 4 PM emergency slot irukku, confirm pannalama?', true],
  [4, 'Teeth whitening price enna? Wedding ku munnadi pannanum', 'Whitening ₹7,999 nga, one session la result theriyum. Indha week slot book pannalama?', true],
  [5, 'Root canal ku evlo aagum, vali irukuma?', 'Root canal ₹4,500 nga, painless ah panrom. X-ray eduthu confirm panrom, varingala?', false],
  [6, 'Clinic timing enna nga? Sunday open ah?', 'Mon–Sat 10 AM–8 PM nga, Sunday holiday. Vera naal book pannalama?', false],
  [8, 'Cleaning due reminder vandhuchu, indha week varalama?', 'Kandippa nga! Thursday 11 AM illa Friday 5 PM, edhu convenient?', true],
  [11, 'First time varen, location enga irukku?', 'Anna Nagar 2nd Avenue nga, map link anupuren. Appointment book pannalama?', false],
];

/** [personIndex, service, daysFromToday, hourIst, status, minutes] */
const BOOKINGS: Array<[number, string, number, number, Booking['status'], number]> = [
  [0, 'Cleaning', 0, 11, 'confirmed', 30],
  [3, 'Emergency Checkup', 0, 16, 'confirmed', 30],
  [1, 'Braces Consultation', 2, 11, 'confirmed', 30],
  [4, 'Teeth Whitening', 4, 17, 'confirmed', 60],
  [6, 'Cleaning', -3, 12, 'completed', 30],
  [2, 'Filling', 3, 16, 'cancelled', 45],
];

function slotIst(daysAhead: number, hourIst: number): string {
  const d = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  const ist = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
  return new Date(Date.UTC(
    ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), hourIst, 0,
  ) - 5.5 * 60 * 60 * 1000).toISOString();
}

export function assertDemoSeedAllowed(store: Store, project: Project): void {
  const tenant = store.tenants.get(project.tenantId);
  const demoTenant = /demo|test/i.test(`${tenant?.name || ''} ${project.name}`);
  const realIds = Boolean(
    (project.wabaId && !project.wabaId.startsWith('demo-'))
    || (project.phoneNumberId && !project.phoneNumberId.startsWith('demo-')),
  );
  if (project.metaTokenEncrypted || project.onboardingStatus === 'complete'
    || (realIds && !demoTenant)) {
    throw forbidden(
      'Demo data can only be loaded into a mock / not-connected project. '
      + 'This project looks connected to a real WhatsApp number, so nothing was changed.');
  }
}

export function seedDemoProject(
  deps: DemoSeedDeps, project: Project,
  opts: { actorEmail: string; reset?: boolean },
): DemoSeedResult {
  const { store } = deps;
  assertDemoSeedAllowed(store, project);
  const tenantId = project.tenantId;
  // Mark FIRST, before the pack/contacts/wallet writes: if seeding
  // throws halfway, the project still holds demo rows (and possibly
  // demo credit) and must stay barred from connecting a real number.
  // The audit row carries the project id so detection survives a
  // Postgres reload (the flag itself has no DB column; pg-sync strips
  // it) and a later project rename.
  const alreadyDemoSeeded = isDemoSeededProject(store, project);
  markDemoSeededProject(project, store.now());
  if (!alreadyDemoSeeded) {
    store.auditLog(tenantId, opts.actorEmail, 'project.demo_seeded',
      `${project.id} ${project.name}: demo seed started [mock demo, no sends, cannot connect Meta]`);
  }
  const created: Record<string, number> = {
    contacts: 0, conversations: 0, messages: 0, bookings: 0,
    products: 0, campaigns: 0, savedReplies: 0, templates: 0,
  };

  // Day-1 dental pack: templates (pending; cleaning_due demo-approved),
  // flow, saved replies, sample products + suggested settings (mock).
  const pack = importDay1Pack(deps, project, 'dental', {
    actorEmail: opts.actorEmail, mockDemo: true,
    demoApprovedTemplateNames: ['cleaning_due_reminder'],
    includeSampleProducts: true, applySuggestedSettings: true,
  });
  created.templates = pack.templates.created.length;
  created.savedReplies = pack.savedReplies.created.length;
  created.products = pack.products.created.length;

  // Contacts (fixed demo waIds = idempotency key).
  const people: Contact[] = PEOPLE.map((p, i) => {
    const waId = `9190000010${String(i + 1).padStart(2, '0')}`;
    const existed = deps.contacts.findByWaId(project.id, waId);
    const contact = deps.contacts.createContact(tenantId, {
      projectId: project.id, waId, name: p.name, tags: p.tags,
      optInSource: 'demo-seed',
    }, { skipQuota: true });
    if (!existed) created.contacts += 1;
    contact.attributes = { ...contact.attributes, demoKey: `demo-contact-${i + 1}`, demo: 'true' };
    if (p.optedIn === false && contact.optedIn) deps.contacts.setOptIn(tenantId, contact.id, false);
    return contact;
  });

  // Inbox threads: exact-body check keeps re-runs duplicate-free.
  for (const [idx, inbound, reply, unread] of THREADS) {
    const contact = people[idx];
    const conv = deps.contacts.conversationFor(contact);
    const bodies = new Set([...store.messages.values()]
      .filter((m) => m.conversationId === conv.id).map((m) => m.body));
    let added = 0;
    for (const [direction, body, status] of [
      ['in', inbound, 'received'], ['out', reply, 'sent'],
    ] as const) {
      if (bodies.has(body)) continue;
      deps.contacts.recordMessage({
        tenantId, projectId: project.id, conversationId: conv.id,
        contactId: contact.id, direction, type: 'text', body,
        category: 'service', status, metaMessageId: null,
      });
      added += 1;
    }
    if (added) {
      created.messages += added;
      created.conversations += 1;
      contact.lastInboundAt = store.now();
    }
    if (added || opts.reset) conv.unreadCount = unread ? 1 : 0;
  }

  // Bookings: contact+service+status is the demo key; reset re-dates.
  for (const [idx, service, days, hour, status, minutes] of BOOKINGS) {
    const contact = people[idx];
    const at = slotIst(days, hour);
    const existing = [...store.bookings.values()].find((b) =>
      b.projectId === project.id && b.contactId === contact.id
      && (b.serviceName || b.treatment) === service && b.status === status);
    if (existing) {
      if (opts.reset) {
        existing.appointmentAt = at;
        existing.endsAt = new Date(new Date(at).getTime() + minutes * 60_000).toISOString();
        existing.updatedAt = store.now();
      }
      continue;
    }
    const booking: Booking = {
      id: store.id(), tenantId, projectId: project.id, contactId: contact.id,
      customerName: contact.name || 'Demo Customer',
      treatment: service, serviceName: service, appointmentAt: at,
      endsAt: new Date(new Date(at).getTime() + minutes * 60_000).toISOString(),
      status, createdAt: store.now(), updatedAt: store.now(),
      cancelledAt: status === 'cancelled' ? store.now() : null,
      rescheduledAt: null, previousAppointmentAt: null,
    };
    store.bookings.set(booking.id, booking);
    created.bookings += 1;
  }

  // Campaigns: one completed mock (with recipient stats) + one draft.
  const template = [...store.templates.values()].find((t) =>
    t.projectId === project.id && t.name === 'cleaning_due_reminder')
    || [...store.templates.values()].find((t) => t.projectId === project.id);
  if (template) {
    const audience = people.filter((c) => c.optedIn && c.tags.includes('cleaning-due'));
    const defs: Array<Pick<Campaign, 'name' | 'status' | 'audienceTag'>> = [
      { name: 'Cleaning Due Reminder (Demo)', status: 'sent', audienceTag: 'cleaning-due' },
      { name: 'Festive Offer Draft (Demo)', status: 'draft', audienceTag: 'regular' },
    ];
    for (const def of defs) {
      if ([...store.campaigns.values()].some((c) =>
        c.projectId === project.id && c.name === def.name)) continue;
      const campaign: Campaign = {
        id: store.id(), tenantId, projectId: project.id, templateId: template.id,
        name: def.name, audienceTag: def.audienceTag, status: def.status,
        recipientCount: def.status === 'sent' ? audience.length : 0,
        costPaise: def.status === 'sent' ? audience.length * 86 : 0,
        scheduledAt: null, createdAt: store.now(), params: ['{{name}}', project.name],
      };
      store.campaigns.set(campaign.id, campaign);
      created.campaigns += 1;
      if (def.status === 'sent') {
        audience.forEach((contact, i) => {
          const id = store.id();
          store.campaignRecipients.set(id, {
            id, tenantId, campaignId: campaign.id, contactId: contact.id,
            messageId: null, status: i === 0 ? 'read' : 'delivered',
            costPaise: 86, error: null, createdAt: store.now(), updatedAt: store.now(),
          });
        });
      }
    }
  }

  // Demo wallet: ₹1,000 mock top-up, idempotent by referenceId.
  const wallet = deps.wallet.creditApprovedOrder(
    tenantId, project.id, 100_000, `demo-seed-topup-${project.id}`, 'demo-seed');

  store.auditLog(tenantId, opts.actorEmail, 'project.demo_seeded',
    `${project.id} ${project.name}: contacts +${created.contacts}, messages +${created.messages}, `
    + `bookings +${created.bookings}, campaigns +${created.campaigns} [mock demo, no sends]`);

  const inProject = <T extends { projectId: string }>(rows: Iterable<T>) =>
    [...rows].filter((r) => r.projectId === project.id).length;
  return {
    mock: true,
    demoSeeded: true,
    note: 'Demo data loaded (mock only — no WhatsApp messages were sent). '
      + 'This project is demo-only now: it cannot be connected to a real WhatsApp number, '
      + 'so create a fresh project when you connect your real number. '
      + 'Contacts, inbox, bookings, products, campaigns and reports now show sample dental data.'
      + (project.package === 'starter'
        ? ' Starter package note: booking/reminder toggles stay off (reply-only plan); the bookings shown are samples.'
        : ''),
    created,
    totals: {
      contacts: inProject(store.contacts.values()),
      conversations: inProject(store.conversations.values()),
      messages: inProject(store.messages.values()),
      bookings: inProject(store.bookings.values()),
      products: [...store.products.values()]
        .filter((p) => p.projectId === project.id && !p.deletedAt).length,
      campaigns: inProject(store.campaigns.values()),
      walletBalancePaise: wallet.balancePaise,
    },
    reset: Boolean(opts.reset),
  };
}
