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
    if (!s || typeof s !== 'object' || Array.isArray(s)) {
      throw badRequest(`services[${i}] must be an object`);
    }
    const svc = s as Record<string, unknown>;
    if (typeof svc.name !== 'string' || !svc.name.trim()) {
      throw badRequest(`services[${i}].name is required`);
    }
    const name = svc.name.trim();
    if (name.length > 80) throw badRequest(`services[${i}].name too long (max 80)`);
    // Strict types, no coercion: "500" / null / true are not prices.
    let pricePaise: number;
    if (svc.pricePaise !== undefined) {
      if (typeof svc.pricePaise !== 'number') throw badRequest(`services[${i}].pricePaise must be a number`);
      pricePaise = svc.pricePaise;
    } else if (svc.priceRupees !== undefined) {
      if (typeof svc.priceRupees !== 'number') throw badRequest(`services[${i}].priceRupees must be a number`);
      pricePaise = Math.round(svc.priceRupees * 100);
    } else pricePaise = 0;
    if (!Number.isFinite(pricePaise) || pricePaise < 0 || pricePaise > 100_000_000) {
      throw badRequest(`services[${i}] price must be >= 0`);
    }
    let duration: number | undefined;
    if (svc.durationMinutes !== undefined) {
      if (typeof svc.durationMinutes !== 'number'
        || !Number.isFinite(svc.durationMinutes)
        || svc.durationMinutes < 5 || svc.durationMinutes > 480) {
        throw badRequest(`services[${i}].durationMinutes must be a number 5-480`);
      }
      duration = svc.durationMinutes;
    }
    if (svc.description !== undefined && typeof svc.description !== 'string') {
      throw badRequest(`services[${i}].description must be a string`);
    }
    return {
      name, pricePaise: Math.round(pricePaise),
      ...(duration !== undefined ? { durationMinutes: Math.round(duration) } : {}),
      ...(svc.description ? { description: svc.description.slice(0, 200) } : {}),
    };
  });
}

/**
 * Merge a (possibly partial) hours patch onto the EXISTING week: days not
 * mentioned keep their current open/close/closed instead of resetting to
 * closed (previously patching Monday alone closed Tue-Sun). Fields not
 * mentioned within a day also keep their current values.
 */
