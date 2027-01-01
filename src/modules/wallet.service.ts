import type { Store } from '../store/store.ts';
import type { MessageCategory } from '../store/types.ts';
import { AppError, badRequest, conflict, notFound } from '../core/errors.ts';

/**
 * Wallet (Slice 3 hardened):
 * - NO direct mint. Credit only via creditApprovedOrder() after a manual
 *   payment is platform-owner approved or a provider webhook is verified;
 *   idempotent by billing order id (ledger referenceId).
 * - Debits are synchronous check-then-set: atomic within the single API
 *   process event loop, so concurrent sends cannot overdraw. Cross-process
 *   safety comes from the Postgres persister single-writer advisory lock;
 *   a true multi-writer deployment still needs row-level wallet locking.
 * - Team A pilot audit: every money mutation validates its amount/rate
 *   (a missing rate config used to make the balance NaN), credits verify
 *   the project really belongs to the tenant, and debit/refund pairs carry
 *   a caller-supplied referenceId so a repeated refund for the same send
 *   attempt credits back exactly once.
 */
export interface WalletOptions {
  nowFn?: () => number;
  /** Free service replies per project per IST calendar month (Meta: 1,000/number). */
  freeServicePerMonth?: number;
  /**
   * GST mode the debit rates were built with (config.walletDebitRatesPaise).
   * 'invoice_only' (default, safe): rates are ex-GST, GST is invoice-only.
   * 'wallet': rates already include GST. Metadata for ledger/UI truth —
   * the debit math itself just uses `rates`.
   */
  gstMode?: 'invoice_only' | 'wallet';
  gstRatePercent?: number;
}

/** IST calendar-month key (YYYY-MM) for an instant — Meta free-service window. */
export function istMonthKey(ms: number): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit',
  }).format(new Date(ms));
  return parts; // en-CA gives YYYY-MM
}

export class WalletService {
  store: Store;
  rates: Record<MessageCategory, number>;
  nowFn: () => number;
  freeServicePerMonth: number;
  gstMode: 'invoice_only' | 'wallet';
  gstRatePercent: number;
  private locks = new Map<string, Promise<unknown>>();
  constructor(store: Store, rates: Record<MessageCategory, number>, opts: WalletOptions = {}) {
    this.store = store;
    this.rates = rates;
    this.nowFn = opts.nowFn || (() => Date.now());
    this.freeServicePerMonth = opts.freeServicePerMonth ?? 1000;
    this.gstMode = opts.gstMode ?? 'invoice_only';
    this.gstRatePercent = opts.gstRatePercent ?? 18;
  }

  /**
   * Service messages already counted against this month's free allowance
   * for a project: service debits (paid or Rs.0 free) minus service
   * refunds, in the current IST month. Ledger-derived, so it survives
   * Postgres reload with no extra table.
   */
  serviceUsedThisMonth(projectId: string): number {
    // IST has no DST: month window is a fixed UTC+5:30 offset range.
    const [y, m] = istMonthKey(this.nowFn()).split('-').map(Number);
    const startMs = Date.UTC(y, m - 1, 1) - 5.5 * 60 * 60 * 1000;
    const endMs = Date.UTC(y, m, 1) - 5.5 * 60 * 60 * 1000;
    let used = 0;
    for (const e of this.store.walletLedger) {
      if (e.projectId !== projectId) continue;
      const t = new Date(e.createdAt).getTime();
      if (t < startMs || t >= endMs) continue;
      if (e.category === 'service') used += 1;
      else if (e.category === 'adjustment' && e.reason.startsWith('Refund (service)')) used -= 1;
    }
    return Math.max(0, used);
  }

  serviceAllowance(projectId: string) {
    const used = this.serviceUsedThisMonth(projectId);
    return {
      freePerMonth: this.freeServicePerMonth,
      usedThisMonth: used,
      remainingFree: Math.max(0, this.freeServicePerMonth - used),
      month: istMonthKey(this.nowFn()),
      timezone: 'Asia/Kolkata',
      nextServiceCostPaise: used < this.freeServicePerMonth ? 0 : (this.rates.service ?? 0),
      gstMode: this.gstMode,
      gstInWalletDebit: this.gstMode === 'wallet',
    };
  }

  balancePaise(projectId: string): number {
    return this.store.walletBalances.get(projectId) ?? 0;
  }

