import type { Store } from '../store/store.ts';
import type { Booking, Contact, FlowState, ProjectSettings } from '../store/types.ts';
import type { ContactsService } from './contacts.service.ts';
import type { MetaSendService } from './meta-send.service.ts';
import type { JobQueue } from './queue.service.ts';
import {
  BusinessSettingsService, formatPrice, hoursSummary, localParts, planAllowsBooking,
} from './business-settings.service.ts';
import type { BookingsService } from './bookings.service.ts';
import { bookingTemplateParams, type TemplatePackService } from './template-pack.service.ts';
import { AppError } from '../core/errors.ts';

export interface FlowReply { body: string; buttons?: string[] }
export interface FlowResult {
  replies: FlowReply[]; booking?: Booking; optedOut?: boolean;
  botPaused?: boolean; humanHandoff?: boolean;
  /** Dry-run simulator state the client echoes back on the next turn. */
  simulation?: { flowState: FlowState; optedIn: boolean; botPaused: boolean };
}
export interface SimulateState {
  flowState?: FlowState; optedIn?: boolean; botPaused?: boolean;
}

/**
 * Slice 2 generic flow engine. Every customer-facing string comes from the
 * project's BusinessSettings (name, greeting, services/prices, location,
 * hours, language, human-help keyword) — a new tenant never sees another
 * business's/vertical's copy. Booking steps exist only when the package
 * (Growth/Premium) and settings allow booking; Starter is reply-only.
 *
 * Language basics: 'en', 'ta' (Tamil script) and 'tanglish' (default)
 * string packs for menu/price/location/booking/human prompts.
 */
