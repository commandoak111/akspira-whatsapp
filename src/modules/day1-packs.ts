import { badRequest } from '../core/errors.ts';
import type { Store } from '../store/store.ts';
import type { BusinessService, DayHours, Project, Template } from '../store/types.ts';
import { planAllowsBooking, type BusinessSettingsService } from './business-settings.service.ts';
import type { CatalogueService } from './catalogue.service.ts';
import type { SavedRepliesService } from './saved-replies.service.ts';
import { TEMPLATE_PACK, type TemplatePackService } from './template-pack.service.ts';

/**
 * Day-1 vertical packs (dental / boutique / salon), pre-Meta-approval.
 *
 * A pack is plain JSON-shaped data: vertical templates on top of the generic
 * TEMPLATE_PACK, a flow record, saved replies, and *sample* suggested
 * settings/products. `importDay1Pack` is the only writer and is idempotent:
 * re-importing creates nothing and never resets a template's Meta status,
 * body, or an existing flow/saved-reply/product.
 *
 * Honesty rules enforced here:
 * - Imported templates start `pending`. Self-approval is possible only with
 *   `mockDemo: true` + an explicit name list (local demo seed); a real-client
 *   import that asks for demo approval throws instead of silently approving.
 * - Suggested settings/products carry sample prices, a sample address and an
 *   example.com review link. They are applied only when the caller opts in
 *   (`applySuggestedSettings` / `includeSampleProducts`), and settings need
 *   `mockDemo` or `ownerConfirmedSettings` — the owner must confirm prices,
 *   location and review link before anything goes live.
 * - The flow record is display metadata for the Flows page. The live engine
 *   (flow.engine.ts) is settings-driven with generic keywords
 *   (hi/price/book/location/human/STOP); pack trigger keywords are the
 *   guided-demo script, not extra engine triggers. Do not sell them as such.
 */

export type Day1Vertical = 'dental' | 'boutique' | 'salon';

export interface Day1TemplateDef {
  name: string;
  category: Template['category'];
  language: string;
  body: string;
  paramLabels: string[];
  /** Realistic sample value per {{n}}, for Meta submission review. */
  sampleParams: string[];
}

export interface Day1SuggestedSettings {
  businessName: string;
  greeting: string;
  services: BusinessService[];
  location: string;
  timingsText: string;
  hours: DayHours[];
  timezone: string;
  bookingEnabled: boolean;
  remindersEnabled: boolean;
  reviewEnabled: boolean;
  slotDurationMinutes: number;
  slotCapacity: number;
  humanHelpKeyword: string;
  language: 'en' | 'ta' | 'tanglish';
  reviewLink: string | null;
}

export interface Day1Pack {
  id: string;
  vertical: Day1Vertical;
  version: number;
  label: string;
  /** Shown wherever the pack is offered; sample data is never client data. */
  sampleNote: string;
  suggestedSettings: Day1SuggestedSettings;
  templates: Day1TemplateDef[];
  flow: { name: string; triggerKeywords: string[]; steps: string[] };
  savedReplies: Array<{ label: string; body: string }>;
  sampleProducts: Array<{
    retailerId: string; name: string; description: string; pricePaise: number;
  }>;
  audienceTags: string[];
  /** Guided-demo talk track for this vertical (mock mode wording). */
  guidedDemo: string[];
}

const SAMPLE_NOTE =
  'Sample/demo pack: prices, address, review link and products are examples. '
  + 'Confirm the owner\'s real details before live use; templates stay pending until Meta approves.';

const hours = (open: string, close: string, sundayClosed: boolean): DayHours[] =>
  [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open, close, closed: sundayClosed && day === 0 }));

