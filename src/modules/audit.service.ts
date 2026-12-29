import type { Store } from '../store/store.ts';
import type { AuditEntry } from '../store/types.ts';
import { badRequest } from '../core/errors.ts';

/** Audit log query (Stage 4): tenant-scoped, filter actor/action/date, newest first. */
export class AuditService {
  store: Store;
  constructor(store: Store) { this.store = store; }

  list(tenantId: string, filter: {
    actor?: string; action?: string; from?: string; to?: string; limit?: number; offset?: number;
  } = {}): { total: number; entries: AuditEntry[] } {
    const from = filter.from ? Date.parse(filter.from) : null;
    const to = filter.to ? Date.parse(filter.to) : null;
    if (filter.from && Number.isNaN(from)) throw badRequest('from must be a valid date/time');
    if (filter.to && Number.isNaN(to)) throw badRequest('to must be a valid date/time');
    // Clamp: NaN -> default 100, huge/Infinity -> 500, negative -> 1.
    const limit = Number.isFinite(filter.limit)
      ? Math.min(500, Math.max(1, Math.floor(filter.limit!)))
      : filter.limit === Number.POSITIVE_INFINITY ? 500 : 100;
    const offset = Number.isFinite(filter.offset)
      ? Math.max(0, Math.floor(filter.offset!)) : 0;
    const matched = this.store.audit
      .filter((e) => e.tenantId === tenantId)
      .filter((e) => !filter.actor || e.actor.toLowerCase().includes(filter.actor.toLowerCase()))
      .filter((e) => !filter.action || e.action.toLowerCase().includes(filter.action.toLowerCase()))
      .filter((e) => from === null || Date.parse(e.createdAt) >= from!)
      .filter((e) => to === null || Date.parse(e.createdAt) <= to!)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { total: matched.length, entries: matched.slice(offset, offset + limit) };
  }

  /** Distinct actors/actions for UI filter dropdowns (tenant-scoped). */
  facets(tenantId: string): { actors: string[]; actions: string[] } {
    const actors = new Set<string>(); const actions = new Set<string>();
    for (const e of this.store.audit) {
      if (e.tenantId !== tenantId) continue;
      actors.add(e.actor); actions.add(e.action);
    }
    return { actors: [...actors].sort(), actions: [...actions].sort() };
  }
}
