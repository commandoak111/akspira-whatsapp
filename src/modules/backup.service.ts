import { createHash } from 'node:crypto';
import { Store } from '../store/store.ts';

/**
 * Slice 3 backup/restore smoke: JSON snapshot of every store collection
 * with a SHA-256 checksum, restore into a fresh Store and verify counts +
 * wallet balances. This proves the logical data round-trips; the production
 * backup remains pg_dump of Postgres (docs/backup-restore.md) — run
 * `npm run backup:smoke` after a restore drill to verify the app layer.
 */
const MAP_COLLECTIONS = [
  'tenants', 'users', 'projects', 'contacts', 'conversations', 'messages',
  'templates', 'flows', 'campaigns', 'bookings', 'campaignRecipients',
  'refreshTokens', 'passwordResets', 'products', 'idempotencyKeys',
  'mediaAssets', 'projectSettings', 'billingOrders', 'paymentWebhookEvents',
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

export function restoreStoreSnapshot(snapshot: StoreSnapshot, target = new Store()): Store {
  const { checksum, ...payload } = snapshot;
  if (checksumOf(payload as Omit<StoreSnapshot, 'checksum'>) !== checksum) {
    throw new Error('Backup snapshot checksum mismatch — file is corrupt or tampered');
  }
  for (const name of MAP_COLLECTIONS) {
    const map = target[name] as unknown as Map<string, Record<string, unknown>>;
    map.clear();
    for (const row of (snapshot.collections[name] || []) as Array<Record<string, unknown>>) {
      const key = name === 'refreshTokens' || name === 'passwordResets' || name === 'userInvites'
        ? String(row.tokenHash)
        : name === 'idempotencyKeys'
          ? `${row.tenantId}|${row.scope}|${row.key}`
          : name === 'paymentWebhookEvents'
            ? `${row.provider}|${row.eventId}`
            : String(row.id);
      map.set(key, row);
    }
  }
  target.walletLedger.length = 0;
  target.walletLedger.push(...(snapshot.walletLedger as Store['walletLedger']));
  target.audit.length = 0;
  target.audit.push(...(snapshot.audit as Store['audit']));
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
  const restored = restoreStoreSnapshot(JSON.parse(JSON.stringify(snapshot)) as StoreSnapshot);
  const counts: Record<string, number> = {};
  for (const name of MAP_COLLECTIONS) {
    counts[name] = (restored[name] as Map<string, unknown>).size;
    const expected = (store[name] as Map<string, unknown>).size;
    if (counts[name] !== expected) {
      throw new Error(`Restore smoke failed: ${name} ${counts[name]} != ${expected}`);
    }
  }
  for (const [projectId, balance] of store.walletBalances) {
    if (restored.walletBalances.get(projectId) !== balance) {
      throw new Error(`Restore smoke failed: wallet ${projectId} balance mismatch`);
    }
  }
  return { ok: true, counts, walletProjects: store.walletBalances.size, checksum: snapshot.checksum };
}