const STRINGS = {
  tanglish: {
    welcome: (s: ProjectSettings) => s.greeting?.trim()
      || `Vanakkam! ${s.businessName} ku welcome nga. Eppadi help pannanum?`,
    priceBtn: 'Price List', bookBtn: 'Book Appointment', locationBtn: 'Location & Timings',
    humanBtn: 'Talk to Human',
    noServices: (s: ProjectSettings) => `${s.businessName} prices seekiram share pandrom nga. '${s.humanHelpKeyword}' type pannunga, team help pannuvanga.`,
    priceHeader: (s: ProjectSettings) => `${s.businessName} price list:`,
    location: (s: ProjectSettings) => [s.location, hoursSummary(s)].filter(Boolean).join('\n')
      || `${s.businessName} — location/timings seekiram share pandrom nga.`,
    askName: 'Super nga! Unga peru type pannunga please (your name).',
    nameRetry: 'Peru konjam clear-a type pannunga please (your name).',
    askService: (name: string, list: string) => `Thanks ${name}! Enna service venum? Reply with a number or name:\n${list}`,
    askServiceFree: (name: string) => `Thanks ${name}! Enna service venum-nu type pannunga.`,
    serviceRetry: (list: string) => `Puriyala nga. Number illana service peru type pannunga:\n${list}`,
    askWhen: (service: string) => `${service} select pannitinga. Eppo varalam? Date & time type pannunga, e.g. 2026-12-28 10:30 AM`,
    whenRetry: 'Date/time puriyala or past-la irukku nga. Future date type pannunga, e.g. 2026-12-28 10:30 AM',
    conflict: (reason: string) => `Sorry nga, andha time available illa (${reason}). Vera date/time type pannunga please.`,
    confirmed: (b: Booking, s: ProjectSettings) =>
      `Confirmed nga, ${b.customerName}! ${b.serviceName || b.treatment} on ${localParts(new Date(b.appointmentAt), s.timezone).label} at ${s.businessName}.`
      + (s.remindersEnabled ? ' Reminder WhatsApp-la anuppuvom.' : '')
      + (s.location ? ` Location: ${s.location}` : ''),
    bookingOff: (s: ProjectSettings) => `Online booking ippo available illa nga. '${s.humanHelpKeyword}' type pannunga, ${s.businessName} team direct-a help pannuvanga.`,
    human: (s: ProjectSettings) => `Okay nga, ${s.businessName} team-ku connect pandren. Konjam wait pannunga, avanga reply pannuvanga.`,
    unknown: (s: ProjectSettings) => `Puriyala nga. 'hi' type pannunga, menu varum. Human venum-na '${s.humanHelpKeyword}' type pannunga.`,
  },
  en: {
    welcome: (s: ProjectSettings) => s.greeting?.trim()
      || `Welcome to ${s.businessName}! How can we help you?`,
    priceBtn: 'Price List', bookBtn: 'Book Appointment', locationBtn: 'Location & Timings',
    humanBtn: 'Talk to Human',
    noServices: (s: ProjectSettings) => `We will share ${s.businessName} prices shortly. Type '${s.humanHelpKeyword}' and our team will help.`,
    priceHeader: (s: ProjectSettings) => `${s.businessName} price list:`,
    location: (s: ProjectSettings) => [s.location, hoursSummary(s)].filter(Boolean).join('\n')
      || `${s.businessName} — location/timings will be shared shortly.`,
    askName: 'Great! Please type your name.',
    nameRetry: 'Please type your name clearly.',
    askService: (name: string, list: string) => `Thanks ${name}! Which service do you need? Reply with a number or name:\n${list}`,
    askServiceFree: (name: string) => `Thanks ${name}! Please type the service you need.`,
    serviceRetry: (list: string) => `Sorry, I did not understand. Reply with a number or service name:\n${list}`,
    askWhen: (service: string) => `${service} selected. When would you like to come? Type date & time, e.g. 2026-12-28 10:30 AM`,
    whenRetry: 'That date/time is unclear or in the past. Please type a future date, e.g. 2026-12-28 10:30 AM',
    conflict: (reason: string) => `Sorry, that time is not available (${reason}). Please type another date/time.`,
    confirmed: (b: Booking, s: ProjectSettings) =>
      `Confirmed, ${b.customerName}! ${b.serviceName || b.treatment} on ${localParts(new Date(b.appointmentAt), s.timezone).label} at ${s.businessName}.`
      + (s.remindersEnabled ? ' We will send a WhatsApp reminder.' : '')
      + (s.location ? ` Location: ${s.location}` : ''),
    bookingOff: (s: ProjectSettings) => `Online booking is not available right now. Type '${s.humanHelpKeyword}' and the ${s.businessName} team will help you directly.`,
    human: (s: ProjectSettings) => `Okay, connecting you to the ${s.businessName} team. Please wait, they will reply here.`,
    unknown: (s: ProjectSettings) => `Sorry, I did not understand. Type 'hi' for the menu, or '${s.humanHelpKeyword}' for a human.`,
  },
  ta: {
    welcome: (s: ProjectSettings) => s.greeting?.trim()
      || `வணக்கம்! ${s.businessName} க்கு வரவேற்கிறோம். எப்படி உதவலாம்?`,
    priceBtn: 'விலை பட்டியல்', bookBtn: 'முன்பதிவு', locationBtn: 'இடம் & நேரம்',
    humanBtn: 'மனிதரிடம் பேச',
    noServices: (s: ProjectSettings) => `${s.businessName} விலைகளை விரைவில் பகிர்கிறோம். '${s.humanHelpKeyword}' என தட்டச்சு செய்யுங்கள்.`,
    priceHeader: (s: ProjectSettings) => `${s.businessName} விலை பட்டியல்:`,
    location: (s: ProjectSettings) => [s.location, hoursSummary(s)].filter(Boolean).join('\n')
      || `${s.businessName} — இடம்/நேரம் விரைவில் பகிரப்படும்.`,
    askName: 'நன்றி! உங்கள் பெயரை தட்டச்சு செய்யுங்கள்.',
    nameRetry: 'பெயரை தெளிவாக தட்டச்சு செய்யுங்கள்.',
    askService: (name: string, list: string) => `நன்றி ${name}! எந்த சேவை வேண்டும்? எண் அல்லது பெயரை அனுப்புங்கள்:\n${list}`,
    askServiceFree: (name: string) => `நன்றி ${name}! தேவையான சேவையை தட்டச்சு செய்யுங்கள்.`,
    serviceRetry: (list: string) => `புரியவில்லை. எண் அல்லது சேவை பெயரை அனுப்புங்கள்:\n${list}`,
    askWhen: (service: string) => `${service} தேர்ந்தெடுத்தீர்கள். எப்போது வரலாம்? தேதி & நேரம், எ.கா. 2026-12-28 10:30 AM`,
    whenRetry: 'தேதி/நேரம் புரியவில்லை அல்லது கடந்தது. எதிர்கால தேதியை அனுப்புங்கள், எ.கா. 2026-12-28 10:30 AM',
    conflict: (reason: string) => `மன்னிக்கவும், அந்த நேரம் கிடைக்கவில்லை (${reason}). வேறு தேதி/நேரம் அனுப்புங்கள்.`,
    confirmed: (b: Booking, s: ProjectSettings) =>
      `உறுதி செய்யப்பட்டது, ${b.customerName}! ${b.serviceName || b.treatment} — ${localParts(new Date(b.appointmentAt), s.timezone).label}, ${s.businessName}.`
      + (s.location ? ` இடம்: ${s.location}` : ''),
    bookingOff: (s: ProjectSettings) => `ஆன்லைன் முன்பதிவு இப்போது இல்லை. '${s.humanHelpKeyword}' என தட்டச்சு செய்யுங்கள், ${s.businessName} குழு உதவும்.`,
    human: (s: ProjectSettings) => `சரி, ${s.businessName} குழுவுடன் இணைக்கிறேன். சிறிது காத்திருங்கள்.`,
    unknown: (s: ProjectSettings) => `புரியவில்லை. 'hi' என அனுப்புங்கள், அல்லது '${s.humanHelpKeyword}' என அனுப்புங்கள்.`,
  },
} as const;

