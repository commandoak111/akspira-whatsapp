import type { Store } from '../store/store.ts';
import type { Contact, MessageCategory, Project, Template } from '../store/types.ts';
import { AppError, forbidden } from '../core/errors.ts';
import { decryptSecret, isEncryptedSecret } from '../core/crypto-box.ts';
import type { ContactsService } from './contacts.service.ts';
import type { WalletService } from './wallet.service.ts';
import { MetaApiError, MetaClient, renderTemplateBody, type FetchLike, type MediaKind } from './meta-client.ts';
import { badRequest } from '../core/errors.ts';

export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

export function isWithinServiceWindow(contact: Contact, now = new Date()): boolean {
  if (!contact.lastInboundAt) return false;
  return now.getTime() - new Date(contact.lastInboundAt).getTime() < SERVICE_WINDOW_MS;
}

export interface MetaSendOptions {
  /** Global fallback token (env META_ACCESS_TOKEN). Null => mock mode. */
  accessToken?: string | null;
  graphVersion?: string;
  baseUrl?: string;
  tokenEncryptionKey?: string | null;
  fetchFn?: FetchLike;
  /** Test seam: build a client (or null for mock) per project. */
  clientFactory?: (project: Project) => MetaClient | null;
  /** Slice 3 billing gate: suspended/unpaid + message quota. */
  billing?: { assertCanSend(tenantId: string): void; assertMessageQuota(tenantId: string, count?: number): void } | null;
}

/**
 * WhatsApp sender. Stage 2: real Meta Cloud API dispatch when a token is
 * configured (per-project encrypted token first, then env fallback) AND the
 * project has a phoneNumberId; otherwise mock dispatch (default, no network).
 * Rules enforced before dispatch: opt-out, 24h window, approved template,
 * wallet debit. On Meta failure the debit is refunded and a failed message
 * is recorded; retryable errors surface as 502 meta_retryable so queues retry.
 */
export class MetaSendService {
  store: Store;
  contacts: ContactsService;
  wallet: WalletService;
  opts: MetaSendOptions;
  constructor(store: Store, contacts: ContactsService, wallet: WalletService, opts: MetaSendOptions = {}) {
    this.store = store; this.contacts = contacts; this.wallet = wallet; this.opts = opts;
  }

  clientFor(project: Project | undefined): MetaClient | null {
    if (!project) return null;
    if (this.opts.clientFactory) return this.opts.clientFactory(project);
    if (!project.phoneNumberId || project.phoneNumberId === 'demo-phone-number-id') return null;
    let token: string | null = null;
    if (project.metaTokenEncrypted && isEncryptedSecret(project.metaTokenEncrypted)) {
      if (!this.opts.tokenEncryptionKey) {
        throw new AppError(500, 'token_key_missing', 'Project has an encrypted Meta token but TOKEN_ENCRYPTION_KEY is not set');
      }
      token = decryptSecret(project.metaTokenEncrypted, this.opts.tokenEncryptionKey);
    } else {
      token = this.opts.accessToken ?? null;
    }
    if (!token) return null;
    return new MetaClient({
      accessToken: token, phoneNumberId: project.phoneNumberId, wabaId: project.wabaId,
      graphVersion: this.opts.graphVersion, baseUrl: this.opts.baseUrl, fetchFn: this.opts.fetchFn,
    });
  }

  get liveMode(): boolean { return Boolean(this.opts.accessToken || this.opts.clientFactory); }

  private async dispatch(
    contact: Contact, body: string, category: MessageCategory, type: string,
    template?: Template, params: string[] = [],
    payloadFn?: (client: MetaClient) => Promise<{ metaMessageId: string }>,
    media?: { mediaId?: string | null; mediaUrl?: string | null; mediaMimeType?: string | null },
  ) {
    const conv = this.contacts.conversationFor(contact);
    const project = this.store.projects.get(contact.projectId);
    const client = this.clientFor(project);
    if (!client) {
      const metaMessageId = `mock_${this.store.id()}`;
      const message = this.contacts.recordMessage({
        tenantId: contact.tenantId, projectId: contact.projectId, conversationId: conv.id,
        contactId: contact.id, direction: 'out', type, body, category,
        status: 'sent', metaMessageId, ...(media || {}),
      });
      return { mock: true, metaMessageId, message };
    }
    try {
      const result = payloadFn
        ? await payloadFn(client)
        : template
          ? await client.sendTemplate(contact.waId, template.name, template.language, params)
          : await client.sendText(contact.waId, body);
      const message = this.contacts.recordMessage({
        tenantId: contact.tenantId, projectId: contact.projectId, conversationId: conv.id,
        contactId: contact.id, direction: 'out', type, body, category,
        status: 'sent', metaMessageId: result.metaMessageId, ...(media || {}),
      });
      return { mock: false, metaMessageId: result.metaMessageId, message };
    } catch (e) {
      if (e instanceof MetaApiError) {
        const message = this.contacts.recordMessage({
          tenantId: contact.tenantId, projectId: contact.projectId, conversationId: conv.id,
          contactId: contact.id, direction: 'out', type, body, category,
          status: 'failed', metaMessageId: null,
          errorCode: e.code != null ? String(e.code) : e.kind, errorMessage: e.message,
        });
        const status = e.kind === 'window_closed' ? 422 : e.retryable ? 502 : 422;
        const err = new AppError(status, e.retryable ? 'meta_retryable' : `meta_${e.kind}`, e.message);
        (err as AppError & { metaError?: MetaApiError; messageRecord?: unknown }).metaError = e;
        (err as AppError & { messageRecord?: unknown }).messageRecord = message;
        throw err;
      }
      throw e;
    }
  }

