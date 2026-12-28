import type { Store } from '../store/store.ts';
import type { Campaign, CampaignRecipient, Template } from '../store/types.ts';
import { AppError, badRequest, notFound } from '../core/errors.ts';
import type { ContactsService } from './contacts.service.ts';
import type { MetaSendService } from './meta-send.service.ts';
import type { WalletService } from './wallet.service.ts';
import { TokenBucket, type JobQueue } from './queue.service.ts';
import type { BusinessSettingsService } from './business-settings.service.ts';
import { renderWithParams, resolveCampaignParams } from './template-pack.service.ts';

export interface CampaignsOptions {
  /** Broadcast pacing per tenant. Default 60/min with burst = rate. */
  ratePerMinute?: number;
  nowFn?: () => number;
  /** Slice 2: business settings for campaign parameter mapping/preview. */
  settings?: BusinessSettingsService;
  /** Slice 3 billing gates. */
  billing?: {
    assertCanSend(tenantId: string): void;
    assertQuota(tenantId: string, kind: 'templates', adding?: number): void;
    assertCampaignQuota(tenantId: string): void;
    assertMessageQuota(tenantId: string, count?: number): void;
  } | null;
  /** Wave2 rate truth for preview: milli-paise + GST + verification flag. */
  ratesMilliPaise?: Record<string, number>;
  gstRatePercent?: number;
  metaRatesVerified?: boolean;
  /** GST mode the debit `rates` were built with (default invoice_only). */
  gstMode?: 'invoice_only' | 'wallet';
}

/**
 * Campaigns + broadcast execution (Stage 2):
 * - Recipient rows created up-front (queued), one queue job per recipient,
 *   paced by a per-tenant token bucket (delayMs), scheduledAt supported.
 * - Worker handler processRecipient() sends via MetaSendService (wallet debit
 *   inside), tracks per-recipient status/cost/error, honours pause/cancel.
 * - Wallet total checked BEFORE queueing; opted-out contacts excluded and
 *   re-checked at send time (STOP after queueing must not receive).
 */
export class CampaignsService {
  store: Store;
  contacts: ContactsService;
  sender: MetaSendService;
  wallet: WalletService;
  queue: JobQueue;
  rates: Record<string, number>;
  bucket: TokenBucket;
  nowFn: () => number;
  settings: BusinessSettingsService | null;
  billing: CampaignsOptions['billing'];
  ratesMilliPaise: Record<string, number>;
  gstRatePercent: number;
  metaRatesVerified: boolean;
  gstMode: 'invoice_only' | 'wallet';
  constructor(
    store: Store, contacts: ContactsService, sender: MetaSendService,
    wallet: WalletService, queue: JobQueue, rates: Record<string, number>,
    opts: CampaignsOptions = {},
  ) {
    this.store = store; this.contacts = contacts; this.sender = sender;
    this.wallet = wallet; this.queue = queue; this.rates = rates;
    const rate = Math.max(1, opts.ratePerMinute ?? 60);
    this.settings = opts.settings || null;
    this.nowFn = opts.nowFn || (() => Date.now());
    this.billing = opts.billing || null;
    this.ratesMilliPaise = opts.ratesMilliPaise || {};
    this.gstRatePercent = opts.gstRatePercent ?? 18;
    this.metaRatesVerified = Boolean(opts.metaRatesVerified);
    this.gstMode = opts.gstMode ?? 'invoice_only';
    this.bucket = new TokenBucket({ capacity: rate, refillPerMinute: rate, nowFn: this.nowFn });
  }

  createTemplate(tenantId: string, input: { projectId: string; name: string; category: string; language?: string; body: string; status?: string; purpose?: Template['purpose']; paramLabels?: string[] },
    opts: { initialStatus?: Template['status'] } = {}): Template {
    // Server controls template status: a client can never self-approve.
    // API-created templates always start 'pending' (Meta approval via
    // submit/sync moves them); only internal seed code may pass initialStatus.
    const project = this.contacts.getProject(tenantId, input.projectId);
    if (!input.name?.trim() || !input.body?.trim()) throw badRequest('Template name and body are required');
    if (!['utility', 'marketing', 'authentication'].includes(input.category)) throw badRequest('Template category must be utility, marketing or authentication');
    this.billing?.assertQuota(tenantId, 'templates');
    const template: Template = {
      id: this.store.id(), tenantId, projectId: project.id, name: input.name.trim(),
      category: input.category as Template['category'], language: input.language || 'en',
      body: input.body, status: opts.initialStatus ?? 'pending',
      purpose: input.purpose || 'custom',
      paramLabels: input.paramLabels || [],
      metaTemplateId: null, rejectionReason: null,
      createdAt: this.store.now(), updatedAt: this.store.now(),
    };
    this.store.templates.set(template.id, template);
    return template;
  }