  /** Serialise async wallet work per project (webhook credit vs sends). */
  async withProjectLock<T>(projectId: string, fn: () => T | Promise<T>): Promise<T> {
    const prev = this.locks.get(projectId) || Promise.resolve();
    const run = prev.then(fn, fn);
    this.locks.set(projectId, run.catch(() => undefined));
    return run;
  }

  /**
   * Credit a wallet top-up from an APPROVED billing order. Calling twice
   * with the same orderId credits once (duplicate webhook/approval safe).
   */
  creditApprovedOrder(tenantId: string, projectId: string, amountPaise: number,
    orderId: string, actor: string): { balancePaise: number; credited: boolean } {
    if (!Number.isInteger(amountPaise) || amountPaise <= 0) throw badRequest('amountPaise must be a positive integer');
    if (!orderId) throw badRequest('orderId is required to credit a wallet');
    const project = this.store.projects.get(projectId);
    if (!project || project.tenantId !== tenantId) throw notFound('Project not found');
    const existing = this.store.walletLedger.find((e) => e.referenceId === orderId && e.category === 'topup');
    if (existing) {
      // Same order id replayed against a different tenant/project is a bug
      // or an attack, never a silent no-op credit to the wrong wallet.
      if (existing.tenantId !== tenantId || existing.projectId !== projectId) {
        throw conflict('Top-up order was already credited to a different project');
      }
      return { balancePaise: this.balancePaise(projectId), credited: false };
    }
    const balance = this.balancePaise(projectId) + amountPaise;
    this.store.walletBalances.set(projectId, balance);
    this.store.walletLedger.push({
      id: this.store.id(), tenantId, projectId, amountPaise, category: 'topup',
      reason: `Approved top-up order ${orderId} by ${actor}`,
      balanceAfterPaise: balance, createdAt: this.store.now(), referenceId: orderId,
    });
    return { balancePaise: balance, credited: true };
  }

  /** Would-be cost of one message (free-service allowance applied). No writes. */
  quoteMessageCostPaise(projectId: string, category: MessageCategory): number {
    let cost = this.rates[category];
    if (category === 'service'
      && this.serviceUsedThisMonth(projectId) < this.freeServicePerMonth) cost = 0;
    if (!Number.isInteger(cost) || cost < 0) {
      throw new AppError(500, 'rate_not_configured', `Message rate for ${category} is not configured`);
    }
    return cost;
  }

  /** Affordability check for a would-be message cost, without debiting (mock sends, WA-A2). */
  assertCanAffordMessage(projectId: string, category: MessageCategory): number {
    const cost = this.quoteMessageCostPaise(projectId, category);
    this.assertCanAfford(projectId, cost);
    return cost;
  }

  /**
   * Debit a fixed amount up-front (campaign reservation, WA-A5).
   * Idempotent by referenceId: replaying the same reservation reference
   * never debits twice. Release via refundMessage with its own reference.
   */
  debitAmount(tenantId: string, projectId: string, category: MessageCategory,
    amountPaise: number, reason: string, referenceId: string): number {
    if (!Number.isInteger(amountPaise) || amountPaise < 0) {
      throw new AppError(500, 'rate_not_configured', 'Debit amount must be a non-negative integer (paise)');
    }
    if (amountPaise === 0) return 0;
    const existing = this.store.walletLedger.find(
      (e) => e.referenceId === referenceId && e.category === category && e.amountPaise < 0);
    if (existing) {
      if (existing.tenantId !== tenantId || existing.projectId !== projectId) {
        throw conflict('Debit reference was already used for a different project');
      }
      return -existing.amountPaise;
    }
    this.assertCanAfford(projectId, amountPaise);
    const after = this.balancePaise(projectId) - amountPaise;
    this.store.walletBalances.set(projectId, after);
    this.store.walletLedger.push({
      id: this.store.id(), tenantId, projectId, amountPaise: -amountPaise, category,
      reason, balanceAfterPaise: after, createdAt: new Date(this.nowFn()).toISOString(),
      referenceId,
    });
    return amountPaise;
  }

