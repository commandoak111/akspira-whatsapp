import type { Store } from '../store/store.ts';
import type { Role, SavedReply } from '../store/types.ts';
import { badRequest, conflict, forbidden, notFound } from '../core/errors.ts';
import type { ContactsService } from './contacts.service.ts';

/**
 * Wave5 saved replies (canned responses) for the operator inbox.
 *
 * Previously custom replies lived only in one browser's localStorage —
 * teammates never saw them and clearing browser data lost them. They are
 * now tenant + project scoped rows: every role can read and insert them
 * (agents work the inbox), any teammate can add one, and edit/delete is
 * creator-or-owner/admin so an agent cannot wipe the owner's set.
 *
 * Deletes are soft (deletedAt): pg-sync upserts rows and cannot propagate
 * a hard delete, so a removed row would resurrect after a PG reload.
 * Inserting a reply into a draft never sends — that stays a UI rule.
 */

export const SAVED_REPLY_LABEL_MAX = 40;
export const SAVED_REPLY_BODY_MAX = 2000;
export const SAVED_REPLIES_PER_PROJECT_MAX = 100;

export interface SavedReplyActor { email: string; role: Role }

function cleanLabel(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) throw badRequest('label is required');
  const label = raw.trim();
  if (label.length > SAVED_REPLY_LABEL_MAX) {
    throw badRequest(`label too long (max ${SAVED_REPLY_LABEL_MAX} characters)`);
  }
  return label;
}

function cleanBody(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) throw badRequest('body is required');
  const body = raw.trim();
  if (body.length > SAVED_REPLY_BODY_MAX) {
    throw badRequest(`body too long (max ${SAVED_REPLY_BODY_MAX} characters)`);
  }
  return body;
}

export class SavedRepliesService {
  store: Store;
  contacts: ContactsService;
  constructor(store: Store, contacts: ContactsService) {
    this.store = store; this.contacts = contacts;
  }

  private live(tenantId: string, projectId?: string): SavedReply[] {
    return [...this.store.savedReplies.values()]
      .filter((r) => r.tenantId === tenantId && !r.deletedAt
        && (!projectId || r.projectId === projectId))
      .sort((a, b) => a.sortOrder - b.sortOrder
        || a.createdAt.localeCompare(b.createdAt)
        || a.label.localeCompare(b.label));
  }

  /** Tenant-scoped list; a given projectId must belong to the tenant. */
  list(tenantId: string, projectId?: string): SavedReply[] {
    if (projectId) this.contacts.getProject(tenantId, projectId); // 404 cross-tenant
    return this.live(tenantId, projectId);
  }

  get(tenantId: string, id: string): SavedReply {
    const r = this.store.savedReplies.get(id);
    if (!r || r.tenantId !== tenantId || r.deletedAt) throw notFound('Saved reply not found');
    return r;
  }

  private assertLabelFree(projectId: string, label: string, exceptId?: string): void {
    const dup = [...this.store.savedReplies.values()].find((r) =>
      r.projectId === projectId && !r.deletedAt && r.id !== exceptId
      && r.label.toLowerCase() === label.toLowerCase());
    if (dup) throw conflict(`A saved reply labelled "${dup.label}" already exists in this project`);
  }

  create(tenantId: string, actor: SavedReplyActor, input: {
    projectId?: string; label?: unknown; body?: unknown; sortOrder?: unknown;
  }): SavedReply {
    if (!input.projectId) throw badRequest('projectId is required');
    const project = this.contacts.getProject(tenantId, input.projectId);
    const label = cleanLabel(input.label);
    const body = cleanBody(input.body);
    this.assertLabelFree(project.id, label);
    const existing = this.live(tenantId, project.id);
    if (existing.length >= SAVED_REPLIES_PER_PROJECT_MAX) {
      throw conflict(`Saved reply limit reached for this project (${SAVED_REPLIES_PER_PROJECT_MAX}). Delete one before adding another.`);
    }
    let sortOrder = existing.length
      ? Math.max(...existing.map((r) => r.sortOrder)) + 1 : 0;
    if (input.sortOrder !== undefined) {
      if (!Number.isInteger(input.sortOrder)) throw badRequest('sortOrder must be an integer');
      sortOrder = input.sortOrder as number;
    }
    const now = this.store.now();
    const reply: SavedReply = {
      id: this.store.id(), tenantId, projectId: project.id,
      label, body, sortOrder, createdBy: actor.email,
      createdAt: now, updatedAt: now, deletedAt: null,
    };
    this.store.savedReplies.set(reply.id, reply);
    this.store.auditLog(tenantId, actor.email, 'saved_reply.created', label);
    return reply;
  }

  private assertCanManage(reply: SavedReply, actor: SavedReplyActor): void {
    if (actor.role === 'owner' || actor.role === 'admin') return;
    if (reply.createdBy.toLowerCase() === actor.email.toLowerCase()) return;
    throw forbidden('Only the teammate who created this saved reply, or an owner/admin, can change it');
  }

  update(tenantId: string, actor: SavedReplyActor, id: string, patch: {
    label?: unknown; body?: unknown; sortOrder?: unknown;
  }): SavedReply {
    const reply = this.get(tenantId, id);
    this.assertCanManage(reply, actor);
    // Validate everything before mutating (a rejected patch changes nothing).
    const label = patch.label !== undefined ? cleanLabel(patch.label) : undefined;
    const body = patch.body !== undefined ? cleanBody(patch.body) : undefined;
    if (patch.sortOrder !== undefined && !Number.isInteger(patch.sortOrder)) {
      throw badRequest('sortOrder must be an integer');
    }
    if (label !== undefined) this.assertLabelFree(reply.projectId, label, reply.id);
    if (label !== undefined) reply.label = label;
    if (body !== undefined) reply.body = body;
    if (patch.sortOrder !== undefined) reply.sortOrder = patch.sortOrder as number;
    reply.updatedAt = this.store.now();
    this.store.auditLog(tenantId, actor.email, 'saved_reply.updated', reply.label);
    return reply;
  }

  /** Soft delete (see header). Returns the deleted row for the response. */
  delete(tenantId: string, actor: SavedReplyActor, id: string): SavedReply {
    const reply = this.get(tenantId, id);
    this.assertCanManage(reply, actor);
    reply.deletedAt = this.store.now();
    reply.updatedAt = reply.deletedAt;
    this.store.auditLog(tenantId, actor.email, 'saved_reply.deleted', reply.label);
    return reply;
  }
}
