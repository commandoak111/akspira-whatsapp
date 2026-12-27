import type { Store } from './store.ts';
import type { PgPoolLike } from './pg-store.ts';

/**
 * Stage 3 Postgres-backed store sync.
 *
 * Services mutate synchronous in-memory collections (160+ call sites); a full
 * async repository rewrite would risk the green Stage 1/2 behaviour. Instead,
 * when DATABASE_URL is set:
 *   - loadStoreFromPg() hydrates every collection from PostgreSQL at startup
 *   - persistStoreToPg() write-through upserts every row (insert .. on
 *     conflict(id) do update) after each mutating HTTP request and queue job
 *   - the worker reloads before each job, so API + worker share state via PG
 *
 * Honest limits (documented, not hidden): row-level last-writer-wins, no
 * cross-process transaction/locking, full-collection upsert per mutation
 * (fine at MVP scale: hundreds of clients, small collections; optimise with
 * dirty-tracking or a true async repository before high write volume).
 * Deletions are not propagated (no hard-delete features exist yet; opt-out /
 * cancel are status updates). Wallet balance is derived from the ledger.
 */

interface EntityDef {
  table: string;
  collection: string; // Store property name
  kind: 'map' | 'array';
  keyBy?: string; // map key field if not id (refresh/password tokens key by tokenHash)
  jsonFields?: string[];
  arrayFields?: string[]; // postgres text[]
  orderBy?: string;
}

export const ENTITY_DEFS: EntityDef[] = [
  { table: 'tenants', collection: 'tenants', kind: 'map' },
  { table: 'users', collection: 'users', kind: 'map' },
  { table: 'projects', collection: 'projects', kind: 'map' },
  { table: 'contacts', collection: 'contacts', kind: 'map', jsonFields: ['attributes', 'flowState'], arrayFields: ['tags'] },
  { table: 'conversations', collection: 'conversations', kind: 'map' },
  { table: 'messages', collection: 'messages', kind: 'map' },
  { table: 'templates', collection: 'templates', kind: 'map' },
  { table: 'flows', collection: 'flows', kind: 'map', jsonFields: ['definition'], arrayFields: ['triggerKeywords'] },
  { table: 'bookings', collection: 'bookings', kind: 'map' },
  { table: 'campaigns', collection: 'campaigns', kind: 'map' },
  { table: 'campaign_recipients', collection: 'campaignRecipients', kind: 'map' },
  { table: 'wallet_ledger', collection: 'walletLedger', kind: 'array' },
  { table: 'audit_log', collection: 'audit', kind: 'array' },
  { table: 'refresh_tokens', collection: 'refreshTokens', kind: 'map', keyBy: 'tokenHash' },
  { table: 'password_resets', collection: 'passwordResets', kind: 'map', keyBy: 'tokenHash' },
  { table: 'products', collection: 'products', kind: 'map' },
  { table: 'idempotency_keys', collection: 'idempotencyKeys', kind: 'map' },
  { table: 'media_assets', collection: 'mediaAssets', kind: 'map' },
];

const camelToSnake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const snakeToCamel = (s: string) => s.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());

export function rowToColumns(def: EntityDef, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (v === undefined) continue;
    out[camelToSnake(k)] = def.jsonFields?.includes(k) && v !== null ? JSON.stringify(v) : v;
  }
  return out;
}

export function columnsToRow(def: EntityDef, cols: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(cols)) {
    const key = snakeToCamel(k);
    if (v instanceof Date) out[key] = v.toISOString();
    else if (def.jsonFields?.includes(key) && typeof v === 'string') {
      try { out[key] = JSON.parse(v); } catch { out[key] = v; }
    } else out[key] = v;
  }
  return out;
}

/** Build one parameterised upsert. Column names are code-controlled from entity fields. */
export function buildUpsert(table: string, cols: Record<string, unknown>) {
  const names = Object.keys(cols);
  const placeholders = names.map((_c, i) => `$${i + 1}`);
  const updates = names.filter((n) => n !== 'id').map((n) => `${n} = excluded.${n}`);
  return {
    text: `insert into ${table} (${names.join(', ')}) values (${placeholders.join(', ')})`
      + (updates.length ? ` on conflict (id) do update set ${updates.join(', ')}` : ' on conflict (id) do nothing'),
    params: names.map((n) => cols[n]),
  };
}

function rowsOf(store: Store, def: EntityDef): Array<Record<string, unknown>> {
  const coll = (store as unknown as Record<string, unknown>)[def.collection];
  if (def.kind === 'array') return [...(coll as Array<Record<string, unknown>>)];
  return [...(coll as Map<string, Record<string, unknown>>).values()];
}

export async function persistStoreToPg(pool: PgPoolLike, store: Store): Promise<number> {
  let count = 0;
  for (const def of ENTITY_DEFS) {
    for (const row of rowsOf(store, def)) {
      const q = buildUpsert(def.table, rowToColumns(def, row));
      await pool.query(q.text, q.params);
      count += 1;
    }
  }
  return count;
}

export async function loadStoreFromPg(pool: PgPoolLike, store: Store): Promise<number> {
  let count = 0;
  for (const def of ENTITY_DEFS) {
    const { rows } = await pool.query(`select * from ${def.table} order by created_at`);
    const mapped = rows.map((r) => columnsToRow(def, r));
    const target = (store as unknown as Record<string, unknown>)[def.collection];
    if (def.kind === 'array') {
      (target as unknown[]).length = 0;
      (target as unknown[]).push(...mapped);
    } else {
      const map = target as Map<string, unknown>;
      map.clear();
      for (const row of mapped) map.set(String(row[def.keyBy || 'id']), row);
    }
    count += mapped.length;
  }
  // Derived state: wallet balances from latest ledger entry per project,
  // webhook dedupe set from stored inbound meta message ids.
  store.walletBalances.clear();
  for (const e of store.walletLedger) store.walletBalances.set(e.projectId, e.balanceAfterPaise);
  store.processedMetaMessageIds.clear();
  for (const m of store.messages.values()) {
    if (m.direction === 'in' && m.metaMessageId) store.processedMetaMessageIds.add(m.metaMessageId);
  }
  return count;
}

export interface StorePersister {
  persist: () => Promise<void>;
  reload: () => Promise<void>;
  close: () => Promise<void>;
}

/** Serialises persist/reload so concurrent requests cannot interleave upserts. */
export function createPgPersister(pool: PgPoolLike, store: Store): StorePersister {
  let chain: Promise<unknown> = Promise.resolve();
  const enqueue = (fn: () => Promise<unknown>) => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run.then(() => undefined);
  };
  return {
    persist: () => enqueue(() => persistStoreToPg(pool, store)),
    reload: () => enqueue(() => loadStoreFromPg(pool, store)),
    close: async () => { await chain.catch(() => undefined); await pool.end?.(); },
  };
}