  listTemplates(tenantId: string): Template[] {
    return [...this.store.templates.values()].filter((t) => t.tenantId === tenantId);
  }

  getTemplate(tenantId: string, templateId: string): Template {
    const t = this.store.templates.get(templateId);
    if (!t || t.tenantId !== tenantId) throw notFound('Template not found');
    return t;
  }

  createCampaign(tenantId: string, input: { projectId: string; templateId: string; name: string; audienceTag?: string; scheduledAt?: string; params?: string[] }): Campaign {
    const project = this.contacts.getProject(tenantId, input.projectId);
    const template = this.getTemplate(tenantId, input.templateId);
    if (template.projectId !== project.id) throw badRequest('Template does not belong to this project');
    let scheduledAt: string | null = null;
    if (input.scheduledAt) {
      const when = new Date(input.scheduledAt);
      if (Number.isNaN(when.getTime())) throw badRequest('scheduledAt must be a valid date/time');
      scheduledAt = when.toISOString();
    }
    const campaign: Campaign = {
      id: this.store.id(), tenantId, projectId: project.id, templateId: template.id,
      name: input.name?.trim() || 'Untitled campaign', audienceTag: input.audienceTag || null,
      status: 'draft', recipientCount: 0, costPaise: 0, scheduledAt, createdAt: this.store.now(),
      params: Array.isArray(input.params) ? input.params.map((p) => String(p).slice(0, 500)) : [],
    };
    // Wave2 draft truth: recipientCount/costPaise reflect the CURRENT
    // opted-in audience from creation (was 0/0 until send, so confirm
    // dialogs quoted "0 customers, Rs.0"). Send recomputes; list/preview
    // expose live preview* fields if contacts change after drafting.
    const audience = this.audience(campaign).filter((c) => c.optedIn);
    campaign.recipientCount = audience.length;
    campaign.costPaise = audience.length * (this.rates[template.category] ?? 0);
    this.store.campaigns.set(campaign.id, campaign);
    return campaign;
  }

  /**
   * Campaign list. With includeCost (owner/admin), draft/scheduled/paused
   * rows carry LIVE previewRecipientCount/previewCostPaise/etc so the UI
   * never quotes stale draft numbers. Agents get plain rows (audience
   * size + cost are owner/admin data, same as preview/recipients).
   */
  listCampaigns(tenantId: string, opts: { includeCost?: boolean } = {}) {
    const rows = [...this.store.campaigns.values()].filter((c) => c.tenantId === tenantId);
    if (!opts.includeCost) return rows;
    return rows.map((c) => {
      if (!['draft', 'scheduled', 'paused'].includes(c.status)) {
        return {
          ...c,
          previewRecipientCount: c.recipientCount,
          previewCostPaise: c.costPaise,
          previewUnitCostPaise: null as number | null,
          previewExcludedOptedOut: 0,
          walletBalancePaise: this.wallet.balancePaise(c.projectId),
          walletSufficient: true,
          metaRatesVerified: this.metaRatesVerified,
        };
      }
      const preview = this.previewCampaign(tenantId, c.id, 0);
      return {
        ...c,
        previewRecipientCount: preview.recipientCount,
        previewCostPaise: preview.totalCostPaise,
        previewUnitCostPaise: preview.unitCostPaise as number | null,
        previewExcludedOptedOut: preview.excludedOptedOut,
        walletBalancePaise: preview.walletBalancePaise,
        walletSufficient: preview.walletSufficient,
        metaRatesVerified: this.metaRatesVerified,
      };
    });
  }

  getCampaign(tenantId: string, campaignId: string): Campaign {
    const c = this.store.campaigns.get(campaignId);
    if (!c || c.tenantId !== tenantId) throw notFound('Campaign not found');
    return c;
  }

  recipients(tenantId: string, campaignId: string): CampaignRecipient[] {
    this.getCampaign(tenantId, campaignId);
    return [...this.store.campaignRecipients.values()]
      .filter((r) => r.tenantId === tenantId && r.campaignId === campaignId);
  }