export class FlowEngine {
  store: Store;
  contacts: ContactsService;
  sender: MetaSendService;
  queue: JobQueue;
  settings: BusinessSettingsService;
  bookings: BookingsService;
  templatePack: TemplatePackService | null;
  constructor(
    store: Store, contacts: ContactsService, sender: MetaSendService, queue: JobQueue,
    settings: BusinessSettingsService, bookings: BookingsService,
    templatePack: TemplatePackService | null = null,
  ) {
    this.store = store; this.contacts = contacts; this.sender = sender; this.queue = queue;
    this.settings = settings; this.bookings = bookings; this.templatePack = templatePack;
  }

  private context(contact: Contact) {
    const project = this.store.projects.get(contact.projectId);
    const settings = project
      ? this.settings.forProject(project)
      : this.settings.ensure({
        id: contact.projectId, tenantId: contact.tenantId, name: 'Business',
        package: 'starter',
      } as never);
    const canBook = Boolean(project && planAllowsBooking(project.package) && settings.bookingEnabled);
    return { project, settings, canBook, t: STRINGS[settings.language] || STRINGS.tanglish };
  }

  private menu(settings: ProjectSettings, canBook: boolean): FlowReply {
    const t = STRINGS[settings.language] || STRINGS.tanglish;
    const buttons = canBook
      ? [t.priceBtn, t.bookBtn, t.locationBtn]
      : [t.priceBtn, t.locationBtn, t.humanBtn];
    return { body: t.welcome(settings), buttons };
  }

  private priceReply(settings: ProjectSettings): string {
    const t = STRINGS[settings.language] || STRINGS.tanglish;
    if (!settings.services.length) return t.noServices(settings);
    const lines = settings.services.map((s) => `${s.name} — ${formatPrice(s.pricePaise)}`);
    return `${t.priceHeader(settings)}\n${lines.join('\n')}`;
  }

