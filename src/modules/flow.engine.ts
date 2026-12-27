import type { Store } from '../store/store.ts';
import type { Booking, Contact } from '../store/types.ts';
import type { ContactsService } from './contacts.service.ts';
import type { MetaSendService } from './meta-send.service.ts';
import { reminderSchedule, type JobQueue } from './queue.service.ts';

export interface FlowReply { body: string; buttons?: string[] }
export interface FlowResult { replies: FlowReply[]; booking?: Booking; optedOut?: boolean }

export const TREATMENTS = ['Cleaning', 'Filling', 'Root Canal', 'Braces Consultation'];
const MENU: FlowReply = {
  body: 'Vanakkam! Akspira Dental Care (Demo) ku welcome nga. Eppadi help pannanum?',
  buttons: ['Price List', 'Book Appointment', 'Location & Timings'],
};
const PRICE = 'Cleaning Rs.999, Filling Rs.1,500 onwards, Root Canal Rs.4,500 onwards, Braces Consultation FREE. (Sample demo prices)';
const LOCATION = '12, 2nd Avenue, Anna Nagar, Chennai 600040. Open 10 AM-8 PM, Sunday holiday. (Sample demo)';

/**
 * Dental booking flow: hi -> menu -> price/timing/location ->
 * book -> name -> treatment -> datetime -> confirm (+ reminder/review jobs).
 * STOP opts out permanently; START opts back in. State lives on the contact.
 */
export class FlowEngine {
  store: Store;
  contacts: ContactsService;
  sender: MetaSendService;
  queue: JobQueue;
  constructor(store: Store, contacts: ContactsService, sender: MetaSendService, queue: JobQueue) {
    this.store = store; this.contacts = contacts; this.sender = sender; this.queue = queue;
  }

