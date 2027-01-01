export type Role = 'owner' | 'admin' | 'agent';
export type Plan = 'starter' | 'growth' | 'premium';
export type MessageCategory = 'service' | 'utility' | 'marketing' | 'authentication';

export type SubscriptionStatus = 'trial' | 'active' | 'suspended';
export interface Tenant {
  id: string; name: string; plan: Plan; createdAt: string;
  /** Slice 3 billing. Undefined on pre-billing rows = legacy active. */
  subscriptionStatus?: SubscriptionStatus;
  trialEndsAt?: string | null;
  currentPeriodEndsAt?: string | null;
  planAssignedBy?: string | null;
  planAssignedAt?: string | null;
  suspendedReason?: string | null;
}
export interface User {
  id: string; tenantId: string; email: string; passwordHash: string; role: Role; createdAt: string;
  /** Access-token revocation epoch (migration 012). JWT `tv` must match;
   *  bumped on password reset + logout so old access tokens die at once.
   *  Undefined on pre-012 rows = 0. */
  tokenVersion?: number;
}
/** Pilot hardening: teammate invite. Only the token hash is stored. */
export interface UserInvite {
  id: string; tenantId: string; email: string; role: Exclude<Role, 'owner'>;
  tokenHash: string; status: 'pending' | 'accepted' | 'revoked' | 'expired';
  invitedBy: string; expiresAt: string; acceptedAt: string | null;
  acceptedUserId: string | null; revokedAt: string | null; createdAt: string; updatedAt: string;
}
export interface Project {
  id: string; tenantId: string; name: string; package: Plan;
  wabaId: string | null; phoneNumberId: string | null;
  displayName: string | null; displayPhone: string | null;
  quality: string; messagingLimit: number; kycStatus: string; createdAt: string;
  /** AES-256-GCM encrypted Meta token (crypto-box). Never plaintext, never returned by API. */
  metaTokenEncrypted?: string | null;
  /** Stage 3 embedded-signup onboarding lifecycle. */
  onboardingStatus?: 'not_started' | 'token_exchanged' | 'waba_linked' | 'number_registered' | 'webhook_subscribed' | 'complete' | 'failed';
  catalogId?: string | null;
  onboardedAt?: string | null;
}
export interface FlowState { step: string; data: Record<string, string> }

/** Slice 2: one sellable/bookable service in project settings. Price in paise; 0 = free. */
export interface BusinessService { name: string; pricePaise: number; durationMinutes?: number; description?: string }
/** Slice 2: opening hours for one weekday (0=Sunday). Times are local HH:MM in project timezone. */
export interface DayHours { day: number; open: string; close: string; closed?: boolean }
export type BusinessLanguage = 'en' | 'ta' | 'tanglish';
/**
 * Slice 2 per-project business settings: everything the generic flow needs.
 * Defaults are generic (no vertical leakage); booking/reminders default ON
 * only when the project package allows them (Growth/Premium).
 */