  /**
   * Dry-run simulator (production-safe): runs the exact flow logic on a
   * cloned contact with ephemeral state. It never sends a WhatsApp
   * message, never writes messages/bookings/opt-in/bot-pause/audit rows,
   * and never touches the wallet. The returned simulation state is
   * echoed by the client on the next turn so multi-step booking works.
   */
  async simulate(contact: Contact, rawText: string, state: SimulateState = {}): Promise<FlowResult> {
    const clone: Contact = {
      ...contact,
      tags: [...contact.tags],
      attributes: { ...contact.attributes },
      optedIn: state.optedIn ?? contact.optedIn,
      flowState: state.flowState
        ? { step: state.flowState.step, data: { ...state.flowState.data } }
        : { step: 'idle', data: {} },
    };
    const existing = [...this.store.conversations.values()]
      .find((v) => v.tenantId === contact.tenantId && v.contactId === contact.id);
    const botPaused = state.botPaused ?? Boolean(existing?.botPaused);
    const result = await this.handleInbound(clone, rawText, { simulate: true, botPaused });
    return {
      ...result,
      simulation: {
        flowState: clone.flowState,
        optedIn: clone.optedIn,
        botPaused: result.botPaused ?? botPaused,
      },
    };
  }

  async handleInbound(contact: Contact, rawText: string,
    opts: { simulate?: boolean; botPaused?: boolean; contactLocked?: boolean } = {}): Promise<FlowResult> {
    // WA-A7: serialise per contact (webhook vs human reply). Callers
    // already holding the contact lock pass contactLocked; the dry-run
    // simulator works on a clone and never blocks the real thread.
    if (!opts.simulate && !opts.contactLocked) {
      return this.contacts.withContactLock(contact.id,
        () => this.handleInboundLocked(contact, rawText, opts));
    }
    return this.handleInboundLocked(contact, rawText, opts);
  }