export const DAY1_PACKS: Record<Day1Vertical, Day1Pack> = {
  dental: {
    id: 'day1-dental', vertical: 'dental', version: 1,
    label: 'Dental clinic day-1 pack', sampleNote: SAMPLE_NOTE,
    suggestedSettings: {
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
      hours: hours('10:00', '20:00', true),
      timezone: 'Asia/Kolkata',
      bookingEnabled: true, remindersEnabled: true, reviewEnabled: true,
      slotDurationMinutes: 30, slotCapacity: 1,
      humanHelpKeyword: 'human', language: 'tanglish',
      reviewLink: 'https://example.com/akspira-dental-demo-review',
    },
    templates: [
      {
        name: 'cleaning_due_reminder', category: 'marketing', language: 'en',
        body: 'Vanakkam {{1}}! {{2}} la unga 6-month cleaning due aagiduchu. Indha week book panna special price. Reply STOP to opt out.',
        paramLabels: ['customer name', 'business name'],
        sampleParams: ['Priya', 'Sri Dental Care'],
      },
      {
        name: 'post_treatment_care', category: 'utility', language: 'en',
        body: 'Vanakkam {{1}}, {{2}} la unga {{3}} mudinjadhu. Innaiku soft food saapidunga, vali adhigama irundha indha chat-laye reply pannunga.',
        paramLabels: ['customer name', 'business name', 'service'],
        sampleParams: ['Priya', 'Sri Dental Care', 'Root Canal'],
      },
      {
        name: 'winback_checkup_offer', category: 'marketing', language: 'en',
        body: 'Vanakkam {{1}}, {{2}} la last check-up panni konja naal aagiduchu. Ungalukku free check-up indha maasam, code {{3}} sollunga. Reply STOP to opt out.',
        paramLabels: ['customer name', 'business name', 'coupon code'],
        sampleParams: ['Priya', 'Sri Dental Care', 'RETURN1'],
      },
    ],
    flow: {
      name: 'Dental booking flow (Demo)',
      triggerKeywords: ['hi', 'menu', 'book', 'price', 'location'],
      steps: ['menu', 'name', 'service', 'datetime', 'confirm', 'reminder', 'review'],
    },
    savedReplies: [
      { label: 'Offer', body: 'Vanakkam nga! Indha week cleaning ku special offer irukku. Book panna indha message-ke reply pannunga.' },
      { label: 'Pain advice', body: 'Vali adhigama irundha, warm salt water la vaai koppalichuttu paarunga nga. Vali korayalana clinic ku vandhurunga, doctor paathuruvaanga.' },
      { label: 'Reports', body: 'Unga report ready nga. Clinic ku vandhu collect pannikalam, illa indha number-ke photo anupava?' },
    ],
    sampleProducts: [
      { retailerId: 'DENTAL-CLEANING', name: 'Teeth Cleaning', description: 'Ultrasonic cleaning + polish (sample)', pricePaise: 99_900 },
      { retailerId: 'DENTAL-CONSULT', name: 'Braces Consultation', description: 'Free first consultation (sample)', pricePaise: 0 },
      { retailerId: 'DENTAL-WHITENING', name: 'Teeth Whitening', description: 'In-clinic whitening session (sample)', pricePaise: 799_900 },
    ],
    audienceTags: ['regular', 'cleaning-due', 'braces'],
    guidedDemo: [
      'Simulator: hi -> Price List (cleaning/filling/root-canal rates from settings).',
      'Book Appointment -> name -> service number -> future date/time inside 10 AM-8 PM, Mon-Sat.',
      'Bookings page: show the new confirmed booking; Templates: reminder/review + pending confirmation state.',
      'Campaigns: preview only (never send) cleaning_due_reminder to the cleaning-due tag; point at the opted-out exclusion.',
    ],
  },
  boutique: {
    id: 'day1-boutique', vertical: 'boutique', version: 1,
    label: 'Boutique day-1 pack', sampleNote: SAMPLE_NOTE,
    suggestedSettings: {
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
      hours: hours('10:00', '21:00', false),
      timezone: 'Asia/Kolkata',
      bookingEnabled: true, remindersEnabled: true, reviewEnabled: true,
      slotDurationMinutes: 30, slotCapacity: 2,
      humanHelpKeyword: 'human', language: 'tanglish',
      reviewLink: 'https://example.com/akspira-boutique-demo-review',
    },
    templates: [
      {
        name: 'new_collection_alert', category: 'marketing', language: 'en',
        body: 'Vanakkam {{1}}! {{2}} la new festive collection vandhurukku: {{3}} Reply STOP to opt out.',
        paramLabels: ['customer name', 'business name', 'offer text'],
        sampleParams: ['Divya', 'Aishwarya Boutique', 'Pongal sarees, code PONGAL15'],
      },
      {
        name: 'order_ready_pickup', category: 'utility', language: 'en',
        body: 'Vanakkam {{1}}, unga order {{2}} la ready nga. Store timings kulla vandhu collect pannunga.',
        paramLabels: ['customer name', 'business name'],
        sampleParams: ['Kavitha', 'Aishwarya Boutique'],
      },
      {
        name: 'stitching_ready_reminder', category: 'utility', language: 'en',
        body: 'Vanakkam {{1}}, unga {{3}} stitching {{2}} la ready nga. Trial paaka store ku vaanga, alteration irundha appove adjust pannidalam.',
        paramLabels: ['customer name', 'business name', 'item'],
        sampleParams: ['Kavitha', 'Aishwarya Boutique', 'blouse'],
      },
    ],
    flow: {
      name: 'Boutique enquiry + trial flow (Demo)',
      triggerKeywords: ['hi', 'menu', 'book', 'price', 'location', 'collection'],
      steps: ['menu', 'name', 'service', 'datetime', 'confirm', 'reminder', 'review'],
    },
    savedReplies: [
      { label: 'New collection', body: 'Vanakkam nga! New festive collection vandhurukku. Store ku vandhu paarunga, trial session free dhaan.' },
      { label: 'Delivery', body: 'Unga order ready nga. Store timings kulla vandhu collect pannikalam. Address venumna sollunga, anupuren.' },
    ],
    sampleProducts: [
      { retailerId: 'BOUTIQUE-SAREE-001', name: 'Festive Silk Saree (Sample)', description: 'Sample catalogue item — colours in store', pricePaise: 499_900 },
      { retailerId: 'BOUTIQUE-KURTI-001', name: 'Cotton Kurti Set (Sample)', description: 'Sample catalogue item — sizes S-XXL', pricePaise: 149_900 },
      { retailerId: 'BOUTIQUE-BLOUSE-STITCH', name: 'Blouse Stitching', description: 'Lining blouse, 3-day delivery (sample)', pricePaise: 60_000 },
    ],
    audienceTags: ['regular', 'new-collection', 'stitching'],
    guidedDemo: [
      'Simulator: hi -> Price List (stitching/trial rates); note collection keyword is script, engine menu is the live path.',
      'Products page: sample catalogue (do not click Sync to Meta in mock mode).',
      'Inbox: insert the New collection / Delivery saved reply in two taps; show human handoff + STOP behaviour.',
      'Campaigns: preview only new_collection_alert to the new-collection tag; coupon code proves sales later.',
    ],
  },
  salon: {
    id: 'day1-salon', vertical: 'salon', version: 1,
    label: 'Salon day-1 pack', sampleNote: SAMPLE_NOTE,
    suggestedSettings: {
      businessName: 'Akspira Salon (Demo)',
      greeting: 'Vanakkam! Akspira Salon (Demo) ku welcome nga. Haircut, facial, illa bridal trial — enna venum?',
      services: [
        { name: 'Haircut', pricePaise: 49_900, durationMinutes: 45, description: 'Cut + wash + blow-dry finish' },
        { name: 'Hair Colour', pricePaise: 199_900, durationMinutes: 90, description: 'Global colour, ammonia-free option' },
        { name: 'Facial', pricePaise: 129_900, durationMinutes: 60, description: 'Clean-up + glow facial' },
        { name: 'Bridal Trial', pricePaise: 99_900, durationMinutes: 60, description: 'Makeup + hairstyle trial session' },
        { name: 'Beard Trim', pricePaise: 19_900, durationMinutes: 20, description: 'Trim + shape' },
      ],
      location: '8, Cathedral Road, Gopalapuram, Chennai 600086',
      timingsText: 'Open all days 9 AM-9 PM. (Sample demo)',
      hours: hours('09:00', '21:00', false),
      timezone: 'Asia/Kolkata',
      bookingEnabled: true, remindersEnabled: true, reviewEnabled: true,
      slotDurationMinutes: 30, slotCapacity: 3,
      humanHelpKeyword: 'human', language: 'tanglish',
      reviewLink: 'https://example.com/akspira-salon-demo-review',
    },
    templates: [
      {
        name: 'rebook_reminder_offer', category: 'marketing', language: 'en',
        body: 'Vanakkam {{1}}, {{2}} la last haircut panni konja naal aagiduchu. Indha week rebook panna code {{3}} use pannunga. Reply STOP to opt out.',
        paramLabels: ['customer name', 'business name', 'coupon code'],
        sampleParams: ['Anitha', 'Glow Salon', 'FRESH1'],
      },
      {
        name: 'package_balance_reminder', category: 'utility', language: 'en',
        body: 'Vanakkam {{1}}, {{2}} la unga package la {{3}} sessions balance irukku. Expiry ku munnadi book panna indha chat-laye reply pannunga.',
        paramLabels: ['customer name', 'business name', 'sessions left'],
        sampleParams: ['Anitha', 'Glow Salon', '2'],
      },
      {
        name: 'bridal_enquiry_followup', category: 'marketing', language: 'en',
        body: 'Vanakkam {{1}}, {{2}} bridal package pathi kettinga. Trial session book panna date sollunga, naanga confirm pandrom. Reply STOP to opt out.',
        paramLabels: ['customer name', 'business name'],
        sampleParams: ['Anitha', 'Glow Salon'],
      },
    ],
    flow: {
      name: 'Salon booking flow (Demo)',
      triggerKeywords: ['hi', 'menu', 'book', 'price', 'location', 'bridal'],
      steps: ['menu', 'name', 'service', 'datetime', 'confirm', 'reminder', 'review'],
    },
    savedReplies: [
      { label: 'Bridal package', body: 'Vanakkam nga! Bridal package details anupuren. Trial session book panna unga wedding date sollunga, slot check panni confirm pandrom.' },
      { label: 'Weekend slots', body: 'Weekend slots seekiram fill aagidum nga. Saturday/Sunday venumna ippove book pannidunga, reminder WhatsApp-la varum.' },
      { label: 'Aftercare', body: 'Colour panna apram 48 hours shampoo pannaadhinga nga. Sulphate-free shampoo use panna colour nalla nikum.' },
    ],
    sampleProducts: [
      { retailerId: 'SALON-HAIRCUT', name: 'Haircut (Sample)', description: 'Cut + wash + blow-dry finish (sample)', pricePaise: 49_900 },
      { retailerId: 'SALON-FACIAL', name: 'Glow Facial (Sample)', description: 'Clean-up + glow facial (sample)', pricePaise: 129_900 },
      { retailerId: 'SALON-BRIDAL-TRIAL', name: 'Bridal Trial (Sample)', description: 'Makeup + hairstyle trial session (sample)', pricePaise: 99_900 },
    ],
    audienceTags: ['regular', 'rebook-due', 'bridal', 'package'],
    guidedDemo: [
      'Import the salon pack into a fresh project (pending templates), apply sample settings only for the mock demo.',
      'Simulator: hi -> Price List (haircut/colour/facial/bridal trial) -> Book Appointment -> Facial -> future slot.',
      'Templates: rebook/package/bridal copy + pending status explained as Meta approval wait, not a defect.',
      'Campaigns: preview only rebook_reminder_offer to rebook-due; package_balance_reminder is the utility example.',
    ],
  },
};