  /** Debit one message. Throws BEFORE any send if balance is insufficient. */
  debitMessage(tenantId: string, projectId: string, category: MessageCategory, reason: string,
    referenceId?: string): number {
    // Wave2: first N service replies/month/project are free (Meta rule).
    // A Rs.0 ledger entry is still written so the count is durable and
    // auditable; a failed dispatch refunds via a service adjustment entry
    // (see refundMessage) which restores the free slot.
    const freeService = category === 'service'
      && this.serviceUsedThisMonth(projectId) < this.freeServicePerMonth;
    const cost = this.quoteMessageCostPaise(projectId, category);
    const balance = this.balancePaise(projectId);
    if (cost > balance) {
      throw new AppError(402, 'insufficient_wallet_balance',
        `Wallet balance ${balance} paise is below ${category} message cost ${cost} paise`);
    }
    const after = balance - cost;
    this.store.walletBalances.set(projectId, after);
    this.store.walletLedger.push({
      id: this.store.id(), tenantId, projectId, amountPaise: -cost, category,
      reason: freeService ? `${reason} (free service allowance)`
        : this.gstMode === 'wallet' ? `${reason} (incl. GST ${this.gstRatePercent}%)`
        : `${reason} (ex-GST; GST invoice-only)`, 
      balanceAfterPaise: after, createdAt: new Date(this.nowFn()).toISOString(),
      referenceId: referenceId ?? null,
    });
    return cost;
  }

  /** Credit back a debit when Meta dispatch fails, so clients never pay for unsent messages. */
  refundMessage(tenantId: string, projectId: string, category: MessageCategory, costPaise: number, reason: string,
    referenceId?: string): number {
    // WA-A21: non-integer/NaN/negative refunds are rejected, never
    // silently credited (a fractional refund would drift the ledger
    // from integer paise). NaN previously no-opped via isFinite check.
    if (!Number.isInteger(costPaise) || costPaise < 0) {
      throw badRequest('Refund amount must be a non-negative integer (paise)');
    }
    if (costPaise === 0) {
      // Free service message that failed to dispatch: record a Rs.0
      // service refund so the free slot is restored (idempotent by ref).
      if (category === 'service' && referenceId
        && !this.store.walletLedger.some((e) => e.referenceId === referenceId && e.category === 'adjustment')) {
        this.store.walletLedger.push({
          id: this.store.id(), tenantId, projectId, amountPaise: 0, category: 'adjustment',
          reason: `Refund (service): ${reason}`, balanceAfterPaise: this.balancePaise(projectId),
          createdAt: new Date(this.nowFn()).toISOString(), referenceId,
        });
      }
      return this.balancePaise(projectId);
    }
    if (referenceId) {
      // Idempotent refund: the same failed send attempt refunded twice
      // (double catch / retried error handling) credits back once only.
      const existing = this.store.walletLedger.find(
        (e) => e.referenceId === referenceId && e.category === 'adjustment');
      if (existing) return this.balancePaise(projectId);
    }
    // WA-QA wallet invariant: a refund can never exceed the debit it
    // reverses (refund:<debitRef> / campaign-release: -> campaign-reserve:),
    // otherwise a buggy caller mints wallet money.
    if (referenceId) {
      const debitRef = referenceId.startsWith('refund:') ? referenceId.slice('refund:'.length)
        : referenceId.startsWith('campaign-release:')
          ? `campaign-reserve:${referenceId.slice('campaign-release:'.length)}` : null;
      if (debitRef) {
        const debit = this.store.walletLedger.find(
          (e) => e.referenceId === debitRef && e.amountPaise < 0 && e.projectId === projectId);
        if (debit) costPaise = Math.min(costPaise, -debit.amountPaise);
      }
    }
    const after = this.balancePaise(projectId) + costPaise;
    this.store.walletBalances.set(projectId, after);
    this.store.walletLedger.push({
      id: this.store.id(), tenantId, projectId, amountPaise: costPaise, category: 'adjustment',
      reason: `Refund (${category}): ${reason}`, balanceAfterPaise: after, createdAt: this.store.now(),
      referenceId: referenceId ?? null,
    });
    return after;
  }

  assertCanAfford(projectId: string, totalPaise: number): void {
    if (!Number.isInteger(totalPaise) || totalPaise < 0) {
      throw new AppError(500, 'rate_not_configured', 'Message rates are not configured');
    }
    if (totalPaise > this.balancePaise(projectId)) {
      throw new AppError(402, 'insufficient_wallet_balance',
        `Wallet balance ${this.balancePaise(projectId)} paise is below required ${totalPaise} paise`);
    }
  }

  ledger(tenantId: string, projectId: string) {
    return this.store.walletLedger.filter((e) => e.tenantId === tenantId && e.projectId === projectId);
  }
}