  private async handleInboundLocked(contact: Contact, rawText: string,
    opts: { simulate?: boolean; botPaused?: boolean } = {}): Promise<FlowResult> {
    const simulate = Boolean(opts.simulate);
    const text = (rawText || '').trim();
    const lower = text.toLowerCase();
    const { project, settings, canBook, t } = this.context(contact);

    if (isOptOutText(lower)) {
      if (simulate) {
        contact.optedIn = false;
        contact.flowState = { step: 'idle', data: {} };
        return { replies: [{ body: 'You are unsubscribed. Reply START to opt in again.' }], optedOut: true };
      }
      this.contacts.setOptIn(contact.tenantId, contact.id, false);
      contact.optedIn = true;
      try {
        await this.sender.sendText(contact, 'You are unsubscribed. Reply START to opt in again.');
      } catch {
        // WA-A13: opt-out is already recorded; a failed confirmation
        // (wallet/suspension/window) must never throw into the webhook
        // and make Meta retry the STOP delivery in a loop.
        this.store.auditLog(contact.tenantId, 'flow', 'contact.opt_out_confirmation_failed', contact.waId);
      } finally { contact.optedIn = false; contact.optedOutAt = this.store.now(); }
      return { replies: [{ body: 'You are unsubscribed. Reply START to opt in again.' }], optedOut: true };
    }
    if (!contact.optedIn) {
      if (isOptInText(lower)) {
        if (simulate) contact.optedIn = true;
        else this.contacts.setOptIn(contact.tenantId, contact.id, true);
        return this.reply(contact, [this.menu(settings, canBook)], undefined, simulate);
      }
      return { replies: [], optedOut: true };
    }
    const paused = simulate
      ? Boolean(opts.botPaused)
      : Boolean(this.contacts.conversationFor(contact).botPaused);
    if (paused) return { replies: [], botPaused: true };

    // Human-help keyword (per-project) or the human button: pause bot, hand
    // the thread to staff in the operator inbox.
    const humanKw = settings.humanHelpKeyword.toLowerCase();
    if (lower === humanKw || lower === t.humanBtn.toLowerCase() || lower === 'talk to human') {
      contact.flowState = { step: 'idle', data: {} };
      if (!simulate) {
        const conv = this.contacts.conversationFor(contact);
        conv.botPaused = true;
        conv.botPausedBy = 'customer-keyword';
        if (!contact.tags.includes('needs-human')) contact.tags.push('needs-human');
        this.store.auditLog(contact.tenantId, 'flow', 'conversation.human_requested', contact.waId);
      }
      const result = await this.reply(contact, [{ body: t.human(settings) }], undefined, simulate);
      return { ...result, botPaused: true, humanHandoff: true };
    }

    const step = contact.flowState.step;
    if (step === 'awaiting_name') {
      if (!canBook) { contact.flowState = { step: 'idle', data: {} }; return this.reply(contact, [{ body: t.bookingOff(settings) }, this.menu(settings, canBook)], undefined, simulate); }
      if (text.length < 2) return this.reply(contact, [{ body: t.nameRetry }], undefined, simulate);
      contact.name = contact.name || text;
      if (settings.services.length) {
        contact.flowState = { step: 'awaiting_service', data: { name: text } };
        const list = settings.services.map((s, i) => `${i + 1}. ${s.name}`).join('\n');
        return this.reply(contact, [{
          body: t.askService(text, list),
          buttons: settings.services.map((s) => s.name),
        }], undefined, simulate);
      }
      contact.flowState = { step: 'awaiting_service', data: { name: text } };
      return this.reply(contact, [{ body: t.askServiceFree(text) }], undefined, simulate);
    }
    if (step === 'awaiting_service' || step === 'awaiting_treatment') {
      if (!canBook) { contact.flowState = { step: 'idle', data: {} }; return this.reply(contact, [{ body: t.bookingOff(settings) }, this.menu(settings, canBook)], undefined, simulate); }
      let service: string | undefined;
      if (settings.services.length) {
        service = settings.services[Number(text) - 1]?.name
          || settings.services.find((s) => s.name.toLowerCase() === lower || lower.includes(s.name.toLowerCase()))?.name;
        if (!service) {
          const list = settings.services.map((s, i) => `${i + 1}. ${s.name}`).join('\n');
          return this.reply(contact, [{ body: t.serviceRetry(list) }], undefined, simulate);
        }
      } else {
        if (text.length < 2) return this.reply(contact, [{ body: t.askServiceFree(contact.flowState.data.name || '') }], undefined, simulate);
        service = text.slice(0, 80);
      }
      contact.flowState = {
        step: 'awaiting_datetime',
        data: { ...contact.flowState.data, service, treatment: service },
      };
      return this.reply(contact, [{ body: t.askWhen(service) }], undefined, simulate);
    }
    if (step === 'awaiting_datetime') {
      if (!canBook) { contact.flowState = { step: 'idle', data: {} }; return this.reply(contact, [{ body: t.bookingOff(settings) }, this.menu(settings, canBook)], undefined, simulate); }
      const when = parseDateTime(text, settings.timezone);
      if (!when || when.getTime() <= Date.now()) {
        return this.reply(contact, [{ body: t.whenRetry }], undefined, simulate);
      }
      const { name } = contact.flowState.data;
      const service = contact.flowState.data.service || contact.flowState.data.treatment || 'Appointment';
      let booking: Booking;
      try {
        if (simulate) {
          // Validate hours/capacity/plan exactly like a real booking, but
          // persist nothing and schedule no reminder/review jobs.
          const svc = settings.services.find(
            (x) => x.name.toLowerCase() === service.toLowerCase());
          const duration = svc?.durationMinutes || settings.slotDurationMinutes;
          this.bookings.assertBookable(settings, project?.package || 'starter', when, duration);
          booking = {
            id: 'simulated-booking', tenantId: contact.tenantId,
            projectId: contact.projectId, contactId: contact.id,
            customerName: name || contact.name || 'Customer',
            treatment: service, serviceName: service,
            appointmentAt: when.toISOString(),
            endsAt: new Date(when.getTime() + duration * 60_000).toISOString(),
            status: 'confirmed', createdAt: this.store.now(), updatedAt: this.store.now(),
            cancelledAt: null, rescheduledAt: null, previousAppointmentAt: null,
          };
        } else {
          booking = await this.bookings.create(contact.tenantId, {
            projectId: contact.projectId, contactId: contact.id,
            customerName: name, serviceName: service, appointmentAt: when.toISOString(),
          }, 'flow');
        }
      } catch (e) {
        if (e instanceof AppError && ['outside_hours', 'conflict', 'booking_disabled', 'plan_gate'].includes(e.code)) {
          // Stay in awaiting_datetime so the customer can pick another slot.
          return this.reply(contact, [{ body: t.conflict(e.message) }], undefined, simulate);
        }
        throw e;
      }
      contact.flowState = { step: 'idle', data: {} };
      // Approved confirmation template if Meta has approved the pack;
      // otherwise a plain service-window confirmation. Template failure
      // (e.g. wallet) must never lose the booking confirmation.
      const confirmation = simulate
        ? null : this.templatePack?.approvedFor(contact.projectId, 'confirmation');
      if (confirmation) {
        try {
          const params = bookingTemplateParams('confirmation', booking, settings);
          const sent = await this.sender.sendTemplate(contact, confirmation, undefined, params);
          return { replies: [{ body: sent.message.body }], booking };
        } catch { /* fall through to text confirmation */ }
      }
      try {
        return await this.reply(contact, [{ body: t.confirmed(booking, settings) }], booking, simulate);
      } catch {
        // WA-A7: the booking exists; a confirmation send failure must
        // not throw into the webhook (Meta retry would re-run the flow
        // and double-book / repeat replies).
        this.store.auditLog(contact.tenantId, 'flow', 'booking.confirmation_failed', booking.id);
        return { replies: [{ body: t.confirmed(booking, settings) }], booking };
      }
    }

    if (['hi', 'hello', 'hii', 'vanakkam', 'menu', 'start', 'வணக்கம்'].includes(lower)) {
      return this.reply(contact, [this.menu(settings, canBook)], undefined, simulate);
    }
    if (lower.includes('price') || lower.includes('cost') || lower === t.priceBtn.toLowerCase() || lower.includes('விலை')) {
      return this.reply(contact, [{ body: this.priceReply(settings) }, this.menu(settings, canBook)], undefined, simulate);
    }
    if (lower.includes('location') || lower.includes('timing') || lower === t.locationBtn.toLowerCase() || lower.includes('இடம்')) {
      return this.reply(contact, [{ body: t.location(settings) }, this.menu(settings, canBook)], undefined, simulate);
    }
    if (lower.includes('book') || lower.includes('appointment') || lower === t.bookBtn.toLowerCase() || lower.includes('முன்பதிவு')) {
      if (!canBook) return this.reply(contact, [{ body: t.bookingOff(settings) }, this.menu(settings, canBook)], undefined, simulate);
      contact.flowState = { step: 'awaiting_name', data: {} };
      return this.reply(contact, [{ body: t.askName }], undefined, simulate);
    }
    return this.reply(contact, [{ body: t.unknown(settings) }], undefined, simulate);
  }

