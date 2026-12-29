import type { Store } from '../store/store.ts';
import type { Booking, Contact, ProjectSettings } from '../store/types.ts';
import { AppError, badRequest, conflict, notFound } from '../core/errors.ts';
import type { ContactsService } from './contacts.service.ts';
import {
  BusinessSettingsService, checkWithinHours, localParts, planAllowsBooking, planGateError,
} from './business-settings.service.ts';
import { reminderSchedule, type JobQueue } from './queue.service.ts';
import { parseDateTime } from './flow.engine.ts';

/**
 * Slice 2 bookings: list / create / cancel / reschedule with
 * double-booking (slot capacity) and outside-hours rejection, package
 * plan gate, and parameterised reminder/review jobs.
 *
 * Jobs carry bookingId + appointmentAt + params; the worker re-checks the
 * booking is still confirmed at that exact time before sending, so cancel /
 * reschedule automatically neutralise stale jobs (queue has no delete).
 */
export class BookingsService {
  store: Store;
  contacts: ContactsService;
  settings: BusinessSettingsService;
  queue: JobQueue;
  nowFn: () => number;
  constructor(
    store: Store, contacts: ContactsService, settings: BusinessSettingsService,
    queue: JobQueue, opts: { nowFn?: () => number } = {},
  ) {
    this.store = store; this.contacts = contacts; this.settings = settings;
    this.queue = queue; this.nowFn = opts.nowFn || (() => Date.now());
  }

  list(tenantId: string, opts: { projectId?: string; status?: string; from?: string; to?: string } = {}): Booking[] {
    return [...this.store.bookings.values()]
      .filter((b) => b.tenantId === tenantId
        && (!opts.projectId || b.projectId === opts.projectId)
        && (!opts.status || b.status === opts.status)
        && (!opts.from || b.appointmentAt >= opts.from)
        && (!opts.to || b.appointmentAt <= opts.to))
      .sort((a, b) => a.appointmentAt.localeCompare(b.appointmentAt));
  }

  get(tenantId: string, bookingId: string): Booking {
    const b = this.store.bookings.get(bookingId);
    if (!b || b.tenantId !== tenantId) throw notFound('Booking not found');
    return b;
  }

  /** Gate + hours + capacity validation shared by create/reschedule/flow. */
  assertBookable(settings: ProjectSettings, packagePlan: string, start: Date,
    durationMinutes: number, excludeBookingId?: string): void {
    if (!planAllowsBooking(packagePlan as never)) throw planGateError('Booking');
    if (!settings.bookingEnabled) {
      throw new AppError(403, 'booking_disabled', 'Booking is switched off for this project in settings.');
    }
    if (Number.isNaN(start.getTime())) throw badRequest('appointmentAt must be a valid date/time');
    if (start.getTime() <= this.nowFn()) throw badRequest('appointmentAt must be in the future');
    const hours = checkWithinHours(settings, start, durationMinutes);
    if (!hours.ok) {
      throw new AppError(422, 'outside_hours',
        `That time is outside opening hours (${hours.reason}, ${settings.timezone}).`);
    }
    const end = start.getTime() + durationMinutes * 60_000;
    const overlapping = [...this.store.bookings.values()].filter((b) => {
      if (b.projectId !== settings.projectId || b.status !== 'confirmed' || b.id === excludeBookingId) return false;
      const bStart = new Date(b.appointmentAt).getTime();
      const bEnd = b.endsAt ? new Date(b.endsAt).getTime() : bStart + durationMinutes * 60_000;
      return bStart < end && start.getTime() < bEnd;
    });
    if (overlapping.length >= settings.slotCapacity) {
      throw conflict(
        `Slot full: ${overlapping.length}/${settings.slotCapacity} bookings overlap `
        + `${localParts(start, settings.timezone).label}. Choose another time.`);
    }
  }