function cleanHours(raw: unknown, existing: DayHours[]): DayHours[] {
  if (!Array.isArray(raw)) throw badRequest('hours must be an array of {day, open, close, closed}');
  const byDay = new Map<number, DayHours>(
    existing.map((h) => [h.day, { ...h }]));
  const seen = new Set<number>();
  for (const h of raw as Array<Record<string, unknown>>) {
    if (!h || typeof h !== 'object' || Array.isArray(h)) {
      throw badRequest('hours[] entries must be objects');
    }
    const day = h.day;
    if (typeof day !== 'number' || !Number.isInteger(day) || day < 0 || day > 6) {
      throw badRequest('hours[].day must be 0 (Sunday) to 6 (Saturday)');
    }
    if (seen.has(day)) throw badRequest(`hours has day ${day} twice`);
    seen.add(day);
    const prev = byDay.get(day) || { day, open: '10:00', close: '20:00', closed: true };
    if (h.open !== undefined && typeof h.open !== 'string') throw badRequest('hours[].open must be a HH:MM string');
    if (h.close !== undefined && typeof h.close !== 'string') throw badRequest('hours[].close must be a HH:MM string');
    if (h.closed !== undefined && typeof h.closed !== 'boolean') throw badRequest('hours[].closed must be a boolean');
    const open = h.open !== undefined ? h.open : prev.open;
    const close = h.close !== undefined ? h.close : prev.close;
    if (!HHMM.test(open) || !HHMM.test(close)) throw badRequest('hours open/close must be HH:MM (24h)');
    if (open >= close) throw badRequest('hours open must be before close (overnight hours not supported yet)');
    byDay.set(day, {
      day, open, close,
      closed: h.closed !== undefined ? h.closed : Boolean(prev.closed),
    });
  }
  // Always store a full week so flow/booking checks never guess.
  return [0, 1, 2, 3, 4, 5, 6].map((day) => byDay.get(day)
    || { day, open: '10:00', close: '20:00', closed: true });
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

  /** Generic defaults for a project (not persisted). */
  private defaults(project: Project): ProjectSettings {
    const canBook = planAllowsBooking(project.package);
    return {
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
  }

  /** Existing settings or a fresh generic default row (persisted). */
  ensure(project: Project): ProjectSettings {
    const existing = [...this.store.projectSettings.values()]
      .find((s) => s.projectId === project.id && s.tenantId === project.tenantId);
    if (existing) return existing;
    const settings = this.defaults(project);
    this.store.projectSettings.set(settings.id, settings);
    return settings;
  }

  /** WA-A21: read-only settings (defaults when absent); GET creates nothing. */
  peek(project: Project): ProjectSettings {
    return [...this.store.projectSettings.values()]
      .find((s) => s.projectId === project.id && s.tenantId === project.tenantId)
      || this.defaults(project);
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
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw badRequest('settings patch must be an object');
    }

    // Atomic PATCH: validate EVERY field into `next` first (strict types,
    // no coercion — "false"/0/null are not booleans, 123/null are not
    // strings); the stored row changes only when the whole patch is valid.
    // Previously fields applied one by one, so a patch that failed halfway
    // left the earlier fields saved while the client saw an error.
    const next: ProjectSettings = { ...s, services: s.services, hours: s.hours };
    const strField = (value: unknown, field: string, max: number): string => {
      if (typeof value !== 'string') throw badRequest(`${field} must be a string`);
      return value.slice(0, max);
    };
    const boolField = (value: unknown, field: string): boolean => {
      if (typeof value !== 'boolean') throw badRequest(`${field} must be a boolean`);
      return value;
    };
    const numField = (value: unknown, field: string, min: number, max: number): number => {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
        throw badRequest(`${field} must be a number ${min}-${max}`);
      }
      return Math.round(value);
    };

    if (patch.businessName !== undefined) {
      const name = strField(patch.businessName, 'businessName', 120).trim();
      if (!name) throw badRequest('businessName is required');
      next.businessName = name;
    }
    if (patch.greeting !== undefined) next.greeting = strField(patch.greeting, 'greeting', 500);
    if (patch.services !== undefined) next.services = cleanServices(patch.services);
    if (patch.location !== undefined) next.location = strField(patch.location, 'location', 500);
    if (patch.timingsText !== undefined) next.timingsText = strField(patch.timingsText, 'timingsText', 300);
    if (patch.hours !== undefined) next.hours = cleanHours(patch.hours, s.hours);
    if (patch.timezone !== undefined) {
      const tz = strField(patch.timezone, 'timezone', 100).trim();
      if (!tz || !isValidTimezone(tz)) throw badRequest(`timezone must be a valid IANA name, got "${tz}"`);
      next.timezone = tz;
    }
    for (const field of ['bookingEnabled', 'remindersEnabled', 'reviewEnabled'] as const) {
      if (patch[field] !== undefined) next[field] = boolField(patch[field], field) && canBook;
    }
    // Plan gate: Starter can never switch booking/reminders/review on.
    if (!canBook && (patch.bookingEnabled === true || patch.remindersEnabled === true
      || patch.reviewEnabled === true)) {
      throw planGateError('Booking/reminders');
    }
    if (patch.slotDurationMinutes !== undefined) {
      next.slotDurationMinutes = numField(patch.slotDurationMinutes, 'slotDurationMinutes', 5, 480);
    }
    if (patch.slotCapacity !== undefined) {
      next.slotCapacity = numField(patch.slotCapacity, 'slotCapacity', 1, 100);
    }
    if (patch.humanHelpKeyword !== undefined) {
      const kw = strField(patch.humanHelpKeyword, 'humanHelpKeyword', 100).trim().toLowerCase();
      if (!kw || kw.length > 30 || /\s/.test(kw)) throw badRequest('humanHelpKeyword must be one word (max 30 chars)');
      if (['stop', 'start', 'hi', 'menu', 'book'].includes(kw)) throw badRequest(`humanHelpKeyword cannot be "${kw}" (reserved)`);
      next.humanHelpKeyword = kw;
    }
    if (patch.language !== undefined) {
      if (typeof patch.language !== 'string'
        || !LANGUAGES.includes(patch.language as BusinessLanguage)) {
        throw badRequest(`language must be one of ${LANGUAGES.join(', ')}`);
      }
      next.language = patch.language as BusinessLanguage;
    }
    if (patch.reviewLink !== undefined) {
      if (patch.reviewLink !== null && typeof patch.reviewLink !== 'string') {
        throw badRequest('reviewLink must be an https URL string or null');
      }
      const link = patch.reviewLink ? patch.reviewLink.trim() : null;
      if (link && !/^https:\/\//.test(link)) throw badRequest('reviewLink must be an https URL');
      next.reviewLink = link;
    }
    next.updatedAt = this.store.now();
    Object.assign(s, next);
    this.store.auditLog(tenantId, actor, 'project.settings_updated',
      `${s.businessName} booking=${s.bookingEnabled} reminders=${s.remindersEnabled} services=${s.services.length}`);
    return s;
  }

  /** API view: settings + package + what the package allows (UI disables gated toggles). */
  view(tenantId: string, projectId: string) {
    const project = this.contacts.getProject(tenantId, projectId);
    const settings = this.peek(project); // GET must not create a row (WA-A21)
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
