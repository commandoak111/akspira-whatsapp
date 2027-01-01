import type { Store } from '../store/store.ts';
import type { MessageCategory } from '../store/types.ts';
import { badRequest } from '../core/errors.ts';
import { csvEscape } from './contacts-csv.ts';
import { istMonthKey } from './wallet.service.ts';
import { isValidTimezone } from './business-settings.service.ts';

export interface ReportRange { from?: string; to?: string; projectId?: string; timezone?: string }

const CATEGORIES: MessageCategory[] = ['service', 'utility', 'marketing', 'authentication'];
/** Day bucket in the report timezone (default Asia/Kolkata, not UTC). */
export function dayInTimezone(iso: string, timezone = 'Asia/Kolkata'): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10); // invalid timezone: UTC fallback, never crash a report
  }
}
// Wave2 (BUG-15): reuse contacts csvEscape — formula-injection prefix
// (= + - @ tab CR) + RFC4180 quoting. The old local csvCell let a crafted
// ?timezone==2+5+cmd land as a live spreadsheet formula.
const csvCell = (v: unknown) => csvEscape(String(v ?? ''));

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
  freeServicePerMonth: number;
  constructor(store: Store, rates: Record<MessageCategory, number>,
    opts: { freeServicePerMonth?: number } = {}) {
    this.store = store; this.rates = rates;
    this.freeServicePerMonth = opts.freeServicePerMonth ?? 1000;
  }

  summary(tenantId: string, range: ReportRange = {}) {
    // Date-range API (already supported; now validated): invalid dates or
    // from>to are 400 instead of silently empty/garbage reports.
    const from = range.from ? new Date(range.from).getTime() : 0;
    const to = range.to ? new Date(range.to).getTime() : Number.POSITIVE_INFINITY;
    if (range.from && Number.isNaN(from)) throw badRequest('from must be a valid date/time');
    if (range.to && Number.isNaN(to)) throw badRequest('to must be a valid date/time');
    if (from > to) throw badRequest('from must be before to');
    // Invalid timezone is a 400, not a silent UTC fallback: day buckets
    // in the wrong timezone make the report quietly wrong.
    if (range.timezone !== undefined && !isValidTimezone(range.timezone)) {
      throw badRequest(`timezone must be a valid IANA name, got "${range.timezone}"`);
    }
    const inRange = (iso: string) => {
      const t = new Date(iso).getTime();
      return t >= from && t <= to;
    };
    const messages = [...this.store.messages.values()].filter((m) =>
      m.tenantId === tenantId && (!range.projectId || m.projectId === range.projectId) && inRange(m.createdAt));
    // WA-A2: mock dispatches are not outbound sends; 'unknown' (WA-A6)
    // may have been delivered and was debited, so it counts + reconciles.
    const outbound = messages.filter((m) => m.direction === 'out' && m.status !== 'failed' && m.status !== 'mock');
    const inbound = messages.filter((m) => m.direction === 'in');

    // Wave2: service replies are free for the first N per project per IST
    // month. Expected spend must mirror the wallet: rank ALL service
    // sends (not just in-range) per project-month; only sends beyond the
    // allowance are billable. Failed sends never count (wallet refunds).
    const billableServiceIds = new Set<string>();
    {
      const counts = new Map<string, number>();
      const serviceSends = [...this.store.messages.values()]
        .filter((m) => m.tenantId === tenantId && m.direction === 'out'
          && m.category === 'service' && m.status !== 'failed' && m.status !== 'mock'
          && (!range.projectId || m.projectId === range.projectId))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      for (const m of serviceSends) {
        const key = `${m.projectId}|${istMonthKey(new Date(m.createdAt).getTime())}`;
        const n = (counts.get(key) || 0) + 1;
        counts.set(key, n);
        if (n > this.freeServicePerMonth) billableServiceIds.add(m.id);
      }
    }
    const byCategory: Record<string, { sent: number; failed: number; expectedSpendPaise: number }> = {};
    for (const cat of CATEGORIES) byCategory[cat] = { sent: 0, failed: 0, expectedSpendPaise: 0 };
    const byDay: Record<string, { inbound: number; outbound: number; failed: number }> = {};
    for (const m of messages) {
      const day = dayInTimezone(m.createdAt, range.timezone || 'Asia/Kolkata');
      byDay[day] = byDay[day] || { inbound: 0, outbound: 0, failed: 0 };
      // byDay.outbound excludes failed so daily rows sum to the outbound
      // total (previously included failed and disagreed with the total).
      if (m.direction === 'in') byDay[day].inbound += 1;
      else if (m.status === 'failed') byDay[day].failed += 1;
      else if (m.status !== 'mock') byDay[day].outbound += 1;
      if (m.direction === 'out' && m.status !== 'mock') {
        if (m.status === 'failed') byCategory[m.category].failed += 1;
        else {
          byCategory[m.category].sent += 1;
          if (m.category !== 'service' || billableServiceIds.has(m.id)) {
            byCategory[m.category].expectedSpendPaise += this.rates[m.category] ?? 0;
          }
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
      range: { from: range.from || null, to: range.to || null, projectId: range.projectId || null, timezone: range.timezone || 'Asia/Kolkata' },
      messages: {
        inbound: inbound.length, outbound: outbound.length,
        failed: messages.filter((m) => m.direction === 'out' && m.status === 'failed').length,
        mock: messages.filter((m) => m.direction === 'out' && m.status === 'mock').length,
        unknown: messages.filter((m) => m.direction === 'out' && m.status === 'unknown').length,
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
        note: 'Rates are researched India placeholders (whole-paise rounded, GST per BILLING_GST_MODE wallet debit) until Karuna verifies them against Meta; service expected spend excludes the free monthly allowance; mock dispatches are excluded.',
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

  /** CSV export: summary + IST daily rows + category rows. No PII. */
  exportCsv(tenantId: string, range: ReportRange = {}): string {
    const r = this.summary(tenantId, range);
    const lines: string[] = [];
    lines.push(['section', 'key', 'value', 'detail'].map(csvCell).join(','));
    lines.push(['meta', 'timezone', r.range.timezone, 'Day buckets use this timezone'].map(csvCell).join(','));
    lines.push(['messages', 'inbound', r.messages.inbound, ''].map(csvCell).join(','));
    lines.push(['messages', 'outbound', r.messages.outbound, ''].map(csvCell).join(','));
    lines.push(['messages', 'failed', r.messages.failed, ''].map(csvCell).join(','));
    for (const [cat, v] of Object.entries(r.messages.byCategory)) {
      lines.push(['category', cat, v.sent, `failed=${v.failed} expectedSpendPaise=${v.expectedSpendPaise}`].map(csvCell).join(','));
    }
    for (const day of Object.keys(r.messages.byDay).sort()) {
      const v = r.messages.byDay[day];
      lines.push(['day', day, v.outbound, `inbound=${v.inbound}`].map(csvCell).join(','));
    }
    lines.push(['wallet', 'topUpsPaise', r.wallet.topUpsPaise, ''].map(csvCell).join(','));
    lines.push(['wallet', 'actualSpendPaise', r.wallet.actualSpendPaise, ''].map(csvCell).join(','));
    lines.push(['wallet', 'reconciliationDifferencePaise', r.reconciliation.differencePaise,
      r.reconciliation.reconciled ? 'reconciled' : 'MISMATCH - investigate'].map(csvCell).join(','));
    lines.push(['bookings', 'total', r.bookings.total,
      `confirmed=${r.bookings.confirmed} cancelled=${r.bookings.cancelled} completed=${r.bookings.completed}`].map(csvCell).join(','));
    lines.push(['contacts', 'total', r.contacts.total,
      `optedIn=${r.contacts.optedIn} optOutsInRange=${r.contacts.optOutsInRange}`].map(csvCell).join(','));
    return lines.join('\n') + '\n';
  }
}
