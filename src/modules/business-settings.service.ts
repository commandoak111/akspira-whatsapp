import type { Store } from '../store/store.ts';
import type {
  BusinessLanguage, BusinessService, DayHours, Plan, Project, ProjectSettings,
} from '../store/types.ts';
import { AppError, badRequest } from '../core/errors.ts';
import type { ContactsService } from './contacts.service.ts';

/**
 * Slice 2 per-project business settings + package plan gates.
 *
 * Packages (Karuna's pricing): Starter Rs.2,500 reply-only — booking and
 * reminders can NEVER be enabled; Growth Rs.4,999 / Premium Rs.7,999 —
 * booking + reminder + review allowed. The gate is enforced here (settings
 * write), in the flow engine (booking intent), and in BookingsService, so a
 * Starter project cannot book even via direct API calls.
 *
 * Defaults are deliberately generic: a new tenant gets its own business name
 * and empty services/location — never another vertical's (e.g. dental) copy.
 */

export const BOOKING_PLANS: Plan[] = ['growth', 'premium'];
export const planAllowsBooking = (plan: Plan): boolean => BOOKING_PLANS.includes(plan);

export function planGateError(feature: string): AppError {
  return new AppError(403, 'plan_gate',
    `${feature} is not included in the Starter package (reply system only). Upgrade to Growth to enable booking, reminders and reviews.`);
}

const LANGUAGES: BusinessLanguage[] = ['en', 'ta', 'tanglish'];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export function defaultHours(): DayHours[] {
  // Mon-Sat 10:00-20:00, Sunday closed — common Chennai local-business pattern,
  // fully editable per project.
  return [0, 1, 2, 3, 4, 5, 6].map((day) => ({
    day, open: '10:00', close: '20:00', closed: day === 0,
  }));
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-IN', { timeZone: tz });
    return true;
  } catch { return false; }
}

function cleanServices(raw: unknown): BusinessService[] {
  if (!Array.isArray(raw)) throw badRequest('services must be an array');
  if (raw.length > 30) throw badRequest('services: max 30 items');
  return raw.map((s, i) => {
    const svc = (s || {}) as Record<string, unknown>;
    const name = String(svc.name || '').trim();
    if (!name) throw badRequest(`services[${i}].name is required`);
    if (name.length > 80) throw badRequest(`services[${i}].name too long (max 80)`);
    const pricePaise = svc.pricePaise !== undefined
      ? Number(svc.pricePaise)
      : Math.round(Number(svc.priceRupees ?? 0) * 100);
    if (!Number.isFinite(pricePaise) || pricePaise < 0 || pricePaise > 100_000_000) {
      throw badRequest(`services[${i}] price must be >= 0`);
    }
    const duration = svc.durationMinutes === undefined ? undefined : Number(svc.durationMinutes);
    if (duration !== undefined && (!Number.isFinite(duration) || duration < 5 || duration > 480)) {
      throw badRequest(`services[${i}].durationMinutes must be 5-480`);
    }
    return {
      name, pricePaise: Math.round(pricePaise),
      ...(duration !== undefined ? { durationMinutes: Math.round(duration) } : {}),
      ...(svc.description ? { description: String(svc.description).slice(0, 200) } : {}),
    };
  });
}

function cleanHours(raw: unknown): DayHours[] {
  if (!Array.isArray(raw)) throw badRequest('hours must be an array of {day, open, close, closed}');
  const byDay = new Map<number, DayHours>();
  for (const h of raw as Array<Record<string, unknown>>) {
    const day = Number(h?.day);
    if (!Number.isInteger(day) || day < 0 || day > 6) throw badRequest('hours[].day must be 0 (Sunday) to 6 (Saturday)');
    const open = String(h.open || '10:00');
    const close = String(h.close || '20:00');
    if (!HHMM.test(open) || !HHMM.test(close)) throw badRequest('hours open/close must be HH:MM (24h)');
    if (open >= close) throw badRequest('hours open must be before close (overnight hours not supported yet)');
    byDay.set(day, { day, open, close, closed: Boolean(h.closed) });
  }
  // Always store a full week so flow/booking checks never guess.
  return [0, 1, 2, 3, 4, 5, 6].map((day) => byDay.get(day) || { day, open: '10:00', close: '20:00', closed: true });
}

