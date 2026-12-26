import type { Store } from '../store/store.ts';
import type { Contact, Conversation, Message, Project } from '../store/types.ts';
import { badRequest, notFound } from '../core/errors.ts';

/** Tenant-scoped access helpers. Cross-tenant ids return 404, never data. */
export class ContactsService {
  store: Store;
  constructor(store: Store) { this.store = store; }

  getProject(tenantId: string, projectId: string): Project {
    const p = this.store.projects.get(projectId);
    if (!p || p.tenantId !== tenantId) throw notFound('Project not found');
    return p;
  }

  listProjects(tenantId: string): Project[] {
    return [...this.store.projects.values()].filter((p) => p.tenantId === tenantId);
  }

  createProject(tenantId: string, input: { name: string; package?: string; displayName?: string }): Project {
    if (!input.name?.trim()) throw badRequest('Project name is required');
    const pkg = ['starter', 'growth', 'premium'].includes(input.package || '') ? input.package : 'starter';
    const project: Project = {
      id: this.store.id(), tenantId, name: input.name.trim(), package: pkg as Project['package'],
      wabaId: null, phoneNumberId: null, displayName: input.displayName || input.name.trim(),
      displayPhone: null, quality: 'unknown', messagingLimit: 250, kycStatus: 'pending',
      createdAt: this.store.now(),
    };
    this.store.projects.set(project.id, project);
    return project;
  }

  normalizeWaId(raw: string): string {
    const digits = (raw || '').replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 15) throw badRequest('waId must be a phone number with country code (10-15 digits)');
    return digits;
  }

  createContact(tenantId: string, input: { projectId: string; waId: string; name?: string; tags?: string[]; optInSource?: string }): Contact {
    const project = this.getProject(tenantId, input.projectId);
    const waId = this.normalizeWaId(input.waId);
    const existing = [...this.store.contacts.values()]
      .find((c) => c.tenantId === tenantId && c.projectId === project.id && c.waId === waId);
    if (existing) return existing;
    const contact: Contact = {
      id: this.store.id(), tenantId, projectId: project.id, waId,
      name: input.name?.trim() || null, tags: [...new Set(input.tags || [])],
      attributes: {}, optedIn: true, optedOutAt: null, lastInboundAt: null, optInSource: input.optInSource || null,
      flowState: { step: 'idle', data: {} }, createdAt: this.store.now(),
    };
    this.store.contacts.set(contact.id, contact);
    return contact;
  }

  getContact(tenantId: string, contactId: string): Contact {
    const c = this.store.contacts.get(contactId);
    if (!c || c.tenantId !== tenantId) throw notFound('Contact not found');
    return c;
  }

  findByWaId(projectId: string, waId: string): Contact | undefined {
    return [...this.store.contacts.values()].find((c) => c.projectId === projectId && c.waId === waId);
  }

  listContacts(tenantId: string, opts: { projectId?: string; tag?: string; search?: string } = {}): Contact[] {
    return [...this.store.contacts.values()].filter((c) =>
      c.tenantId === tenantId &&
      (!opts.projectId || c.projectId === opts.projectId) &&
      (!opts.tag || c.tags.includes(opts.tag)) &&
      (!opts.search || (c.name || '').toLowerCase().includes(opts.search.toLowerCase()) || c.waId.includes(opts.search)));
  }

  updateContact(tenantId: string, contactId: string, patch: { name?: string; tags?: string[] }): Contact {
    const c = this.getContact(tenantId, contactId);
    if (patch.name !== undefined) c.name = patch.name.trim() || null;
    if (patch.tags !== undefined) c.tags = [...new Set(patch.tags)];
    return c;
  }

  setOptIn(tenantId: string, contactId: string, optedIn: boolean): Contact {
    const c = this.getContact(tenantId, contactId);
    c.optedIn = optedIn;
    c.optedOutAt = optedIn ? null : this.store.now();
    if (!optedIn) c.flowState = { step: 'idle', data: {} };
    this.store.auditLog(tenantId, 'system', optedIn ? 'contact.opt_in' : 'contact.opt_out', c.waId);
    return c;
  }

  conversationFor(contact: Contact): Conversation {
    let conv = [...this.store.conversations.values()]
      .find((v) => v.tenantId === contact.tenantId && v.contactId === contact.id && v.status === 'open');
    if (!conv) {
      conv = {
        id: this.store.id(), tenantId: contact.tenantId, projectId: contact.projectId,
        contactId: contact.id, status: 'open', assignedTo: null,
        lastMessageAt: null, createdAt: this.store.now(),
      };
      this.store.conversations.set(conv.id, conv);
    }
    return conv;
  }

  recordMessage(input: Omit<Message, 'id' | 'createdAt'>): Message {
    const msg: Message = { ...input, id: this.store.id(), createdAt: this.store.now() };
    this.store.messages.set(msg.id, msg);
    const conv = this.store.conversations.get(msg.conversationId);
    if (conv) conv.lastMessageAt = msg.createdAt;
    return msg;
  }

  listConversations(tenantId: string): Conversation[] {
    return [...this.store.conversations.values()]
      .filter((v) => v.tenantId === tenantId)
      .sort((a, b) => (b.lastMessageAt || '').localeCompare(a.lastMessageAt || ''));
  }

  listMessages(tenantId: string, conversationId: string): Message[] {
    const conv = this.store.conversations.get(conversationId);
    if (!conv || conv.tenantId !== tenantId) throw notFound('Conversation not found');
    return [...this.store.messages.values()]
      .filter((m) => m.tenantId === tenantId && m.conversationId === conversationId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
}
