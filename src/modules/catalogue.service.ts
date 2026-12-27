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
export class CatalogueService {
  store: Store;
  contacts: ContactsService;
  constructor(store: Store, contacts: ContactsService) {
    this.store = store; this.contacts = contacts;
  }

  listProducts(tenantId: string, projectId?: string): Product[] {
    return [...this.store.products.values()]
      .filter((p) => p.tenantId === tenantId && (!projectId || p.projectId === projectId))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  getProduct(tenantId: string, productId: string): Product {
    const p = this.store.products.get(productId);
    if (!p || p.tenantId !== tenantId) throw notFound('Product not found');
    return p;
  }

  createProduct(tenantId: string, input: {
    projectId: string; retailerId: string; name: string; description?: string;
    pricePaise?: number; currency?: string; imageUrl?: string;
    availability?: string;
  }): Product {
    const project = this.contacts.getProject(tenantId, input.projectId);
    const retailerId = (input.retailerId || '').trim();
    if (!retailerId) throw badRequest('retailerId (SKU) is required');
    if (!input.name?.trim()) throw badRequest('Product name is required');
    const pricePaise = Number(input.pricePaise ?? 0);
    if (!Number.isInteger(pricePaise) || pricePaise < 0) throw badRequest('pricePaise must be a non-negative integer');
    if (input.imageUrl && !/^https:\/\//.test(input.imageUrl)) throw badRequest('imageUrl must be an https URL');
    const dup = [...this.store.products.values()]
      .find((p) => p.projectId === project.id && p.retailerId === retailerId);
    if (dup) throw conflict(`Product with retailerId ${retailerId} already exists in this project`);
    const now = this.store.now();
    const product: Product = {
      id: this.store.id(), tenantId, projectId: project.id, retailerId,
      name: input.name.trim(), description: (input.description || '').trim(),
      pricePaise, currency: (input.currency || 'INR').toUpperCase(),
      imageUrl: input.imageUrl || null,
      availability: input.availability === 'out of stock' ? 'out of stock' : 'in stock',
      active: true, createdAt: now, updatedAt: now,
    };
    this.store.products.set(product.id, product);
    return product;
  }

  updateProduct(tenantId: string, productId: string, patch: Partial<{
    name: string; description: string; pricePaise: number; imageUrl: string | null;
    availability: string; active: boolean;
  }>): Product {
    const p = this.getProduct(tenantId, productId);
    if (patch.name !== undefined) {
      if (!patch.name.trim()) throw badRequest('Product name is required');
      p.name = patch.name.trim();
    }
    if (patch.description !== undefined) p.description = patch.description.trim();
    if (patch.pricePaise !== undefined) {
      if (!Number.isInteger(patch.pricePaise) || patch.pricePaise < 0) throw badRequest('pricePaise must be a non-negative integer');
      p.pricePaise = patch.pricePaise;
    }
    if (patch.imageUrl !== undefined) {
      if (patch.imageUrl && !/^https:\/\//.test(patch.imageUrl)) throw badRequest('imageUrl must be an https URL');
      p.imageUrl = patch.imageUrl;
    }
    if (patch.availability !== undefined) p.availability = patch.availability === 'out of stock' ? 'out of stock' : 'in stock';
    if (patch.active !== undefined) p.active = Boolean(patch.active);
    p.updatedAt = this.store.now();
    return p;
  }

  /** Meta catalogue message payload for selected products (active only). */
  cataloguePayload(tenantId: string, projectId: string, to: string, body: string, productIds: string[] = []) {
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