export interface ProjectSettings {
  id: string; tenantId: string; projectId: string;
  businessName: string;
  greeting: string;
  services: BusinessService[];
  location: string;
  timingsText: string;
  hours: DayHours[];
  timezone: string; // IANA, default Asia/Kolkata
  bookingEnabled: boolean;
  remindersEnabled: boolean;
  reviewEnabled: boolean;
  slotDurationMinutes: number;
  slotCapacity: number; // max simultaneous confirmed bookings per slot window
  humanHelpKeyword: string;
  language: BusinessLanguage;
  reviewLink: string | null;
  createdAt: string; updatedAt: string;
}
export interface Contact {
  id: string; tenantId: string; projectId: string; waId: string; name: string | null;
  tags: string[]; attributes: Record<string, string>;
  optedIn: boolean; optedOutAt: string | null; lastInboundAt: string | null;
  optInSource?: string | null;
  flowState: FlowState; createdAt: string;
}
export interface Conversation {
  id: string; tenantId: string; projectId: string; contactId: string;
  status: 'open' | 'closed'; assignedTo: string | null; lastMessageAt: string | null; createdAt: string;
  /** Slice 1 operator inbox: unread inbound count, human-handoff bot pause. */
  unreadCount?: number;
  botPaused?: boolean;
  botPausedBy?: string | null;
  lastReadAt?: string | null;
}
export interface Message {
  id: string; tenantId: string; projectId: string; conversationId: string; contactId: string;
  direction: 'in' | 'out'; type: string; body: string; category: MessageCategory;
  status: string; metaMessageId: string | null; createdAt: string;
  errorCode?: string | null; errorMessage?: string | null;
  /** Stage 3 media: Meta media id / public link / mime, for image/document/audio/video. */
  mediaId?: string | null; mediaUrl?: string | null; mediaMimeType?: string | null;
  /** Pilot hardening: failed-message retry centre metadata. */
  templateId?: string | null; templateParams?: string[];
  retryOfId?: string | null; retryCount?: number; lastRetryAt?: string | null;
}
export type TemplatePurpose = 'confirmation' | 'reminder' | 'review' | 'offer' | 'custom';
export interface Template {
  id: string; tenantId: string; projectId: string; name: string;
  category: Exclude<MessageCategory, 'service'>; language: string; body: string;
  status: 'draft' | 'pending' | 'approved' | 'rejected'; createdAt: string;
  /** Slice 2 template pack: purpose + positional {{1}}.. labels for param mapping. */
  purpose?: TemplatePurpose;
  paramLabels?: string[];
  metaTemplateId?: string | null;
  rejectionReason?: string | null;
  updatedAt?: string;
}
export interface Flow { id: string; tenantId: string; projectId: string; name: string; triggerKeywords: string[]; definition: unknown; active: boolean }
export interface Campaign {
  id: string; tenantId: string; projectId: string; templateId: string; name: string;
  audienceTag: string | null;
  status: 'draft' | 'scheduled' | 'queued' | 'sending' | 'paused' | 'cancelled' | 'sent' | 'failed';
  recipientCount: number; costPaise: number; scheduledAt: string | null; createdAt: string;
  /** Slice 2: template parameter values; {{name}}/{{business}} tokens resolved per recipient. */
  params?: string[];
}
export interface Booking {
  id: string; tenantId: string; projectId: string; contactId: string;
  customerName: string;
  /** Legacy field name kept for compatibility; holds the booked service name. */
  treatment: string;
  serviceName?: string;
  appointmentAt: string;
  endsAt?: string;
  status: 'confirmed' | 'cancelled' | 'completed'; createdAt: string;
  cancelledAt?: string | null;
  rescheduledAt?: string | null;
  previousAppointmentAt?: string | null;
  updatedAt?: string;
}
export interface WalletLedgerEntry {
  id: string; tenantId: string; projectId: string; amountPaise: number;
  category: MessageCategory | 'topup' | 'adjustment'; reason: string;
  balanceAfterPaise: number; createdAt: string;
  /** Billing order id that funded this credit (idempotency anchor). */
  referenceId?: string | null;
}

/** Slice 3: manual/provider payment order + invoice. Credited only on approval/webhook. */
export interface BillingOrder {
  id: string; tenantId: string; projectId: string | null;
  kind: 'subscription' | 'wallet_topup';
  plan: Plan | null;
  amountPaise: number; currency: string;
  status: 'pending' | 'paid' | 'rejected' | 'failed';
  method: 'manual' | 'provider';
  invoiceNumber: string;
  reference: string | null; // client-submitted UPI/bank reference
  provider: string | null;
  providerOrderId: string | null;
  periodDays: number;
  createdBy: string;
  approvedBy: string | null; approvedAt: string | null;
  rejectedBy: string | null; rejectionReason: string | null;
  createdAt: string; updatedAt: string;
}

