import type { Store } from '../store/store.ts';
import type { Contact, Template } from '../store/types.ts';
import { AppError, forbidden } from '../core/errors.ts';
import type { ContactsService } from './contacts.service.ts';
import type { WalletService } from './wallet.service.ts';

export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

export function isWithinServiceWindow(contact: Contact, now = new Date()): boolean {
  if (!contact.lastInboundAt) return false;
  return now.getTime() - new Date(contact.lastInboundAt).getTime() < SERVICE_WINDOW_MS;
}

/**
 * Mock Meta Cloud API sender (Stage 1). No network calls.
 * Enforces the rules Meta enforces: opt-out, 24h service window for
 * free-form text, approved template + opt-in outside the window,
 * wallet debit before send.
 * Stage 2 replaces `dispatch` with POST graph.facebook.com/{phoneNumberId}/messages.
 */
export class MetaSendService {
  store: Store;
  contacts: ContactsService;
  wallet: WalletService;
  constructor(store: Store, contacts: ContactsService, wallet: WalletService) {
    this.store = store; this.contacts = contacts; this.wallet = wallet;
  }

  private dispatch(contact: Contact, body: string, category: 'service' | 'utility' | 'marketing' | 'authentication', type: string) {
    const conv = this.contacts.conversationFor(contact);
    const metaMessageId = `mock_${this.store.id()}`;
    const message = this.contacts.recordMessage({
      tenantId: contact.tenantId, projectId: contact.projectId, conversationId: conv.id,
      contactId: contact.id, direction: 'out', type, body, category,
      status: 'sent', metaMessageId,
    });
    return { mock: true, metaMessageId, message };
  }

  sendText(contact: Contact, body: string) {
    if (!contact.optedIn) throw forbidden('Contact has opted out (STOP). No messages may be sent.');
    if (!isWithinServiceWindow(contact)) {
      throw new AppError(422, 'template_required',
        'Outside the 24-hour service window: free-form text is blocked, send an approved template instead');
    }
    this.wallet.debitMessage(contact.tenantId, contact.projectId, 'service', `Service reply to ${contact.waId}`);
    return this.dispatch(contact, body, 'service', 'text');
  }

  sendTemplate(contact: Contact, template: Template, renderedBody?: string) {
    if (template.tenantId !== contact.tenantId || template.projectId !== contact.projectId) {
      throw forbidden('Template does not belong to this project');
    }
    if (!contact.optedIn) throw forbidden('Contact has opted out (STOP). No messages may be sent.');
    if (template.status !== 'approved') {
      throw new AppError(422, 'template_not_approved', `Template ${template.name} is ${template.status}, not approved`);
    }
    // Debit first: insufficient balance must block before any send attempt.
    const costPaise = this.wallet.debitMessage(
      contact.tenantId, contact.projectId, template.category,
      `Template ${template.name} to ${contact.waId}`);
    const result = this.dispatch(contact, renderedBody || template.body, template.category, 'template');
    return { ...result, costPaise };
  }
}
