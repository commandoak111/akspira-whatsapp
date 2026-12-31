import { createHash } from 'node:crypto';
import { Store } from '../store/store.ts';

/**
 * Slice 3 backup/restore smoke: JSON snapshot of every store collection
 * with a SHA-256 checksum, restore into a fresh Store and verify counts +
 * wallet balances. This proves the logical data round-trips; the production
 * backup remains pg_dump of Postgres (docs/backup-restore.md) — run
 * `npm run backup:smoke` after a restore drill to verify the app layer.
 *
 * Team B pre-approval (2026-12-29): verifySnapshotIntegrity() adds the
 * checks a restore drill actually needs before trusting a snapshot —
 * checksum, version/shape, duplicate keys (restore used to silently
 * overwrite them), wallet ledger SUM == recorded balance per project, and
 * referential integrity for the tenant/project/contact/conversation chain.
 * A checksum alone only proves the file is the file that was written; it
 * does not prove the contents are internally consistent.
 */
const MAP_COLLECTIONS = [
  'tenants', 'users', 'projects', 'contacts', 'conversations', 'messages',
  'templates', 'flows', 'campaigns', 'bookings', 'campaignRecipients',
  'refreshTokens', 'passwordResets', 'products', 'idempotencyKeys',
  'mediaAssets', 'projectSettings', 'billingOrders', 'paymentWebhookEvents', 'subscriptionChangeRequests',
  'userInvites', 'savedReplies',
] as const;

export interface StoreSnapshot {
  version: 1;
  createdAt: string;
  collections: Record<string, unknown[]>;
  walletLedger: unknown[];
  audit: unknown[];
  walletBalances: Record<string, number>;
  checksum: string;
}

function checksumOf(payload: Omit<StoreSnapshot, 'checksum'>): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function rowKey(name: string, row: Record<string, unknown>): string {
  return name === 'refreshTokens' || name === 'passwordResets' || name === 'userInvites'
    ? String(row.tokenHash)
    : name === 'idempotencyKeys'
      ? `${row.tenantId}|${row.scope}|${row.key}`
      : name === 'paymentWebhookEvents'
        ? `${row.provider}|${row.eventId}`
        : String(row.id);
}

export function exportStoreSnapshot(store: Store): StoreSnapshot {
  const collections: Record<string, unknown[]> = {};
  for (const name of MAP_COLLECTIONS) {
    collections[name] = [...(store[name] as Map<string, unknown>).values()];
  }
  const payload: Omit<StoreSnapshot, 'checksum'> = {
    version: 1, createdAt: store.now(), collections,
    walletLedger: [...store.walletLedger], audit: [...store.audit],
    walletBalances: Object.fromEntries(store.walletBalances),
  };
  return { ...payload, checksum: checksumOf(payload) };
}

export interface SnapshotIntegrityReport {
  ok: true;
  counts: Record<string, number>;
  walletLedgerRows: number;
  auditRows: number;
  walletProjects: number;
  checksum: string;
}

/**
 * Full integrity check of a snapshot object (e.g. parsed from a backup
 * file). Throws with a specific reason on the first problem found.
 */
