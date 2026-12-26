import type { Store } from '../store/store.ts';
import type { MessageCategory } from '../store/types.ts';

export interface ReportRange { from?: string; to?: string; projectId?: string }

const CATEGORIES: MessageCategory[] = ['service', 'utility', 'marketing', 'authentication'];
const dayOf = (iso: string) => iso.slice(0, 10); // UTC day bucket

/**
 * Tenant-scoped reports: messages by category/day, wallet spend vs
 * Meta-category totals reconciliation, bookings, opt-outs.
 * Reconciliation: expected spend = sum(outbound billable messages x rate);
 * actual spend = sum(wallet debits by category, net of refunds);
 * difference should be 0 — non-zero flags a billing bug before clients see it.
 */
export class ReportsService {
  store: Store;
  rates: Record<MessageCategory, number>;
  constructor(store: Store, rates: Record<MessageCategory, number>) {
    this.store = store; this.rates = rates;
  }

  summary(tenantId: string, range: ReportRange = {}) {
    const from = range.from ? new Date(range.from).getTime() : 0;
    const to = range.to ? new Date(range.to).getTime() : Number.POSITIVE_INFINITY;
    const inRange = (iso: string) => {
      const t = new Date(iso).getTime();
      return t >= from && t <= to;
    };
    const messages = [...this.store.messages.values()].filter((m) =>
      m.tenantId === tenantId && (!range.projectId || m.projectId === range.projectId) && inRange(m.createdAt));
    const outbound = messages.filter((m) => m.direction === 'out' && m.status !== 'failed');
    const inbound = messages.filter((m) => m.direction === 'in');

    const byCategory: Record<string, { sent: number; failed: number; expectedSpendPaise: number }> = {};
    for (const cat of CATEGORIES) byCategory[cat] = { sent: 0, failed: 0, expectedSpendPaise: 0 };
    const byDay: Record<string, { inbound: number; outbound: number }> = {};
    for (const m of messages) {
      const day = dayOf(m.createdAt);
      byDay[day] = byDay[day] || { inbound: 0, outbound: 0 };
      if (m.direction === 'in') byDay[day].inbound += 1; else byDay[day].outbound += 1;
      if (m.direction === 'out') {
        if (m.status === 'failed') byCategory[m.category].failed += 1;
        else {
          byCategory[m.category].sent += 1;
          byCategory[m.category].expectedSpendPaise += this.rates[m.category] ?? 0;
        }
      }
    }

    const ledger = this.store.walletLedger.filter((e) =>
      e.tenantId === tenantId && (!range.projectId || e.projectId === range.projectId) && inRange(e.createdAt));
    const walletByCategory: Record<string, number> = {};
    let topUpsPaise = 0;
    for (const e of ledger) {
      if (e.category === 'topup') { topUpsPaise += e.amountPaise; continue; }
      if (e.category === 'adjustment') {
        // Refunds are positive adjustments; attribute against total spend below.
        walletByCategory.adjustment = (walletByCategory.adjustment || 0) + e.amountPaise;
        continue;
      }
      walletByCategory[e.category] = (walletByCategory[e.category] || 0) + (-e.amountPaise);
    }
    const expectedSpendPaise = CATEGORIES.reduce((s, c) => s + byCategory[c].expectedSpendPaise, 0);
    const debitedPaise = CATEGORIES.reduce((s, c) => s + (walletByCategory[c] || 0), 0);
    const refundedPaise = walletByCategory.adjustment || 0;
    const actualSpendPaise = debitedPaise - refundedPaise;

    const bookings = [...this.store.bookings.values()].filter((b) =>
      b.tenantId === tenantId && (!range.projectId || b.projectId === range.projectId) && inRange(b.createdAt));
    const contacts = [...this.store.contacts.values()].filter((c) =>
      c.tenantId === tenantId && (!range.projectId || c.projectId === range.projectId));
    const optOuts = contacts.filter((c) => !c.optedIn && c.optedOutAt && inRange(c.optedOutAt)).length;

    return {
      range: { from: range.from || null, to: range.to || null, projectId: range.projectId || null },
      messages: {
        inbound: inbound.length, outbound: outbound.length,
        failed: messages.filter((m) => m.direction === 'out' && m.status === 'failed').length,
        byCategory, byDay,
      },
      wallet: {
        topUpsPaise, debitedPaise, refundedPaise, actualSpendPaise,
        byCategory: walletByCategory,
      },
      reconciliation: {
        expectedSpendPaise, actualSpendPaise,
        differencePaise: actualSpendPaise - expectedSpendPaise,
        reconciled: actualSpendPaise === expectedSpendPaise,
        note: 'Rates are placeholders until Meta India pricing is verified.',
      },
      bookings: {
        total: bookings.length,
        confirmed: bookings.filter((b) => b.status === 'confirmed').length,
        cancelled: bookings.filter((b) => b.status === 'cancelled').length,
        completed: bookings.filter((b) => b.status === 'completed').length,
      },
      contacts: { total: contacts.length, optedIn: contacts.filter((c) => c.optedIn).length, optOutsInRange: optOuts },
    };
  }
}
