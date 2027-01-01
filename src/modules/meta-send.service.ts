import type { Store } from '../store/store.ts';
import type { Contact, MessageCategory, Project, Template } from '../store/types.ts';
import { AppError, badRequest, conflict, forbidden, notFound } from '../core/errors.ts';
import { decryptSecret, isEncryptedSecret } from '../core/crypto-box.ts';
import { DEMO_SEEDED_CONNECT_MESSAGE, isDemoSeededProject, type ContactsService } from './contacts.service.ts';
import type { WalletService } from './wallet.service.ts';
import { MetaApiError, MetaClient, renderTemplateBody, type FetchLike, type MediaKind } from './meta-client.ts';

export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

export function isWithinServiceWindow(contact: Contact, now = new Date()): boolean {
  if (!contact.lastInboundAt) return false;
  const ageMs = now.getTime() - new Date(contact.lastInboundAt).getTime();
  // WA-A4: a future-dated lastInboundAt (replay/clock skew beyond 5 min)
  // must not hold the window open indefinitely.
  return ageMs < SERVICE_WINDOW_MS && ageMs > -5 * 60 * 1000;
}

export interface MetaSendOptions {
  /** Global fallback token (env META_ACCESS_TOKEN). Null => mock mode. */
  accessToken?: string | null;
  /** Wave2: env token usable ONLY for this platform-owned phoneNumberId. */
  platformPhoneNumberId?: string | null;
  platformWabaId?: string | null;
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
  /** Message ids with a retry currently dispatching (double-submit guard). */
  private retriesInFlight = new Set<string>();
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
        throw new AppError(500, 'token_key_missing', 'Meta connection is misconfigured for this project; contact Akspira support');
      }
      token = decryptSecret(project.metaTokenEncrypted, this.opts.tokenEncryptionKey);
    } else if (this.opts.accessToken
      && this.opts.platformPhoneNumberId
      && project.phoneNumberId === this.opts.platformPhoneNumberId
      && (!this.opts.platformWabaId || project.wabaId === this.opts.platformWabaId)) {
      // Env token is bound to the platform-owned number only. A tenant
      // typing someone else's phoneNumberId gets mock mode, never a live
      // client with the platform token (BUG-2).
      token = this.opts.accessToken;
    }
    if (!token) return null;
    return new MetaClient({
      accessToken: token, phoneNumberId: project.phoneNumberId, wabaId: project.wabaId,
      graphVersion: this.opts.graphVersion, baseUrl: this.opts.baseUrl, fetchFn: this.opts.fetchFn,
    });
  }

  get liveMode(): boolean {
    return Boolean(this.opts.clientFactory
      || (this.opts.accessToken && this.opts.platformPhoneNumberId));
  }

  /** True when this project would dispatch live (not mock). May throw on misconfigured token key. */
  isLiveForProject(project: Project | undefined): boolean {
    return this.clientFor(project) !== null;
  }

  /**
   * Resolve the dispatch client + WA-A3 demo-credit guard: a live client
   * on a demo-seeded project is refused 409 on EVERY send path (inbox,
   * flow, booking, campaign), not just campaigns. Mock dispatch on a
   * demo project stays allowed (that is the demo).
   */
  private resolveClient(contact: Contact): MetaClient | null {
    const project = this.store.projects.get(contact.projectId);
    const client = this.clientFor(project);
    if (client && project && isDemoSeededProject(this.store, project)) {
      throw new AppError(409, 'demo_seeded_project', DEMO_SEEDED_CONNECT_MESSAGE);
    }
    return client;
  }

  private async dispatch(
    contact: Contact, body: string, category: MessageCategory, type: string,
    client: MetaClient | null,
    template?: Template, params: string[] = [],
    payloadFn?: (client: MetaClient) => Promise<{ metaMessageId: string }>,
    media?: { mediaId?: string | null; mediaUrl?: string | null; mediaMimeType?: string | null },
    meta?: { templateId?: string | null; templateParams?: string[]; retryOfId?: string | null },
  ) {
    const conv = this.contacts.conversationFor(contact);
    if (!client) {
      // WA-A2: mock dispatch is recorded honestly as 'mock' — never
      // 'sent' — and execute() debits nothing for it.
      const metaMessageId = `mock_${this.store.id()}`;
      const message = this.contacts.recordMessage({
        tenantId: contact.tenantId, projectId: contact.projectId, conversationId: conv.id,
        contactId: contact.id, direction: 'out', type, body, category,
        status: 'mock', metaMessageId, ...(media || {}), ...(meta || {}),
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
        status: 'sent', metaMessageId: result.metaMessageId, ...(media || {}), ...(meta || {}),
      });
      return { mock: false, metaMessageId: result.metaMessageId, message };
    } catch (e) {
      if (e instanceof MetaApiError) {
        // WA-A6: unknown outcome (timeout/5xx/no id) records 'unknown',
        // keeps the debit and is not retryable; definite rejections
        // record 'failed' and refund (see execute()).
        const message = this.contacts.recordMessage({
          tenantId: contact.tenantId, projectId: contact.projectId, conversationId: conv.id,
          contactId: contact.id, direction: 'out', type, body, category,
          status: e.unknownOutcome ? 'unknown' : 'failed', metaMessageId: null,
          errorCode: e.code != null ? String(e.code) : e.kind, errorMessage: e.message,
          ...(meta || {}),
        });
        const status = e.kind === 'window_closed' ? 422 : (e.retryable || e.unknownOutcome) ? 502 : 422;
        const code = e.unknownOutcome ? 'meta_unknown' : e.retryable ? 'meta_retryable' : `meta_${e.kind}`;
        const err = new AppError(status, code, e.message);
        (err as AppError & { metaError?: MetaApiError; messageRecord?: unknown }).metaError = e;
        (err as AppError & { messageRecord?: unknown }).messageRecord = message;
        throw err;
      }
      throw e;
    }
  }

  /**
   * Money wrapper for every send (WA-A2/A5/A6):
   * - mock: affordability is checked (would-be cost) but NOTHING is
   *   debited and no free-service slot is consumed; costPaise = 0.
   * - live: debit first; definite failure refunds; unknown outcome
   *   keeps the debit. Prepaid (campaign reservation) skips the debit
   *   and the refund — the campaign layer releases/keeps the hold.
   */
  private async execute(
    contact: Contact, category: MessageCategory, reason: string,
    run: (client: MetaClient | null) => Promise<{ mock: boolean; metaMessageId: string; message: ReturnType<ContactsService['recordMessage']> }>,
    opts: { prepaidPaise?: number } = {},
  ) {
    const client = this.resolveClient(contact);
    this.assertBillingAllows(contact, client !== null);
    if (!client) {
      this.wallet.assertCanAffordMessage(contact.projectId, category);
      const result = await run(null);
      return { ...result, costPaise: 0 };
    }
    if (opts.prepaidPaise !== undefined) {
      const result = await run(client);
      return { ...result, costPaise: opts.prepaidPaise };
    }
    const attemptId = `send:${this.store.id()}`;
    const costPaise = this.wallet.debitMessage(
      contact.tenantId, contact.projectId, category, reason, attemptId);
    try {
      const result = await run(client);
      return { ...result, costPaise };
    } catch (e) {
      if (!(e instanceof AppError && e.code === 'meta_unknown')) {
        this.wallet.refundMessage(contact.tenantId, contact.projectId, category,
          costPaise, 'Meta dispatch failed', `refund:${attemptId}`);
      }
      throw e;
    }
  }

  async sendText(contact: Contact, body: string, opts: { retryOfId?: string } = {}) {
    if (!contact.optedIn) throw forbidden('Contact has opted out (STOP). No messages may be sent.');
    if (!isWithinServiceWindow(contact)) {
      throw new AppError(422, 'template_required',
        'Outside the 24-hour service window: free-form text is blocked, send an approved template instead');
    }
    return this.execute(contact, 'service', `Service reply to ${contact.waId}`,
      (client) => this.dispatch(contact, body, 'service', 'text', client,
        undefined, [], undefined, undefined, { retryOfId: opts.retryOfId || null }));
  }

  async sendTemplate(contact: Contact, template: Template, renderedBody?: string, params: string[] = [],
    opts: { retryOfId?: string; prepaidPaise?: number } = {}) {
    if (template.tenantId !== contact.tenantId || template.projectId !== contact.projectId) {
      throw forbidden('Template does not belong to this project');
    }
    if (!contact.optedIn) throw forbidden('Contact has opted out (STOP). No messages may be sent.');
    if (template.status !== 'approved') {
      throw new AppError(422, 'template_not_approved', `Template ${template.name} is ${template.status}, not approved`);
    }
    const body = renderedBody || (params.length ? renderTemplateBody(template.body, params) : template.body);
    return this.execute(contact, template.category, `Template ${template.name} to ${contact.waId}`,
      (client) => this.dispatch(contact, body, template.category, 'template', client,
        template, params, undefined, undefined,
        { templateId: template.id, templateParams: params, retryOfId: opts.retryOfId || null }),
      { prepaidPaise: opts.prepaidPaise });
  }

  /** Failed-message retry centre: tenant-scoped failed outbound list. */
  listFailed(tenantId: string, opts: { projectId?: string; limit?: number } = {}) {
    return [...this.store.messages.values()]
      .filter((m) => m.tenantId === tenantId && m.direction === 'out' && m.status === 'failed'
        && (!opts.projectId || m.projectId === opts.projectId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      // NaN limit (?limit=abc) defaults to 50, never an empty list.
      .slice(0, Number.isFinite(opts.limit)
        ? Math.min(200, Math.max(1, Math.floor(opts.limit!))) : 50)
      .map((m) => {
        const contact = this.store.contacts.get(m.contactId);
        return {
          ...m, retryCount: m.retryCount ?? 0,
          contactName: contact?.name ?? null, contactWaId: contact?.waId ?? null,
          retryable: Boolean(contact?.optedIn
            && (m.type === 'template' ? m.templateId : isWithinServiceWindow(contact))),
          retryHint: !contact?.optedIn ? 'Contact opted out (STOP)'
            : m.type === 'template' && !m.templateId ? 'Template reference missing; send a fresh template from inbox'
            : m.type !== 'template' && !isWithinServiceWindow(contact)
              ? 'Outside 24h window; send an approved template from inbox instead'
              : 'Ready to retry',
        };
      });
  }

  /**
   * Retry one failed outbound message as a NEW message (original stays as
   * audit history). Template retries reuse stored template+params; text
   * retries only inside the 24h window. Wallet/billing/opt-out gates all
   * re-run through sendText/sendTemplate, so a retry can never bypass them.
   */
  async retryFailed(tenantId: string, messageId: string, actor: string) {
    const original = this.store.messages.get(messageId);
    if (!original || original.tenantId !== tenantId || original.direction !== 'out') {
      throw notFound('Message not found');
    }
    if (original.status !== 'failed') throw badRequest(`Message is ${original.status}; only failed messages can be retried`);
    // Concurrent double-submit of the same retry would debit + send twice;
    // the original stays 'failed' by design, so guard in-flight explicitly.
    // A later deliberate sequential retry remains allowed.
    if (this.retriesInFlight.has(original.id)) throw conflict('A retry of this message is already in progress');
    this.retriesInFlight.add(original.id);
    try {
    const contact = this.contacts.getContact(tenantId, original.contactId);
    let result;
    if (original.type === 'template') {
      if (!original.templateId) throw badRequest('Template reference missing on this failed message; send a fresh template from inbox');
      const template = this.store.templates.get(original.templateId);
      if (!template || template.tenantId !== tenantId) throw notFound('Template not found');
      result = await this.sendTemplate(contact, template, undefined,
        original.templateParams || [], { retryOfId: original.id });
    } else if (original.type === 'text') {
      result = await this.sendText(contact, original.body, { retryOfId: original.id });
    } else {
      throw badRequest(`Retry is not supported for ${original.type} messages; resend from inbox`);
    }
    original.retryCount = (original.retryCount ?? 0) + 1;
    original.lastRetryAt = this.store.now();
    this.store.auditLog(tenantId, actor, 'message.retried', `${original.id} -> ${result.message.id}`);
    return { originalId: original.id, retryCount: original.retryCount, ...result };
    } finally {
      this.retriesInFlight.delete(original.id);
    }
  }

  private assertBillingAllows(contact: Contact, live: boolean) {
    this.opts.billing?.assertCanSend(contact.tenantId);
    // WA-A2: mock sends never consume plan message quota.
    if (live) this.opts.billing?.assertMessageQuota(contact.tenantId, 1);
  }

  private assertServiceSendable(contact: Contact) {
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
    return this.execute(contact, 'service', `${kind} to ${contact.waId}`,
      (client) => this.dispatch(contact, media.caption || `[${kind}]`, 'service', kind, client,
        undefined, [], (c) => c.sendMedia(contact.waId, kind, media),
        { mediaId: media.id || null, mediaUrl: media.link || null }));
  }

  /** Interactive reply buttons (<=3) or list (>3 rows) inside the 24h window. */
  async sendInteractive(contact: Contact, body: string, options: string[]) {
    this.assertServiceSendable(contact);
    const opts = [...new Set((options || []).map((o) => String(o).trim()).filter(Boolean))].slice(0, 10);
    if (!body?.trim()) throw badRequest('body is required');
    if (!opts.length) throw badRequest('At least one button/list option is required');
    return this.execute(contact, 'service', `Interactive to ${contact.waId}`,
      (client) => this.dispatch(contact, body, 'service', 'interactive', client,
        undefined, [], (c) => opts.length <= 3
          ? c.sendButtons(contact.waId, body, opts)
          : c.sendList(contact.waId, body, 'Choose', opts.map((title, i) => ({ id: `opt_${i}`, title })))));
  }

  /** Catalogue / product message inside the 24h window. Needs project catalogId. */
  async sendCatalogue(contact: Contact, body: string, productRetailerIds: string[] = []) {
    this.assertServiceSendable(contact);
    const project = this.store.projects.get(contact.projectId);
    if (!project?.catalogId && productRetailerIds.length) {
      throw badRequest('Project has no catalogId configured (set it in onboarding/settings first)');
    }
    return this.execute(contact, 'service', `Catalogue to ${contact.waId}`,
      (client) => this.dispatch(contact, body, 'service', 'catalogue', client,
        undefined, [], (c) => c.sendCatalogue(contact.waId, body, project?.catalogId || '', productRetailerIds)));
  }
}