  private async reply(contact: Contact, replies: FlowReply[], booking?: Booking,
    simulate = false): Promise<FlowResult> {
    if (simulate) return { replies, booking };
    for (const r of replies) {
      if (r.buttons?.length) await this.sender.sendInteractive(contact, r.body, r.buttons);
      else await this.sender.sendText(contact, r.body);
    }
    return { replies, booking };
  }
}

/**
 * Opt-out intent as customers actually type it: "STOP", "STOP.", "stop
 * please", "please stop", "unsubscribe!" — bounded to the keyword plus
 * politeness/punctuation so ordinary sentences never opt anyone out.
 */
export function isOptOutText(lower: string): boolean {
  return /^(please\s+)?(stop|unsubscribe)(\s+please)?[.!]*$/.test(lower.trim());
}
export function isOptInText(lower: string): boolean {
  return /^(please\s+)?start(\s+please)?[.!]*$/.test(lower.trim());
}

/** UTC offset (ms) of an IANA timezone at an instant, via Intl. */
function tzOffsetMs(date: Date, timeZone: string): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    Number(parts.hour), Number(parts.minute), Number(parts.second));
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Wall-clock date/time in a timezone -> UTC instant. */
export function zonedTimeToUtc(
  y: number, mo: number, d: number, h: number, mi: number, timeZone: string,
): Date {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  let utc = guess - tzOffsetMs(new Date(guess), timeZone);
  // Re-check offset at the corrected instant (DST edges).
  utc = guess - tzOffsetMs(new Date(utc), timeZone);
  return new Date(utc);
}

