import type { Store } from '../store/store.ts';
import type { Product } from '../store/types.ts';
import { badRequest, conflict, notFound } from '../core/errors.ts';
import type { ContactsService } from './contacts.service.ts';
import { buildCataloguePayload } from './meta-client.ts';

/**
 * Catalogue basics (Stage 3): tenant-scoped product CRUD + catalogue message
 * payload. Products mirror a Meta Commerce catalogue via retailer_id; pushing
 * items to Meta Catalog API (batch upload) is a later step — the message
 * payload here is ready for sendCatalogue once catalogId is configured.
 */
/** Field caps: unbounded strings / absurd prices must be a 400, never stored. */
export const MAX_PRODUCT_PRICE_PAISE = 1_000_000_000; // Rs.1 crore
export const MAX_PRODUCT_NAME = 200;
export const MAX_PRODUCT_RETAILER_ID = 100;
export const MAX_PRODUCT_DESCRIPTION = 2000;
export const MAX_PRODUCT_IMAGE_URL = 2048;

function assertPricePaise(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value)
    || value < 0 || value > MAX_PRODUCT_PRICE_PAISE) {
    throw badRequest(`pricePaise must be an integer between 0 and ${MAX_PRODUCT_PRICE_PAISE} (Rs.1 crore)`);
  }
  return value;
}
function assertCapped(value: string, field: string, max: number): string {
  const trimmed = value.trim();
  if (trimmed.length > max) throw badRequest(`${field} must be at most ${max} characters`);
  return trimmed;
}

export class CatalogueService {
  store: Store;
  contacts: ContactsService;
  constructor(store: Store, contacts: ContactsService) {
    this.store = store; this.contacts = contacts;
  }

