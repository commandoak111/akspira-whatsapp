import type { Store } from '../store/store.ts';
import type { Campaign, CampaignRecipient, Project, Template } from '../store/types.ts';
import { AppError, badRequest, conflict, notFound } from '../core/errors.ts';
import { DEMO_SEEDED_CONNECT_MESSAGE } from './contacts.service.ts';
import type { ContactsService } from './contacts.service.ts';
import type { MetaSendService } from './meta-send.service.ts';
import type { WalletService } from './wallet.service.ts';
import { TokenBucket, type JobQueue } from './queue.service.ts';
import type { BusinessSettingsService } from './business-settings.service.ts';
import {
  renderWithParams, resolveCampaignParams, TEMPLATE_PACK, TEMPLATE_LANGUAGE_RE,
} from './template-pack.service.ts';

const RESERVED_TEMPLATE_NAMES = TEMPLATE_PACK.map((d) => d.name);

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

  /**
   * Demo credit is non-spendable on real sends. A demo-seeded project
   * in mock mode may still mock-send (that is the demo), but the moment
   * it looks Meta-connected — stored token, or a non-demo phoneNumberId
   * (env platform token path) — campaign/test sends refuse with 409
   * instead of debiting mock credit for real WhatsApp messages. This
   * is defence-in-depth behind the connect-time refusal
   * (contacts.assertCanConnectMeta): a project connected before that
   * guard existed, or by direct DB edit, still cannot spend demo money.
   */
  private assertDemoCreditNotSpendable(project: Project): void {
    const looksLive = Boolean(project.metaTokenEncrypted)
      || Boolean(project.phoneNumberId && !project.phoneNumberId.startsWith('demo-'));
    if (looksLive && this.contacts.isDemoSeeded(project)) {
      throw new AppError(409, 'demo_seeded_project', DEMO_SEEDED_CONNECT_MESSAGE);
    }
  }

  // ---- WA-A5 wallet reservation (debit-upfront + release) ----
  // At queue time a LIVE campaign debits each recipient's unit cost
  // up-front (ledger category = template category, reference
  // campaign-reserve:<recipientId>:<attempt>), so concurrent campaigns
  // / inbox sends cannot drain the balance and strand queued
  // recipients. The hold is released (adjustment refund, reference
  // campaign-release:<recipientId>:<attempt>) on cancel/skip/definite
  // failure/mock completion, kept as the final debit on sent/unknown.
  // Mock campaigns reserve nothing (WA-A2). Ledger references make the
  // hold durable across API/worker reload with no schema change.
  private reserveEntries(recipientId: string) {
    return this.store.walletLedger.filter((e) =>
      e.referenceId?.startsWith(`campaign-reserve:${recipientId}:`) && e.amountPaise < 0);
  }
  /** Held amount for a recipient, or null when no live hold exists. */
  private reservationPaise(recipientId: string): number | null {
    const entries = this.reserveEntries(recipientId);
    if (!entries.length) return null;
    const latest = entries[entries.length - 1];
    const attempt = latest.referenceId!.split(':').pop();
    const released = this.store.walletLedger.some(
      (e) => e.referenceId === `campaign-release:${recipientId}:${attempt}`);
    return released ? null : -latest.amountPaise;
  }
  private reserveRecipient(campaign: Campaign, recipient: CampaignRecipient,
    unitCost: number, category: Template['category']): void {
    if (unitCost === 0 || this.reservationPaise(recipient.id) !== null) return;
    const attempt = this.reserveEntries(recipient.id).length + 1;
    this.wallet.debitAmount(campaign.tenantId, campaign.projectId, category, unitCost,
      `Campaign ${campaign.name} reservation for recipient ${recipient.id}`,
      `campaign-reserve:${recipient.id}:${attempt}`);
  }
  private releaseReservation(campaign: Campaign, recipient: CampaignRecipient): void {
    const held = this.reservationPaise(recipient.id);
    if (held === null || held === 0) return;
    const entries = this.reserveEntries(recipient.id);
    const attempt = entries[entries.length - 1].referenceId!.split(':').pop();
    const template = this.store.templates.get(campaign.templateId);
    this.wallet.refundMessage(campaign.tenantId, campaign.projectId,
      template?.category || 'marketing', held,
      `Campaign ${campaign.name} reservation released`,
      `campaign-release:${recipient.id}:${attempt}`);
  }

  createTemplate(tenantId: string, input: { projectId: string; name: string; category: string; language?: string; body: string; status?: string; purpose?: Template['purpose']; paramLabels?: string[] },
    opts: { initialStatus?: Template['status'] } = {}): Template {
    // Server controls template status: a client can never self-approve.
    // API-created templates always start 'pending' (Meta approval via
    // submit/sync moves them); only internal seed code may pass initialStatus.
    const project = this.contacts.getProject(tenantId, input.projectId);
    if (typeof input.name !== 'string' || !input.name.trim()
      || typeof input.body !== 'string' || !input.body.trim()) {
      throw badRequest('Template name and body are required');
    }
    if (!['utility', 'marketing', 'authentication'].includes(input.category)) throw badRequest('Template category must be utility, marketing or authentication');
    // Purpose is server-controlled: confirmation/reminder/review/offer are
    // reserved for the provisioned pack (booking flow auto-sends them), so
    // a client template can never hijack a booking slot. Same for the
    // pack template names (provision would backfill purpose onto them).
    if (input.purpose !== undefined && input.purpose !== 'custom') {
      throw badRequest('purpose is set by Akspira for pack templates; custom templates cannot claim a reserved purpose');
    }
    if (RESERVED_TEMPLATE_NAMES.includes(input.name.trim())) {
      throw badRequest(`Template name "${input.name.trim()}" is reserved for the Akspira template pack`);
    }
    const language = input.language === undefined ? 'en' : input.language;
    if (typeof language !== 'string' || !TEMPLATE_LANGUAGE_RE.test(language)) {
      throw badRequest('language must be a Meta language code like en, ta or en_US');
    }
    // Placeholders must be {{1}}..{{n}} with no gaps, and paramLabels (when
    // given) must line up 1:1 — a mismatch previously rendered raw {{n}}
    // placeholders to customers.
    const placeholders = [...input.body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
    const paramCount = placeholders.length ? Math.max(...placeholders) : 0;
    if (placeholders.some((n) => n < 1)
      || new Set(placeholders).size !== paramCount) {
      throw badRequest('Template variables must be {{1}}, {{2}}, ... with no gaps');
    }
    let paramLabels: string[] = [];
    if (input.paramLabels !== undefined) {
      if (!Array.isArray(input.paramLabels)
        || input.paramLabels.some((l) => typeof l !== 'string' || !l.trim())) {
        throw badRequest('paramLabels must be an array of non-empty strings');
      }
      if (input.paramLabels.length !== paramCount) {
        throw badRequest(`paramLabels has ${input.paramLabels.length} label(s) but the body uses ${paramCount} variable(s)`);
      }
      paramLabels = input.paramLabels.map((l) => l.trim().slice(0, 60));
    }
    // Duplicate name+language in the same project is a clean 409 here,
    // not a Postgres unique(project_id, name, language) violation at
    // persist time — that used to roll back the whole write batch and
    // surface as a 503 for an ordinary "already exists" mistake (and
    // leave the duplicate row in memory poisoning later persists).
    // Checked before quota so a duplicate never consumes a template slot.
    const duplicate = [...this.store.templates.values()].some((t) =>
      t.projectId === project.id && t.name === input.name.trim() && t.language === language);
    if (duplicate) {
      throw conflict(
        `Template "${input.name.trim()}" (${language}) already exists in this project. `
        + 'Use the existing template, or create it with a different name or language.');
    }
    this.billing?.assertQuota(tenantId, 'templates');
    const template: Template = {
      id: this.store.id(), tenantId, projectId: project.id, name: input.name.trim(),
      category: input.category as Template['category'], language,
      body: input.body, status: opts.initialStatus ?? 'pending',
      purpose: 'custom',
      paramLabels,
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
    if (!opts.includeCost) {
      // Agents: audience size + cost are owner/admin data (same rule as
      // preview/recipients) — strip the stored fields too, not just the
      // live preview* fields.
      return rows.map((c) => {
        const { recipientCount, costPaise, ...rest } = c;
        void recipientCount; void costPaise;
        return rest;
      });
    }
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
      .filter((r) => ['queued', 'sending', 'sent', 'delivered', 'read', 'mock', 'unknown'].includes(r.status))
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
      sample: optedIn.slice(0,
        Number.isFinite(sampleLimit) ? Math.min(50, Math.max(0, Math.floor(sampleLimit))) : 5)
        .map((contact) => {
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
   *
   * Consent is never manufactured here: the target must ALREADY exist in
   * this project as an opted-in contact. The old waId path auto-created
   * the contact with optedIn=true / optInSource 'test-send-to-self', so
   * typing any arbitrary number fabricated consent for it and made it a
   * permanent campaign-eligible contact. To test on your own number,
   * add it as a contact first (that records the opt-in assertion), then
   * test-send to it.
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
      const waId = this.contacts.normalizeWaId(input.waId);
      contact = this.contacts.findByWaId(campaign.projectId, waId);
      if (!contact || contact.tenantId !== tenantId) {
        throw badRequest(
          'Test-send needs an existing opted-in contact in this project. '
          + 'Add your own number as a contact first (with opt-in), then test-send to it — '
          + 'a test-send cannot create consent for a new number.');
      }
    } else {
      throw badRequest('contactId or waId (your own test number) is required');
    }
    if (!contact.optedIn) {
      throw badRequest(
        'Test contact has not opted in (or has opted out with STOP), so no test message can be sent. '
        + 'Use an existing opted-in contact.');
    }
    this.assertDemoCreditNotSpendable(project);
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
    this.assertDemoCreditNotSpendable(this.contacts.getProject(tenantId, campaign.projectId));
    const existingRecipients = this.recipients(tenantId, campaignId);
    const alreadyQueued = new Set(existingRecipients
      .filter((r) => ['queued', 'sending', 'sent', 'delivered', 'read', 'mock', 'unknown'].includes(r.status))
      .map((r) => r.contactId));
    const queuedRecipients = existingRecipients.filter((r) => r.status === 'queued');
    const audience = this.contacts.listContacts(tenantId, { projectId: campaign.projectId, tag: campaign.audienceTag || undefined })
      .filter((c) => c.optedIn && !alreadyQueued.has(c.id));
    // Empty audience is a layman trap (campaign silently "sent" to nobody):
    // block it. A paused campaign with queued recipients is NOT empty —
    // send-from-paused re-queues them below.
    if (audience.length === 0 && queuedRecipients.length === 0) {
      throw badRequest('Campaign audience is empty: no opted-in contacts match. Add contacts or change the audience tag before sending.');
    }
    const unitCost = this.rates[template.category] ?? 0;
    if (!Number.isInteger(unitCost) || unitCost < 0) {
      throw new AppError(500, 'rate_not_configured', `Message rate for ${template.category} is not configured`);
    }
    const project = this.contacts.getProject(tenantId, campaign.projectId);
    const live = this.sender.isLiveForProject(project);
    const queuedNeedingReserve = live
      ? queuedRecipients.filter((r) => this.reservationPaise(r.id) === null) : [];
    const totalCost = audience.length * unitCost;
    // WA-A5: a live campaign must afford the full reservation (new
    // audience + queued recipients without a hold) before queueing.
    // Mock campaigns keep the would-be-cost affordability check but
    // debit nothing (WA-A2).
    const reserveTotal = live ? (audience.length + queuedNeedingReserve.length) * unitCost : 0;
    // Slice 3: suspended/unpaid cannot campaign; plan quotas checked pre-queue.
    this.billing?.assertCanSend(tenantId);
    if (campaign.status !== 'paused') this.billing?.assertCampaignQuota(tenantId);
    if (live) this.billing?.assertMessageQuota(tenantId, audience.length);
    this.wallet.assertCanAfford(campaign.projectId, live ? reserveTotal : totalCost);

    const now = this.nowFn();
    const scheduleDelay = campaign.scheduledAt
      ? Math.max(0, new Date(campaign.scheduledAt).getTime() - now) : 0;
    campaign.status = scheduleDelay > 0 ? 'scheduled' : 'sending';
    campaign.recipientCount = alreadyQueued.size + audience.length;
    // Honest cost: actual recipient costs so far + live reservation.
    // A mock campaign therefore reports 0, never a fictional spend.
    campaign.costPaise = existingRecipients
      .filter((r) => !queuedRecipients.includes(r))
      .reduce((sum, r) => sum + r.costPaise, 0) + reserveTotal;

    const settings = this.settings?.forProject(project) || null;
    // Resend (paused -> send, or a draft that already has recipient rows
    // from a previous attempt) REUSES the existing recipient row for a
    // contact whose last attempt failed / was skipped / was cancelled.
    // Creating a second row for the same campaign+contact violates the
    // DB unique(campaign_id, contact_id) at persist time and rolls back
    // the whole write batch as a 503, after jobs were already queued.
    // The reused row is reset to queued with fresh params; its id (and
    // therefore any queued job / status webhook pointing at it) is stable.
    const reusableByContact = new Map(existingRecipients
      .filter((r) => ['failed', 'skipped', 'cancelled'].includes(r.status))
      .map((r) => [r.contactId, r]));
    const newRecipients: CampaignRecipient[] = [];
    for (const contact of audience) {
      const params = resolveCampaignParams(template, campaign.params, contact, settings);
      const existing = reusableByContact.get(contact.id);
      if (existing) {
        existing.status = 'queued';
        existing.messageId = null;
        existing.costPaise = 0;
        existing.error = null;
        existing.params = params;
        existing.updatedAt = this.store.now();
        newRecipients.push(existing);
      } else {
        const recipient: CampaignRecipient = {
          id: this.store.id(), tenantId, campaignId, contactId: contact.id,
          messageId: null, status: 'queued', costPaise: 0, error: null,
          params,
          createdAt: this.store.now(), updatedAt: this.store.now(),
        };
        this.store.campaignRecipients.set(recipient.id, recipient);
        newRecipients.push(recipient);
      }
    }
    // WA-A5: debit the reservation synchronously (no await since the
    // affordability check), so a concurrent send cannot drain the
    // balance between check and hold in this process.
    if (live) {
      for (const recipient of [...newRecipients, ...queuedNeedingReserve]) {
        this.reserveRecipient(campaign, recipient, unitCost, template.category);
      }
    }
    // WA-A15: re-check pause/cancel before queueing EACH recipient — a
    // pause/cancel landing mid-loop stops further queueing. Paused
    // recipients stay queued with their hold (resume re-queues them);
    // cancelled recipients were already released by cancelCampaign.
    let queuedCount = 0;
    const stopped = () => ['paused', 'cancelled'].includes(campaign.status);
    for (const recipient of [...newRecipients, ...queuedRecipients]) {
      if (stopped()) break;
      await this.queue.add('campaign.send',
        { tenantId, campaignId, recipientId: recipient.id, contactId: recipient.contactId, templateId: template.id },
        { delayMs: scheduleDelay + this.bucket.reserve(tenantId), attempts: 3, backoffBaseMs: 1000, jobId: recipient.id });
      queuedCount += 1;
    }
    this.store.auditLog(tenantId, 'system', 'campaign.queued',
      `${campaign.name}: ${audience.length} new + ${queuedRecipients.length} re-queued recipients (${queuedCount} jobs queued), ${live ? reserveTotal : 0} paise reserved, scheduleDelay ${scheduleDelay}ms`);
    // In-memory immediate jobs run async; give them a tick so callers/tests
    // observing right after send see final state for small audiences.
    if (scheduleDelay === 0 && !stopped()) {
      await this.drainInline(campaignId);
    }
    return campaign;
  }

  /** Ms until the campaign's scheduled time (0 when due/unscheduled). */
  private scheduleDelayMs(campaign: Campaign): number {
    if (!campaign.scheduledAt) return 0;
    const at = new Date(campaign.scheduledAt).getTime();
    return Number.isFinite(at) ? Math.max(0, at - this.nowFn()) : 0;
  }

  /** Wait briefly for inline (in-memory) recipient jobs to settle. No-op for delayed/BullMQ. */
  private async drainInline(campaignId: string, timeoutMs = 2000): Promise<void> {
    const start = Date.now();
    for (;;) {
      const campaign = this.store.campaigns.get(campaignId);
      if (campaign && ['paused', 'cancelled'].includes(campaign.status)) break;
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
    if (recips.length && recips.every((r) => ['sent', 'delivered', 'read', 'failed', 'skipped', 'cancelled', 'mock', 'unknown'].includes(r.status))) {
      campaign.status = recips.some((r) => ['sent', 'delivered', 'read', 'mock', 'unknown'].includes(r.status)) ? 'sent' : 'failed';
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
      this.releaseReservation(campaign, recipient);
      recipient.status = 'failed'; recipient.error = 'Tenant mismatch on campaign job';
      recipient.updatedAt = this.store.now(); this.refreshCampaignStatus(campaign.id); return;
    }
    if (campaign.status === 'cancelled') {
      this.releaseReservation(campaign, recipient);
      recipient.status = 'cancelled'; recipient.updatedAt = this.store.now(); return;
    }
    if (campaign.status === 'paused') return; // stays queued; resume re-queues
    if (recipient.status !== 'queued') return; // idempotent: duplicate job delivery
    if (campaign.status === 'scheduled') {
      const delay = this.scheduleDelayMs(campaign);
      if (delay > 0) {
        // Early/duplicate job: never send before the scheduled time.
        // Re-queue for the remaining delay so the recipient is not lost.
        await this.queue.add('campaign.send',
          { tenantId: recipient.tenantId, campaignId: campaign.id, recipientId: recipient.id, contactId: recipient.contactId, templateId: campaign.templateId },
          { delayMs: delay, attempts: 3, backoffBaseMs: 1000, jobId: recipient.id });
        return;
      }
      campaign.status = 'sending'; // scheduled time arrived
    }
    const contact = this.store.contacts.get(recipient.contactId);
    const template = this.store.templates.get(campaign.templateId);
    if (!contact || !template
      || contact.tenantId !== recipient.tenantId || contact.projectId !== campaign.projectId
      || template.tenantId !== recipient.tenantId || template.projectId !== campaign.projectId) {
      this.releaseReservation(campaign, recipient);
      recipient.status = 'failed'; recipient.error = 'Contact or template missing';
      recipient.updatedAt = this.store.now(); this.refreshCampaignStatus(campaign.id); return;
    }
    if (!contact.optedIn) {
      this.releaseReservation(campaign, recipient);
      recipient.status = 'skipped'; recipient.error = 'Opted out before send';
      recipient.updatedAt = this.store.now(); this.refreshCampaignStatus(campaign.id); return;
    }
    // Worker-side demo-credit guard: a job queued while mock must not
    // spend demo credit if the project was connected in the meantime.
    // Terminal failure (not a queue retry): retrying cannot fix this.
    const project = this.store.projects.get(campaign.projectId);
    try {
      if (project) this.assertDemoCreditNotSpendable(project);
    } catch (e) {
      this.releaseReservation(campaign, recipient);
      recipient.status = 'failed';
      recipient.error = e instanceof Error ? e.message : String(e);
      recipient.updatedAt = this.store.now(); this.refreshCampaignStatus(campaign.id); return;
    }
    recipient.status = 'sending'; recipient.updatedAt = this.store.now();
    try {
      const params = recipient.params?.length
        ? recipient.params
        : resolveCampaignParams(template, campaign.params, contact,
          this.settings ? this.settings.get(campaign.tenantId, campaign.projectId) : null);
      recipient.params = params;
      const held = this.reservationPaise(recipient.id);
      const result = await this.sender.sendTemplate(contact, template, undefined, params,
        held !== null ? { prepaidPaise: held } : {});
      // WA-A2: mock completion is 'mock' at zero cost; a hold taken
      // while live is released if the project is mock by send time.
      if (result.mock) this.releaseReservation(campaign, recipient);
      recipient.status = result.mock ? 'mock' : 'sent';
      recipient.messageId = result.message.id;
      recipient.costPaise = result.costPaise;
      recipient.error = null;
    } catch (e) {
      recipient.error = e instanceof Error ? e.message : String(e);
      if (e instanceof AppError && e.code === 'meta_unknown') {
        // WA-A6: Meta may have accepted it. Keep the debit/hold, mark
        // unknown for manual reconcile, never auto-retry.
        recipient.status = 'unknown';
        recipient.messageId = (e as AppError & { messageRecord?: { id?: string } }).messageRecord?.id ?? null;
        recipient.costPaise = this.reservationPaise(recipient.id)
          ?? (this.rates[template.category] ?? 0);
      } else if (e instanceof AppError && e.code === 'meta_retryable') {
        // Definite not-sent (e.g. 429): hold stays for the queue retry.
        recipient.status = 'queued'; recipient.updatedAt = this.store.now();
        throw e; // queue retry/backoff handles it
      } else {
        this.releaseReservation(campaign, recipient);
        recipient.status = 'failed';
      }
    }
    recipient.updatedAt = this.store.now();
    this.refreshCampaignStatus(campaign.id);
  }

  /** Retry one failed/skipped campaign recipient (admin action, re-queued). */
  async retryRecipient(tenantId: string, campaignId: string, recipientId: string, actor: string) {
    this.billing?.assertCanSend(tenantId);
    const campaign = this.getCampaign(tenantId, campaignId);
    this.assertDemoCreditNotSpendable(this.contacts.getProject(tenantId, campaign.projectId));
    const recipient = this.store.campaignRecipients.get(recipientId);
    if (!recipient || recipient.tenantId !== tenantId || recipient.campaignId !== campaignId) {
      throw notFound('Campaign recipient not found');
    }
    if (campaign.status === 'cancelled' || recipient.status === 'cancelled') {
      throw badRequest('Campaign is cancelled; its recipients cannot be retried. Create a new campaign instead.');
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
    // WA-A5/A6: unknown recipients never reach here (status guard
    // above); a live retry re-reserves before queueing, and an
    // insufficient balance leaves the recipient untouched.
    const template = this.getTemplate(tenantId, campaign.templateId);
    const project = this.contacts.getProject(tenantId, campaign.projectId);
    if (this.sender.isLiveForProject(project)) {
      this.reserveRecipient(campaign, recipient, this.rates[template.category] ?? 0, template.category);
    }
    recipient.status = 'queued'; recipient.error = null; recipient.messageId = null;
    recipient.costPaise = 0; recipient.updatedAt = this.store.now();
    if (['sent', 'failed', 'draft'].includes(campaign.status)) campaign.status = 'sending';
    this.store.auditLog(tenantId, actor, 'campaign.recipient_retried', `${campaign.name} -> ${contact.waId}`);
    if (campaign.status === 'paused') return recipient; // resume re-queues it
    const scheduleDelay = this.scheduleDelayMs(campaign);
    await this.queue.add('campaign.send',
      { tenantId, campaignId, recipientId: recipient.id, contactId: contact.id, templateId: campaign.templateId },
      { delayMs: scheduleDelay + this.bucket.reserve(tenantId), attempts: 3, backoffBaseMs: 1000, jobId: recipient.id });
    if (scheduleDelay === 0) await this.drainInline(campaignId);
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
    this.assertDemoCreditNotSpendable(this.contacts.getProject(tenantId, campaign.projectId));
    // A scheduled campaign paused before its time resumes AS scheduled:
    // recipients re-queue with the remaining schedule delay, never
    // immediately (previously resume sent a future campaign at once).
    const scheduleDelay = this.scheduleDelayMs(campaign);
    const queued = this.recipients(tenantId, campaignId).filter((r) => r.status === 'queued');
    // WA-A5: top up holds for queued recipients that lack one (queued
    // while mock / legacy) before resuming; failure leaves it paused.
    const template = this.getTemplate(tenantId, campaign.templateId);
    const project = this.contacts.getProject(tenantId, campaign.projectId);
    if (this.sender.isLiveForProject(project)) {
      const unitCost = this.rates[template.category] ?? 0;
      const needing = queued.filter((r) => this.reservationPaise(r.id) === null);
      this.wallet.assertCanAfford(campaign.projectId, needing.length * unitCost);
      for (const recipient of needing) this.reserveRecipient(campaign, recipient, unitCost, template.category);
    }
    campaign.status = scheduleDelay > 0 ? 'scheduled' : 'sending';
    const stopped = () => ['paused', 'cancelled'].includes(campaign.status);
    for (const recipient of queued) {
      if (stopped()) break; // WA-A15: pause/cancel mid-resume stops queueing
      await this.queue.add('campaign.send',
        { tenantId, campaignId, recipientId: recipient.id, contactId: recipient.contactId, templateId: campaign.templateId },
        { delayMs: scheduleDelay + this.bucket.reserve(tenantId), attempts: 3, backoffBaseMs: 1000, jobId: recipient.id });
    }
    if (scheduleDelay === 0 && !stopped()) await this.drainInline(campaignId);
    return campaign;
  }

  cancelCampaign(tenantId: string, campaignId: string): Campaign {
    const campaign = this.getCampaign(tenantId, campaignId);
    if (['sent', 'cancelled', 'failed'].includes(campaign.status)) {
      throw badRequest(`Campaign is already ${campaign.status}`);
    }
    campaign.status = 'cancelled';
    for (const r of this.recipients(tenantId, campaignId)) {
      if (r.status === 'queued') {
        this.releaseReservation(campaign, r); // WA-A5: hold released on cancel
        r.status = 'cancelled'; r.updatedAt = this.store.now();
      }
    }
    this.store.auditLog(tenantId, 'system', 'campaign.cancelled', campaign.name);
    return campaign;
  }
}
