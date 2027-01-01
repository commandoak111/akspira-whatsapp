import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Store } from '../store/store.ts';
import type { BillingOrder, Plan, SubscriptionChangeRequest, SubscriptionStatus, Tenant } from '../store/types.ts';
import { AppError, badRequest, conflict, forbidden, notFound } from '../core/errors.ts';
import type { WalletService } from './wallet.service.ts';
import { planAllowsBooking } from './business-settings.service.ts';

/**
 * Slice 3 billing + plan governance.
 * - Plan is SERVER-controlled: registration always lands on Starter trial;
 *   upgrades happen only via an approved subscription order (manual payment
 *   approved by a platform admin, or verified provider webhook) or a
 *   platform-admin assignment. Client-supplied plan/package is ignored.
 * - Wallet credit only from approved orders (see WalletService).
 * - Quotas per plan enforced at contacts/templates/users/campaigns/messages.
 * - Suspended / trial-expired / period-expired tenants cannot send.
 */
export interface PlanQuotas {
  contacts: number | null; templates: number | null; users: number | null;
  campaignsPerMonth: number | null; messagesPerMonth: number | null; projects: number | null;
}
export const PLAN_CATALOG: Record<Plan, { pricePaise: number; label: string; tagline: string; features: string[]; quotas: PlanQuotas }> = {
  starter: {
    pricePaise: 250_000, label: 'Starter', tagline: 'Reply system, done for you',
    features: ['Instant replies, menu, price, timing, location', 'Shared inbox (owner + 2 users)', 'Contacts + tags', 'No booking, reminders or campaigns'],
    quotas: { contacts: 5000, templates: 20, users: 3, campaignsPerMonth: 0, messagesPerMonth: 10_000, projects: 1 },
  },
  growth: {
    pricePaise: 499_900, label: 'Growth', tagline: 'Booking system, done for you',
    features: ['Everything in Starter', 'Booking + confirmation + reminder', 'Review request', 'Owner + 5 users, 4 campaigns/month'],
    quotas: { contacts: 25_000, templates: 50, users: 6, campaignsPerMonth: 4, messagesPerMonth: 50_000, projects: 3 },
  },
  premium: {
    pricePaise: 799_900, label: 'Premium', tagline: 'Repeat-sales system, done for you',
    features: ['Everything in Growth', 'Repeat-sales + reactivation campaigns', 'Multi-branch (5 numbers/projects)', 'Owner + 10 users, 12 campaigns/month'],
    quotas: { contacts: 100_000, templates: 100, users: 11, campaignsPerMonth: 12, messagesPerMonth: 200_000, projects: 5 },
  },
};
export const PLANS = Object.keys(PLAN_CATALOG) as Plan[];
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Payment references identify ONE real UPI/bank transaction globally.
 * Normalise for comparison so "UTR-123", "utr 123" and " UTR123 " are the
 * same reference (case/punctuation evasion must not double-fund orders).
 * The stored reference keeps the client's trimmed original for display.
 */
