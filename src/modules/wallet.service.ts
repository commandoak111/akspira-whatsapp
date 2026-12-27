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
export class WalletService {
  store: Store;
  rates: Record<MessageCategory, number>;
  private locks = new Map<string, Promise<unknown>>();
  constructor(store: Store, rates: Record<MessageCategory, number>) {
    this.store = store;
    this.rates = rates;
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

  /** Debit one message. Throws BEFORE any send if balance is insufficient. */
  debitMessage(tenantId: string, projectId: string, category: MessageCategory, reason: string,
    referenceId?: string): number {
    const cost = this.rates[category];
    if (!Number.isInteger(cost) || cost < 0) {
      // Misconfigured/missing rate must fail loudly BEFORE touching the
      // balance: undefined/NaN here previously poisoned the wallet to NaN.
      throw new AppError(500, 'rate_not_configured', `Message rate for ${category} is not configured`);
    }
    const balance = this.balancePaise(projectId);
    if (cost > balance) {
      throw new AppError(402, 'insufficient_wallet_balance',
        `Wallet balance ${balance} paise is below ${category} message cost ${cost} paise`);
    }
    const after = balance - cost;
    this.store.walletBalances.set(projectId, after);
    this.store.walletLedger.push({
      id: this.store.id(), tenantId, projectId, amountPaise: -cost, category,
      reason, balanceAfterPaise: after, createdAt: this.store.now(), referenceId: referenceId ?? null,
    });
    return cost;
  }

  /** Credit back a debit when Meta dispatch fails, so clients never pay for unsent messages. */
  refundMessage(tenantId: string, projectId: string, category: MessageCategory, costPaise: number, reason: string,
    referenceId?: string): number {
    if (!Number.isFinite(costPaise) || costPaise <= 0) return this.balancePaise(projectId);
    if (referenceId) {
      // Idempotent refund: the same failed send attempt refunded twice
      // (double catch / retried error handling) credits back once only.
      const existing = this.store.walletLedger.find(
        (e) => e.referenceId === referenceId && e.category === 'adjustment');
      if (existing) return this.balancePaise(projectId);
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
    if (!Number.isFinite(totalPaise) || totalPaise < 0) {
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
