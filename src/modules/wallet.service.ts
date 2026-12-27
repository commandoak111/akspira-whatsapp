import type { Store } from '../store/store.ts';
import type { MessageCategory } from '../store/types.ts';
import { AppError, badRequest } from '../core/errors.ts';

/**
 * Wallet (Slice 3 hardened):
 * - NO direct mint. Credit only via creditApprovedOrder() after a manual
 *   payment is platform-owner approved or a provider webhook is verified;
 *   idempotent by billing order id (ledger referenceId).
 * - Debits are synchronous check-then-set: atomic within the single API
 *   process event loop, so concurrent sends cannot overdraw. Cross-process
 *   safety comes from the Postgres persister single-writer advisory lock;
 *   a true multi-writer deployment still needs row-level wallet locking.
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
    const existing = this.store.walletLedger.find((e) => e.referenceId === orderId && e.category === 'topup');
    if (existing) return { balancePaise: this.balancePaise(projectId), credited: false };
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
  debitMessage(tenantId: string, projectId: string, category: MessageCategory, reason: string): number {
    const cost = this.rates[category];
    const balance = this.balancePaise(projectId);
    if (cost > balance) {
      throw new AppError(402, 'insufficient_wallet_balance',
        `Wallet balance ${balance} paise is below ${category} message cost ${cost} paise`);
    }
    const after = balance - cost;
    this.store.walletBalances.set(projectId, after);
    this.store.walletLedger.push({
      id: this.store.id(), tenantId, projectId, amountPaise: -cost, category,
      reason, balanceAfterPaise: after, createdAt: this.store.now(), referenceId: null,
    });
    return cost;
  }

  /** Credit back a debit when Meta dispatch fails, so clients never pay for unsent messages. */
  refundMessage(tenantId: string, projectId: string, category: MessageCategory, costPaise: number, reason: string): number {
    if (costPaise <= 0) return this.balancePaise(projectId);
    const after = this.balancePaise(projectId) + costPaise;
    this.store.walletBalances.set(projectId, after);
    this.store.walletLedger.push({
      id: this.store.id(), tenantId, projectId, amountPaise: costPaise, category: 'adjustment',
      reason: `Refund (${category}): ${reason}`, balanceAfterPaise: after, createdAt: this.store.now(),
      referenceId: null,
    });
    return after;
  }

  assertCanAfford(projectId: string, totalPaise: number): void {
    if (totalPaise > this.balancePaise(projectId)) {
      throw new AppError(402, 'insufficient_wallet_balance',
        `Wallet balance ${this.balancePaise(projectId)} paise is below required ${totalPaise} paise`);
    }
  }

  ledger(tenantId: string, projectId: string) {
    return this.store.walletLedger.filter((e) => e.tenantId === tenantId && e.projectId === projectId);
  }
}
