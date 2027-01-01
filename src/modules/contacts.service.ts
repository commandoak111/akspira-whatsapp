import type { Store } from '../store/store.ts';
import type { Contact, Conversation, Message, Project } from '../store/types.ts';
import { AppError, badRequest, notFound } from '../core/errors.ts';

/** Tenant-scoped access helpers. Cross-tenant ids return 404, never data. */
export interface QuotaGate { assertQuota(tenantId: string, kind: 'contacts' | 'templates' | 'users' | 'projects', adding?: number): void }

/**
 * Demo-seeded project marker. There is no projects.demo_seeded column
 * (and no migration in this slice), so `demoSeededAt` is an in-memory
 * flag only — pg-sync strips it from upserts. It is re-derived after a
 * reload from durable demo-seed evidence that already persists:
 *   - the mock wallet credit `demo-seed-topup-<projectId>` (ledger), or
 *   - demo contacts (optInSource 'demo-seed' + attributes.demo='true'), or
 *   - the `project.demo_seeded` audit row naming the project id
 *     (written before seeding starts, so a half-finished seed counts).
 * Detection is therefore retroactive for projects seeded before this
 * guard existed, not just newly flagged ones.
 */
export type DemoSeededProject = Project & { demoSeededAt?: string | null };

export function markDemoSeededProject(project: Project, at?: string): void {
  const p = project as DemoSeededProject;
  if (!p.demoSeededAt) p.demoSeededAt = at || new Date().toISOString();
}

export function isDemoSeededProject(store: Store, project: Project): boolean {
  if ((project as DemoSeededProject).demoSeededAt) return true;
  const seeded = store.walletLedger.some((e) =>
    e.projectId === project.id && e.referenceId === `demo-seed-topup-${project.id}`)
    || store.audit.some((a) => a.tenantId === project.tenantId
      && a.action === 'project.demo_seeded' && a.detail.includes(project.id))
    || [...store.contacts.values()].some((c) => c.projectId === project.id
      && c.optInSource === 'demo-seed' && c.attributes?.demo === 'true');
  if (seeded) markDemoSeededProject(project);
  return seeded;
}

export const DEMO_SEEDED_CONNECT_MESSAGE =
  'This project contains demo data and demo wallet credit, so it cannot be connected '
  + 'to a real WhatsApp number. Create a fresh project for your real number — '
  + 'demo credit cannot be spent on real messages.';

/**
 * A demo-seeded project must never go live: it holds fake contacts, a
 * demo-approved template and Rs.1,000 of mock wallet credit that would
 * otherwise become spendable on real Meta sends after connecting.
 * Callers on every Meta-connect path must run this BEFORE storing ids
 * or a token. (Connect routes live in app.ts / onboarding.service.ts,
 * outside this slice — they must call assertCanConnectMeta below.)
 */
export function assertProjectCanConnectMeta(store: Store, project: Project): void {
  if (isDemoSeededProject(store, project)) {
    throw new AppError(409, 'demo_seeded_project', DEMO_SEEDED_CONNECT_MESSAGE);
  }
}

export class ContactsService {
  store: Store;
  billing: QuotaGate | null;
  private contactLocks = new Map<string, Promise<unknown>>();
  constructor(store: Store, billing: QuotaGate | null = null) { this.store = store; this.billing = billing; }

  /**
   * WA-A7 per-contact async mutex: webhook flow handling and human
   * inbox replies for the same contact serialise, so flowState/unread/
   * bot-pause cannot interleave mid-send. Different contacts run free.
   */
  async withContactLock<T>(contactId: string, fn: () => T | Promise<T>): Promise<T> {
    const prev = this.contactLocks.get(contactId) || Promise.resolve();
    const run = prev.then(fn, fn);
    const tracked = run.catch(() => undefined);
    this.contactLocks.set(contactId, tracked);
    try { return await run; } finally {
      if (this.contactLocks.get(contactId) === tracked) this.contactLocks.delete(contactId);
    }
  }

  getProject(tenantId: string, projectId: string): Project {
    const p = this.store.projects.get(projectId);
    if (!p || p.tenantId !== tenantId) throw notFound('Project not found');
    return p;
  }

  /** True when this project was demo-seeded (flag or durable evidence). */
  isDemoSeeded(project: Project): boolean {
    return isDemoSeededProject(this.store, project);
  }

