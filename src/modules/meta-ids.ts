import type { Store } from '../store/store.ts';
import { badRequest, conflict } from '../core/errors.ts';

/**
 * Wave2 security (BUG-1) + Wave4 (BUG-QA1): phoneNumberId / wabaId /
 * catalogId claim validation.
 * - Format: Meta ids are numeric in production, but demo/test ids such as
 *   'demo-phone-number-id' / 'waba-1' exist, so the accepted charset is
 *   [A-Za-z0-9_-]{3,64}. That still blocks Graph-path injection ('../',
 *   '?fields=', spaces, slashes) which was the format risk.
 * - Uniqueness: an id already claimed by ANY other project (any tenant) is
 *   rejected 409 before any mutation. Without this, first-match webhook
 *   routing hijacks inbound messages and a duplicate phone_number_id
 *   poisons every Postgres persist batch (unique column) platform-wide.
 *   DB unique indexes (migrations 009 waba/phone, 010 catalog) close the
 *   cross-process race; this app-layer check gives the clean 409 first.
 * Callers MUST validate everything first, then mutate (validate-before-
 * mutate), so a rejected claim never leaves half-written project state.
 */
const META_ID_RE = /^[A-Za-z0-9_-]{3,64}$/;

export function validateMetaId(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw badRequest(`${field} must be a string`);
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!META_ID_RE.test(trimmed)) {
    throw badRequest(`${field} must be 3-64 characters of letters, digits, '-' or '_' (Meta ids are numeric)`);
  }
  return trimmed;
}

export function assertMetaIdsAvailable(
  store: Store, projectId: string,
  ids: { wabaId?: string | null; phoneNumberId?: string | null; catalogId?: string | null },
): void {
  for (const p of store.projects.values()) {
    if (p.id === projectId) continue;
    if (ids.phoneNumberId && p.phoneNumberId === ids.phoneNumberId) {
      // Generic message: never reveal which tenant/project owns the id.
      throw conflict('This phoneNumberId is already connected to another workspace. If this is your number, contact Akspira support.');
    }
    if (ids.wabaId && p.wabaId === ids.wabaId) {
      throw conflict('This wabaId is already connected to another workspace. If this is your WABA, contact Akspira support.');
    }
    if (ids.catalogId && p.catalogId === ids.catalogId) {
      throw conflict('This catalogId is already connected to another workspace. If this is your catalogue, contact Akspira support.');
    }
  }
}
