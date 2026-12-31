import { randomUUID } from 'node:crypto';
import type {
  AuditEntry, Booking, Campaign, Contact, Conversation, Flow, Message,
  CampaignRecipient, PasswordResetRecord, Project, RefreshTokenRecord,
  Product, Template, Tenant, User, WalletLedgerEntry, IdempotencyRecord, MediaAsset,
  ProjectSettings, BillingOrder, PaymentWebhookEvent, UserInvite, SavedReply, SubscriptionChangeRequest,
} from './types.ts';

/**
 * Repository boundary. In-memory adapter is the default (local run + tests).
 * Stage 3: when DATABASE_URL is set, src/store/pg-sync.ts loads all collections
 * from PostgreSQL at startup and write-through upserts them after every mutating
 * request/job, so API + worker share state through Postgres (row-level
 * last-writer-wins; see pg-sync.ts honest limits).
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
  campaignRecipients = new Map<string, CampaignRecipient>();
  refreshTokens = new Map<string, RefreshTokenRecord>(); // key: tokenHash
  passwordResets = new Map<string, PasswordResetRecord>(); // key: tokenHash
  products = new Map<string, Product>();
  idempotencyKeys = new Map<string, IdempotencyRecord>(); // key: tenantId|scope|key
  mediaAssets = new Map<string, MediaAsset>();
  projectSettings = new Map<string, ProjectSettings>(); // key: id; one row per project
  billingOrders = new Map<string, BillingOrder>();
  paymentWebhookEvents = new Map<string, PaymentWebhookEvent>(); // key: provider|eventId
  userInvites = new Map<string, UserInvite>(); // key: tokenHash
  savedReplies = new Map<string, SavedReply>();
  subscriptionChangeRequests = new Map<string, SubscriptionChangeRequest>();

  id(): string { return randomUUID(); }
  now(): string { return new Date().toISOString(); }

  auditLog(tenantId: string, actor: string, action: string, detail: string): void {
    this.audit.push({ id: this.id(), tenantId, actor, action, detail, createdAt: this.now() });
  }
}