  /**
   * Meta-connect gate: tenant-scoped project lookup + demo-seed refusal
   * (409 demo_seeded_project) in one call, for connect routes to run
   * before any waba/phone/token is stored.
   */
  assertCanConnectMeta(tenantId: string, projectId: string): Project {
    const project = this.getProject(tenantId, projectId);
    assertProjectCanConnectMeta(this.store, project);
    return project;
  }

  listProjects(tenantId: string): Project[] {
    return [...this.store.projects.values()].filter((p) => p.tenantId === tenantId);
  }

  createProject(tenantId: string, input: { name: string; package?: string; displayName?: string }): Project {
    if (!input.name?.trim()) throw badRequest('Project name is required');
    // Slice 3: package mirrors the server-assigned tenant plan; client input ignored.
    this.billing?.assertQuota(tenantId, 'projects');
    const pkg = this.store.tenants.get(tenantId)?.plan || 'starter';
    const project: Project = {
      id: this.store.id(), tenantId, name: input.name.trim(), package: pkg,
      wabaId: null, phoneNumberId: null, displayName: input.displayName || input.name.trim(),
      displayPhone: null, quality: 'unknown', messagingLimit: 250, kycStatus: 'pending',
      createdAt: this.store.now(),
    };
    this.store.projects.set(project.id, project);
    return project;
  }

