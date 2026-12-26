import { randomUUID } from 'node:crypto';
import type {
  AuditEntry, Booking, Campaign, Contact, Conversation, Flow, Message,
  Project, Template, Tenant, User, WalletLedgerEntry,
} from './types.ts';

/**
 * Repository boundary. Stage 1 ships the in-memory adapter (local run + tests).
 * Stage 2 implements the same surface against PostgreSQL (see db/migrations)
 * using a driver such as `pg`; services must not depend on this class directly
 * beyond the collections below, so the swap stays mechanical.
 * Every collection row carries tenantId; services MUST scope by it.
 */
export class Store {
  tenants = new Map<string, Tenant>();
  users = new Map<string, User>();
  projects = new Map<string, Project>();
  contacts = new Map<string, Contact>();
  conversations = new Map<string, Conversation>();
  messages = new Map<string, Message>();
  templates = new Map<string, Template>();
  flows = new Map<string, Flow>();
  campaigns = new Map<string, Campaign>();
  bookings = new Map<string, Booking>();
  walletLedger: WalletLedgerEntry[] = [];
  walletBalances = new Map<string, number>(); // key: projectId -> paise
  audit: AuditEntry[] = [];
  processedMetaMessageIds = new Set<string>();

  id(): string { return randomUUID(); }
  now(): string { return new Date().toISOString(); }

  auditLog(tenantId: string, actor: string, action: string, detail: string): void {
    this.audit.push({ id: this.id(), tenantId, actor, action, detail, createdAt: this.now() });
  }
}
