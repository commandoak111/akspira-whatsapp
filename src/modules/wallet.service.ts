import type { Store } from '../store/store.ts';
import type { MessageCategory } from '../store/types.ts';
import { AppError, badRequest } from '../core/errors.ts';

export class WalletService {
  store: Store;
  rates: Record<MessageCategory, number>;
  constructor(store: Store, rates: Record<MessageCategory, number>) {
    this.store = store;
    this.rates = rates;
  }

  balancePaise(projectId: string): number {
    return this.store.walletBalances.get(projectId) ?? 0;
  }

  topUp(tenantId: string, projectId: string, amountPaise: number, actor: string): number {
    if (!Number.isInteger(amountPaise) || amountPaise <= 0) throw badRequest('amountPaise must be a positive integer');
    const balance = this.balancePaise(projectId) + amountPaise;
    this.store.walletBalances.set(projectId, balance);
    this.store.walletLedger.push({
      id: this.store.id(), tenantId, projectId, amountPaise, category: 'topup',
      reason: `Top-up by ${actor}`, balanceAfterPaise: balance, createdAt: this.store.now(),
    });
    return balance;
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
      reason, balanceAfterPaise: after, createdAt: this.store.now(),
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