  async handleInbound(contact: Contact, rawText: string): Promise<FlowResult> {
    const text = (rawText || '').trim();
    const lower = text.toLowerCase();

    if (lower === 'stop' || lower === 'unsubscribe') {
      this.contacts.setOptIn(contact.tenantId, contact.id, false);
      // One final confirmation is allowed as a direct reply to STOP.
      contact.optedIn = true;
      try { await this.sender.sendText(contact, 'You are unsubscribed. Reply START to opt in again.'); }
      finally { contact.optedIn = false; contact.optedOutAt = this.store.now(); }
      return { replies: [{ body: 'You are unsubscribed. Reply START to opt in again.' }], optedOut: true };
    }
    if (!contact.optedIn) {
      if (lower === 'start') {
        this.contacts.setOptIn(contact.tenantId, contact.id, true);
        return this.reply(contact, [MENU]);
      }
      return { replies: [], optedOut: true }; // silence after opt-out
    }

    const step = contact.flowState.step;
    if (step === 'awaiting_name') {
      if (text.length < 2) return this.reply(contact, [{ body: 'Peru konjam clear-a type pannunga please (your name).' }]);
      contact.flowState = { step: 'awaiting_treatment', data: { name: text } };
      contact.name = contact.name || text;
      return this.reply(contact, [{
        body: `Thanks ${text}! Enna treatment venum? Reply with a number or name:\n1. Cleaning\n2. Filling\n3. Root Canal\n4. Braces Consultation`,
        buttons: TREATMENTS,
      }]);
    }
    if (step === 'awaiting_treatment') {
      const byNumber = TREATMENTS[Number(text) - 1];
      const byName = TREATMENTS.find((t) => t.toLowerCase() === lower || lower.includes(t.toLowerCase()));
      const treatment = byNumber || byName;
      if (!treatment) {
        return this.reply(contact, [{ body: 'Puriyala nga. 1-4 number, illana treatment peru type pannunga: Cleaning / Filling / Root Canal / Braces Consultation.' }]);
      }
      contact.flowState = { step: 'awaiting_datetime', data: { ...contact.flowState.data, treatment } };
      return this.reply(contact, [{ body: `${treatment} select pannitinga. Eppo varalam? Date & time type pannunga, e.g. 2026-12-28 10:30 AM` }]);
    }
    if (step === 'awaiting_datetime') {
      const when = parseDateTime(text);
      if (!when || when.getTime() <= Date.now()) {
        return this.reply(contact, [{ body: 'Date/time puriyala or past-la irukku nga. Future date type pannunga, e.g. 2026-12-28 10:30 AM' }]);
      }
      const { name, treatment } = contact.flowState.data;
      const booking: Booking = {
        id: this.store.id(), tenantId: contact.tenantId, projectId: contact.projectId,
        contactId: contact.id, customerName: name, treatment,
        appointmentAt: when.toISOString(), status: 'confirmed', createdAt: this.store.now(),
      };
      this.store.bookings.set(booking.id, booking);
      contact.flowState = { step: 'idle', data: {} };
      if (!contact.tags.includes('booked')) contact.tags.push('booked');
      const schedule = reminderSchedule(booking.appointmentAt);
      await this.queue.add('appointment.reminder',
        { tenantId: contact.tenantId, projectId: contact.projectId, contactId: contact.id, bookingId: booking.id },
        { delayMs: schedule.reminderDelayMs });
      await this.queue.add('appointment.review-request',
        { tenantId: contact.tenantId, projectId: contact.projectId, contactId: contact.id, bookingId: booking.id },
        { delayMs: schedule.reviewDelayMs });
      this.store.auditLog(contact.tenantId, 'flow', 'booking.created', `${name} ${treatment} ${booking.appointmentAt}`);
      return this.reply(contact, [{
        body: `Confirmed nga, ${name}! ${treatment} on ${when.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}. Reminder WhatsApp-la anuppuvom. Location: ${LOCATION}`,
      }], booking);
    }

    // idle / keyword routing
    if (['hi', 'hello', 'hii', 'vanakkam', 'menu', 'start'].includes(lower)) return this.reply(contact, [MENU]);
    if (lower.includes('price') || lower.includes('cost') || lower === 'price list') return this.reply(contact, [{ body: PRICE }, MENU]);
    if (lower.includes('location') || lower.includes('timing')) return this.reply(contact, [{ body: LOCATION }, MENU]);
    if (lower.includes('book') || lower.includes('appointment')) {
      contact.flowState = { step: 'awaiting_name', data: {} };
      return this.reply(contact, [{ body: 'Super nga! Unga peru type pannunga please (your name).' }]);
    }
    return this.reply(contact, [{ body: "Puriyala nga. 'hi' type pannunga, menu varum." }]);
  }

  private async reply(contact: Contact, replies: FlowReply[], booking?: Booking): Promise<FlowResult> {
    for (const r of replies) {
      // Buttons/list when options exist (<=3 buttons, >3 list); plain text otherwise.
      if (r.buttons?.length) await this.sender.sendInteractive(contact, r.body, r.buttons);
      else await this.sender.sendText(contact, r.body);
    }
    return { replies, booking };
  }
}

/** Accepts ISO, "2026-12-28 10:30", "28/12/2026 10:30 AM" style inputs (IST assumed for naive values). */
export function parseDateTime(text: string): Date | null {
  const t = text.trim();
  const dmy = t.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?)?$/i);
  if (dmy) {
    let hour = Number(dmy[4] || 10);
    const minute = Number(dmy[5] || 0);
    const ampm = (dmy[6] || '').toLowerCase();
    if (ampm === 'pm' && hour < 12) hour += 12;
    if (ampm === 'am' && hour === 12) hour = 0;
    const iso = `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+05:30`;
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const naive = t.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})\s*(am|pm)?$/i);
  if (naive) {
    let hour = Number(naive[2]);
    const ampm = (naive[4] || '').toLowerCase();
    if (ampm === 'pm' && hour < 12) hour += 12;
    if (ampm === 'am' && hour === 12) hour = 0;
    const d = new Date(`${naive[1]}T${String(hour).padStart(2, '0')}:${naive[3]}:00+05:30`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : d;
}