  recipientCounts(tenantId: string, campaignId: string) {
    const counts: Record<string, number> = {};
    for (const r of this.recipients(tenantId, campaignId)) counts[r.status] = (counts[r.status] || 0) + 1;
    return counts;
  }

  /** Opted-in audience for a campaign (tag-filtered), before queueing. */
  private audience(campaign: Campaign) {
    return this.contacts.listContacts(campaign.tenantId, {
      projectId: campaign.projectId, tag: campaign.audienceTag || undefined,
    });
  }

  /**
   * Slice 2 campaign preview: recipients, exclusions, per-recipient resolved
   * parameters + rendered sample, unit/total cost and wallet sufficiency —
   * computed WITHOUT sending or debiting anything.
   */
  previewCampaign(tenantId: string, campaignId: string, sampleLimit = 5) {
    const campaign = this.getCampaign(tenantId, campaignId);
    const template = this.getTemplate(tenantId, campaign.templateId);
    const project = this.contacts.getProject(tenantId, campaign.projectId);
    const settings = this.settings?.forProject(project) || null;
    const all = this.audience(campaign);
    // Paused/partially-sent campaigns: preview counts only contacts who
    // would still receive on (re)send, matching sendCampaign's audience.
    const alreadyQueued = new Set(this.recipients(tenantId, campaignId)
      .filter((r) => ['queued', 'sending', 'sent', 'delivered', 'read'].includes(r.status))
      .map((r) => r.contactId));
    const optedIn = all.filter((c) => c.optedIn && !alreadyQueued.has(c.id));
    const unitCostPaise = this.rates[template.category] ?? 0;
    const totalCostPaise = optedIn.length * unitCostPaise;
    const walletBalancePaise = this.wallet.balancePaise(campaign.projectId);
    return {
      campaignId: campaign.id,
      template: {
        id: template.id, name: template.name, category: template.category,
        status: template.status, body: template.body,
        paramLabels: template.paramLabels || [],
      },
      audienceTag: campaign.audienceTag,
      totalContacts: all.length,
      recipientCount: optedIn.length,
      excludedOptedOut: all.filter((c) => !c.optedIn).length,
      alreadyQueuedCount: alreadyQueued.size,
      unitCostPaise,
      totalCostPaise,
      // Wave2 rate truth: exact milli-paise rate, GST on top (not in the
      // wallet debit yet), and the unverified-rates warning flag.
      unitCostMilliPaise: this.ratesMilliPaise[template.category] ?? unitCostPaise * 1000,
      totalCostMilliPaise: optedIn.length * (this.ratesMilliPaise[template.category] ?? unitCostPaise * 1000),
      gstRatePercent: this.gstRatePercent,
      ratesExcludingGst: true,
      // unitCostPaise/totalCostPaise are the actual wallet debit: ex-GST in
      // invoice_only mode, GST-inclusive in wallet mode.
      gstMode: this.gstMode,
      gstInWalletDebit: this.gstMode === 'wallet',
      unitCostExGstPaise: Math.round(
        (this.ratesMilliPaise[template.category] ?? unitCostPaise * 1000) / 1000),
      totalCostWithGstPaise: Math.round(
        optedIn.length * (this.ratesMilliPaise[template.category] ?? unitCostPaise * 1000)
        * (1 + this.gstRatePercent / 100) / 1000),
      metaRatesVerified: this.metaRatesVerified,
      ...(this.metaRatesVerified ? {} : {
        metaRatesWarning: `Rates are researched India placeholders, NOT verified by Karuna against Meta yet. Wallet debit is whole-paise rounded, ${this.gstMode === 'wallet' ? 'incl. GST' : 'ex-GST (GST invoice-only)'}.`,
      }),
      walletBalancePaise,
      walletSufficient: walletBalancePaise >= totalCostPaise,
      shortfallPaise: Math.max(0, totalCostPaise - walletBalancePaise),
      templateApproved: template.status === 'approved',
      canSend: template.status === 'approved' && walletBalancePaise >= totalCostPaise && optedIn.length > 0,
      sample: optedIn.slice(0, Math.max(0, sampleLimit)).map((contact) => {
        const params = resolveCampaignParams(template, campaign.params, contact, settings);
        return {
          contactId: contact.id, name: contact.name, waId: contact.waId,
          params, renderedBody: renderWithParams(template, params),
        };
      }),
    };
  }

