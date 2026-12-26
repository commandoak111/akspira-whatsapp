import type { Store } from '../store/store.ts';
import type { Campaign, Template } from '../store/types.ts';
import { badRequest, notFound } from '../core/errors.ts';
import type { ContactsService } from './contacts.service.ts';
import type { MetaSendService } from './meta-send.service.ts';
import type { WalletService } from './wallet.service.ts';
import type { JobQueue } from './queue.service.ts';

export class CampaignsService {
  store: Store;
  contacts: ContactsService;
  sender: MetaSendService;
  wallet: WalletService;
  queue: JobQueue;
  rates: Record<string, number>;
  constructor(store: Store, contacts: ContactsService, sender: MetaSendService, wallet: WalletService, queue: JobQueue, rates: Record<string, number>) {
    this.store = store; this.contacts = contacts; this.sender = sender;
    this.wallet = wallet; this.queue = queue; this.rates = rates;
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

  createCampaign(tenantId: string, input: { projectId: string; templateId: string; name: string; audienceTag?: string }): Campaign {
    const project = this.contacts.getProject(tenantId, input.projectId);
    const template = this.getTemplate(tenantId, input.templateId);
    if (template.projectId !== project.id) throw badRequest('Template does not belong to this project');
    const campaign: Campaign = {
      id: this.store.id(), tenantId, projectId: project.id, templateId: template.id,
      name: input.name?.trim() || 'Untitled campaign', audienceTag: input.audienceTag || null,
      status: 'draft', recipientCount: 0, costPaise: 0, scheduledAt: null, createdAt: this.store.now(),
    };
    this.store.campaigns.set(campaign.id, campaign);
    return campaign;
  }

  listCampaigns(tenantId: string): Campaign[] {
    return [...this.store.campaigns.values()].filter((c) => c.tenantId === tenantId);
  }

  /** Opted-in audience only. Total cost checked against wallet BEFORE first send. */
  async sendCampaign(tenantId: string, campaignId: string) {
    const campaign = this.store.campaigns.get(campaignId);
    if (!campaign || campaign.tenantId !== tenantId) throw notFound('Campaign not found');
    const template = this.getTemplate(tenantId, campaign.templateId);
    const audience = this.contacts.listContacts(tenantId, { projectId: campaign.projectId, tag: campaign.audienceTag || undefined })
      .filter((c) => c.optedIn);
    const totalCost = audience.length * (this.rates[template.category] ?? 0);
    this.wallet.assertCanAfford(campaign.projectId, totalCost);
    campaign.status = 'queued';
    let sent = 0;
    for (const contact of audience) {
      // Stage 2: BullMQ worker with Meta rate limiting; Stage 1 queues then sends inline via mock.
      await this.queue.add('campaign.send', { tenantId, campaignId, contactId: contact.id, templateId: template.id });
      this.sender.sendTemplate(contact, template);
      sent += 1;
    }
    campaign.status = 'sent';
    campaign.recipientCount = sent;
    campaign.costPaise = totalCost;
    this.store.auditLog(tenantId, 'system', 'campaign.sent', `${campaign.name}: ${sent} recipients, ${totalCost} paise`);
    return campaign;
  }
}