/** Slice 3: processed payment-provider webhook event (idempotency ledger). */
export interface PaymentWebhookEvent {
  id: string; provider: string; eventId: string;
  orderId: string | null; status: string;
  payloadHash: string; result: string;
  createdAt: string; updatedAt: string;
}
export interface SubscriptionChangeRequest {
  id: string; tenantId: string; tenantName: string;
  currentPlan: Plan; requestedPlan: Plan;
  direction: 'upgrade' | 'downgrade';
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  note: string | null; requestedBy: string;
  decidedBy: string | null; decidedAt: string | null; decisionReason: string | null;
  createdAt: string; updatedAt: string;
}
export interface AuditEntry { id: string; tenantId: string; actor: string; action: string; detail: string; createdAt: string }

export interface CampaignRecipient {
  id: string; tenantId: string; campaignId: string; contactId: string;
  messageId: string | null;
  // 'mock' = simulated dispatch, never sent/debited (WA-A2).
  // 'unknown' = Meta outcome unknown (timeout/5xx), debit kept, manual
  // reconcile, never auto-retried (WA-A6).
  status: 'queued' | 'sending' | 'sent' | 'delivered' | 'read' | 'failed' | 'skipped' | 'cancelled' | 'mock' | 'unknown';
  costPaise: number; error: string | null; createdAt: string; updatedAt: string;
  /** Slice 2: resolved template params for this recipient. */
  params?: string[];
}
export interface RefreshTokenRecord {
  id: string; userId: string; tenantId: string; familyId: string;
  tokenHash: string; expiresAt: string; revokedAt: string | null;
  replacedById: string | null; createdAt: string;
}
export interface PasswordResetRecord {
  id: string; userId: string; tokenHash: string;
  expiresAt: string; usedAt: string | null; createdAt: string;
}

export interface Product {
  id: string; tenantId: string; projectId: string;
  retailerId: string; // SKU sent to Meta catalogue as retailer_id
  name: string; description: string; pricePaise: number; currency: string;
  imageUrl: string | null; availability: 'in stock' | 'out of stock';
  active: boolean; createdAt: string; updatedAt: string;
  catalogSyncStatus?: CatalogSyncStatus;
  catalogSyncedAt?: string | null;
  catalogSyncError?: string | null;
  /** Wave5 soft delete: pg-sync upserts rows, it cannot propagate a hard
   *  delete, so deleted rows stay with deletedAt set and every read path
   *  filters them out. The SKU can then be re-created (partial unique
   *  index in migration 011). */
  deletedAt?: string | null;
}

/**
 * Wave5: team-shared saved reply (canned response) for the operator inbox.
 * Tenant + project scoped; previously these lived only in one browser's
 * localStorage, so teammates never saw each other's replies. Soft-deleted
 * for the same pg-sync reason as Product.deletedAt.
 */
export interface SavedReply {
  id: string; tenantId: string; projectId: string;
  label: string; body: string;
  sortOrder: number;
  createdBy: string; // actor email; creator-or-admin may edit/delete
  createdAt: string; updatedAt: string;
  deletedAt?: string | null;
}

/** Stage 4 catalog sync state per product (Meta Catalog API). */
export type CatalogSyncStatus = 'never' | 'pending' | 'synced' | 'error' | 'missing_on_meta';

/** Stage 4 idempotency record: replay of a mutating request with same key+body. */
export interface IdempotencyRecord {
  id: string; tenantId: string; scope: string; key: string;
  requestHash: string; status: number; responseJson: string; createdAt: string;
  /** Wave3 TTL: replay window end. Null/absent on pre-009 rows = createdAt + TTL. */
  expiresAt?: string | null;
}

/** Stage 4 stored media asset (inbound download / outbound upload metadata). */
export interface MediaAsset {
  id: string; tenantId: string; projectId: string;
  metaMediaId: string | null; direction: 'in' | 'out';
  mimeType: string; filename: string | null; sizeBytes: number;
  sha256: string | null; storageKey: string; createdAt: string;
}
