import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Store } from '../store/store.ts';
import { forbidden } from '../core/errors.ts';
import type { ContactsService } from './contacts.service.ts';
import type { FlowEngine } from './flow.engine.ts';
import { applyMessageStatus } from './meta-client.ts';

export function verifySignature(rawBody: string, signatureHeader: string | undefined, appSecret: string): boolean {
  if (!signatureHeader?.startsWith('sha256=')) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  const actual = Buffer.from(signatureHeader.slice('sha256='.length), 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

interface MetaWebhookPayload {
  entry?: Array<{ changes?: Array<{ value?: {
    metadata?: { phone_number_id?: string };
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
    this.verifyToken = verifyToken; this.appSecret = appSecret;
    // Stage 4 replay window: stale events (old timestamp) are ignored even
    // with a valid signature. 0 disables. Dedupe by message id still applies.
    this.maxEventAgeSeconds = opts.maxEventAgeSeconds ?? 0;
    this.nowFn = opts.nowFn || (() => Date.now());
  }

  private isStale(timestamp: string | undefined): boolean {
    if (!this.maxEventAgeSeconds || !timestamp) return false;
    const ts = Number(timestamp) * 1000; // Meta sends epoch seconds as string
    if (!Number.isFinite(ts) || ts <= 0) return false;
    return this.nowFn() - ts > this.maxEventAgeSeconds * 1000;
  }

  handleVerify(params: URLSearchParams): string {
    if (params.get('hub.mode') === 'subscribe' && params.get('hub.verify_token') === this.verifyToken) {
      return params.get('hub.challenge') || 'ok';
    }
    throw forbidden('Webhook verification failed');
  }

  async handleEvent(rawBody: string, signatureHeader: string | undefined) {
    if (!verifySignature(rawBody, signatureHeader, this.appSecret)) {
      throw forbidden('Invalid webhook signature');
    }
    const payload = JSON.parse(rawBody) as MetaWebhookPayload;
    const results: Array<Record<string, unknown>> = [];
    for (const entry of payload.entry || []) {
      for (const change of entry.changes || []) {
        const value = change.value || {};
        const phoneNumberId = value.metadata?.phone_number_id;
        const project = [...this.store.projects.values()]
          .find((p) => p.phoneNumberId && p.phoneNumberId === phoneNumberId)
          // Demo fallback: single seeded project. Stage 2: require exact phone_number_id match.
          || (this.store.projects.size === 1 ? [...this.store.projects.values()][0] : undefined);
        for (const status of value.statuses || []) {
          if (this.isStale(status.timestamp)) {
            results.push({ type: 'status', id: status.id, stale: true });
            continue;
          }
          const msg = [...this.store.messages.values()].find((m) => m.metaMessageId === status.id);
          if (msg) {
            applyMessageStatus(msg, status.status, status.errors);
            // Keep campaign recipient status in sync with Meta delivery callbacks.
            const recip = [...this.store.campaignRecipients.values()].find((r) => r.messageId === msg.id);
            if (recip && ['sent', 'delivered', 'read', 'failed'].includes(msg.status)) {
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
          this.store.processedMetaMessageIds.add(m.id);
          if (!project) { results.push({ type: 'message', id: m.id, error: 'unknown phone_number_id' }); continue; }
          const media = m.image || m.document || m.audio || m.video;
          const body = m.text?.body || m.button?.text
            || m.interactive?.button_reply?.title || m.interactive?.list_reply?.title
            || (media as { caption?: string } | undefined)?.caption || '';
          let contact = this.contacts.findByWaId(project.id, m.from);
          if (!contact) {
            contact = this.contacts.createContact(project.tenantId, { projectId: project.id, waId: m.from });
          }
          contact.lastInboundAt = this.store.now();
          const conv = this.contacts.conversationFor(contact);
          this.contacts.recordMessage({
            tenantId: project.tenantId, projectId: project.id, conversationId: conv.id,
            contactId: contact.id, direction: 'in', type: m.type || 'text', body,
            category: 'service', status: 'received', metaMessageId: m.id,
            mediaId: media?.id || null, mediaMimeType: media?.mime_type || null,
          });
          const flowResult = await this.flow.handleInbound(contact, body);
          results.push({ type: 'message', id: m.id, replies: flowResult.replies.map((r) => r.body), bookingId: flowResult.booking?.id || null });
        }
      }
    }
    return { ok: true, results };
  }
}