  normalizeWaId(raw: string): string {
    if (typeof raw !== 'string') throw badRequest('waId must be a phone number string with country code');
    const digits = raw.replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 15) throw badRequest('waId must be a phone number with country code (10-15 digits)');
    return digits;
  }

  createContact(tenantId: string, input: { projectId: string; waId: string; name?: string; tags?: string[]; optInSource?: string },
    opts: { skipQuota?: boolean; optedIn?: boolean } = {}): Contact {
    const project = this.getProject(tenantId, input.projectId);
    const waId = this.normalizeWaId(input.waId);
    const existing = [...this.store.contacts.values()]
      .find((c) => c.tenantId === tenantId && c.projectId === project.id && c.waId === waId);
    if (input.name !== undefined && input.name !== null && typeof input.name !== 'string') {
      throw badRequest('name must be a string');
    }
    if (input.tags !== undefined
      && (!Array.isArray(input.tags) || input.tags.some((t) => typeof t !== 'string'))) {
      throw badRequest('tags must be an array of strings');
    }
    if (input.optInSource !== undefined && input.optInSource !== null
      && typeof input.optInSource !== 'string') {
      throw badRequest('optInSource must be a string');
    }
    if (existing) return existing;
    // Inbound webhook creation passes skipQuota: a customer who messages
    // the business must always land in the inbox; plan quota gates
    // operator-added/imported contacts, never inbound messages.
    if (!opts.skipQuota) this.billing?.assertQuota(tenantId, 'contacts');
    const contact: Contact = {
      id: this.store.id(), tenantId, projectId: project.id, waId,
      // Bounded fields: a 900k-char name / 10k tags must not bloat the
      // store, exports or every inbox payload. Truncate, never crash
      // (CSV import and webhook creation share this path).
      name: input.name?.trim().slice(0, 200) || null,
      tags: [...new Set((input.tags || []).map((t) => t.trim().slice(0, 50)).filter(Boolean))].slice(0, 50),
      attributes: {},
      // Default opted-in (owner/admin assertion, CSV import, inbound
      // webhook). Agent-created contacts pass optedIn:false from the API
      // layer: an agent cannot assert consent on a customer's behalf.
      optedIn: opts.optedIn !== false,
      // optedOutAt stays null: never-opted-in is not an opt-out event
      // (reports count optOutsInRange from this field).
      optedOutAt: null,
      lastInboundAt: null, optInSource: input.optInSource || null,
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

  listContacts(tenantId: string, opts: {
    projectId?: string; tag?: string; search?: string; limit?: number; offset?: number;
  } = {}): Contact[] {
    const all = [...this.store.contacts.values()].filter((c) =>
      c.tenantId === tenantId &&
      (!opts.projectId || c.projectId === opts.projectId) &&
      (!opts.tag || c.tags.includes(opts.tag)) &&
      (!opts.search || (c.name || '').toLowerCase().includes(opts.search.toLowerCase()) || c.waId.includes(opts.search)));
    if (opts.limit === undefined && opts.offset === undefined) return all;
    // NaN (e.g. ?limit=abc) falls back to the default page, never an
    // empty list that looks like "all contacts deleted".
    const offset = Number.isFinite(opts.offset) ? Math.max(0, Math.floor(opts.offset!)) : 0;
    const limit = Number.isFinite(opts.limit)
      ? Math.min(500, Math.max(1, Math.floor(opts.limit!))) : 100;
    return all.slice(offset, offset + limit);
  }

  /** Tag chips with counts for campaign audience picking (tenant-scoped). */
  tagCounts(tenantId: string, projectId?: string): Array<{ tag: string; count: number }> {
    const counts = new Map<string, number>();
    for (const c of this.store.contacts.values()) {
      if (c.tenantId !== tenantId || (projectId && c.projectId !== projectId)) continue;
      for (const t of c.tags) counts.set(t, (counts.get(t) || 0) + 1);
    }
    return [...counts.entries()].map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  updateContact(tenantId: string, contactId: string, patch: { name?: string; tags?: string[] }): Contact {
    const c = this.getContact(tenantId, contactId);
    if (patch.name !== undefined) {
      if (typeof patch.name !== 'string') throw badRequest('name must be a string');
      c.name = patch.name.trim().slice(0, 200) || null;
    }
    if (patch.tags !== undefined) {
      if (!Array.isArray(patch.tags) || patch.tags.some((t) => typeof t !== 'string')) {
        throw badRequest('tags must be an array of strings');
      }
      c.tags = [...new Set(patch.tags.map((t) => t.trim().slice(0, 50)).filter(Boolean))].slice(0, 50);
    }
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
    // One thread per contact: reuse even when closed (recordMessage reopens),
    // so operator history/assignment/bot-pause never fragment across threads.
    let conv = [...this.store.conversations.values()]
      .filter((v) => v.tenantId === contact.tenantId && v.contactId === contact.id)
      .sort((a, b) => (b.lastMessageAt || b.createdAt).localeCompare(a.lastMessageAt || a.createdAt))[0];
    if (!conv) {
      conv = {
        id: this.store.id(), tenantId: contact.tenantId, projectId: contact.projectId,
        contactId: contact.id, status: 'open', assignedTo: null,
        lastMessageAt: null, createdAt: this.store.now(),
        unreadCount: 0, botPaused: false, botPausedBy: null, lastReadAt: null,
      };
      this.store.conversations.set(conv.id, conv);
    }
    return conv;
  }

  getConversation(tenantId: string, conversationId: string): Conversation {
    const conv = this.store.conversations.get(conversationId);
    if (!conv || conv.tenantId !== tenantId) throw notFound('Conversation not found');
    return conv;
  }

  /** Operator inbox row: thread + contact identity + unread + last preview. */
  enrichConversation(conv: Conversation) {
    const contact = this.store.contacts.get(conv.contactId);
    const last = [...this.store.messages.values()]
      .filter((m) => m.conversationId === conv.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    return {
      ...conv,
      unreadCount: conv.unreadCount ?? 0,
      botPaused: Boolean(conv.botPaused),
      contactName: contact?.name ?? null,
      contactWaId: contact?.waId ?? null,
      contactOptedIn: contact?.optedIn ?? false,
      lastInboundAt: contact?.lastInboundAt ?? null,
      windowOpen: Boolean(contact?.lastInboundAt
        && Date.now() - new Date(contact.lastInboundAt).getTime() < 24 * 60 * 60 * 1000),
      windowExpiresAt: contact?.lastInboundAt
        ? new Date(new Date(contact.lastInboundAt).getTime() + 24 * 60 * 60 * 1000).toISOString() : null,
      lastMessagePreview: last ? last.body.slice(0, 140) : null,
      lastMessageDirection: last?.direction ?? null,
    };
  }

  markConversationRead(tenantId: string, conversationId: string) {
    const conv = this.getConversation(tenantId, conversationId);
    conv.unreadCount = 0;
    conv.lastReadAt = this.store.now();
    return this.enrichConversation(conv);
  }

  updateConversation(tenantId: string, conversationId: string,
    patch: { assignedTo?: string | null; status?: string; botPaused?: boolean }, actor: string) {
    const conv = this.getConversation(tenantId, conversationId);
    if (patch.assignedTo !== undefined) {
      if (patch.assignedTo !== null) {
        const assignee = [...this.store.users.values()]
          .find((u) => u.tenantId === tenantId && u.email === patch.assignedTo);
        if (!assignee) throw badRequest('assignedTo must be a teammate email in this workspace, or null');
      }
      conv.assignedTo = patch.assignedTo;
    }
    if (patch.status !== undefined) {
      if (!['open', 'closed'].includes(patch.status)) throw badRequest('status must be open or closed');
      conv.status = patch.status as Conversation['status'];
      if (patch.status === 'closed') conv.unreadCount = 0;
    }
    if (patch.botPaused !== undefined) {
      conv.botPaused = Boolean(patch.botPaused);
      conv.botPausedBy = conv.botPaused ? actor : null;
    }
    this.store.auditLog(tenantId, actor, 'conversation.updated',
      `${conv.id} assignedTo=${conv.assignedTo} status=${conv.status} botPaused=${Boolean(conv.botPaused)}`);
    return this.enrichConversation(conv);
  }

  recordMessage(input: Omit<Message, 'id' | 'createdAt'>): Message {
    const msg: Message = { ...input, id: this.store.id(), createdAt: this.store.now() };
    this.store.messages.set(msg.id, msg);
    const conv = this.store.conversations.get(msg.conversationId);
    if (conv) {
      conv.lastMessageAt = msg.createdAt;
      if (conv.status === 'closed') conv.status = 'open'; // new activity reopens the thread
      if (msg.direction === 'in') conv.unreadCount = (conv.unreadCount ?? 0) + 1;
    }
    return msg;
  }

  /**
   * Inbox list with server-side search/filter (Wave2). Search matches
   * contact name, waId, or ANY message body in the thread (not just the
   * last preview). All filters tenant-scoped; response stays a plain
   * array for compatibility, limit/offset optional.
   */
  listConversations(tenantId: string, opts: {
    projectId?: string; status?: string; search?: string;
    assignedTo?: string; botPaused?: boolean; unreadOnly?: boolean;
    windowOpen?: boolean; optedOut?: boolean; limit?: number; offset?: number;
  } = {}) {
    const needle = opts.search?.trim().toLowerCase();
    let rows = [...this.store.conversations.values()]
      .filter((v) => v.tenantId === tenantId
        && (!opts.projectId || v.projectId === opts.projectId)
        && (!opts.status || v.status === opts.status)
        && (opts.assignedTo === undefined
          || (opts.assignedTo === 'unassigned' ? !v.assignedTo : v.assignedTo === opts.assignedTo))
        && (opts.botPaused === undefined || Boolean(v.botPaused) === opts.botPaused)
        && (!opts.unreadOnly || (v.unreadCount ?? 0) > 0))
      .sort((a, b) => (b.lastMessageAt || '').localeCompare(a.lastMessageAt || ''))
      .map((v) => this.enrichConversation(v));
    if (opts.windowOpen !== undefined) rows = rows.filter((r) => r.windowOpen === opts.windowOpen);
    if (opts.optedOut !== undefined) rows = rows.filter((r) => !r.contactOptedIn === opts.optedOut);
    if (needle) {
      const matchConvIds = new Set<string>();
      for (const m of this.store.messages.values()) {
        if (m.tenantId === tenantId && m.body.toLowerCase().includes(needle)) {
          matchConvIds.add(m.conversationId);
        }
      }
      rows = rows.filter((r) => matchConvIds.has(r.id)
        || (r.contactName || '').toLowerCase().includes(needle)
        || (r.contactWaId || '').includes(needle));
    }
    if (opts.limit === undefined && opts.offset === undefined) return rows;
    const offset = Number.isFinite(opts.offset) ? Math.max(0, Math.floor(opts.offset!)) : 0;
    const limit = Number.isFinite(opts.limit)
      ? Math.min(200, Math.max(1, Math.floor(opts.limit!))) : 50;
    return rows.slice(offset, offset + limit);
  }

  listMessages(tenantId: string, conversationId: string): Message[] {
    const conv = this.store.conversations.get(conversationId);
    if (!conv || conv.tenantId !== tenantId) throw notFound('Conversation not found');
    return [...this.store.messages.values()]
      .filter((m) => m.tenantId === tenantId && m.conversationId === conversationId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
}