export function verifySnapshotIntegrity(snapshot: StoreSnapshot): SnapshotIntegrityReport {
  if (!snapshot || typeof snapshot !== 'object') {
    throw new Error('Backup snapshot is not an object');
  }
  if (snapshot.version !== 1) {
    throw new Error(`Unsupported backup snapshot version: ${String(snapshot.version)} (expected 1)`);
  }
  if (!snapshot.collections || typeof snapshot.collections !== 'object'
    || !Array.isArray(snapshot.walletLedger) || !Array.isArray(snapshot.audit)
    || !snapshot.walletBalances || typeof snapshot.walletBalances !== 'object') {
    throw new Error('Backup snapshot shape invalid: collections/walletLedger/audit/walletBalances missing');
  }
  const { checksum, ...payload } = snapshot;
  if (checksumOf(payload as Omit<StoreSnapshot, 'checksum'>) !== checksum) {
    throw new Error('Backup snapshot checksum mismatch — file is corrupt or tampered');
  }

  const counts: Record<string, number> = {};
  const ids = new Map<string, Set<string>>();
  for (const name of MAP_COLLECTIONS) {
    const rows = (snapshot.collections[name] || []) as Array<Record<string, unknown>>;
    if (!Array.isArray(rows)) throw new Error(`Backup snapshot collection ${name} is not an array`);
    const seen = new Set<string>();
    for (const row of rows) {
      const key = rowKey(name, row);
      if (!key || key === 'undefined' || key.includes('undefined|')) {
        throw new Error(`Backup snapshot ${name} row is missing its key fields: ${JSON.stringify(row).slice(0, 120)}`);
      }
      if (seen.has(key)) {
        throw new Error(`Backup snapshot ${name} has duplicate key ${key} — restore would silently drop a row`);
      }
      seen.add(key);
    }
    counts[name] = rows.length;
    ids.set(name, seen);
  }

  // Referential integrity: every tenant/project-scoped row must point at a
  // tenant/project that is also in the snapshot (a partial backup that
  // restores "successfully" but orphans rows is worse than a loud failure).
  const rowsOf = (name: string) =>
    (snapshot.collections[name] || []) as Array<Record<string, unknown>>;
  const tenantIds = ids.get('tenants')!;
  const projectIds = ids.get('projects')!;
  const contactIds = ids.get('contacts')!;
  const conversationIds = ids.get('conversations')!;
  for (const name of MAP_COLLECTIONS) {
    if (name === 'tenants' || name === 'passwordResets' || name === 'paymentWebhookEvents') continue;
    for (const row of rowsOf(name)) {
      if (row.tenantId != null && !tenantIds.has(String(row.tenantId))) {
        throw new Error(`Backup snapshot ${name} row ${rowKey(name, row)} references missing tenant ${String(row.tenantId)}`);
      }
      if (row.projectId != null && !projectIds.has(String(row.projectId))) {
        throw new Error(`Backup snapshot ${name} row ${rowKey(name, row)} references missing project ${String(row.projectId)}`);
      }
    }
  }
  for (const row of rowsOf('conversations')) {
    if (!contactIds.has(String(row.contactId))) {
      throw new Error(`Backup snapshot conversation ${String(row.id)} references missing contact ${String(row.contactId)}`);
    }
  }
  for (const row of rowsOf('messages')) {
    if (!conversationIds.has(String(row.conversationId))) {
      throw new Error(`Backup snapshot message ${String(row.id)} references missing conversation ${String(row.conversationId)}`);
    }
    if (!contactIds.has(String(row.contactId))) {
      throw new Error(`Backup snapshot message ${String(row.id)} references missing contact ${String(row.contactId)}`);
    }
  }

  // Wallet: recorded balance must equal the ledger SUM per project (the
  // same order-proof derivation createContextAsync uses after a PG load),
  // and every ledger project must exist. A balance with no ledger, or a
  // ledger with no balance, means money state did not survive the backup.
  const ledgerSums = new Map<string, number>();
  for (const entry of snapshot.walletLedger as Array<Record<string, unknown>>) {
    const projectId = String(entry.projectId);
    if (!projectIds.has(projectId)) {
      throw new Error(`Backup snapshot wallet ledger references missing project ${projectId}`);
    }
    const amount = Number(entry.amountPaise);
    if (!Number.isFinite(amount)) {
      throw new Error(`Backup snapshot wallet ledger row ${String(entry.id)} has non-numeric amountPaise`);
    }
    ledgerSums.set(projectId, (ledgerSums.get(projectId) || 0) + amount);
  }
  for (const [projectId, balance] of Object.entries(snapshot.walletBalances)) {
    if (!projectIds.has(projectId)) {
      throw new Error(`Backup snapshot wallet balance references missing project ${projectId}`);
    }
    const sum = ledgerSums.get(projectId) || 0;
    if (sum !== balance) {
      throw new Error(
        `Backup snapshot wallet mismatch for project ${projectId}: ` +
        `recorded balance ${balance} paise != ledger sum ${sum} paise`);
    }
  }
  for (const projectId of ledgerSums.keys()) {
    if (!(projectId in snapshot.walletBalances)) {
      throw new Error(`Backup snapshot project ${projectId} has ledger rows but no recorded balance`);
    }
  }

  return {
    ok: true, counts,
    walletLedgerRows: snapshot.walletLedger.length,
    auditRows: snapshot.audit.length,
    walletProjects: Object.keys(snapshot.walletBalances).length,
    checksum,
  };
}

export function restoreStoreSnapshot(snapshot: StoreSnapshot, target = new Store()): Store {
  verifySnapshotIntegrity(snapshot);
  for (const name of MAP_COLLECTIONS) {
    const map = target[name] as unknown as Map<string, Record<string, unknown>>;
    map.clear();
    for (const row of (snapshot.collections[name] || []) as Array<Record<string, unknown>>) {
      // Deep-clone: restored rows must not alias the snapshot object, or
      // later mutations would corrupt the backup the caller still holds.
      map.set(rowKey(name, row), structuredClone(row));
    }
  }
  target.walletLedger.length = 0;
  target.walletLedger.push(...structuredClone(snapshot.walletLedger) as Store['walletLedger']);
  target.audit.length = 0;
  target.audit.push(...structuredClone(snapshot.audit) as Store['audit']);
  target.walletBalances.clear();
  for (const [k, v] of Object.entries(snapshot.walletBalances)) target.walletBalances.set(k, v);
  target.processedMetaMessageIds.clear();
  for (const m of target.messages.values()) {
    if (m.direction === 'in' && m.metaMessageId) target.processedMetaMessageIds.add(m.metaMessageId);
  }
  return target;
}

export function verifySnapshotRoundTrip(store: Store) {
  const snapshot = exportStoreSnapshot(store);
  const integrity = verifySnapshotIntegrity(JSON.parse(JSON.stringify(snapshot)) as StoreSnapshot);
  const restored = restoreStoreSnapshot(JSON.parse(JSON.stringify(snapshot)) as StoreSnapshot);
  const counts: Record<string, number> = {};
  for (const name of MAP_COLLECTIONS) {
    counts[name] = (restored[name] as Map<string, unknown>).size;
    const expected = (store[name] as Map<string, unknown>).size;
    if (counts[name] !== expected) {
      throw new Error(`Restore smoke failed: ${name} ${counts[name]} != ${expected}`);
    }
  }
  if (restored.walletLedger.length !== store.walletLedger.length) {
    throw new Error('Restore smoke failed: wallet ledger row count mismatch');
  }
  if (restored.audit.length !== store.audit.length) {
    throw new Error('Restore smoke failed: audit row count mismatch');
  }
  for (const [projectId, balance] of store.walletBalances) {
    if (restored.walletBalances.get(projectId) !== balance) {
      throw new Error(`Restore smoke failed: wallet ${projectId} balance mismatch`);
    }
  }
  return {
    ok: true, counts, walletProjects: store.walletBalances.size,
    walletLedgerRows: integrity.walletLedgerRows, auditRows: integrity.auditRows,
    checksum: snapshot.checksum,
  };
}