export interface SettingsPatch {
  businessName?: string; greeting?: string; services?: unknown;
  location?: string; timingsText?: string; hours?: unknown; timezone?: string;
  bookingEnabled?: boolean; remindersEnabled?: boolean; reviewEnabled?: boolean;
  slotDurationMinutes?: number; slotCapacity?: number;
  humanHelpKeyword?: string; language?: string; reviewLink?: string | null;
}

export class BusinessSettingsService {
  store: Store;
  contacts: ContactsService;
  constructor(store: Store, contacts: ContactsService) {
    this.store = store; this.contacts = contacts;
  }

  /** Existing settings or a fresh generic default row (persisted). */
  ensure(project: Project): ProjectSettings {
    const existing = [...this.store.projectSettings.values()]
      .find((s) => s.projectId === project.id && s.tenantId === project.tenantId);
    if (existing) return existing;
    const canBook = planAllowsBooking(project.package);
    const settings: ProjectSettings = {
      id: this.store.id(), tenantId: project.tenantId, projectId: project.id,
      businessName: project.displayName || project.name,
      greeting: '',
      services: [],
      location: '',
      timingsText: '',
      hours: defaultHours(),
      timezone: 'Asia/Kolkata',
      bookingEnabled: canBook,
      remindersEnabled: canBook,
      reviewEnabled: canBook,
      slotDurationMinutes: 30,
      slotCapacity: 1,
      humanHelpKeyword: 'human',
      language: 'tanglish',
      reviewLink: null,
      createdAt: this.store.now(), updatedAt: this.store.now(),
    };
    this.store.projectSettings.set(settings.id, settings);
    return settings;
  }

  get(tenantId: string, projectId: string): ProjectSettings {
    return this.ensure(this.contacts.getProject(tenantId, projectId));
  }

  /** Settings for flow/booking internals (project already tenant-checked). */
  forProject(project: Project): ProjectSettings {
    return this.ensure(project);
  }