const KNOWN_STEPS = new Set(['menu', 'name', 'service', 'datetime', 'confirm', 'reminder', 'review']);
const GENERIC_NAMES = new Set(TEMPLATE_PACK.map((t) => t.name));

/** Pure validation for built-in or JSON-imported packs. Returns every problem found. */
export function validateDay1Pack(pack: unknown): string[] {
  const errors: string[] = [];
  const p = pack as Partial<Day1Pack> | null;
  if (!p || typeof p !== 'object') return ['pack must be an object'];
  if (!p.id || !/^[a-z0-9-]+$/.test(p.id)) errors.push('id must be lowercase slug');
  if (!['dental', 'boutique', 'salon'].includes(p.vertical || '')) errors.push('vertical must be dental, boutique or salon');
  if (!Number.isInteger(p.version) || (p.version as number) < 1) errors.push('version must be a positive integer');
  if (!p.label?.trim()) errors.push('label is required');
  if (!p.sampleNote?.trim()) errors.push('sampleNote is required (sample data must be labelled)');

  const s = p.suggestedSettings;
  if (!s) errors.push('suggestedSettings is required');
  else {
    if (!s.businessName?.trim()) errors.push('suggestedSettings.businessName is required');
    if (!Array.isArray(s.services) || !s.services.length) errors.push('suggestedSettings.services must be non-empty');
    for (const svc of s.services || []) {
      if (!svc.name?.trim()) errors.push('every service needs a name');
      if (!Number.isInteger(svc.pricePaise) || svc.pricePaise < 0) errors.push(`service "${svc.name}" pricePaise must be a non-negative integer`);
      if (svc.durationMinutes !== undefined
        && (!Number.isInteger(svc.durationMinutes) || svc.durationMinutes < 5 || svc.durationMinutes > 480)) {
        errors.push(`service "${svc.name}" durationMinutes must be 5-480`);
      }
    }
    if (s.reviewLink !== null && s.reviewLink !== undefined && !/^https:\/\//.test(s.reviewLink)) {
      errors.push('suggestedSettings.reviewLink must be https or null');
    }
    if (!Number.isInteger(s.slotDurationMinutes) || s.slotDurationMinutes < 5 || s.slotDurationMinutes > 480) {
      errors.push('suggestedSettings.slotDurationMinutes must be 5-480');
    }
    if (!Number.isInteger(s.slotCapacity) || s.slotCapacity < 1 || s.slotCapacity > 50) {
      errors.push('suggestedSettings.slotCapacity must be 1-50');
    }
  }

  if (!Array.isArray(p.templates) || !p.templates.length) errors.push('templates must be non-empty');
  const seenNames = new Set<string>();
  for (const t of p.templates || []) {
    const at = `template "${t?.name || '?'}"`;
    if (!/^[a-z][a-z0-9_]*$/.test(t?.name || '')) errors.push(`${at}: name must be lowercase + underscore`);
    if (seenNames.has(t.name)) errors.push(`${at}: duplicate template name in pack`);
    seenNames.add(t.name);
    if (GENERIC_NAMES.has(t.name)) errors.push(`${at}: name collides with the generic template pack`);
    if (!['utility', 'marketing', 'authentication'].includes(t.category)) errors.push(`${at}: category must be utility, marketing or authentication`);
    if (!t.language?.trim()) errors.push(`${at}: language is required`);
    const body = t.body || '';
    if (!body.trim() || body.length > 1024) errors.push(`${at}: body must be 1-1024 characters`);
    if (/^\s*\{\{\d+\}\}/.test(body) || /\{\{\d+\}\}\s*$/.test(body)) errors.push(`${at}: body must not start or end with a variable`);
    if (/!!!/.test(body)) errors.push(`${at}: no fake urgency (!!!)`);
    if (/https?:\/\/(bit\.ly|tinyurl|t\.co)\//i.test(body)) errors.push(`${at}: no shortened links`);
    const vars = [...body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
    const expected = vars.length ? Math.max(...vars) : 0;
    const sequential = [...new Set(vars)].sort((a, b) => a - b)
      .every((v, i) => v === i + 1) && new Set(vars).size === vars.length;
    if (!sequential) errors.push(`${at}: variables must be sequential {{1}}..{{n}}, each once`);
    if ((t.paramLabels || []).length !== expected) errors.push(`${at}: paramLabels must match the ${expected} variable(s)`);
    if ((t.sampleParams || []).length !== expected) errors.push(`${at}: sampleParams must match the ${expected} variable(s)`);
    if ((t.paramLabels || []).some((l) => !l?.trim())) errors.push(`${at}: paramLabels must be non-empty`);
    if ((t.sampleParams || []).some((v) => !v?.trim())) errors.push(`${at}: sampleParams must be non-empty`);
    if (t.category === 'marketing' && !/\bSTOP\b/.test(body)) errors.push(`${at}: marketing templates must carry the STOP opt-out line`);
  }

  if (!p.flow?.name?.trim()) errors.push('flow.name is required');
  const keywords = p.flow?.triggerKeywords || [];
  if (!keywords.length || keywords.some((k) => k !== k.toLowerCase() || !k.trim())) {
    errors.push('flow.triggerKeywords must be non-empty lowercase');
  }
  if (new Set(keywords).size !== keywords.length) errors.push('flow.triggerKeywords must be unique');
  if (!(p.flow?.steps || []).length || (p.flow?.steps || []).some((st) => !KNOWN_STEPS.has(st))) {
    errors.push(`flow.steps must be a non-empty subset of ${[...KNOWN_STEPS].join(', ')}`);
  }

  const seenLabels = new Set<string>();
  for (const r of p.savedReplies || []) {
    if (!r.label?.trim() || r.label.length > 40) errors.push(`saved reply "${r.label || '?'}": label must be 1-40 characters`);
    if (!r.body?.trim() || r.body.length > 2000) errors.push(`saved reply "${r.label || '?'}": body must be 1-2000 characters`);
    const key = (r.label || '').toLowerCase();
    if (seenLabels.has(key)) errors.push(`saved reply "${r.label}": duplicate label in pack`);
    seenLabels.add(key);
  }

  const seenSkus = new Set<string>();
  for (const prod of p.sampleProducts || []) {
    if (!prod.retailerId?.trim()) errors.push('every sample product needs a retailerId');
    if (seenSkus.has(prod.retailerId)) errors.push(`sample product "${prod.retailerId}": duplicate SKU in pack`);
    seenSkus.add(prod.retailerId);
    if (!prod.name?.trim()) errors.push(`sample product "${prod.retailerId}": name is required`);
    if (!Number.isInteger(prod.pricePaise) || prod.pricePaise < 0) errors.push(`sample product "${prod.retailerId}": pricePaise must be a non-negative integer`);
  }
  return errors;
}

/** Validate a JSON-imported pack or throw one 400 listing every problem. */
export function parseDay1Pack(json: unknown): Day1Pack {
  const errors = validateDay1Pack(json);
  if (errors.length) throw badRequest(`Invalid day-1 pack: ${errors.join('; ')}`);
  return json as Day1Pack;
}

export interface Day1PackDeps {
  store: Store;
  templatePack: TemplatePackService;
  savedReplies: SavedRepliesService;
  catalogue?: CatalogueService;
  settings?: BusinessSettingsService;
}

export interface Day1ImportOptions {
  actorEmail?: string;
  /** Local mock demo only: allows demoApprovedTemplateNames + sample settings. */
  mockDemo?: boolean;
  /** Template names to mark approved — mockDemo only, never a real client. */
  demoApprovedTemplateNames?: string[];
  includeSampleProducts?: boolean;
  applySuggestedSettings?: boolean;
  /** Owner has confirmed the suggested prices/location/review link are theirs. */
  ownerConfirmedSettings?: boolean;
}

export interface Day1ImportResult {
  packId: string;
  vertical: Day1Vertical;
  templates: { created: string[]; existing: Array<{ name: string; status: Template['status'] }> };
  flow: { name: string; created: boolean };
  savedReplies: { created: string[]; existing: string[] };
  products: { created: string[]; existing: string[] };
  settingsApplied: boolean;
  note: string;
}

/**
 * Idempotently import a day-1 pack into one project: generic template pack +
 * vertical templates (pending), flow record, saved replies, and — only on
 * explicit opt-in — sample products / suggested settings. Existing rows are
 * never overwritten, so a second import is a no-op and Meta approval state
 * survives re-import. Validation runs before any write.
 */
export function importDay1Pack(
  deps: Day1PackDeps, project: Project,
  packOrVertical: Day1Vertical | Day1Pack, opts: Day1ImportOptions = {},
): Day1ImportResult {
  const pack = typeof packOrVertical === 'string' ? DAY1_PACKS[packOrVertical] : packOrVertical;
  if (!pack) throw badRequest(`Unknown day-1 pack "${String(packOrVertical)}"`);
  parseDay1Pack(pack); // throws before any mutation
  const demoApproved = new Set(opts.demoApprovedTemplateNames || []);
  if (demoApproved.size && !opts.mockDemo) {
    throw badRequest('demoApprovedTemplateNames is mock-demo only; real templates stay pending until Meta approves');
  }
  if (opts.applySuggestedSettings && !opts.mockDemo && !opts.ownerConfirmedSettings) {
    throw badRequest('Suggested settings are sample data: pass ownerConfirmedSettings once the owner confirms prices, location and review link');
  }
  if (opts.applySuggestedSettings && !deps.settings) throw badRequest('settings service is required to apply suggested settings');
  if (opts.includeSampleProducts && !deps.catalogue) throw badRequest('catalogue service is required to import sample products');
  const actor = opts.actorEmail || 'system@akspira.local';
  const { store } = deps;

  const generic = deps.templatePack.provision(project);
  const created: string[] = generic.created.map((t) => t.name);
  const existing: Day1ImportResult['templates']['existing'] =
    generic.existing.map((t) => ({ name: t.name, status: t.status }));
  for (const def of pack.templates) {
    const found = [...store.templates.values()].find((t) =>
      t.tenantId === project.tenantId && t.projectId === project.id
      && t.name === def.name && t.language === def.language);
    if (found) {
      if (!found.paramLabels?.length) found.paramLabels = def.paramLabels;
      existing.push({ name: found.name, status: found.status });
      continue;
    }
    const template: Template = {
      id: store.id(), tenantId: project.tenantId, projectId: project.id,
      name: def.name, category: def.category, language: def.language, body: def.body,
      status: demoApproved.has(def.name) ? 'approved' : 'pending',
      purpose: 'custom', paramLabels: def.paramLabels,
      metaTemplateId: null, rejectionReason: null,
      createdAt: store.now(), updatedAt: store.now(),
    };
    store.templates.set(template.id, template);
    created.push(template.name);
  }

  let flowCreated = false;
  const flowExists = [...store.flows.values()].some((f) =>
    f.tenantId === project.tenantId && f.projectId === project.id && f.name === pack.flow.name);
  if (!flowExists) {
    const flow = {
      id: store.id(), tenantId: project.tenantId, projectId: project.id,
      name: pack.flow.name, triggerKeywords: [...pack.flow.triggerKeywords],
      definition: {
        packId: pack.id, packVersion: pack.version, vertical: pack.vertical,
        mockDemo: Boolean(opts.mockDemo), steps: [...pack.flow.steps],
        note: 'Display metadata; live engine is settings-driven (hi/price/book/location/human/STOP).',
      },
      active: true,
    };
    store.flows.set(flow.id, flow);
    flowCreated = true;
  }

  const repliesCreated: string[] = [];
  const repliesExisting: string[] = [];
  const liveLabels = new Set([...store.savedReplies.values()]
    .filter((r) => r.projectId === project.id && !r.deletedAt)
    .map((r) => r.label.toLowerCase()));
  for (const reply of pack.savedReplies) {
    if (liveLabels.has(reply.label.toLowerCase())) { repliesExisting.push(reply.label); continue; }
    deps.savedReplies.create(project.tenantId, { email: actor, role: 'owner' },
      { projectId: project.id, ...reply });
    repliesCreated.push(reply.label);
  }

  const productsCreated: string[] = [];
  const productsExisting: string[] = [];
  if (opts.includeSampleProducts && deps.catalogue) {
    const liveSkus = new Set([...store.products.values()]
      .filter((p) => p.projectId === project.id && !p.deletedAt).map((p) => p.retailerId));
    for (const product of pack.sampleProducts) {
      if (liveSkus.has(product.retailerId)) { productsExisting.push(product.retailerId); continue; }
      deps.catalogue.createProduct(project.tenantId, { projectId: project.id, ...product });
      productsCreated.push(product.retailerId);
    }
  }

  let settingsApplied = false;
  if (opts.applySuggestedSettings && deps.settings) {
    // Plan-aware: suggested settings ask for booking/reminders/review,
    // which Starter (reply-only) can never enable — settings.update
    // throws plan_gate. That throw used to land AFTER templates/flow/
    // replies/products were written, so demo-seed on a real Starter
    // tenant half-seeded (products visible, contacts/bookings zero)
    // and every retry failed the same way (2026-12-29). Apply the
    // sample settings with the gated toggles off instead; the plan
    // gate itself stays enforced for real settings writes.
    const canBook = planAllowsBooking(project.package);
    deps.settings.update(project.tenantId, project.id, {
      ...pack.suggestedSettings,
      ...(canBook ? {} : { bookingEnabled: false, remindersEnabled: false, reviewEnabled: false }),
    }, actor);
    settingsApplied = true;
  }

  store.auditLog(project.tenantId, actor, 'day1_pack.imported',
    `${pack.id} v${pack.version} -> ${project.name}: templates +${created.length}, `
    + `flow ${flowCreated ? 'created' : 'existing'}, replies +${repliesCreated.length}, `
    + `products +${productsCreated.length}, settings ${settingsApplied ? 'applied (sample)' : 'not applied'}`
    + `${opts.mockDemo ? ' [mock demo]' : ''}`);
  return {
    packId: pack.id, vertical: pack.vertical,
    templates: { created, existing },
    flow: { name: pack.flow.name, created: flowCreated },
    savedReplies: { created: repliesCreated, existing: repliesExisting },
    products: { created: productsCreated, existing: productsExisting },
    settingsApplied,
    note: opts.mockDemo
      ? 'Mock demo import: demo-approved templates are local only, no Meta send is possible without a connected number.'
      : 'Templates start pending; submit to Meta and wait for approval before sending. Sample settings/products were not applied unless opted in.',
  };
}