/**
 * Accepts ISO (with offset/Z), "2026-12-28 10:30", "28/12/2026 10:30 AM".
 * Naive values are read in the project timezone (default Asia/Kolkata).
 * Components are validated strictly: 31/02, month 13, hour 25, minute 60
 * return null instead of silently rolling over to a different day/time
 * (a customer typing 31/02 must be re-asked, not booked on 03/03).
 */
export function parseDateTime(text: string, timeZone = 'Asia/Kolkata'): Date | null {
  const t = text.trim();
  const daysInMonth = (y: number, mo: number) =>
    [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28,
      31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  const validDate = (y: number, mo: number, d: number) =>
    Number.isInteger(y) && mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
  const validTime = (h: number, mi: number, ampm?: string) => {
    if (!Number.isInteger(h) || !Number.isInteger(mi) || mi < 0 || mi > 59) return false;
    return ampm ? (h >= 1 && h <= 12) : (h >= 0 && h <= 23);
  };
  const applyAmPm = (hour: number, ampm?: string) => {
    const a = (ampm || '').toLowerCase();
    if (a === 'pm' && hour < 12) return hour + 12;
    if (a === 'am' && hour === 12) return 0;
    return hour;
  };
  const dmy = t.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?)?$/i);
  if (dmy) {
    const [d, mo, y] = [Number(dmy[1]), Number(dmy[2]), Number(dmy[3])];
    const rawHour = Number(dmy[4] || 10);
    const minute = Number(dmy[5] || 0);
    if (!validDate(y, mo, d) || !validTime(rawHour, minute, dmy[6])) return null;
    return zonedTimeToUtc(y, mo, d, applyAmPm(rawHour, dmy[6]), minute, timeZone);
  }
  const naive = t.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i);
  if (naive) {
    const [y, mo, d] = [Number(naive[1]), Number(naive[2]), Number(naive[3])];
    const rawHour = Number(naive[4]);
    const minute = Number(naive[5]);
    const second = Number(naive[6] || 0);
    if (!validDate(y, mo, d) || !validTime(rawHour, minute, naive[7]) || second > 59) return null;
    return zonedTimeToUtc(y, mo, d, applyAmPm(rawHour, naive[7]), minute, timeZone);
  }
  // ISO with offset/Z (or date-only): JS Date rolls 2026-02-31 over to
  // March, so validate the date/time components before trusting it.
  const iso = t.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (iso) {
    const [y, mo, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
    if (!validDate(y, mo, d)) return null;
    if (iso[4] !== undefined
      && (!validTime(Number(iso[4]), Number(iso[5])) || Number(iso[6] || 0) > 59)) return null;
  }
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : d;
}
