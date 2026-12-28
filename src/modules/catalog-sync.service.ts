import type { Store } from '../store/store.ts';
import type { Product } from '../store/types.ts';
import { AppError, badRequest } from '../core/errors.ts';
import type { ContactsService } from './contacts.service.ts';
import type { MetaSendService } from './meta-send.service.ts';
import { buildCatalogItemRequest, MetaApiError } from './meta-client.ts';

/**
 * Meta Catalog API sync (Stage 4): push local products to the project's
 * Meta catalogue via batch items, pull Meta-side items to reconcile status.
 * Mock/unconfigured projects fail clearly (no fake "synced"). Per-product
 * sync state is stored on the product row for the UI/report.
 */
export const CATALOG_BATCH_CHUNK = 100;

export interface CatalogSyncReport {
  projectId: string;
  catalogId: string | null;
  total: number;
  byStatus: Record<string, number>;
  lastSyncedAt: string | null;
  products: Array<{
    id: string; retailerId: string; name: string; active: boolean;
    catalogSyncStatus: string; catalogSyncedAt: string | null; catalogSyncError: string | null;
  }>;
}

export class CatalogSyncService {
  store: Store;
  contacts: ContactsService;
  sender: MetaSendService;
  constructor(store: Store, contacts: ContactsService, sender: MetaSendService) {
    this.store = store; this.contacts = contacts; this.sender = sender;
  }

  private clientOrThrow(tenantId: string, projectId: string) {
    const project = this.contacts.getProject(tenantId, projectId);
    if (!project.catalogId) {
      throw badRequest('Project has no catalogId configured (set it in onboarding/settings first)');
    }
    const client = this.sender.clientFor(project);
    if (!client) {
      throw new AppError(422, 'meta_not_connected',
        'Meta is not connected for this project (mock mode) — connect WhatsApp first, then sync the catalogue');
    }
    return { project, client };
  }

  private projectProducts(tenantId: string, projectId: string): Product[] {
    return [...this.store.products.values()]
      .filter((p) => p.tenantId === tenantId && p.projectId === projectId && !p.deletedAt)
      .sort((a, b) => a.retailerId.localeCompare(b.retailerId));
  }

  /** Push all local products (active = UPDATE, inactive = DELETE) in chunks. */
  async pushToMeta(tenantId: string, projectId: string, actor: string) {
    const { project, client } = this.clientOrThrow(tenantId, projectId);
    const products = this.projectProducts(tenantId, projectId);
    if (!products.length) throw badRequest('No products to sync — add products first');
    const handles: string[] = [];
    let pushed = 0;
    for (let i = 0; i < products.length; i += CATALOG_BATCH_CHUNK) {
      const chunk = products.slice(i, i + CATALOG_BATCH_CHUNK);
      for (const p of chunk) { p.catalogSyncStatus = 'pending'; p.catalogSyncError = null; }
      try {
        const r = await client.pushCatalogItems(project.catalogId!, chunk.map(buildCatalogItemRequest));
        handles.push(...r.handles);
        const now = this.store.now();
        for (const p of chunk) {
          p.catalogSyncStatus = 'synced'; p.catalogSyncedAt = now; p.catalogSyncError = null;
        }
        pushed += chunk.length;
      } catch (e) {
        const message = e instanceof MetaApiError ? `${e.kind}: ${e.message}` : (e instanceof Error ? e.message : 'Catalog sync failed');
        for (const p of chunk) { p.catalogSyncStatus = 'error'; p.catalogSyncError = message; }
        this.store.auditLog(tenantId, actor, 'catalog.sync_failed', `${projectId} ${message}`);
        throw e instanceof MetaApiError
          ? new AppError(e.retryable ? 502 : 422, `meta_${e.kind}`, e.message)
          : e;
      }
    }
    this.store.auditLog(tenantId, actor, 'catalog.synced', `${projectId} pushed=${pushed} handles=${handles.length}`);
    return { projectId, catalogId: project.catalogId, pushed, handles, report: this.syncReport(tenantId, projectId) };
  }

  /**
   * Pull Meta-side catalogue items and reconcile: local products missing on
   * Meta are flagged missing_on_meta; Meta-only retailer ids are reported
   * as extraOnMeta (never auto-imported/deleted — owner decides).
   */
  async pullFromMeta(tenantId: string, projectId: string, actor: string) {
    const { project, client } = this.clientOrThrow(tenantId, projectId);
    const remote = await client.listCatalogItems(project.catalogId!);
    const remoteIds = new Set(remote.map((r) => r.retailerId));
    const local = this.projectProducts(tenantId, projectId);
    const localIds = new Set(local.map((p) => p.retailerId));
    const now = this.store.now();
    for (const p of local) {
      if (!p.active) continue;
      if (remoteIds.has(p.retailerId)) {
        p.catalogSyncStatus = 'synced'; p.catalogSyncedAt = now; p.catalogSyncError = null;
      } else {
        p.catalogSyncStatus = 'missing_on_meta';
        p.catalogSyncError = 'Not found in Meta catalogue — push to sync';
      }
    }
    const extraOnMeta = remote.filter((r) => !localIds.has(r.retailerId)).map((r) => r.retailerId);
    this.store.auditLog(tenantId, actor, 'catalog.pulled',
      `${projectId} remote=${remote.length} extraOnMeta=${extraOnMeta.length}`);
    return {
      projectId, catalogId: project.catalogId, remoteCount: remote.length,
      extraOnMeta, report: this.syncReport(tenantId, projectId),
    };
  }

  /** Batch status passthrough for a handle returned by push. */
  async batchStatus(tenantId: string, projectId: string, handle: string) {
    const { project, client } = this.clientOrThrow(tenantId, projectId);
    if (!handle?.trim()) throw badRequest('handle is required');
    return client.catalogBatchStatus(project.catalogId!, handle.trim());
  }

  syncReport(tenantId: string, projectId: string): CatalogSyncReport {
    const project = this.contacts.getProject(tenantId, projectId);
    const products = this.projectProducts(tenantId, projectId);
    const byStatus: Record<string, number> = {};
    let lastSyncedAt: string | null = null;
    for (const p of products) {
      const s = p.catalogSyncStatus || 'never';
      byStatus[s] = (byStatus[s] || 0) + 1;
      if (p.catalogSyncedAt && (!lastSyncedAt || p.catalogSyncedAt > lastSyncedAt)) lastSyncedAt = p.catalogSyncedAt;
    }
    return {
      projectId, catalogId: project.catalogId || null,
      total: products.length, byStatus, lastSyncedAt,
      products: products.map((p) => ({
        id: p.id, retailerId: p.retailerId, name: p.name, active: p.active,
        catalogSyncStatus: p.catalogSyncStatus || 'never',
        catalogSyncedAt: p.catalogSyncedAt || null,
        catalogSyncError: p.catalogSyncError || null,
      })),
    };
  }
}