  listProducts(tenantId: string, projectId?: string): Product[] {
    return [...this.store.products.values()]
      .filter((p) => p.tenantId === tenantId && !p.deletedAt
        && (!projectId || p.projectId === projectId))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  getProduct(tenantId: string, productId: string): Product {
    const p = this.store.products.get(productId);
    if (!p || p.tenantId !== tenantId || p.deletedAt) throw notFound('Product not found');
    return p;
  }

  createProduct(tenantId: string, input: {
    projectId: string; retailerId: string; name: string; description?: string;
    pricePaise?: number; currency?: string; imageUrl?: string;
    availability?: string; active?: boolean;
  }): Product {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw badRequest('product must be an object');
    }
    if (typeof input.projectId !== 'string' || !input.projectId.trim()) {
      throw badRequest('projectId must be a string');
    }
    const project = this.contacts.getProject(tenantId, input.projectId);
    if (typeof input.retailerId !== 'string' || !input.retailerId.trim()) {
      throw badRequest('retailerId (SKU) is required');
    }
    const retailerId = assertCapped(input.retailerId, 'retailerId', MAX_PRODUCT_RETAILER_ID);
    if (typeof input.name !== 'string' || !input.name.trim()) throw badRequest('Product name is required');
    const name = assertCapped(input.name, 'name', MAX_PRODUCT_NAME);
    if (input.description !== undefined && input.description !== null
      && typeof input.description !== 'string') throw badRequest('description must be a string');
    const description = assertCapped(input.description || '', 'description', MAX_PRODUCT_DESCRIPTION);
    const pricePaise = assertPricePaise(input.pricePaise === undefined ? 0 : input.pricePaise);
    if (input.currency !== undefined && input.currency !== null
      && (typeof input.currency !== 'string' || !/^[A-Za-z]{3}$/.test(input.currency.trim()))) {
      throw badRequest('currency must be a 3-letter code like INR');
    }
    if (input.imageUrl !== undefined && input.imageUrl !== null
      && (typeof input.imageUrl !== 'string' || input.imageUrl.length > MAX_PRODUCT_IMAGE_URL
        || !/^https:\/\//.test(input.imageUrl))) {
      throw badRequest(`imageUrl must be an https URL of at most ${MAX_PRODUCT_IMAGE_URL} characters`);
    }
    if (input.availability !== undefined
      && !['in stock', 'out of stock'].includes(input.availability)) {
      throw badRequest("availability must be 'in stock' or 'out of stock'");
    }
    if (input.active !== undefined && typeof input.active !== 'boolean') {
      throw badRequest('active must be a boolean');
    }
    // Soft-deleted rows do not block re-creating the SKU (migration 011
    // partial unique index matches this rule in Postgres).
    const dup = [...this.store.products.values()]
      .find((p) => p.projectId === project.id && p.retailerId === retailerId && !p.deletedAt);
    if (dup) throw conflict(`Product with retailerId ${retailerId} already exists in this project`);
    const now = this.store.now();
    const product: Product = {
      id: this.store.id(), tenantId, projectId: project.id, retailerId,
      name, description,
      pricePaise, currency: (input.currency || 'INR').trim().toUpperCase(),
      imageUrl: input.imageUrl || null,
      availability: input.availability === 'out of stock' ? 'out of stock' : 'in stock',
      active: input.active !== false, createdAt: now, updatedAt: now,
    };
    this.store.products.set(product.id, product);
    return product;
  }

  updateProduct(tenantId: string, productId: string, patch: Partial<{
    name: string; description: string; pricePaise: number; imageUrl: string | null;
    availability: string; active: boolean;
  }>): Product {
    const p = this.getProduct(tenantId, productId);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw badRequest('product patch must be an object');
    }
    // Atomic PATCH + strict types: validate every field into `next`
    // before touching the stored row ("false"/0/null are not booleans,
    // any unknown availability string must not silently become
    // 'in stock', and a half-valid patch saves nothing).
    const next: Product = { ...p };
    if (patch.name !== undefined) {
      if (typeof patch.name !== 'string' || !patch.name.trim()) {
        throw badRequest('Product name is required');
      }
      next.name = assertCapped(patch.name, 'name', MAX_PRODUCT_NAME);
    }
    if (patch.description !== undefined) {
      if (typeof patch.description !== 'string') throw badRequest('description must be a string');
      next.description = assertCapped(patch.description, 'description', MAX_PRODUCT_DESCRIPTION);
    }
    if (patch.pricePaise !== undefined) {
      next.pricePaise = assertPricePaise(patch.pricePaise);
    }
    if (patch.imageUrl !== undefined) {
      if (patch.imageUrl !== null
        && (typeof patch.imageUrl !== 'string' || patch.imageUrl.length > MAX_PRODUCT_IMAGE_URL
          || !/^https:\/\//.test(patch.imageUrl))) {
        throw badRequest(`imageUrl must be an https URL of at most ${MAX_PRODUCT_IMAGE_URL} characters, or null`);
      }
      next.imageUrl = patch.imageUrl;
    }
    if (patch.availability !== undefined) {
      if (!['in stock', 'out of stock'].includes(patch.availability)) {
        throw badRequest("availability must be 'in stock' or 'out of stock'");
      }
      next.availability = patch.availability as Product['availability'];
    }
    if (patch.active !== undefined) {
      if (typeof patch.active !== 'boolean') throw badRequest('active must be a boolean');
      next.active = patch.active;
    }
    next.updatedAt = this.store.now();
    Object.assign(p, next);
    return p;
  }

  /**
   * Wave5 soft delete (owner/admin route-gated). The row stays with
   * deletedAt set because pg-sync cannot propagate a hard delete; every
   * read path (list/get/catalogue payload/catalog sync) filters it out,
   * and the SKU can be re-created afterwards. Note: deleting here does
   * not remove the item from Meta — sync pushes inactive=DELETE, so
   * deactivate + sync first if it must disappear from WhatsApp at once.
   */
  deleteProduct(tenantId: string, productId: string, actor = 'system'): Product {
    const p = this.getProduct(tenantId, productId);
    p.deletedAt = this.store.now();
    p.active = false;
    p.updatedAt = p.deletedAt;
    this.store.auditLog(tenantId, actor, 'product.deleted', `${p.name} (${p.retailerId})`);
    return p;
  }

  /**
   * Wave5 catalogue readiness: can this project actually show products in
   * WhatsApp, and what exactly is missing? Read-only; never calls Meta.
   * `ready` = no error-severity issue (catalogue linked, Meta connected,
   * at least one active product). Warnings (no image/description, never
   * synced, out of stock) degrade the catalogue but do not block it.
   */
  readiness(tenantId: string, projectId: string) {
    const project = this.contacts.getProject(tenantId, projectId);
    const products = this.listProducts(tenantId, project.id);
    const active = products.filter((p) => p.active);
    const issues: Array<{
      code: string; severity: 'error' | 'warning'; message: string;
      productId?: string; retailerId?: string;
    }> = [];
    if (!project.catalogId) {
      issues.push({ code: 'catalog_not_linked', severity: 'error',
        message: 'No Meta catalogue linked yet — connect a catalogue ID in Settings before syncing.' });
    }
    if (!project.metaTokenEncrypted) {
      issues.push({ code: 'meta_not_connected', severity: 'error',
        message: 'WhatsApp (Meta) is not connected for this project (mock mode) — connect the number first.' });
    }
    if (products.length === 0) {
      issues.push({ code: 'no_products', severity: 'error',
        message: 'No products yet — add at least one product.' });
    } else if (active.length === 0) {
      issues.push({ code: 'no_active_products', severity: 'error',
        message: 'Every product is inactive — activate at least one so customers see something.' });
    }
    for (const p of active) {
      const at = { productId: p.id, retailerId: p.retailerId };
      if (!p.imageUrl) issues.push({ ...at, code: 'missing_image', severity: 'warning',
        message: `"${p.name}" has no image URL — Meta catalogue items look blank without a photo.` });
      if (!p.description.trim()) issues.push({ ...at, code: 'missing_description', severity: 'warning',
        message: `"${p.name}" has no description.` });
      if (p.availability === 'out of stock') issues.push({ ...at, code: 'out_of_stock', severity: 'warning',
        message: `"${p.name}" is marked out of stock.` });
      const sync = p.catalogSyncStatus || 'never';
      if (sync === 'error') issues.push({ ...at, code: 'sync_error', severity: 'warning',
        message: `"${p.name}" last sync failed${p.catalogSyncError ? `: ${p.catalogSyncError}` : ''}.` });
      else if (sync === 'missing_on_meta') issues.push({ ...at, code: 'missing_on_meta', severity: 'warning',
        message: `"${p.name}" is not in the Meta catalogue yet — push a sync.` });
      else if (sync === 'never') issues.push({ ...at, code: 'never_synced', severity: 'warning',
        message: `"${p.name}" has never been synced to Meta.` });
    }
    return {
      projectId: project.id,
      catalogId: project.catalogId || null,
      metaConnected: Boolean(project.metaTokenEncrypted),
      total: products.length,
      active: active.length,
      inStock: active.filter((p) => p.availability === 'in stock').length,
      synced: active.filter((p) => p.catalogSyncStatus === 'synced').length,
      ready: !issues.some((i) => i.severity === 'error'),
      issues,
    };
  }

  /** Meta catalogue message payload for selected products (active only). */
  cataloguePayload(tenantId: string, projectId: string, to: string, body: string, productIds: string[] = []) {
    if (typeof body !== 'string' || body.length > 1024) {
      throw badRequest('body must be a string of at most 1024 characters');
    }
    if (!Array.isArray(productIds) || productIds.length > 30
      || productIds.some((id) => typeof id !== 'string' || !id.trim())) {
      throw badRequest('productIds must be an array of at most 30 product id strings');
    }
    const project = this.contacts.getProject(tenantId, projectId);
    const selected = productIds.length
      ? productIds.map((id) => this.getProduct(tenantId, id)).filter((p) => p.projectId === project.id && p.active)
      : this.listProducts(tenantId, project.id).filter((p) => p.active);
    if (productIds.length && selected.length !== productIds.length) {
      throw badRequest('Some products are inactive or belong to another project');
    }
    return {
      catalogId: project.catalogId || null,
      retailerIds: selected.map((p) => p.retailerId),
      payload: buildCataloguePayload(to, body, project.catalogId || '', selected.map((p) => p.retailerId)),
    };
  }
}