  /**
   * Slice 2 test-send-to-self abstraction: sends the campaign template once
   * to a chosen test contact (the owner's own number) with resolved params.
   * Mock-safe: with no Meta token configured the sender mock-dispatches and
   * the result is flagged mock — no real WhatsApp message leaves the system.
   * Still requires an approved template + wallet balance, exactly like a
   * real send, so a successful test proves the real path is ready.
   */
  async testSendToSelf(tenantId: string, campaignId: string, input: { contactId?: string; waId?: string; name?: string }) {
    const campaign = this.getCampaign(tenantId, campaignId);
    const template = this.getTemplate(tenantId, campaign.templateId);
    const project = this.contacts.getProject(tenantId, campaign.projectId);
    const settings = this.settings?.forProject(project) || null;
    let contact;
    if (input.contactId) {
      contact = this.contacts.getContact(tenantId, input.contactId);
      if (contact.projectId !== campaign.projectId) throw badRequest('Test contact does not belong to this project');
    } else if (input.waId) {
      contact = this.contacts.createContact(tenantId, {
        projectId: campaign.projectId, waId: input.waId,
        name: input.name || 'Test (self)', tags: ['test-self'], optInSource: 'test-send-to-self',
      });
    } else {
      throw badRequest('contactId or waId (your own test number) is required');
    }
    const params = resolveCampaignParams(template, campaign.params, contact, settings);
    const result = await this.sender.sendTemplate(contact, template, undefined, params);
    this.store.auditLog(tenantId, 'system', 'campaign.test_send',
      `${campaign.name} -> ${contact.waId} mock=${result.mock}`);
    return {
      mock: result.mock,
      contactId: contact.id, waId: contact.waId,
      params, renderedBody: result.message.body,
      costPaise: result.costPaise, messageId: result.message.id,
      note: result.mock
        ? 'Mock dispatch: Meta is not connected for this project, no real WhatsApp message was sent.'
        : 'Sent via Meta Cloud API to the test number.',
    };
  }

  /**
   * Queue a campaign for execution. Immediate campaigns with in-memory queue
   * drain inline (delay 0 within rate); scheduled/paced jobs carry delayMs.
   */
  async sendCampaign(tenantId: string, campaignId: string) {
    const campaign = this.getCampaign(tenantId, campaignId);
    if (!['draft', 'scheduled', 'paused'].includes(campaign.status)) {
      throw badRequest(`Campaign is ${campaign.status}; only draft/scheduled/paused can be sent`);
    }
    const template = this.getTemplate(tenantId, campaign.templateId);
    if (template.status !== 'approved') {
      throw new AppError(422, 'template_not_approved', `Template ${template.name} is ${template.status}, not approved`);
    }
    const alreadyQueued = new Set(this.recipients(tenantId, campaignId)
      .filter((r) => ['queued', 'sending', 'sent', 'delivered', 'read'].includes(r.status))
      .map((r) => r.contactId));
    const audience = this.contacts.listContacts(tenantId, { projectId: campaign.projectId, tag: campaign.audienceTag || undefined })
      .filter((c) => c.optedIn && !alreadyQueued.has(c.id));
    const unitCost = this.rates[template.category] ?? 0;
    const totalCost = audience.length * unitCost;
    // Slice 3: suspended/unpaid cannot campaign; plan quotas checked pre-queue.
    this.billing?.assertCanSend(tenantId);
    if (campaign.status !== 'paused') this.billing?.assertCampaignQuota(tenantId);
    this.billing?.assertMessageQuota(tenantId, audience.length);
    this.wallet.assertCanAfford(campaign.projectId, totalCost);

    const now = this.nowFn();
    const scheduleDelay = campaign.scheduledAt
      ? Math.max(0, new Date(campaign.scheduledAt).getTime() - now) : 0;
    campaign.status = scheduleDelay > 0 ? 'scheduled' : 'sending';
    campaign.recipientCount = alreadyQueued.size + audience.length;
    campaign.costPaise = campaign.recipientCount * unitCost;

    const project = this.contacts.getProject(tenantId, campaign.projectId);
    const settings = this.settings?.forProject(project) || null;
    for (const contact of audience) {
      const recipient: CampaignRecipient = {
        id: this.store.id(), tenantId, campaignId, contactId: contact.id,
        messageId: null, status: 'queued', costPaise: 0, error: null,
        params: resolveCampaignParams(template, campaign.params, contact, settings),
        createdAt: this.store.now(), updatedAt: this.store.now(),
      };
      this.store.campaignRecipients.set(recipient.id, recipient);
      const pacingDelay = this.bucket.reserve(tenantId);
      await this.queue.add('campaign.send',
        { tenantId, campaignId, recipientId: recipient.id, contactId: contact.id, templateId: template.id },
        { delayMs: scheduleDelay + pacingDelay, attempts: 3, backoffBaseMs: 1000 });
    }
    if (audience.length === 0 && scheduleDelay === 0) campaign.status = 'sent';
    this.store.auditLog(tenantId, 'system', 'campaign.queued',
      `${campaign.name}: ${audience.length} recipients, ${totalCost} paise, scheduleDelay ${scheduleDelay}ms`);
    // In-memory immediate jobs run async; give them a tick so callers/tests
    // observing right after send see final state for small audiences.
    if (scheduleDelay === 0) await this.drainInline(campaignId);
    return campaign;
  }

