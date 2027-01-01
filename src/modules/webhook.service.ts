import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Store } from '../store/store.ts';
import { forbidden } from '../core/errors.ts';
import type { ContactsService } from './contacts.service.ts';
import type { FlowEngine } from './flow.engine.ts';
import { applyMessageStatus, mapTemplateStatus } from './meta-client.ts';
import { normalizeSecret } from '../config.ts';
import { logger } from '../core/logger.ts';

export function verifySignature(rawBody: string, signatureHeader: string | undefined, appSecret: string): boolean {
  if (!signatureHeader?.startsWith('sha256=')) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  const actual = Buffer.from(signatureHeader.slice('sha256='.length), 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

interface MetaWebhookPayload {
  entry?: Array<{ id?: string; changes?: Array<{ field?: string; value?: {
    metadata?: { phone_number_id?: string };
    // phone_number_quality_update / account_update (pilot hardening)
    current_limit?: string | number; quality_rating?: string; display_phone_number?: string;
    // message_template_status_update (Slice 2)
    event?: string; message_template_id?: string | number;
    message_template_name?: string; message_template_language?: string;
    reason?: string;
    messages?: Array<{ from: string; id: string; type: string; text?: { body?: string }; button?: { text?: string };
      interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } };
      timestamp?: string;
      image?: { id?: string; mime_type?: string; caption?: string };
      document?: { id?: string; mime_type?: string; caption?: string; filename?: string };
      audio?: { id?: string; mime_type?: string };
      video?: { id?: string; mime_type?: string; caption?: string } }>;
    statuses?: Array<{ id: string; status: string; timestamp?: string; recipient_id?: string; errors?: Array<{ code?: number; title?: string; message?: string }> }> ;
  } }> }>;
}

// WA-A12 interim: durable processed_events needs a schema change
// (deferred); in-memory set is bounded with oldest-first eviction so a
// long-lived process cannot grow it without limit. Inbound ids are
// re-derived from stored messages on reload; template-status keys are
// process-lifetime (documented at the replay guard below).
export const MAX_PROCESSED_EVENT_IDS = 50_000;
const processedIdSeenAt = new Map<string, number>();
export function rememberProcessedId(store: Store, id: string, nowMs = Date.now()): void {
  // Expiry: ids older than the 7-day replay window can never be
  // legitimately redelivered (stale check rejects them first).
  const cutoff = nowMs - 7 * 24 * 3600 * 1000;
  for (const [seenId, seenAt] of processedIdSeenAt) {
    if (seenAt >= cutoff) break; // insertion-ordered
    processedIdSeenAt.delete(seenId);
    store.processedMetaMessageIds.delete(seenId);
  }
  store.processedMetaMessageIds.add(id);
  processedIdSeenAt.set(id, nowMs);
  while (store.processedMetaMessageIds.size > MAX_PROCESSED_EVENT_IDS) {
    const oldest = store.processedMetaMessageIds.values().next().value as string;
    store.processedMetaMessageIds.delete(oldest);
    processedIdSeenAt.delete(oldest);
  }
}

export class WebhookService {
  store: Store;
  contacts: ContactsService;
  flow: FlowEngine;
  verifyToken: string;
  appSecret: string;
  maxEventAgeSeconds: number;
  nowFn: () => number;
  constructor(store: Store, contacts: ContactsService, flow: FlowEngine, verifyToken: string, appSecret: string,
    opts: { maxEventAgeSeconds?: number; nowFn?: () => number } = {}) {
    this.store = store; this.contacts = contacts; this.flow = flow;
    this.verifyToken = normalizeSecret(verifyToken); this.appSecret = normalizeSecret(appSecret);
    // Stage 4 replay window: stale events (old timestamp) are ignored even
    // with a valid signature. 0 disables. Dedupe by message id still applies.
    this.maxEventAgeSeconds = opts.maxEventAgeSeconds ?? 0;
    this.nowFn = opts.nowFn || (() => Date.now());
  }

