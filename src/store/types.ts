export type Role = 'owner' | 'admin' | 'agent';
export type Plan = 'starter' | 'growth' | 'premium';
export type MessageCategory = 'service' | 'utility' | 'marketing' | 'authentication';

export interface Tenant { id: string; name: string; plan: Plan; createdAt: string }
export interface User { id: string; tenantId: string; email: string; passwordHash: string; role: Role; createdAt: string }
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
}
export interface Message {
  id: string; tenantId: string; projectId: string; conversationId: string; contactId: string;
  direction: 'in' | 'out'; type: string; body: string; category: MessageCategory;
  status: string; metaMessageId: string | null; createdAt: string;
  errorCode?: string | null; errorMessage?: string | null;
  /** Stage 3 media: Meta media id / public link / mime, for image/document/audio/video. */
  mediaId?: string | null; mediaUrl?: string | null; mediaMimeType?: string | null;
}
export interface Template {
  id: string; tenantId: string; projectId: string; name: string;
  category: Exclude<MessageCategory, 'service'>; language: string; body: string;
  status: 'draft' | 'pending' | 'approved' | 'rejected'; createdAt: string;
}
export interface Flow { id: string; tenantId: string; projectId: string; name: string; triggerKeywords: string[]; definition: unknown; active: boolean }
export interface Campaign {
  id: string; tenantId: string; projectId: string; templateId: string; name: string;
  audienceTag: string | null;
  status: 'draft' | 'scheduled' | 'queued' | 'sending' | 'paused' | 'cancelled' | 'sent' | 'failed';
  recipientCount: number; costPaise: number; scheduledAt: string | null; createdAt: string;
}
export interface Booking {
  id: string; tenantId: string; projectId: string; contactId: string;
  customerName: string; treatment: string; appointmentAt: string;
  status: 'confirmed' | 'cancelled' | 'completed'; createdAt: string;
}
export interface WalletLedgerEntry {
  id: string; tenantId: string; projectId: string; amountPaise: number;
  category: MessageCategory | 'topup' | 'adjustment'; reason: string;
  balanceAfterPaise: number; createdAt: string;
}
export interface AuditEntry { id: string; tenantId: string; actor: string; action: string; detail: string; createdAt: string }

export interface CampaignRecipient {
  id: string; tenantId: string; campaignId: string; contactId: string;
  messageId: string | null;
  status: 'queued' | 'sending' | 'sent' | 'delivered' | 'read' | 'failed' | 'skipped' | 'cancelled';
  costPaise: number; error: string | null; createdAt: string; updatedAt: string;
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
}

/** Stage 4 catalog sync state per product (Meta Catalog API). */
export type CatalogSyncStatus = 'never' | 'pending' | 'synced' | 'error' | 'missing_on_meta';

/** Stage 4 idempotency record: replay of a mutating request with same key+body. */
export interface IdempotencyRecord {
  id: string; tenantId: string; scope: string; key: string;
  requestHash: string; status: number; responseJson: string; createdAt: string;
}

/** Stage 4 stored media asset (inbound download / outbound upload metadata). */
export interface MediaAsset {
  id: string; tenantId: string; projectId: string;
  metaMediaId: string | null; direction: 'in' | 'out';
  mimeType: string; filename: string | null; sizeBytes: number;
  sha256: string | null; storageKey: string; createdAt: string;
}
