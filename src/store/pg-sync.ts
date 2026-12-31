import type { Store } from './store.ts';
import type { PgPoolLike } from './pg-store.ts';
import { createHash } from 'node:crypto';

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
 * Deletions are not propagated, so delete features are SOFT deletes
 * (deletedAt timestamp upserted like any other field; reads filter it
 * out — saved replies + products, Wave5). Wallet balance is derived
 * from the ledger.
 */

interface EntityDef {
  table: string;
  collection: string; // Store property name
  kind: 'map' | 'array';
  keyBy?: string; // map key field if not id (refresh/password tokens key by tokenHash)
  jsonFields?: string[];
  arrayFields?: string[]; // postgres text[]
  /** In-memory-only fields with no DB column; never sent to Postgres
   *  (an unknown column would poison every persist batch). Durable
   *  evidence for the flag lives in other rows and re-derives it. */
  transientFields?: string[];
  orderBy?: string;
}

export const ENTITY_DEFS: EntityDef[] = [
  { table: 'tenants', collection: 'tenants', kind: 'map' },
  { table: 'users', collection: 'users', kind: 'map' },
  // demoSeededAt: in-memory marker only (no projects column / migration).
  // Demo-seed detection re-derives it after reload from the demo wallet
  // ledger entry, demo contacts and the project.demo_seeded audit row.
  { table: 'projects', collection: 'projects', kind: 'map', transientFields: ['demoSeededAt'] },
  { table: 'contacts', collection: 'contacts', kind: 'map', jsonFields: ['attributes', 'flowState'], arrayFields: ['tags'] },
  { table: 'conversations', collection: 'conversations', kind: 'map' },
  { table: 'messages', collection: 'messages', kind: 'map', jsonFields: ['templateParams'] },
  { table: 'templates', collection: 'templates', kind: 'map', jsonFields: ['paramLabels'] },
  { table: 'flows', collection: 'flows', kind: 'map', jsonFields: ['definition'], arrayFields: ['triggerKeywords'] },
  { table: 'bookings', collection: 'bookings', kind: 'map' },
  { table: 'campaigns', collection: 'campaigns', kind: 'map', jsonFields: ['params'] },
  { table: 'campaign_recipients', collection: 'campaignRecipients', kind: 'map', jsonFields: ['params'] },
  { table: 'wallet_ledger', collection: 'walletLedger', kind: 'array' },
  { table: 'audit_log', collection: 'audit', kind: 'array' },
  { table: 'refresh_tokens', collection: 'refreshTokens', kind: 'map', keyBy: 'tokenHash' },
  { table: 'password_resets', collection: 'passwordResets', kind: 'map', keyBy: 'tokenHash' },
  { table: 'products', collection: 'products', kind: 'map' },
  { table: 'idempotency_keys', collection: 'idempotencyKeys', kind: 'map' },
  { table: 'media_assets', collection: 'mediaAssets', kind: 'map' },
  { table: 'project_settings', collection: 'projectSettings', kind: 'map', jsonFields: ['services', 'hours'] },
  { table: 'billing_orders', collection: 'billingOrders', kind: 'map' },
  { table: 'payment_webhook_events', collection: 'paymentWebhookEvents', kind: 'map', keyBy: 'eventKey' },
  { table: 'user_invites', collection: 'userInvites', kind: 'map', keyBy: 'tokenHash' },
  { table: 'saved_replies', collection: 'savedReplies', kind: 'map' },
  { table: 'subscription_change_requests', collection: 'subscriptionChangeRequests', kind: 'map' },
];

const camelToSnake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const snakeToCamel = (s: string) => s.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());

