import type { Store } from '../store/store.ts';
import type { Booking, Contact, Project, ProjectSettings, Template, TemplatePurpose } from '../store/types.ts';
import { renderTemplateBody } from './meta-client.ts';
import { localParts } from './business-settings.service.ts';

/**
 * Slice 2 default template pack, provisioned per project as PENDING
 * (Meta approval still required before any send — never self-approved).
 * Bodies are generic (business/service/time are parameters), so a salon,
 * clinic or boutique all start from the same pack with no vertical leakage.
 *
 * Positional parameter contract ({{1}}, {{2}}, ...):
 * - appointment_confirmation: name, business, service, date/time, location
 * - appointment_reminder:     name, business, service, date/time
 * - review_request:           name, business, review link
 * - festive_offer:            name, business, offer text
 */
export interface PackTemplateDef {
  name: string;
  purpose: TemplatePurpose;
  category: Template['category'];
  body: string;
  paramLabels: string[];
}

export const TEMPLATE_PACK: PackTemplateDef[] = [
  {
    name: 'appointment_confirmation', purpose: 'confirmation', category: 'utility',
    body: 'Vanakkam {{1}}, your booking at {{2}} is confirmed: {{3}} on {{4}}. Location: {{5}}. Reply STOP to opt out.',
    paramLabels: ['customer name', 'business name', 'service', 'date/time', 'location'],
  },
  {
    name: 'appointment_reminder', purpose: 'reminder', category: 'utility',
    body: 'Vanakkam {{1}}, reminder from {{2}}: your {{3}} appointment is on {{4}}. Reply STOP to opt out.',
    paramLabels: ['customer name', 'business name', 'service', 'date/time'],
  },
  {
    name: 'review_request', purpose: 'review', category: 'utility',
    body: 'Vanakkam {{1}}, thanks for visiting {{2}}! Please share your review here: {{3}}',
    paramLabels: ['customer name', 'business name', 'review link'],
  },
  {
    name: 'festive_offer', purpose: 'offer', category: 'marketing',
    body: 'Vanakkam {{1}}! Special offer from {{2}}: {{3}} Reply STOP to opt out.',
    paramLabels: ['customer name', 'business name', 'offer text'],
  },
];

export class TemplatePackService {
  store: Store;
  constructor(store: Store) { this.store = store; }

  /**
   * Idempotently create missing pack templates for a project (pending).
   * Existing templates (any status) are left untouched except purpose/labels
   * backfill, so re-provisioning never resets Meta approval state.
   */
  provision(project: Project, language = 'en'): { created: Template[]; existing: Template[] } {
    const created: Template[] = [];
    const existing: Template[] = [];
    for (const def of TEMPLATE_PACK) {
      const found = [...this.store.templates.values()].find((t) =>
        t.tenantId === project.tenantId && t.projectId === project.id &&
        t.name === def.name && t.language === language);
      if (found) {
        if (!found.purpose) found.purpose = def.purpose;
        if (!found.paramLabels?.length) found.paramLabels = def.paramLabels;
        existing.push(found);
        continue;
      }
      const template: Template = {
        id: this.store.id(), tenantId: project.tenantId, projectId: project.id,
        name: def.name, category: def.category, language, body: def.body,
        status: 'pending', purpose: def.purpose, paramLabels: def.paramLabels,
        metaTemplateId: null, rejectionReason: null,
        createdAt: this.store.now(), updatedAt: this.store.now(),
      };
      this.store.templates.set(template.id, template);
      created.push(template);
    }
    if (created.length) {
      this.store.auditLog(project.tenantId, 'system', 'templates.pack_provisioned',
        `${project.name}: ${created.map((t) => t.name).join(', ')} (pending Meta approval)`);
    }
    return { created, existing };
  }

  /** Approved template for a purpose in a project, if Meta has approved it. */
  approvedFor(projectId: string, purpose: TemplatePurpose): Template | undefined {
    const def = TEMPLATE_PACK.find((d) => d.purpose === purpose);
    return [...this.store.templates.values()].find((t) =>
      t.projectId === projectId && t.status === 'approved' &&
      (t.purpose === purpose || t.name === def?.name));
  }

  /** Any-status template for a purpose (for status reporting). */
  forPurpose(projectId: string, purpose: TemplatePurpose): Template | undefined {
    const def = TEMPLATE_PACK.find((d) => d.purpose === purpose);
    return [...this.store.templates.values()].find((t) =>
      t.projectId === projectId && (t.purpose === purpose || t.name === def?.name));
  }
}

/** Parameter values for booking-driven templates (confirmation/reminder/review). */
export function bookingTemplateParams(
  purpose: 'confirmation' | 'reminder' | 'review',
  booking: Booking, settings: ProjectSettings,
): string[] {
  const when = localParts(new Date(booking.appointmentAt), settings.timezone).label;
  const service = booking.serviceName || booking.treatment;
  switch (purpose) {
    case 'confirmation':
      return [booking.customerName, settings.businessName, service, when, settings.location || settings.businessName];
    case 'reminder':
      return [booking.customerName, settings.businessName, service, when];
    case 'review':
      return [booking.customerName, settings.businessName, settings.reviewLink || settings.businessName];
  }
}

/**
 * Resolve campaign parameter tokens per recipient. Supported tokens inside
 * a parameter value: {{name}} (contact name), {{business}} (settings name),
 * {{phone}}. Plain values pass through. Missing params for a template that
 * needs them are filled from contact/business defaults by position label.
 */
export function resolveCampaignParams(
  template: Template, campaignParams: string[] | undefined,
  contact: Contact, settings: ProjectSettings | null,
): string[] {
  const needed = template.paramLabels?.length
    || Math.max(0, ...[...template.body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])));
  const business = settings?.businessName || '';
  const defaults: Record<string, string> = {
    'customer name': contact.name || 'Customer',
    'business name': business,
    'offer text': 'Visit us for a special offer!',
    'review link': settings?.reviewLink || business,
    'location': settings?.location || business,
  };
  const out: string[] = [];
  for (let i = 0; i < needed; i += 1) {
    const raw = campaignParams?.[i];
    const label = template.paramLabels?.[i] || '';
    const value = (raw !== undefined && raw !== '' ? raw : (defaults[label] ?? ''))
      .replace(/\{\{name\}\}/g, contact.name || 'Customer')
      .replace(/\{\{business\}\}/g, business)
      .replace(/\{\{phone\}\}/g, contact.waId);
    out.push(value);
  }
  return out;
}

export function renderWithParams(template: Template, params: string[]): string {
  return renderTemplateBody(template.body, params);
}
