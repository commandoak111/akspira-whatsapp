import type { Store } from '../store/store.ts';
import type { Campaign, CampaignRecipient, Template } from '../store/types.ts';
import { AppError, badRequest, notFound } from '../core/errors.ts';
import type { ContactsService } from './contacts.service.ts';
import type { MetaSendService } from './meta-send.service.ts';
import type { WalletService } from './wallet.service.ts';
import { TokenBucket, type JobQueue } from './queue.service.ts';

export interface CampaignsOptions {
  /** Broadcast pacing per tenant. Default 60/min with burst = rate. */
  ratePerMinute?: number;
  nowFn?: () => number;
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
  constructor(
    store: Store, contacts: ContactsService, sender: MetaSendService,
    wallet: WalletService, queue: JobQueue, rates: Record<string, number>,
    opts: CampaignsOptions = {},
  ) {
    this.store = store; this.contacts = contacts; this.sender = sender;
    this.wallet = wallet; this.queue = queue; this.rates = rates;
    const rate = Math.max(1, opts.ratePerMinute ?? 60);
    this.nowFn = opts.nowFn || (() => Date.now());
    this.bucket = new TokenBucket({ capacity: rate, refillPerMinute: rate, nowFn: this.nowFn });
  }

  createTemplate(tenantId: string, input: { projectId: string; name: string; category: string; language?: string; body: string; status?: string }): Template {
    const project = this.contacts.getProject(tenantId, input.projectId);
    if (!input.name?.trim() || !input.body?.trim()) throw badRequest('Template name and body are required');
    if (!['utility', 'marketing', 'authentication'].includes(input.category)) throw badRequest('Template category must be utility, marketing or authentication');
    const template: Template = {
      id: this.store.id(), tenantId, projectId: project.id, name: input.name.trim(),
      category: input.category as Template['category'], language: input.language || 'en',
      body: input.body, status: input.status === 'approved' ? 'approved' : 'pending',
      createdAt: this.store.now(),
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

  createCampaign(tenantId: string, input: { projectId: string; templateId: string; name: string; audienceTag?: string; scheduledAt?: string }): Campaign {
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
    };
    this.store.campaigns.set(campaign.id, campaign);
    return campaign;
  }

  listCampaigns(tenantId: string): Campaign[] {
    return [...this.store.campaigns.values()].filter((c) => c.tenantId === tenantId);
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
    this.wallet.assertCanAfford(campaign.projectId, totalCost);

    const now = this.nowFn();
    const scheduleDelay = campaign.scheduledAt
      ? Math.max(0, new Date(campaign.scheduledAt).getTime() - now) : 0;
    campaign.status = scheduleDelay > 0 ? 'scheduled' : 'sending';
    campaign.recipientCount = alreadyQueued.size + audience.length;
    campaign.costPaise = campaign.recipientCount * unitCost;

    for (const contact of audience) {
      const recipient: CampaignRecipient = {
        id: this.store.id(), tenantId, campaignId, contactId: contact.id,
        messageId: null, status: 'queued', costPaise: 0, error: null,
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
    if (campaign.status === 'cancelled') {
      recipient.status = 'cancelled'; recipient.updatedAt = this.store.now(); return;
    }
    if (campaign.status === 'paused') return; // stays queued; resume re-queues
    if (recipient.status !== 'queued') return; // idempotent: duplicate job delivery
    const contact = this.store.contacts.get(recipient.contactId);
    const template = this.store.templates.get(campaign.templateId);
    if (!contact || !template) {
      recipient.status = 'failed'; recipient.error = 'Contact or template missing';
      recipient.updatedAt = this.store.now(); this.refreshCampaignStatus(campaign.id); return;
    }
    if (!contact.optedIn) {
      recipient.status = 'skipped'; recipient.error = 'Opted out before send';
      recipient.updatedAt = this.store.now(); this.refreshCampaignStatus(campaign.id); return;
    }
    recipient.status = 'sending'; recipient.updatedAt = this.store.now();
    try {
      const result = await this.sender.sendTemplate(contact, template);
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