export function normalizePaymentReference(reference: string): string {
  // Strip EVERY non-alphanumeric, not just space/-/_: a symbol-only
  // reference ('!!!', '---', '₹₹₹') normalises to '' and is rejected by
  // callers, and 'UTR.123'/'UTR/123' cannot evade the one-payment-one-
  // order rule either.
  return reference.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** Validate a client payment reference; returns the trimmed original. */
function assertPaymentReference(reference: unknown): string {
  if (typeof reference !== 'string' || !reference.trim()
    || !normalizePaymentReference(reference)) {
    throw badRequest('reference (UPI/bank transaction id) must contain letters or digits');
  }
  const ref = reference.trim();
  if (ref.length > 200) throw badRequest('reference must be at most 200 characters');
  return ref;
}

export interface BillingOptions {
  trialDays?: number;
  lowBalanceThresholdPaise?: number;
  platformAdminEmails?: string[];
  paymentWebhookSecret?: string | null;
  metaRatesVerified?: boolean;
  rates?: Record<string, number>;
  ratesMilliPaise?: Record<string, number>;
  gstRatePercent?: number;
  /** GST recovery mode; default 'invoice_only' (safe — wallet debit ex-GST). */
  gstMode?: 'invoice_only' | 'wallet';
  /** Whole-paise debit rates after GST mode (config.walletDebitRatesPaise). */
  walletDebitRatesPaise?: Record<string, number>;
  invoiceSellerName?: string;
  invoiceSellerGstin?: string | null;
  invoiceSellerStateCode?: string | null;
  invoiceGstSplit?: 'undetermined' | 'cgst_sgst' | 'igst';
  nowFn?: () => number;
}

/** Indian-format rupee string from paise, e.g. 250000 -> "Rs.2,500.00" (ASCII-safe for PDFs/logs). */
export function formatInr(paise: number): string {
  return `Rs.${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * GST breakup of a GST-INCLUSIVE total (order amountPaise is what the
 * client pays; taxable value is backed out so breakup always sums to the
 * charged total). Split fields stay null until place-of-supply treatment
 * is configured (INVOICE_GST_SPLIT) — never invent CGST/SGST vs IGST.
 */
export function gstBreakup(totalPaise: number, gstRatePercent: number,
  split: 'undetermined' | 'cgst_sgst' | 'igst' = 'undetermined') {
  const rate = Math.max(0, gstRatePercent);
  const taxableValuePaise = rate === 0 ? totalPaise : Math.round(totalPaise / (1 + rate / 100));
  const gstAmountPaise = totalPaise - taxableValuePaise;
  const cgstPaise = split === 'cgst_sgst' ? Math.ceil(gstAmountPaise / 2) : split === 'igst' ? 0 : null;
  const sgstPaise = split === 'cgst_sgst' ? gstAmountPaise - Math.ceil(gstAmountPaise / 2) : split === 'igst' ? 0 : null;
  const igstPaise = split === 'igst' ? gstAmountPaise : split === 'cgst_sgst' ? 0 : null;
  return {
    taxTreatment: 'gst_inclusive' as const,
    gstRatePercent: rate,
    taxableValuePaise, gstAmountPaise, cgstPaise, sgstPaise, igstPaise,
    gstSplit: split, totalPaise,
  };
}

export class BillingService {
  store: Store;
  wallet: WalletService;
  trialDays: number;
  lowBalanceThresholdPaise: number;
  platformAdminEmails: string[];
  paymentWebhookSecret: string | null;
  metaRatesVerified: boolean;
  rates: Record<string, number>;
  ratesMilliPaise: Record<string, number>;
  gstRatePercent: number;
  gstMode: 'invoice_only' | 'wallet';
  walletDebitRatesPaise: Record<string, number>;
  invoiceSellerName: string;
  invoiceSellerGstin: string | null;
  invoiceSellerStateCode: string | null;
  invoiceGstSplit: 'undetermined' | 'cgst_sgst' | 'igst';
  nowFn: () => number;
  constructor(store: Store, wallet: WalletService, opts: BillingOptions = {}) {
    this.store = store; this.wallet = wallet;
    this.trialDays = opts.trialDays ?? 14;
    this.lowBalanceThresholdPaise = opts.lowBalanceThresholdPaise ?? 20_000;
    this.platformAdminEmails = (opts.platformAdminEmails || []).map((e) => e.toLowerCase());
    this.paymentWebhookSecret = opts.paymentWebhookSecret ?? null;
    this.metaRatesVerified = Boolean(opts.metaRatesVerified);
    this.rates = opts.rates || {};
    this.ratesMilliPaise = opts.ratesMilliPaise || {};
    this.gstRatePercent = opts.gstRatePercent ?? 18;
    this.gstMode = opts.gstMode ?? 'invoice_only';
    this.walletDebitRatesPaise = opts.walletDebitRatesPaise || { ...this.rates };
    this.invoiceSellerName = opts.invoiceSellerName || 'Akspira';
    this.invoiceSellerGstin = opts.invoiceSellerGstin || null;
    this.invoiceSellerStateCode = opts.invoiceSellerStateCode || null;
    this.invoiceGstSplit = opts.invoiceGstSplit ?? 'undetermined';
    this.nowFn = opts.nowFn || (() => Date.now());
  }

  isPlatformAdmin(email: string): boolean {
    return this.platformAdminEmails.includes((email || '').toLowerCase());
  }
  requirePlatformAdmin(email: string): void {
    if (!this.isPlatformAdmin(email)) {
      throw forbidden('Only the Akspira platform owner can approve payments, assign plans or suspend accounts');
    }
  }

  tenant(tenantId: string): Tenant {
    const t = this.store.tenants.get(tenantId);
    if (!t) throw notFound('Tenant not found');
    return t;
  }

  /** Effective status with lazy expiry (trial/period end -> suspended). */
  effectiveStatus(tenant: Tenant): SubscriptionStatus {
    const status = tenant.subscriptionStatus;
    if (!status) return 'active'; // pre-billing legacy row
    const now = this.nowFn();
    if (status === 'trial' && tenant.trialEndsAt && new Date(tenant.trialEndsAt).getTime() <= now) {
      tenant.subscriptionStatus = 'suspended';
      tenant.suspendedReason = 'trial_expired';
      this.store.auditLog(tenant.id, 'system', 'billing.trial_expired', tenant.name);
      return 'suspended';
    }
    if (status === 'active' && tenant.currentPeriodEndsAt
      && new Date(tenant.currentPeriodEndsAt).getTime() <= now) {
      tenant.subscriptionStatus = 'suspended';
      tenant.suspendedReason = 'subscription_period_expired';
      this.store.auditLog(tenant.id, 'system', 'billing.period_expired', tenant.name);
      return 'suspended';
    }
    return status;
  }

  /** Gate every outbound send/campaign. */
  assertCanSend(tenantId: string): void {
    const tenant = this.tenant(tenantId);
    const status = this.effectiveStatus(tenant);
    if (status === 'suspended') {
      throw new AppError(402, 'subscription_suspended',
        `Account is suspended (${tenant.suspendedReason || 'unpaid'}). Renew the subscription to resume sending.`);
    }
  }

  quotasFor(tenant: Tenant): PlanQuotas {
    return PLAN_CATALOG[tenant.plan].quotas;
  }

  private monthStart(): number {
    const d = new Date(this.nowFn());
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  }

  usage(tenantId: string) {
    const since = this.monthStart();
    const inMonth = (iso: string) => new Date(iso).getTime() >= since;
    return {
      contacts: [...this.store.contacts.values()].filter((c) => c.tenantId === tenantId).length,
      templates: [...this.store.templates.values()].filter((t) => t.tenantId === tenantId).length,
      users: [...this.store.users.values()].filter((u) => u.tenantId === tenantId).length,
      pendingInvites: this.pendingInviteCount(tenantId),
      projects: [...this.store.projects.values()].filter((p) => p.tenantId === tenantId).length,
      campaignsThisMonth: [...this.store.campaigns.values()]
        .filter((c) => c.tenantId === tenantId && inMonth(c.createdAt)
          && ['scheduled', 'queued', 'sending', 'paused', 'sent'].includes(c.status)).length,
      // WA-A2: mock dispatches never consume plan quota; unknown (WA-A6)
      // counts (it may have been delivered and was debited).
      messagesThisMonth: [...this.store.messages.values()]
        .filter((m) => m.tenantId === tenantId && m.direction === 'out' && inMonth(m.createdAt)
          && m.status !== 'failed' && m.status !== 'mock').length,
    };
  }

  private quotaError(kind: string, limit: number, plan: Plan): AppError {
    return new AppError(402, 'plan_quota_exceeded',
      `${kind} quota reached for the ${plan} plan (${limit}). Upgrade the plan to add more.`);
  }

  /** Live (pending, unexpired) teammate invites for a tenant. */
  pendingInviteCount(tenantId: string): number {
    return [...this.store.userInvites.values()]
      .filter((i) => i.tenantId === tenantId && i.status === 'pending'
        && new Date(i.expiresAt).getTime() > this.nowFn()).length;
  }

  assertQuota(tenantId: string, kind: 'contacts' | 'templates' | 'users' | 'projects', adding = 1): void {
    const tenant = this.tenant(tenantId);
    const limit = this.quotasFor(tenant)[kind];
    if (limit === null) return;
    // Users quota counts pending invites too: a direct create must not
    // take the seat a pending invite will claim on accept (and vice versa).
    const used = kind === 'users'
      ? this.usage(tenantId).users + this.pendingInviteCount(tenantId)
      : this.usage(tenantId)[kind];
    if (used + adding > limit) throw this.quotaError(kind, limit, tenant.plan);
  }

  assertCampaignQuota(tenantId: string): void {
    const tenant = this.tenant(tenantId);
    const limit = this.quotasFor(tenant).campaignsPerMonth;
    if (limit === null) return;
    if (this.usage(tenantId).campaignsThisMonth + 1 > limit) {
      throw this.quotaError('campaignsPerMonth', limit, tenant.plan);
    }
  }

  assertMessageQuota(tenantId: string, count = 1): void {
    const tenant = this.tenant(tenantId);
    const limit = this.quotasFor(tenant).messagesPerMonth;
    if (limit === null) return;
    if (this.usage(tenantId).messagesThisMonth + count > limit) {
      throw this.quotaError('messagesPerMonth', limit, tenant.plan);
    }
  }

  /** Server-side plan assignment (approved order / platform admin / seed only). */
  assignPlan(tenantId: string, plan: Plan, actor: string,
    opts: { status?: SubscriptionStatus; periodDays?: number; preservePeriod?: boolean } = {}): Tenant {
    // Validate EVERYTHING before mutating (root assign is atomic): a bad
    // status/periodDays must not leave the plan half-assigned.
    if (!PLANS.includes(plan)) throw badRequest(`plan must be one of ${PLANS.join(', ')}`);
    const status = opts.status === undefined ? 'active' : opts.status;
    if (!['trial', 'active', 'suspended'].includes(status)) {
      throw badRequest('status must be trial, active or suspended');
    }
    if (opts.periodDays !== undefined
      && (typeof opts.periodDays !== 'number' || !Number.isInteger(opts.periodDays)
        || opts.periodDays < 1 || opts.periodDays > 3650)) {
      throw badRequest('periodDays must be an integer between 1 and 3650');
    }
    const tenant = this.tenant(tenantId);
    const previousPlan = tenant.plan;
    const now = this.nowFn();
    tenant.plan = plan;
    tenant.subscriptionStatus = status;
    tenant.suspendedReason = status === 'suspended' ? 'suspended_by_platform' : null;
    tenant.planAssignedBy = actor;
    tenant.planAssignedAt = new Date(now).toISOString();
    if (status === 'active' && !opts.preservePeriod) {
      const base = tenant.currentPeriodEndsAt && new Date(tenant.currentPeriodEndsAt).getTime() > now
        ? new Date(tenant.currentPeriodEndsAt).getTime() : now;
      tenant.currentPeriodEndsAt = new Date(base + (opts.periodDays ?? 30) * DAY_MS).toISOString();
    }
    if (status === 'active' && opts.preservePeriod && !tenant.currentPeriodEndsAt) {
      tenant.currentPeriodEndsAt = new Date(now + (opts.periodDays ?? 30) * DAY_MS).toISOString();
    }
    if (status === 'trial') {
      tenant.trialEndsAt = new Date(now + (opts.periodDays ?? this.trialDays) * DAY_MS).toISOString();
    }
    // Project package mirrors the tenant plan (booking gates read package).
    for (const p of this.store.projects.values()) {
      if (p.tenantId === tenantId) p.package = plan;
    }
    // Wave4 BUG-QA2: Starter settings are FORCED booking/reminders/review
    // off (plan gate), so a Starter -> Growth/Premium upgrade auto-enables
    // the paid defaults — same defaults a Growth-created project gets —
    // instead of looking broken until the owner finds the Settings toggles.
    // Only that transition: same-plan reactivation/renewal and
    // Growth<->Premium never override a deliberate off. Downgrade to
    // Starter forces the toggles off again (gate + honest Settings view),
    // so a later re-upgrade re-applies the defaults. Projects with no
    // settings row yet get the defaults from BusinessSettingsService.ensure.
    const wasBookingPlan = planAllowsBooking(previousPlan);
    const isBookingPlan = planAllowsBooking(plan);
    if (wasBookingPlan !== isBookingPlan) {
      for (const settings of this.store.projectSettings.values()) {
        if (settings.tenantId !== tenantId) continue;
        settings.bookingEnabled = isBookingPlan;
        settings.remindersEnabled = isBookingPlan;
        settings.reviewEnabled = isBookingPlan;
        settings.updatedAt = new Date(now).toISOString();
      }
      this.store.auditLog(tenantId, actor,
        isBookingPlan ? 'billing.booking_defaults_enabled' : 'billing.booking_defaults_disabled',
        `${previousPlan} -> ${plan}`);
    }
    this.store.auditLog(tenantId, actor, 'billing.plan_assigned', `${plan}/${tenant.subscriptionStatus}`);
    return tenant;
  }


  listChangeRequests(tenantId: string) {
    return [...this.store.subscriptionChangeRequests.values()]
      .filter((r) => r.tenantId === tenantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  createChangeRequest(tenantId: string, input: { requestedPlan?: unknown; note?: unknown }, actor: string) {
    const tenant = this.tenant(tenantId);
    if (!PLANS.includes(input.requestedPlan as Plan)) throw badRequest(`requestedPlan must be one of ${PLANS.join(', ')}`);
    const requestedPlan = input.requestedPlan as Plan;
    if (requestedPlan === tenant.plan) throw badRequest('That is already your current plan. Choose a different plan to request a change.');
    if (input.note !== undefined && input.note !== null && typeof input.note !== 'string') throw badRequest('note must be a string');
    const pending = this.listChangeRequests(tenantId).find((r) => r.status === 'pending');
    if (pending) throw conflict(`A plan change to ${pending.requestedPlan} is already pending Akspira approval. Cancel it before requesting another.`);
    const now = new Date(this.nowFn()).toISOString();
    const req: SubscriptionChangeRequest = {
      id: this.store.id(), tenantId, tenantName: tenant.name,
      currentPlan: tenant.plan, requestedPlan,
      direction: PLANS.indexOf(requestedPlan) > PLANS.indexOf(tenant.plan) ? 'upgrade' : 'downgrade',
      status: 'pending', note: typeof input.note === 'string' ? input.note.trim().slice(0, 500) || null : null,
      requestedBy: actor, decidedBy: null, decidedAt: null, decisionReason: null,
      createdAt: now, updatedAt: now,
    };
    this.store.subscriptionChangeRequests.set(req.id, req);
    this.store.auditLog(tenantId, actor, 'billing.plan_change_requested', `${req.currentPlan} -> ${requestedPlan}`);
    return req;
  }
  cancelChangeRequest(tenantId: string, id: string, actor: string) {
    const req = this.store.subscriptionChangeRequests.get(id);
    if (!req || req.tenantId !== tenantId) throw notFound('Plan change request not found');
    if (req.status !== 'pending') throw conflict('Only a pending plan change request can be cancelled');
    req.status = 'cancelled'; req.updatedAt = new Date(this.nowFn()).toISOString();
    this.store.auditLog(tenantId, actor, 'billing.plan_change_cancelled', `${req.currentPlan} -> ${req.requestedPlan}`);
    return req;
  }
  platformChangeRequests() {
    return [...this.store.subscriptionChangeRequests.values()]
      .sort((a, b) => (a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1)
        || b.createdAt.localeCompare(a.createdAt));
  }
  decideChangeRequest(id: string, actor: string, approve: boolean, reason?: unknown) {
    const req = this.store.subscriptionChangeRequests.get(id);
    if (!req) throw notFound('Plan change request not found');
    if (req.status !== 'pending') throw conflict('This plan change request was already decided');
    if (reason !== undefined && reason !== null && typeof reason !== 'string') throw badRequest('reason must be a string');
    const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 500) || null : null;
    const now = new Date(this.nowFn()).toISOString();
    req.decidedBy = actor; req.decidedAt = now; req.decisionReason = cleanReason; req.updatedAt = now;
    if (!approve) {
      req.status = 'rejected';
      this.store.auditLog(req.tenantId, actor, 'billing.plan_change_rejected', `${req.currentPlan} -> ${req.requestedPlan}${cleanReason ? `: ${cleanReason}` : ''}`);
      return req;
    }
    req.status = 'approved';
    // Root approval = payment/terms verified by Akspira (manual model).
    // Upgrade starts a fresh 30-day period; downgrade keeps paid period end.
    this.assignPlan(req.tenantId, req.requestedPlan, actor,
      { status: 'active', periodDays: 30, preservePeriod: req.direction === 'downgrade' });
    this.store.auditLog(req.tenantId, actor, 'billing.plan_change_approved', `${req.currentPlan} -> ${req.requestedPlan}`);
    return req;
  }

  suspend(tenantId: string, actor: string, reason: unknown = 'suspended_by_platform'): Tenant {
    if (reason !== undefined && reason !== null && typeof reason !== 'string') {
      throw badRequest('reason must be a string');
    }
    const cleanReason = (typeof reason === 'string' && reason.trim())
      ? reason.trim().slice(0, 500) : 'suspended_by_platform';
    const tenant = this.tenant(tenantId);
    tenant.subscriptionStatus = 'suspended';
    tenant.suspendedReason = cleanReason;
    this.store.auditLog(tenantId, actor, 'billing.suspended', cleanReason);
    return tenant;
  }

  reactivate(tenantId: string, actor: string, periodDays = 30): Tenant {
    const tenant = this.tenant(tenantId);
    return this.assignPlan(tenantId, tenant.plan, actor, { status: 'active', periodDays });
  }

  private invoiceNumber(): string {
    const year = new Date(this.nowFn()).getUTCFullYear();
    const seq = this.store.billingOrders.size + 1;
    return `AKSP-${year}-${String(seq).padStart(5, '0')}`;
  }

  createOrder(tenantId: string, input: {
    kind: string; plan?: string; projectId?: string; amountPaise?: number;
    reference?: string; method?: string; provider?: string; providerOrderId?: string;
  }, actor: string) {
    this.tenant(tenantId);
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw badRequest('order must be an object');
    }
    // Client-supplied provider/method/providerOrderId are IGNORED (never
    // validated, never stored): those fields are server-set only, by the
    // verified payment webhook. Letting a client bind its own
    // providerOrderId/method='provider' would squat another payment's id
    // and skip the manual-reference requirement on approval.
    void input.provider; void input.providerOrderId; void input.method;
    if (!['subscription', 'wallet_topup'].includes(input.kind)) {
      throw badRequest('kind must be subscription or wallet_topup');
    }
    let plan: Plan | null = null;
    let amountPaise: number;
    let projectId: string | null = null;
    if (input.kind === 'subscription') {
      if (!PLANS.includes(input.plan as Plan)) throw badRequest(`plan must be one of ${PLANS.join(', ')}`);
      plan = input.plan as Plan;
      amountPaise = PLAN_CATALOG[plan].pricePaise; // server-priced, client amount ignored
    } else {
      if (typeof input.projectId !== 'string' || !input.projectId.trim()) {
        throw badRequest('projectId is required for wallet_topup');
      }
      const project = this.store.projects.get(input.projectId);
      if (!project || project.tenantId !== tenantId) throw notFound('Project not found');
      projectId = project.id;
      amountPaise = input.amountPaise as number;
      if (typeof amountPaise !== 'number' || !Number.isInteger(amountPaise)
        || amountPaise < 100 || amountPaise > 10_000_000) {
        throw badRequest('amountPaise must be an integer between 100 (Rs.1) and 10000000 (Rs.1,00,000)');
      }
    }
    const reference = input.reference === undefined || input.reference === null
      || (typeof input.reference === 'string' && !input.reference.trim())
      ? null : assertPaymentReference(input.reference);
    if (reference) {
      // One payment reference funds exactly one order GLOBALLY (normalised
      // comparison). Same tenant + same kind = double-submit of the same
      // payment: return the existing order (idempotent). Any other clash
      // (another tenant, or subscription vs wallet_topup) is a 409 — the
      // same UPI transaction must never fund two credits/activations.
      const norm = normalizePaymentReference(reference);
      const existing = [...this.store.billingOrders.values()].find(
        (o) => o.reference && normalizePaymentReference(o.reference) === norm
          && ['pending', 'paid'].includes(o.status));
      if (existing) {
        if (existing.tenantId === tenantId && existing.kind === input.kind) {
          return this.orderView(existing);
        }
        throw conflict('This payment reference is already attached to another order');
      }
    }
    const order: BillingOrder = {
      id: this.store.id(), tenantId, projectId,
      kind: input.kind as BillingOrder['kind'], plan,
      amountPaise, currency: 'INR', status: 'pending',
      method: 'manual', // server-set; webhook flips to 'provider' on verified payment
      invoiceNumber: this.invoiceNumber(),
      reference,
      provider: null, // server-set by verified webhook only
      providerOrderId: null,
      periodDays: 30, createdBy: actor,
      approvedBy: null, approvedAt: null, rejectedBy: null, rejectionReason: null,
      createdAt: this.store.now(), updatedAt: this.store.now(),
    };
    this.store.billingOrders.set(order.id, order);
    this.store.auditLog(tenantId, actor, 'billing.order_created',
      `${order.invoiceNumber} ${order.kind} ${amountPaise}p`);
    return this.orderView(order);
  }

  /**
   * Invoice document data for an order (API/UI/PDF source). Honest by
   * default: without INVOICE_SELLER_GSTIN this is a proforma/receipt, NOT
   * a GST tax invoice; pending orders are proforma even with a GSTIN.
   * Amount is GST-inclusive; breakup backs out taxable value + GST.
   */
  invoiceFor(order: BillingOrder) {
    const tenant = this.store.tenants.get(order.tenantId);
    const breakup = gstBreakup(order.amountPaise, this.gstRatePercent, this.invoiceGstSplit);
    const description = order.kind === 'subscription' && order.plan
      ? `${PLAN_CATALOG[order.plan].label} — monthly subscription (${order.periodDays} days)`
      : 'WhatsApp message wallet top-up (Meta per-message charges)';
    const isTaxInvoice = Boolean(this.invoiceSellerGstin) && order.status === 'paid';
    return {
      invoiceNumber: order.invoiceNumber,
      documentType: isTaxInvoice ? 'tax_invoice'
        : order.status === 'paid' ? 'payment_receipt' : 'proforma_invoice',
      isTaxInvoice,
      status: order.status,
      issuedAt: order.createdAt,
      paidAt: order.approvedAt,
      currency: order.currency,
      seller: {
        name: this.invoiceSellerName,
        gstin: this.invoiceSellerGstin,
        stateCode: this.invoiceSellerStateCode,
      },
      buyer: {
        tenantId: order.tenantId,
        name: tenant?.name ?? null,
        gstin: null, // not captured yet — collect before issuing tax invoices
        stateCode: null,
      },
      lineItems: [{
        description, quantity: 1,
        taxableValuePaise: breakup.taxableValuePaise,
        gstRatePercent: breakup.gstRatePercent,
        gstAmountPaise: breakup.gstAmountPaise,
        totalPaise: breakup.totalPaise,
      }],
      subtotalExGstPaise: breakup.taxableValuePaise,
      ...breakup,
      amountPaise: order.amountPaise,
      totalFormatted: formatInr(order.amountPaise),
      taxableValueFormatted: formatInr(breakup.taxableValuePaise),
      gstAmountFormatted: formatInr(breakup.gstAmountPaise),
      gstMode: this.gstMode,
      paymentReference: order.reference,
      notes: [
        ...(isTaxInvoice ? [] : [this.invoiceSellerGstin
          ? 'Proforma: becomes a tax invoice once payment is approved.'
          : 'Not a GST tax invoice: seller GSTIN not configured (INVOICE_SELLER_GSTIN).']),
        ...(this.invoiceGstSplit === 'undetermined'
          ? ['CGST/SGST vs IGST split undetermined: place of supply not captured (set INVOICE_GST_SPLIT after CA confirmation).'] : []),
        ...(order.kind === 'wallet_topup'
          ? ['Wallet top-up is an advance against Meta per-message charges; GST treatment to confirm with CA.'] : []),
      ],
    };
  }

  /** Order + computed invoice block (stored order itself stays unchanged). */
  orderView(order: BillingOrder) {
    return { ...order, invoice: this.invoiceFor(order) };
  }

  getOrder(tenantId: string, orderId: string): BillingOrder {
    const o = this.store.billingOrders.get(orderId);
    if (!o || o.tenantId !== tenantId) throw notFound('Billing order not found');
    return o;
  }

  listOrders(tenantId: string) {
    return [...this.store.billingOrders.values()]
      .filter((o) => o.tenantId === tenantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((o) => this.orderView(o));
  }

  submitReference(tenantId: string, orderId: string, reference: string, actor: string) {
    const order = this.getOrder(tenantId, orderId);
    if (order.status !== 'pending') throw badRequest(`Order is ${order.status}; reference cannot change`);
    const ref = assertPaymentReference(reference);
    // One UPI/bank transaction funds exactly one order — globally, across
    // tenants and kinds, on the normalised reference.
    const norm = normalizePaymentReference(ref);
    const clash = [...this.store.billingOrders.values()].find(
      (o) => o.id !== order.id && o.reference
        && normalizePaymentReference(o.reference) === norm
        && ['pending', 'paid'].includes(o.status));
    if (clash) throw conflict('This payment reference is already attached to another order');
    order.reference = ref;
    order.updatedAt = this.store.now();
    this.store.auditLog(tenantId, actor, 'billing.reference_submitted', order.invoiceNumber);
    return this.orderView(order);
  }

  /** Apply a paid order exactly once: plan activation or wallet credit. */
  private applyPaid(order: BillingOrder, actor: string): { applied: boolean } {
    if (order.status === 'paid') return { applied: false };
    if (order.status !== 'pending') throw badRequest(`Order is ${order.status}; cannot mark paid`);
    order.status = 'paid';
    order.approvedBy = actor;
    order.approvedAt = this.store.now();
    order.updatedAt = this.store.now();
    if (order.kind === 'subscription' && order.plan) {
      this.assignPlan(order.tenantId, order.plan, actor, { status: 'active', periodDays: order.periodDays });
    } else if (order.kind === 'wallet_topup' && order.projectId) {
      this.wallet.creditApprovedOrder(order.tenantId, order.projectId, order.amountPaise, order.id, actor);
    }
    this.store.auditLog(order.tenantId, actor, 'billing.order_paid', order.invoiceNumber);
    return { applied: true };
  }

  /** Manual payment approval — platform owner only, never the tenant itself. */
  approveOrder(orderId: string, actor: string) {
    this.requirePlatformAdmin(actor);
    const order = this.store.billingOrders.get(orderId);
    if (!order) throw notFound('Billing order not found');
    if (order.method === 'manual'
      && (!order.reference || !normalizePaymentReference(order.reference))) {
      throw badRequest('Manual order has no payment reference yet; ask the client to submit the UPI/bank reference first');
    }
    // Defence in depth for legacy duplicate rows: never approve a second
    // order carrying a reference another paid order already consumed.
    if (order.reference && order.status === 'pending') {
      const norm = normalizePaymentReference(order.reference);
      const consumed = [...this.store.billingOrders.values()].find(
        (o) => o.id !== order.id && o.reference
          && normalizePaymentReference(o.reference) === norm && o.status === 'paid');
      if (consumed) {
        throw conflict('This payment reference was already consumed by another paid order');
      }
    }
    this.applyPaid(order, actor);
    return this.orderView(order);
  }

  rejectOrder(orderId: string, actor: string, reason?: string) {
    if (reason !== undefined && reason !== null && typeof reason !== 'string') {
      throw badRequest('reason must be a string');
    }
    this.requirePlatformAdmin(actor);
    const order = this.store.billingOrders.get(orderId);
    if (!order) throw notFound('Billing order not found');
    if (order.status !== 'pending') throw badRequest(`Order is ${order.status}; cannot reject`);
    order.status = 'rejected';
    order.rejectedBy = actor;
    order.rejectionReason = reason?.slice(0, 500) || null;
    order.updatedAt = this.store.now();
    this.store.auditLog(order.tenantId, actor, 'billing.order_rejected', order.invoiceNumber);
    return this.orderView(order);
  }

  /**
   * Payment-provider webhook abstraction. Provider-agnostic payload:
   * { eventId, orderId | providerOrderId | invoiceNumber, status: 'paid'|'failed', amountPaise }
   * HMAC-SHA256 over the raw body with PAYMENT_WEBHOOK_SECRET, header
   * `x-payment-signature: sha256=<hex>`. Idempotent by provider+eventId and
   * by order status: duplicate deliveries credit/activate exactly once.
   */
  handleProviderWebhook(provider: string, rawBody: string, signatureHeader: string | undefined) {
    if (!this.paymentWebhookSecret) {
      throw new AppError(503, 'payment_webhook_disabled',
        'PAYMENT_WEBHOOK_SECRET is not configured; provider webhooks are disabled');
    }
    const expected = 'sha256=' + createHmac('sha256', this.paymentWebhookSecret).update(rawBody).digest('hex');
    const given = signatureHeader || '';
    const a = Buffer.from(expected); const b = Buffer.from(given);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new AppError(401, 'bad_signature', 'Payment webhook signature verification failed');
    }
    let body: Record<string, unknown>;
    try { body = JSON.parse(rawBody); } catch { throw badRequest('Webhook body is not valid JSON'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw badRequest('Webhook body must be a JSON object');
    }
    if (typeof body.eventId !== 'string' || !body.eventId.trim() || body.eventId.length > 200) {
      throw badRequest('eventId (string) is required');
    }
    const eventId = body.eventId;
    // amountPaise is REQUIRED on every provider event: a 'paid' event
    // without an amount previously settled the order at whatever amount
    // the order carried, with no proof the provider collected it.
    // 400 (not dedupe-recorded) so a corrected redelivery can still apply.
    if (typeof body.amountPaise !== 'number' || !Number.isInteger(body.amountPaise)
      || body.amountPaise < 0) {
      throw badRequest('amountPaise (integer) is required on payment webhook events');
    }
    for (const field of ['orderId', 'providerOrderId', 'invoiceNumber', 'status'] as const) {
      if (body[field] !== undefined && body[field] !== null && typeof body[field] !== 'string') {
        throw badRequest(`${field} must be a string`);
      }
    }
    const key = `${provider}|${eventId}`;
    const prior = this.store.paymentWebhookEvents.get(key);
    if (prior) return { ok: true, duplicate: true, result: prior.result, orderId: prior.orderId };

    // providerOrderId/invoice matches are scoped to this provider (or an
    // order not yet bound to one): invoice numbers are sequential, so an
    // unscoped match would let one provider settle another's order.
    const providerOk = (o: BillingOrder) => !o.provider || o.provider === provider;
    const order = [...this.store.billingOrders.values()].find((o) =>
      (body.orderId && o.id === String(body.orderId) && providerOk(o))
      || (body.providerOrderId && o.providerOrderId === String(body.providerOrderId) && providerOk(o))
      || (body.invoiceNumber && o.invoiceNumber === String(body.invoiceNumber) && providerOk(o)));
    const record = (result: string, orderId: string | null) => {
      this.store.paymentWebhookEvents.set(key, {
        id: this.store.id(), provider, eventId, orderId,
        status: String(body.status || ''), payloadHash: createHash('sha256').update(rawBody).digest('hex'),
        result, createdAt: this.store.now(), updatedAt: this.store.now(),
      });
      return { ok: true, duplicate: false, result, orderId };
    };
    if (!order) {
      // Not dedupe-recorded: the order may be created a moment later and
      // the provider's retry of this same event must still be applied.
      return { ok: true, duplicate: false, result: 'order_not_found', orderId: null };
    }
    if (body.amountPaise !== order.amountPaise) {
      return record('amount_mismatch', order.id); // never credit a mismatched amount
    }
    if (String(body.status) === 'paid') {
      if (order.status === 'paid') return record('already_paid', order.id);
      if (order.status !== 'pending') return record(`order_${order.status}`, order.id);
      order.method = 'provider'; order.provider = provider;
      this.applyPaid(order, `webhook:${provider}`);
      return record('paid_applied', order.id);
    }
    if (String(body.status) === 'failed') {
      if (order.status === 'pending') {
        order.status = 'failed'; order.updatedAt = this.store.now();
        this.store.auditLog(order.tenantId, `webhook:${provider}`, 'billing.order_failed', order.invoiceNumber);
      }
      return record('failed_recorded', order.id);
    }
    return record('ignored_status', order.id);
  }

  /** Low-balance + subscription alerts for API/UI. */
  alerts(tenantId: string) {
    const tenant = this.tenant(tenantId);
    const status = this.effectiveStatus(tenant);
    const out: Array<{ type: string; severity: 'warning' | 'critical'; message: string; projectId?: string; balancePaise?: number }> = [];
    if (status === 'suspended') {
      out.push({ type: 'subscription_suspended', severity: 'critical',
        message: `Account suspended (${tenant.suspendedReason || 'unpaid'}). Sending is blocked until renewal.` });
    } else if (status === 'trial' && tenant.trialEndsAt) {
      const days = Math.ceil((new Date(tenant.trialEndsAt).getTime() - this.nowFn()) / DAY_MS);
      if (days <= 3) out.push({ type: 'trial_ending', severity: 'warning',
        message: `Trial ends in ${Math.max(0, days)} day(s). Choose a plan to keep sending.` });
    }
    for (const p of this.store.projects.values()) {
      if (p.tenantId !== tenantId) continue;
      const balance = this.wallet.balancePaise(p.id);
      if (balance <= 0) {
        out.push({ type: 'wallet_empty', severity: 'critical', projectId: p.id, balancePaise: balance,
          message: `Wallet for ${p.name} is empty. Template/campaign sends will be blocked.` });
      } else if (balance <= this.lowBalanceThresholdPaise) {
        out.push({ type: 'wallet_low', severity: 'warning', projectId: p.id, balancePaise: balance,
          message: `Wallet for ${p.name} is low (Rs.${(balance / 100).toFixed(2)}). Top up to avoid blocked sends.` });
      }
    }
    // Pilot hardening: number quality + delivery health alerts, wired into
    // dashboard/billing/wallet alert lists (same alerts() source).
    for (const p of this.store.projects.values()) {
      if (p.tenantId !== tenantId) continue;
      const quality = (p.quality || 'unknown').toLowerCase();
      if (['red', 'low', 'flagged'].includes(quality)) {
        out.push({ type: 'quality_low', severity: 'critical', projectId: p.id,
          message: `WhatsApp quality for ${p.name} is ${quality}. Pause marketing campaigns and check opt-in/opt-out handling before Meta restricts the number.` });
      } else if (['yellow', 'medium'].includes(quality)) {
        out.push({ type: 'quality_medium', severity: 'warning', projectId: p.id,
          message: `WhatsApp quality for ${p.name} is ${quality}. Reduce campaign volume and watch blocks/reports.` });
      }
      if (p.phoneNumberId && p.messagingLimit > 0 && p.messagingLimit <= 250) {
        out.push({ type: 'messaging_limit_low', severity: 'warning', projectId: p.id,
          message: `Messaging limit for ${p.name} is ${p.messagingLimit}/day. Complete Meta verification to raise it before large campaigns.` });
      }
      const failed = [...this.store.messages.values()]
        .filter((m) => m.tenantId === tenantId && m.projectId === p.id
          && m.direction === 'out' && m.status === 'failed').length;
      if (failed > 0) {
        out.push({ type: 'failed_messages', severity: failed >= 10 ? 'critical' : 'warning', projectId: p.id,
          message: `${failed} failed message(s) for ${p.name}. Open Reports -> Failed messages to retry or fix the cause.` });
      }
      const rejected = [...this.store.templates.values()]
        .filter((t) => t.tenantId === tenantId && t.projectId === p.id && t.status === 'rejected');
      for (const t of rejected) {
        out.push({ type: 'template_rejected', severity: 'warning', projectId: p.id,
          message: `Template ${t.name} was rejected by Meta${t.rejectionReason ? `: ${t.rejectionReason}` : ''}. Edit and resubmit.` });
      }
    }
    if (!this.metaRatesVerified) {
      out.push({ type: 'meta_rates_unverified', severity: 'warning',
        message: `Meta per-message rates are researched India placeholders (ex-GST) and NOT verified by Karuna against Meta yet. Verify before billing clients. GST mode: ${this.gstMode} (wallet debit ${this.gstMode === 'wallet' ? 'includes' : 'excludes'} GST).` });
    }
    return out;
  }

  view(tenantId: string) {
    const tenant = this.tenant(tenantId);
    return {
      plan: tenant.plan,
      subscriptionStatus: this.effectiveStatus(tenant),
      trialEndsAt: tenant.trialEndsAt ?? null,
      currentPeriodEndsAt: tenant.currentPeriodEndsAt ?? null,
      suspendedReason: tenant.suspendedReason ?? null,
      catalog: PLANS.map((p) => ({ plan: p, ...PLAN_CATALOG[p] })),
      quotas: this.quotasFor(tenant),
      usage: this.usage(tenantId),
      orders: this.listOrders(tenantId),
      changeRequests: this.listChangeRequests(tenantId),
      alerts: this.alerts(tenantId),
      metaRatesPaise: this.rates,
      metaRatesMilliPaise: this.ratesMilliPaise,
      metaGstRatePercent: this.gstRatePercent,
      metaRatesExcludingGst: true,
      metaRatesVerified: this.metaRatesVerified,
      // Aliases + GST truth for UI data consumers (backend-only surface).
      ratesVerified: this.metaRatesVerified,
      gstMode: this.gstMode,
      gstInWalletDebit: this.gstMode === 'wallet',
      walletDebitRatesPaise: this.walletDebitRatesPaise,
      gstNote: this.gstMode === 'wallet'
        ? `Wallet debits include GST ${this.gstRatePercent}% on top of the ex-GST Meta rate (BILLING_GST_MODE=wallet).`
        : `Wallet debits are ex-GST; GST ${this.gstRatePercent}% is shown on the invoice breakup only (BILLING_GST_MODE=invoice_only, safe default).`,
      invoiceSeller: {
        name: this.invoiceSellerName,
        gstinConfigured: Boolean(this.invoiceSellerGstin),
        stateCode: this.invoiceSellerStateCode,
        gstSplit: this.invoiceGstSplit,
      },
      ...(this.metaRatesVerified ? {} : {
        metaRatesWarning: `UNVERIFIED researched rates (marketing 86.31p, utility/auth/service 11.5p ex-GST; wallet debits whole-paise rounded ${this.gstMode === 'wallet' ? 'incl. GST' : 'ex-GST, GST invoice-only'}) — Karuna must confirm Meta India pricing + GST treatment and set META_RATES_VERIFIED=true before charging clients.`,
      }),
      lowBalanceThresholdPaise: this.lowBalanceThresholdPaise,
      manualPaymentNote: 'Pay by UPI/bank, submit the transaction reference on the order; Akspira approves after verifying receipt. Wallet/plan activates only after approval.',
    };
  }
}
