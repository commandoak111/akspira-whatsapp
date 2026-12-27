import type { Store } from '../store/store.ts';
import type { Template } from '../store/types.ts';
import { badRequest } from '../core/errors.ts';
import type { ContactsService } from './contacts.service.ts';
import type { MetaSendService } from './meta-send.service.ts';
import { mapTemplateStatus, type MetaTemplate } from './meta-client.ts';

/**
 * Template sync with Meta: pull WABA templates -> upsert local by
 * tenant+project+name+language; push a local draft -> Meta create (pending).
 * Uses MetaSendService.clientFor(project) so mock mode (no token) fails
 * clearly instead of pretending to sync. Tests inject a fake-fetch client.
 */
export class TemplateSyncService {
  store: Store;
  contacts: ContactsService;
  sender: MetaSendService;
  constructor(store: Store, contacts: ContactsService, sender: MetaSendService) {
    this.store = store; this.contacts = contacts; this.sender = sender;
  }

  private clientOrThrow(tenantId: string, projectId: string) {
    const project = this.contacts.getProject(tenantId, projectId);
    const client = this.sender.clientFor(project);
    if (!client) {
      throw badRequest('Meta not connected for this project (set phoneNumberId + token, or META_ACCESS_TOKEN). Mock mode cannot sync templates.');
    }
    if (!project.wabaId) throw badRequest('Project has no wabaId; set it before template sync');
    return { project, client };
  }

  /** Upsert one Meta template into local store. Pure-ish + tested via syncFromMeta list. */
  upsert(tenantId: string, projectId: string, meta: MetaTemplate): { template: Template; created: boolean } {
    const category = (['utility', 'marketing', 'authentication'].includes(meta.category)
      ? meta.category : 'utility') as Template['category'];
    const existing = [...this.store.templates.values()].find((t) =>
      t.tenantId === tenantId && t.projectId === projectId &&
      t.name === meta.name && t.language === meta.language);
    if (existing) {
      existing.category = category;
      existing.body = meta.body || existing.body;
      existing.status = mapTemplateStatus(meta.status);
      return { template: existing, created: false };
    }
    const template: Template = {
      id: this.store.id(), tenantId, projectId, name: meta.name, category,
      language: meta.language, body: meta.body, status: mapTemplateStatus(meta.status),
      createdAt: this.store.now(),
    };
    this.store.templates.set(template.id, template);
    return { template, created: true };
  }

  async syncFromMeta(tenantId: string, projectId: string) {
    const { client } = this.clientOrThrow(tenantId, projectId);
    const remote = await client.listTemplates();
    let created = 0; let updated = 0;
    const templates: Template[] = [];
    for (const meta of remote) {
      if (!meta.name) continue;
      const r = this.upsert(tenantId, projectId, meta);
      if (r.created) created += 1; else updated += 1;
      templates.push(r.template);
    }
    this.store.auditLog(tenantId, 'system', 'templates.synced', `${created} created, ${updated} updated`);
    return { created, updated, total: templates.length, templates };
  }

  async submitToMeta(tenantId: string, templateId: string) {
    const template = this.store.templates.get(templateId);
    if (!template || template.tenantId !== tenantId) throw badRequest('Template not found');
    const { client } = this.clientOrThrow(tenantId, template.projectId);
    const result = await client.createTemplate({
      name: template.name, category: template.category,
      language: template.language, body: template.body,
    });
    template.status = mapTemplateStatus(result.status);
    // Fresh submission => a future APPROVED webhook is legit, not a
    // replay: clear this template's template-status replay keys.
    for (const key of [...this.store.processedMetaMessageIds]) {
      if (key.startsWith(`tplstatus:${template.id}:`)) this.store.processedMetaMessageIds.delete(key);
    }
    if (result.id) template.metaTemplateId = result.id;
    template.updatedAt = this.store.now();
    this.store.auditLog(tenantId, 'system', 'template.submitted', `${template.name} -> ${template.status}`);
    return { template, metaId: result.id, metaStatus: result.status };
  }
}