  /** Wait briefly for inline (in-memory) recipient jobs to settle. No-op for delayed/BullMQ. */
  private async drainInline(campaignId: string, timeoutMs = 2000): Promise<void> {
    const start = Date.now();
    for (;;) {
      const pending = [...this.store.campaignRecipients.values()]
        .filter((r) => r.campaignId === campaignId && ['queued', 'sending'].includes(r.status));
      if (pending.length === 0 || Date.now() - start > timeoutMs) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    this.refreshCampaignStatus(campaignId);
  }

  refreshCampaignStatus(campaignId: string): void {
    const campaign = this.store.campaigns.get(campaignId);
    if (!campaign || ['paused', 'cancelled', 'draft', 'scheduled'].includes(campaign.status)) return;
    const recips = [...this.store.campaignRecipients.values()].filter((r) => r.campaignId === campaignId);
    if (recips.length && recips.every((r) => ['sent', 'delivered', 'read', 'failed', 'skipped', 'cancelled'].includes(r.status))) {
      campaign.status = recips.some((r) => ['sent', 'delivered', 'read'].includes(r.status)) ? 'sent' : 'failed';
      campaign.costPaise = recips.reduce((s, r) => s + r.costPaise, 0);
    }
  }

  /** Queue worker handler for 'campaign.send'. Registered in app context + worker. */
  async processRecipient(data: Record<string, unknown>): Promise<void> {
    const recipient = this.store.campaignRecipients.get(String(data.recipientId));
    if (!recipient) return;
    const campaign = this.store.campaigns.get(recipient.campaignId);
    if (!campaign) return;
    // Tenant consistency: a job whose tenant does not match the recipient
    // (corrupt/forged queue payload) must never send or debit.
    if ((data.tenantId && String(data.tenantId) !== recipient.tenantId)
      || campaign.tenantId !== recipient.tenantId) {
      recipient.status = 'failed'; recipient.error = 'Tenant mismatch on campaign job';
      recipient.updatedAt = this.store.now(); this.refreshCampaignStatus(campaign.id); return;
    }
    if (campaign.status === 'cancelled') {
      recipient.status = 'cancelled'; recipient.updatedAt = this.store.now(); return;
    }
    if (campaign.status === 'paused') return; // stays queued; resume re-queues
    if (recipient.status !== 'queued') return; // idempotent: duplicate job delivery
    const contact = this.store.contacts.get(recipient.contactId);
    const template = this.store.templates.get(campaign.templateId);
    if (!contact || !template
      || contact.tenantId !== recipient.tenantId || contact.projectId !== campaign.projectId
      || template.tenantId !== recipient.tenantId || template.projectId !== campaign.projectId) {
      recipient.status = 'failed'; recipient.error = 'Contact or template missing';
      recipient.updatedAt = this.store.now(); this.refreshCampaignStatus(campaign.id); return;
    }
    if (!contact.optedIn) {
      recipient.status = 'skipped'; recipient.error = 'Opted out before send';
      recipient.updatedAt = this.store.now(); this.refreshCampaignStatus(campaign.id); return;
    }
    recipient.status = 'sending'; recipient.updatedAt = this.store.now();
    try {
      const params = recipient.params?.length
        ? recipient.params
        : resolveCampaignParams(template, campaign.params, contact,
          this.settings ? this.settings.get(campaign.tenantId, campaign.projectId) : null);
      recipient.params = params;
      const result = await this.sender.sendTemplate(contact, template, undefined, params);
      recipient.status = 'sent';
      recipient.messageId = result.message.id;
      recipient.costPaise = result.costPaise;
      recipient.error = null;
    } catch (e) {
      const retryable = e instanceof AppError && e.code === 'meta_retryable';
      recipient.error = e instanceof Error ? e.message : String(e);
      if (retryable) {
        recipient.status = 'queued'; recipient.updatedAt = this.store.now();
        throw e; // queue retry/backoff handles it
      }
      recipient.status = 'failed';
    }
    recipient.updatedAt = this.store.now();
    this.refreshCampaignStatus(campaign.id);
  }

  /** Retry one failed/skipped campaign recipient (admin action, re-queued). */
  async retryRecipient(tenantId: string, campaignId: string, recipientId: string, actor: string) {
    this.billing?.assertCanSend(tenantId);
    const campaign = this.getCampaign(tenantId, campaignId);
    const recipient = this.store.campaignRecipients.get(recipientId);
    if (!recipient || recipient.tenantId !== tenantId || recipient.campaignId !== campaignId) {
      throw notFound('Campaign recipient not found');
    }
    // A recipient stuck in 'sending' (worker crashed mid-send; duplicate
    // job delivery then no-ops on the status guard) is recoverable by an
    // admin retry once it is clearly stale. Fresh 'sending' is in flight.
    const staleSending = recipient.status === 'sending'
      && this.nowFn() - new Date(recipient.updatedAt).getTime() > 10 * 60 * 1000;
    if (!['failed', 'skipped'].includes(recipient.status) && !staleSending) {
      throw badRequest(`Recipient is ${recipient.status}; only failed/skipped (or stale sending) can be retried`);
    }
    const contact = this.contacts.getContact(tenantId, recipient.contactId);
    if (!contact.optedIn) throw badRequest('Contact has opted out (STOP); cannot retry');
    recipient.status = 'queued'; recipient.error = null; recipient.messageId = null;
    recipient.costPaise = 0; recipient.updatedAt = this.store.now();
    if (['sent', 'failed', 'draft'].includes(campaign.status)) campaign.status = 'sending';
    this.store.auditLog(tenantId, actor, 'campaign.recipient_retried', `${campaign.name} -> ${contact.waId}`);
    await this.queue.add('campaign.send',
      { tenantId, campaignId, recipientId: recipient.id, contactId: contact.id, templateId: campaign.templateId },
      { delayMs: this.bucket.reserve(tenantId), attempts: 3, backoffBaseMs: 1000 });
    await this.drainInline(campaignId);
    return recipient;
  }

  pauseCampaign(tenantId: string, campaignId: string): Campaign {
    const campaign = this.getCampaign(tenantId, campaignId);
    if (!['sending', 'queued', 'scheduled'].includes(campaign.status)) {
      throw badRequest(`Campaign is ${campaign.status}; only sending/queued/scheduled can be paused`);
    }
    campaign.status = 'paused';
    this.store.auditLog(tenantId, 'system', 'campaign.paused', campaign.name);
    return campaign;
  }

  async resumeCampaign(tenantId: string, campaignId: string) {
    this.billing?.assertCanSend(tenantId);
    const campaign = this.getCampaign(tenantId, campaignId);
    if (campaign.status !== 'paused') throw badRequest(`Campaign is ${campaign.status}; only paused can resume`);
    campaign.status = 'sending';
    for (const recipient of this.recipients(tenantId, campaignId).filter((r) => r.status === 'queued')) {
      await this.queue.add('campaign.send',
        { tenantId, campaignId, recipientId: recipient.id, contactId: recipient.contactId, templateId: campaign.templateId },
        { delayMs: this.bucket.reserve(tenantId), attempts: 3, backoffBaseMs: 1000 });
    }
    await this.drainInline(campaignId);
    return campaign;
  }

  cancelCampaign(tenantId: string, campaignId: string): Campaign {
    const campaign = this.getCampaign(tenantId, campaignId);
    if (['sent', 'cancelled', 'failed'].includes(campaign.status)) {
      throw badRequest(`Campaign is already ${campaign.status}`);
    }
    campaign.status = 'cancelled';
    for (const r of this.recipients(tenantId, campaignId)) {
      if (r.status === 'queued') { r.status = 'cancelled'; r.updatedAt = this.store.now(); }
    }
    this.store.auditLog(tenantId, 'system', 'campaign.cancelled', campaign.name);
    return campaign;
  }
}