  private isStale(timestamp: string | undefined): boolean {
    if (!this.maxEventAgeSeconds) return false;
    // Missing/invalid timestamp stays fail-open (some Meta payload
    // variants omit it; message-id dedupe + monotonic statuses still
    // bound replay damage). Future-dated events beyond clock skew ARE
    // rejected: a captured payload must not become valid later.
    const ts = Number(timestamp) * 1000; // Meta sends epoch seconds as string
    if (!timestamp || !Number.isFinite(ts) || ts <= 0) return false;
    const ageMs = this.nowFn() - ts;
    return ageMs > this.maxEventAgeSeconds * 1000 || ageMs < -5 * 60 * 1000;
  }

  handleVerify(params: URLSearchParams): string {
    // Meta GET verify: hub.mode=subscribe, hub.verify_token=<our token>,
    // hub.challenge=<echo back plain text 200>. Normalise copy-paste
    // whitespace/quotes on BOTH sides (dashboard env value and the token
    // typed into Meta's form) — a trailing space/newline/quote was the
    // likely cause of repeated 403s with a visually correct token.
    const supplied = normalizeSecret(params.get('hub.verify_token') || '');
    const mode = (params.get('hub.mode') || '').trim();
    const challenge = params.get('hub.challenge');
    // Timing-safe compare (hash both sides, equal-length buffers).
    const a = createHash('sha256').update(supplied).digest();
    const b = createHash('sha256').update(this.verifyToken).digest();
    if (mode === 'subscribe' && supplied !== '' && timingSafeEqual(a, b)) {
      return challenge ?? 'ok';
    }
    // Safe diagnostics only: lengths/presence, never token values.
    logger.warn('webhook.verify_failed', {
      mode: mode || '(missing)',
      suppliedTokenLength: supplied.length,
      expectedTokenLength: this.verifyToken.length,
      challengePresent: challenge !== null,
    });
    throw forbidden('Webhook verification failed');
  }