export function rowToColumns(def: EntityDef, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (v === undefined || def.transientFields?.includes(k)) continue;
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

/**
 * Slice 3 dirty-tracking: hash each row; persist only rows changed since the
 * last successful persist/load. Hashes update ONLY after the whole batch
 * succeeds, so a failed persist retries the same rows next time.
 */
export class DirtyTracker {
  private hashes = new Map<string, string>();
  private hashRow(row: Record<string, unknown>): string {
    return createHash('sha256').update(JSON.stringify(row)).digest('hex');
  }
  /** Rows that are new/changed vs last successful persist. */
  dirtyRows(def: EntityDef, rows: Array<Record<string, unknown>>) {
    return rows.filter((r) => this.hashes.get(`${def.table}|${r.id}`) !== this.hashRow(r));
  }
  /** Mark ONLY rows actually written, hash captured at batch time. */
  markWritten(written: Array<{ table: string; id: unknown; hash: string }>): void {
    for (const w of written) this.hashes.set(`${w.table}|${w.id}`, w.hash);
  }
  hashOf(row: Record<string, unknown>): string { return this.hashRow(row); }
  markClean(defs: EntityDef[], store: Store): void {
    for (const def of defs) {
      for (const row of rowsOf(store, def)) {
        this.hashes.set(`${def.table}|${row.id}`, this.hashRow(row));
      }
    }
  }
  reset(): void { this.hashes.clear(); }
  get size(): number { return this.hashes.size; }
}

const ADVISORY_LOCK_KEY = 727_001; // single-writer lock for store persist

export async function persistStoreToPg(
  pool: PgPoolLike, store: Store, tracker?: DirtyTracker,
): Promise<number> {
  const batches: Array<{ def: EntityDef; rows: Array<Record<string, unknown>> }> = [];
  let total = 0;
  for (const def of ENTITY_DEFS) {
    const rows = rowsOf(store, def);
    const dirty = tracker ? tracker.dirtyRows(def, rows) : rows;
    if (dirty.length) { batches.push({ def, rows: dirty.map((r) => structuredClone(r)) }); total += dirty.length; }
  }
  if (!total) return 0; // never mark unwritten concurrent rows clean

  const runBatch = async (q: PgPoolLike['query']) => {
    const writeRow = async (def: EntityDef, row: Record<string, unknown>) => {
      const upsert = buildUpsert(def.table, rowToColumns(def, row));
      try {
        await q(upsert.text, upsert.params);
      } catch (e) {
        // Tag table + Postgres SQLSTATE so a 503 is diagnosable from
        // logs/response detail without leaking row values.
        const code = (e as { code?: string })?.code || 'unknown';
        const msg = e instanceof Error ? e.message : 'unknown';
        const err = new Error(`persist ${def.table} failed [${code}]: ${msg}`);
        (err as { code?: string }).code = code;
        (err as { table?: string }).table = def.table;
        throw err;
      }
    };
    for (const { def, rows } of batches) {
      if (def.table === 'refresh_tokens') {
        // Self-referencing FK: replaced_by_id -> refresh_tokens(id).
        // Rotation mutates the OLD row (revoked + replacedById = new id)
        // and the old row precedes its successor in map/dirty order, so
        // a plain in-order upsert points at a row Postgres has not seen
        // yet and the whole persist batch rolls back (23503). Two-pass:
        // insert/update every dirty token with replaced_by_id nulled
        // first (successors now exist), then re-upsert only the rows
        // that carry a replacedById to set the link. Chains of any
        // length resolve; a genuinely dangling replacedById still fails
        // loudly on pass two instead of being silently dropped.
        for (const row of rows) await writeRow(def, { ...row, replacedById: null });
        for (const row of rows) {
          if (row.replacedById != null) await writeRow(def, row);
        }
        continue;
      }
      for (const row of rows) await writeRow(def, row);
    }
  };

  if (pool.connect) {
    // Transactional + single-writer: advisory xact lock serialises API/worker
    // persists across processes; any failure rolls the whole batch back.
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query('select pg_advisory_xact_lock($1)', [ADVISORY_LOCK_KEY]);
      await runBatch(client.query.bind(client));
      await client.query('commit');
    } catch (e) {
      await client.query('rollback').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  } else {
    await runBatch(pool.query.bind(pool));
  }
  if (tracker) {
    const written = batches.flatMap(({ def, rows }) =>
      rows.map((row) => ({ table: def.table, id: row.id, hash: tracker.hashOf(row) })));
    tracker.markWritten(written);
  }
  return total;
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
      for (const row of mapped) {
        const key = def.collection === 'paymentWebhookEvents'
          ? `${row.provider}|${row.eventId}` : String(row[def.keyBy || 'id']);
        map.set(key, row);
      }
    }
    count += mapped.length;
  }
  // Derived state: wallet balances are the LEDGER SUM per project, never
  // the last row's balanceAfterPaise snapshot. Rows reload ordered by
  // created_at, and same-instant entries (bulk campaign debits, a credit
  // racing a debit, demo top-up + spend) have no stable order between
  // them, so "last snapshot wins" could resurrect a stale balance and
  // let a client spend money already debited (or lose a real top-up).
  // amountPaise is the signed truth (credit +, debit -); balanceAfter is
  // display/audit metadata only. Same derivation as the app.ts reload.
  // Webhook dedupe set comes from stored inbound meta message ids.
  store.walletBalances.clear();
  for (const e of store.walletLedger) {
    const amount = Number(e.amountPaise);
    if (!Number.isFinite(amount)) continue;
    store.walletBalances.set(e.projectId, (store.walletBalances.get(e.projectId) ?? 0) + amount);
  }
  store.processedMetaMessageIds.clear();
  for (const m of store.messages.values()) {
    if (m.direction === 'in' && m.metaMessageId) store.processedMetaMessageIds.add(m.metaMessageId);
  }
  return count;
}

export interface StorePersister {
  persist: () => Promise<void>;
  reload: () => Promise<void>;
  /** Real dependency check for /ready (SELECT 1). Throws when DB is down. */
  check: () => Promise<void>;
  close: () => Promise<void>;
}

/** Serialises persist/reload so concurrent requests cannot interleave upserts. */
export function createPgPersister(
  pool: PgPoolLike, store: Store, opts: { loadedClean?: boolean } = {},
): StorePersister {
  const tracker = new DirtyTracker();
  // After loadStoreFromPg the in-memory rows ARE the DB state: mark them
  // clean so the first mutation writes only its own rows, not a full
  // re-upsert of every legacy row (one poisoned legacy row would
  // otherwise 503 every write after each boot — register 2026-12-29).
  if (opts.loadedClean) tracker.markClean(ENTITY_DEFS, store);
  let chain: Promise<unknown> = Promise.resolve();
  const enqueue = (fn: () => Promise<unknown>) => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run.then(() => undefined);
  };
  return {
    persist: () => enqueue(() => persistStoreToPg(pool, store, tracker)),
    reload: () => enqueue(async () => {
      await loadStoreFromPg(pool, store);
      tracker.reset();
      tracker.markClean(ENTITY_DEFS, store);
    }),
    check: async () => { await pool.query('select 1 as ok'); },
    close: async () => { await chain.catch(() => undefined); await pool.end?.(); },
  };
}