  async sendText(contact: Contact, body: string) {
    this.assertBillingAllows(contact);
    if (!contact.optedIn) throw forbidden('Contact has opted out (STOP). No messages may be sent.');
    if (!isWithinServiceWindow(contact)) {
      throw new AppError(422, 'template_required',
        'Outside the 24-hour service window: free-form text is blocked, send an approved template instead');
    }
    const cost = this.wallet.debitMessage(contact.tenantId, contact.projectId, 'service', `Service reply to ${contact.waId}`);
    try {
      return await this.dispatch(contact, body, 'service', 'text');
    } catch (e) {
      this.wallet.refundMessage(contact.tenantId, contact.projectId, 'service', cost, 'Meta dispatch failed');
      throw e;
    }
  }

  async sendTemplate(contact: Contact, template: Template, renderedBody?: string, params: string[] = []) {
    this.assertBillingAllows(contact);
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
    try {
      const body = renderedBody || (params.length ? renderTemplateBody(template.body, params) : template.body);
      const result = await this.dispatch(contact, body, template.category, 'template', template, params);
      return { ...result, costPaise };
    } catch (e) {
      this.wallet.refundMessage(contact.tenantId, contact.projectId, template.category, costPaise, `Template ${template.name} dispatch failed`);
      throw e;
    }
  }

  private assertBillingAllows(contact: Contact) {
    this.opts.billing?.assertCanSend(contact.tenantId);
    this.opts.billing?.assertMessageQuota(contact.tenantId, 1);
  }

  private assertServiceSendable(contact: Contact) {
    this.assertBillingAllows(contact);
    if (!contact.optedIn) throw forbidden('Contact has opted out (STOP). No messages may be sent.');
    if (!isWithinServiceWindow(contact)) {
      throw new AppError(422, 'template_required',
        'Outside the 24-hour service window: free-form/media/interactive messages are blocked, send an approved template instead');
    }
  }

  /** Media (image/document/audio/video) inside the 24h window. Service category. */
  async sendMedia(contact: Contact, kind: MediaKind, media: { link?: string; id?: string; caption?: string; filename?: string }) {
    this.assertServiceSendable(contact);
    if (!['image', 'document', 'audio', 'video'].includes(kind)) throw badRequest('kind must be image, document, audio or video');
    if (!media.link && !media.id) throw badRequest('Media link or id is required');
    if (media.link && !/^https:\/\//.test(media.link)) throw badRequest('Media link must be an https URL');
    const cost = this.wallet.debitMessage(contact.tenantId, contact.projectId, 'service', `${kind} to ${contact.waId}`);
    try {
      return await this.dispatch(contact, media.caption || `[${kind}]`, 'service', kind, undefined, [],
        (client) => client.sendMedia(contact.waId, kind, media),
        { mediaId: media.id || null, mediaUrl: media.link || null });
    } catch (e) {
      this.wallet.refundMessage(contact.tenantId, contact.projectId, 'service', cost, 'Meta dispatch failed');
      throw e;
    }
  }

  /** Interactive reply buttons (<=3) or list (>3 rows) inside the 24h window. */
  async sendInteractive(contact: Contact, body: string, options: string[]) {
    this.assertServiceSendable(contact);
    const opts = [...new Set((options || []).map((o) => String(o).trim()).filter(Boolean))].slice(0, 10);
    if (!body?.trim()) throw badRequest('body is required');
    if (!opts.length) throw badRequest('At least one button/list option is required');
    const cost = this.wallet.debitMessage(contact.tenantId, contact.projectId, 'service', `Interactive to ${contact.waId}`);
    try {
      return await this.dispatch(contact, body, 'service', 'interactive', undefined, [],
        (client) => opts.length <= 3
          ? client.sendButtons(contact.waId, body, opts)
          : client.sendList(contact.waId, body, 'Choose', opts.map((title, i) => ({ id: `opt_${i}`, title }))));
    } catch (e) {
      this.wallet.refundMessage(contact.tenantId, contact.projectId, 'service', cost, 'Meta dispatch failed');
      throw e;
    }
  }

  /** Catalogue / product message inside the 24h window. Needs project catalogId. */
  async sendCatalogue(contact: Contact, body: string, productRetailerIds: string[] = []) {
    this.assertServiceSendable(contact);
    const project = this.store.projects.get(contact.projectId);
    if (!project?.catalogId && productRetailerIds.length) {
      throw badRequest('Project has no catalogId configured (set it in onboarding/settings first)');
    }
    const cost = this.wallet.debitMessage(contact.tenantId, contact.projectId, 'service', `Catalogue to ${contact.waId}`);
    try {
      return await this.dispatch(contact, body, 'service', 'catalogue', undefined, [],
        (client) => client.sendCatalogue(contact.waId, body, project?.catalogId || '', productRetailerIds));
    } catch (e) {
      this.wallet.refundMessage(contact.tenantId, contact.projectId, 'service', cost, 'Meta dispatch failed');
      throw e;
    }
  }
}