  async create(tenantId: string, input: {
    projectId: string; contactId: string; customerName?: string;
    serviceName: string; appointmentAt: string;
  }, actor = 'system'): Promise<Booking> {
    const project = this.contacts.getProject(tenantId, input.projectId);
    const contact = this.contacts.getContact(tenantId, input.contactId);
    if (contact.projectId !== project.id) throw badRequest('Contact does not belong to this project');
    const settings = this.settings.forProject(project);
    if (typeof input.serviceName !== 'string' || !input.serviceName.trim()) {
      throw badRequest('serviceName is required');
    }
    if (input.customerName !== undefined && input.customerName !== null
      && typeof input.customerName !== 'string') {
      throw badRequest('customerName must be a string');
    }
    const serviceName = input.serviceName.trim();
    if (settings.services.length && !settings.services.some((s) => s.name.toLowerCase() === serviceName.toLowerCase())) {
      throw badRequest(`Unknown service "${serviceName}". Configured: ${settings.services.map((s) => s.name).join(', ')}`);
    }
    const service = settings.services.find((s) => s.name.toLowerCase() === serviceName.toLowerCase());
    const duration = service?.durationMinutes || settings.slotDurationMinutes;
    // Strict parse: 2027-02-31 must 400, not roll over to 03-03.
    const start = typeof input.appointmentAt === 'string'
      ? parseDateTime(input.appointmentAt, settings.timezone) : null;
    if (!start) throw badRequest('appointmentAt must be a valid date/time');
    this.assertBookable(settings, project.package, start, duration);
    const booking: Booking = {
      id: this.store.id(), tenantId, projectId: project.id, contactId: contact.id,
      customerName: (input.customerName || contact.name || 'Customer').trim(),
      treatment: service?.name || serviceName,
      serviceName: service?.name || serviceName,
      appointmentAt: start.toISOString(),
      endsAt: new Date(start.getTime() + duration * 60_000).toISOString(),
      status: 'confirmed', createdAt: this.store.now(), updatedAt: this.store.now(),
      cancelledAt: null, rescheduledAt: null, previousAppointmentAt: null,
    };
    this.store.bookings.set(booking.id, booking);
    if (!contact.tags.includes('booked')) contact.tags.push('booked');
    await this.scheduleJobs(booking, contact, settings);
    this.store.auditLog(tenantId, actor, 'booking.created',
      `${booking.customerName} ${booking.serviceName} ${booking.appointmentAt}`);
    return booking;
  }

  /** Parameterised reminder (2h before) + review (2h after) jobs, plan/settings gated. */
  async scheduleJobs(booking: Booking, contact: Contact, settings: ProjectSettings): Promise<void> {
    const project = this.store.projects.get(booking.projectId);
    if (!project || !planAllowsBooking(project.package)) return;
    const schedule = reminderSchedule(booking.appointmentAt, new Date(this.nowFn()));
    const base = {
      tenantId: booking.tenantId, projectId: booking.projectId,
      contactId: contact.id, bookingId: booking.id, appointmentAt: booking.appointmentAt,
    };
    if (settings.remindersEnabled) {
      await this.queue.add('appointment.reminder', { ...base }, { delayMs: schedule.reminderDelayMs });
    }
    if (settings.reviewEnabled) {
      await this.queue.add('appointment.review-request', { ...base }, { delayMs: schedule.reviewDelayMs });
    }
  }

  cancel(tenantId: string, bookingId: string, actor = 'system'): Booking {
    const booking = this.get(tenantId, bookingId);
    if (booking.status === 'cancelled') return booking;
    if (booking.status === 'completed') throw badRequest('Completed booking cannot be cancelled');
    booking.status = 'cancelled';
    booking.cancelledAt = this.store.now();
    booking.updatedAt = this.store.now();
    // Queued reminder/review jobs self-neutralise: worker checks status+time.
    this.store.auditLog(tenantId, actor, 'booking.cancelled',
      `${booking.customerName} ${booking.serviceName || booking.treatment} ${booking.appointmentAt}`);
    return booking;
  }

  async reschedule(tenantId: string, bookingId: string, appointmentAt: string, actor = 'system'): Promise<Booking> {
    const booking = this.get(tenantId, bookingId);
    if (booking.status !== 'confirmed') throw badRequest(`Only confirmed bookings can be rescheduled (this one is ${booking.status})`);
    const project = this.contacts.getProject(tenantId, booking.projectId);
    const settings = this.settings.forProject(project);
    const start = typeof appointmentAt === 'string'
      ? parseDateTime(appointmentAt, settings.timezone) : null;
    if (!start) throw badRequest('appointmentAt must be a valid date/time');
    const duration = booking.endsAt
      ? Math.max(5, Math.round((new Date(booking.endsAt).getTime() - new Date(booking.appointmentAt).getTime()) / 60_000))
      : settings.slotDurationMinutes;
    this.assertBookable(settings, project.package, start, duration, booking.id);
    booking.previousAppointmentAt = booking.appointmentAt;
    booking.appointmentAt = start.toISOString();
    booking.endsAt = new Date(start.getTime() + duration * 60_000).toISOString();
    booking.rescheduledAt = this.store.now();
    booking.updatedAt = this.store.now();
    const contact = this.store.contacts.get(booking.contactId);
    if (contact) await this.scheduleJobs(booking, contact, settings);
    this.store.auditLog(tenantId, actor, 'booking.rescheduled',
      `${booking.customerName} ${booking.previousAppointmentAt} -> ${booking.appointmentAt}`);
    return booking;
  }

  complete(tenantId: string, bookingId: string, actor = 'system'): Booking {
    const booking = this.get(tenantId, bookingId);
    if (booking.status === 'cancelled') throw badRequest('Cancelled booking cannot be completed');
    booking.status = 'completed';
    booking.updatedAt = this.store.now();
    this.store.auditLog(tenantId, actor, 'booking.completed', booking.id);
    return booking;
  }
}