  async handleEvent(rawBody: string, signatureHeader: string | undefined) {
    if (!verifySignature(rawBody, signatureHeader, this.appSecret)) {
      throw forbidden('Invalid webhook signature');
    }
    const payload = JSON.parse(rawBody) as MetaWebhookPayload;
    const results: Array<Record<string, unknown>> = [];
    // Per-message isolation: one message whose flow (or contact/message
    // recording) throws must not starve the rest of the batch — Meta
    // packs several customers' messages into one delivery, and the old
    // throw-on-first-error left every later message unprocessed until a
    // retry that a poison message could block forever. Failures are
    // collected, the batch runs to completion, and only then is the
    // first error rethrown so Meta still retries the delivery: the
    // failed message was un-marked from dedupe (below) and reprocesses,
    // while its already-answered batch-mates are duplicate-guarded.
    let firstMessageError: unknown = null;
    for (const entry of payload.entry || []) {
      for (const change of entry.changes || []) {
        const value = change.value || {};
        const phoneNumberId = value.metadata?.phone_number_id;
        // Exact phone_number_id match only. No sole-project/demo fallback:
        // an unknown number must never land in another client's inbox.
        const project = phoneNumberId
          ? [...this.store.projects.values()].find((p) => p.phoneNumberId === phoneNumberId)
          : undefined;
        // Slice 2: template approval status sync. Meta sends
        // field=message_template_status_update with entry.id = WABA id.
        // Match project by WABA (never guess across tenants), template by
        // name+language (or stored Meta template id).
        if (change.field === 'message_template_status_update' || value.message_template_name) {
          const wabaProject = entry.id
            ? [...this.store.projects.values()].find((p) => p.wabaId === entry.id)
            : undefined;
          const owner = wabaProject || project;
          const name = value.message_template_name || '';
          const language = value.message_template_language || 'en';
          const metaId = value.message_template_id != null ? String(value.message_template_id) : null;
          const projectTemplates = owner
            ? [...this.store.templates.values()].filter((t) => t.projectId === owner.id)
            : [];
          // Name+language is authoritative when Meta sends it; id is fallback.
          const template = projectTemplates.find((t) => t.name === name && t.language === language)
            || (metaId ? projectTemplates.find((t) => t.metaTemplateId === metaId) : undefined);
          // Exact-replay guard: a captured APPROVED delivery replayed
          // after a later REJECTED must not flip the template back.
          // Keyed by payload hash in the processed-events set; cleared
          // for a template when it is resubmitted to Meta (the legit
          // path to a fresh approval). Note: the set is rebuilt from
          // inbound messages after a Postgres reload, so this guard is
          // process-lifetime — a durable event ledger is the pilot+ fix.
          const replayKey = template
            ? `tplstatus:${template.id}:${createHash('sha256').update(rawBody).digest('hex')}` : null;
          if (template && owner && replayKey && this.store.processedMetaMessageIds.has(replayKey)) {
            results.push({
              type: 'template_status', name, language,
              event: value.event || null, matched: true,
              status: template.status, duplicate: true,
            });
            continue;
          }
          if (replayKey) rememberProcessedId(this.store, replayKey);
          if (template && owner) {
            const previous = template.status;
            template.status = mapTemplateStatus(value.event || '');
            if (metaId) template.metaTemplateId = metaId;
            template.rejectionReason = template.status === 'rejected'
              ? (value.reason || value.event || 'Rejected by Meta') : null;
            template.updatedAt = this.store.now();
            this.store.auditLog(owner.tenantId, 'meta-webhook', 'template.status_updated',
              `${template.name} (${language}) ${previous} -> ${template.status}`
              + (template.rejectionReason ? ` reason=${template.rejectionReason}` : ''));
          }
          results.push({
            type: 'template_status', name, language,
            event: value.event || null, matched: Boolean(template),
            status: template?.status || null,
          });
          continue;
        }
        if (change.field === 'phone_number_quality_update' || change.field === 'account_update'
          || value.quality_rating || value.current_limit !== undefined) {
          const owner = project || (entry.id
            ? [...this.store.projects.values()].find((p) => p.wabaId === entry.id) : undefined);
          if (owner) {
            const rawQuality = String(value.quality_rating || value.event || '').toLowerCase();
            if (rawQuality) {
              owner.quality = rawQuality.includes('red') || rawQuality === 'low' ? 'red'
                : rawQuality.includes('yellow') || rawQuality === 'medium' ? 'yellow'
                : rawQuality.includes('green') || rawQuality === 'high' ? 'green' : rawQuality;
            }
            const limit = Number(String(value.current_limit ?? '').replace(/[^0-9]/g, ''));
            if (limit > 0) owner.messagingLimit = limit;
            this.store.auditLog(owner.tenantId, 'meta-webhook', 'project.quality_updated',
              `${owner.name} quality=${owner.quality} limit=${owner.messagingLimit}`);
          }
          results.push({ type: 'quality_update', matched: Boolean(owner),
            quality: owner?.quality || null, messagingLimit: owner?.messagingLimit || null });
          if (change.field === 'phone_number_quality_update' || change.field === 'account_update') continue;
        }
        for (const status of value.statuses || []) {
          if (this.isStale(status.timestamp)) {
            results.push({ type: 'status', id: status.id, stale: true });
            continue;
          }
          const msg = project
            ? [...this.store.messages.values()].find((m) => m.metaMessageId === status.id && m.projectId === project.id)
            : undefined;
          if (msg) {
            applyMessageStatus(msg, status.status, status.errors);
            // Keep campaign recipient status in sync with Meta delivery callbacks.
            const recip = [...this.store.campaignRecipients.values()].find((r) => r.messageId === msg.id);
            if (recip && ['sent', 'delivered', 'read', 'failed', 'unknown'].includes(msg.status)) {
              recip.status = msg.status as typeof recip.status;
              recip.error = msg.errorMessage || recip.error;
              recip.updatedAt = this.store.now();
            }
          }
          results.push({ type: 'status', id: status.id, status: status.status, matched: Boolean(msg) });
        }
        for (const m of value.messages || []) {
          if (this.isStale(m.timestamp)) {
            results.push({ type: 'message', id: m.id, stale: true });
            continue;
          }
          if (this.store.processedMetaMessageIds.has(m.id)) {
            results.push({ type: 'message', id: m.id, duplicate: true });
            continue; // Meta retries must not double-reply
          }
          if (!project) {
            // Do NOT mark processed: the number may be connected moments
            // later and Meta's retry must then be handled, not swallowed
            // as a duplicate (dedupe poisoning).
            results.push({ type: 'message', id: m.id, ignored: true, error: 'unknown phone_number_id' });
            continue;
          }
          rememberProcessedId(this.store, m.id);
          try {
            const media = m.image || m.document || m.audio || m.video;
            const body = m.text?.body || m.button?.text
              || m.interactive?.button_reply?.title || m.interactive?.list_reply?.title
              || (media as { caption?: string } | undefined)?.caption || '';
            let contact = this.contacts.findByWaId(project.id, m.from);
            if (!contact) {
              contact = this.contacts.createContact(project.tenantId,
                { projectId: project.id, waId: m.from }, { skipQuota: true });
            }
            // WA-A7: serialise per contact against human inbox replies
            // and other webhook deliveries for this customer.
            const flowResult = await this.contacts.withContactLock(contact.id, async () => {
              // WA-A4: the 24h window runs from the MESSAGE timestamp,
              // not server receipt — a replayed inbound up to 7 days
              // old must not reopen the window. Missing/invalid ts
              // falls back to receipt time; future ts is capped at
              // receipt; lastInboundAt never moves backwards.
              const tsMs = Number(m.timestamp) * 1000;
              const candidateMs = Number.isFinite(tsMs) && tsMs > 0
                ? Math.min(tsMs, this.nowFn()) : this.nowFn();
              const existingMs = contact!.lastInboundAt
                ? new Date(contact!.lastInboundAt).getTime() : 0;
              if (candidateMs > existingMs) {
                contact!.lastInboundAt = new Date(candidateMs).toISOString();
              }
              const conv = this.contacts.conversationFor(contact!);
              // A retry after a flow failure re-runs the flow but must not
              // record the same inbound message twice in the thread.
              const alreadyRecorded = [...this.store.messages.values()].some(
                (x) => x.direction === 'in' && x.metaMessageId === m.id && x.projectId === project.id);
              if (!alreadyRecorded) {
                this.contacts.recordMessage({
                  tenantId: project.tenantId, projectId: project.id, conversationId: conv.id,
                  contactId: contact!.id, direction: 'in', type: m.type || 'text', body,
                  category: 'service', status: 'received', metaMessageId: m.id,
                  mediaId: media?.id || null, mediaMimeType: media?.mime_type || null,
                });
              }
              return this.flow.handleInbound(contact!, body, { contactLocked: true });
            });
            results.push({ type: 'message', id: m.id, replies: flowResult.replies.map((r) => r.body), bookingId: flowResult.booking?.id || null });
          } catch (e) {
            // Isolate this message: un-mark dedupe so Meta's retry is
            // processed instead of being swallowed as a duplicate with
            // the customer never answered, record the failure, and
            // CONTINUE with the rest of the batch (see firstMessageError
            // above; the error is rethrown after the batch completes).
            // Trade-off: if the flow sent a reply and then threw, the
            // retry may repeat that reply — preferable to silence.
            this.store.processedMetaMessageIds.delete(m.id);
            if (firstMessageError === null) firstMessageError = e;
            logger.error('webhook.message_failed', {
              messageId: m.id, projectId: project.id,
              error: e instanceof Error ? e.message : String(e),
            });
            results.push({ type: 'message', id: m.id, error: 'message_processing_failed' });
          }
        }
      }
    }
    // Batch fully processed; surface the first failure so the delivery
    // is retried for the failed message(s) only in effect (successes
    // are dedupe-guarded). Single-message batches keep the old contract.
    if (firstMessageError !== null) throw firstMessageError;
    return { ok: true, results };
  }
}