  update(tenantId: string, projectId: string, patch: SettingsPatch, actor = 'system'): ProjectSettings {
    const project = this.contacts.getProject(tenantId, projectId);
    const s = this.ensure(project);
    const canBook = planAllowsBooking(project.package);

    // Plan gate first: Starter can never switch booking/reminders/review on.
    if (!canBook && (patch.bookingEnabled === true || patch.remindersEnabled === true || patch.reviewEnabled === true)) {
      throw planGateError('Booking/reminders');
    }

    if (patch.businessName !== undefined) {
      const name = String(patch.businessName).trim();
      if (!name) throw badRequest('businessName is required');
      s.businessName = name.slice(0, 120);
    }
    if (patch.greeting !== undefined) s.greeting = String(patch.greeting).slice(0, 500);
    if (patch.services !== undefined) s.services = cleanServices(patch.services);
    if (patch.location !== undefined) s.location = String(patch.location).slice(0, 500);
    if (patch.timingsText !== undefined) s.timingsText = String(patch.timingsText).slice(0, 300);
    if (patch.hours !== undefined) s.hours = cleanHours(patch.hours);
    if (patch.timezone !== undefined) {
      const tz = String(patch.timezone).trim();
      if (!isValidTimezone(tz)) throw badRequest(`timezone must be a valid IANA name, got "${tz}"`);
      s.timezone = tz;
    }
    if (patch.bookingEnabled !== undefined) s.bookingEnabled = Boolean(patch.bookingEnabled) && canBook;
    if (patch.remindersEnabled !== undefined) s.remindersEnabled = Boolean(patch.remindersEnabled) && canBook;
    if (patch.reviewEnabled !== undefined) s.reviewEnabled = Boolean(patch.reviewEnabled) && canBook;
    if (patch.slotDurationMinutes !== undefined) {
      const v = Number(patch.slotDurationMinutes);
      if (!Number.isFinite(v) || v < 5 || v > 480) throw badRequest('slotDurationMinutes must be 5-480');
      s.slotDurationMinutes = Math.round(v);
    }
    if (patch.slotCapacity !== undefined) {
      const v = Number(patch.slotCapacity);
      if (!Number.isFinite(v) || v < 1 || v > 100) throw badRequest('slotCapacity must be 1-100');
      s.slotCapacity = Math.round(v);
    }
    if (patch.humanHelpKeyword !== undefined) {
      const kw = String(patch.humanHelpKeyword).trim().toLowerCase();
      if (!kw || kw.length > 30 || /\s/.test(kw)) throw badRequest('humanHelpKeyword must be one word (max 30 chars)');
      if (['stop', 'start', 'hi', 'menu', 'book'].includes(kw)) throw badRequest(`humanHelpKeyword cannot be "${kw}" (reserved)`);
      s.humanHelpKeyword = kw;
    }
    if (patch.language !== undefined) {
      if (!LANGUAGES.includes(patch.language as BusinessLanguage)) {
        throw badRequest(`language must be one of ${LANGUAGES.join(', ')}`);
      }
      s.language = patch.language as BusinessLanguage;
    }
    if (patch.reviewLink !== undefined) {
      const link = patch.reviewLink ? String(patch.reviewLink).trim() : null;
      if (link && !/^https:\/\//.test(link)) throw badRequest('reviewLink must be an https URL');
      s.reviewLink = link;
    }
    s.updatedAt = this.store.now();
    this.store.auditLog(tenantId, actor, 'project.settings_updated',
      `${s.businessName} booking=${s.bookingEnabled} reminders=${s.remindersEnabled} services=${s.services.length}`);
    return s;
  }

  /** API view: settings + package + what the package allows (UI disables gated toggles). */
  view(tenantId: string, projectId: string) {
    const project = this.contacts.getProject(tenantId, projectId);
    const settings = this.ensure(project);
    const allows = planAllowsBooking(project.package);
    return {
      ...settings,
      package: project.package,
      planAllowsBooking: allows,
      // Wave4 BUG-QA2: package includes booking but the toggle is off
      // (legacy upgrade / deliberate off) — UI prompts instead of the
      // paid feature looking broken.
      bookingNeedsEnable: allows && !settings.bookingEnabled,
    };
  }
}

/** Local wall-clock parts of an instant in an IANA timezone. Pure + tested. */
export function localParts(date: Date, timeZone: string): { day: number; minutes: number; label: string } {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    day: '2-digit', month: 'short', year: 'numeric',
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const days: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    day: days[parts.weekday] ?? 0,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
    label: `${parts.day} ${parts.month} ${parts.year}, ${parts.hour}:${parts.minute}`,
  };
}

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * Is [start, start+duration) inside opening hours (project timezone)?
 * Returns a human reason when not. Pure + tested.
 */
export function checkWithinHours(
  settings: Pick<ProjectSettings, 'hours' | 'timezone'>, start: Date, durationMinutes: number,
): { ok: boolean; reason?: string } {
  const { day, minutes } = localParts(start, settings.timezone);
  const today = settings.hours.find((h) => h.day === day);
  const dayName = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][day];
  if (!today || today.closed) return { ok: false, reason: `closed on ${dayName}` };
  if (minutes < toMinutes(today.open)) return { ok: false, reason: `opens at ${today.open} on ${dayName}` };
  if (minutes + durationMinutes > toMinutes(today.close)) {
    return { ok: false, reason: `last booking must finish by ${today.close} on ${dayName}` };
  }
  return { ok: true };
}

/** "Mon-Sat 10:00-20:00, Sunday closed" style summary from hours. */
export function hoursSummary(settings: Pick<ProjectSettings, 'hours' | 'timingsText'>): string {
  if (settings.timingsText?.trim()) return settings.timingsText.trim();
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const open = settings.hours.filter((h) => !h.closed);
  if (!open.length) return 'Timings: please ask us';
  const groups = new Map<string, string[]>();
  for (const h of open) {
    const key = `${h.open}-${h.close}`;
    groups.set(key, [...(groups.get(key) || []), names[h.day]]);
  }
  const closedDays = settings.hours.filter((h) => h.closed).map((h) => names[h.day]);
  const parts = [...groups.entries()].map(([range, days]) => `${days.join(', ')} ${range}`);
  if (closedDays.length) parts.push(`${closedDays.join(', ')} closed`);
  return parts.join(' · ');
}

export function formatPrice(pricePaise: number): string {
  if (pricePaise === 0) return 'FREE';
  const rupees = pricePaise / 100;
  return `Rs.${Number.isInteger(rupees) ? rupees.toLocaleString('en-IN') : rupees.toFixed(2)}`;
}
