import type { IncomingMessage, ServerResponse } from 'node:http';
import { APP_STAGE, APP_VERSION, loadConfig, type AppConfig } from './config.ts';
import { FixedWindowRateLimiter, resolveClientIp } from './core/rate-limit.ts';
import { Store } from './store/store.ts';
import { AppError, badRequest, conflict, notFound, unauthorized } from './core/errors.ts';
import { verifyJwt, type JwtPayload } from './core/jwt.ts';
import { AuthService } from './modules/auth.service.ts';
import { ContactsService } from './modules/contacts.service.ts';
import { WalletService } from './modules/wallet.service.ts';
import { MetaSendService } from './modules/meta-send.service.ts';
import { FlowEngine } from './modules/flow.engine.ts';
import { WebhookService } from './modules/webhook.service.ts';
import { CampaignsService } from './modules/campaigns.service.ts';
import { createQueue, type JobQueue } from './modules/queue.service.ts';
import { TemplateSyncService } from './modules/template-sync.service.ts';
import { ContactsCsvService } from './modules/contacts-csv.ts';
import { ReportsService } from './modules/reports.service.ts';
import { encryptSecret } from './core/crypto-box.ts';
import { OnboardingService } from './modules/onboarding.service.ts';
import { CatalogueService } from './modules/catalogue.service.ts';
import { SavedRepliesService } from './modules/saved-replies.service.ts';
import { logger, runWithCorrelationId } from './core/logger.ts';
import { createPgPool, type PgPoolLike } from './store/pg-store.ts';
import { createPgPersister, loadStoreFromPg, type StorePersister } from './store/pg-sync.ts';
import { runMigrations } from './migrate.ts';
import type { FetchLike, MediaKind } from './modules/meta-client.ts';
import { CatalogSyncService } from './modules/catalog-sync.service.ts';
import { MediaService } from './modules/media.service.ts';
import { AuditService } from './modules/audit.service.ts';
import { createEmailProvider } from './modules/email.service.ts';
import { BillingService } from './modules/billing.service.ts';
import { createMediaStorage } from './modules/storage.service.ts';
import { hashPassword } from './core/password.ts';
import { createHash, randomUUID } from 'node:crypto';
import { BusinessSettingsService } from './modules/business-settings.service.ts';
import { BookingsService } from './modules/bookings.service.ts';
import { TemplatePackService, bookingTemplateParams, TEMPLATE_PACK } from './modules/template-pack.service.ts';
import type { Project } from './store/types.ts';
import { assertMetaIdsAvailable, validateMetaId } from './modules/meta-ids.ts';
import { seedDemoProject } from './modules/demo-seed.service.ts';

/** Never expose encrypted Meta token (or any secret) via API. */
export function publicProject(p: Project) {
  const { metaTokenEncrypted, ...rest } = p;
  return { ...rest, metaConnected: Boolean(metaTokenEncrypted) };
}

/**
 * Senior-QA validation layer: type-confused JSON (numbers/objects/arrays
 * where a string belongs) must be a clean 400 at the route, never a 500
 * from `.trim()`/`.map()` deep in a service, and every client string/array
 * is length-capped before it can bloat the store or a Meta payload.
 * Services keep their own checks; these helpers sanitise route input and
 * routes pass ONLY the sanitised fields onward.
 */
const MAX_NAME = 200;
const MAX_ID = 200;
const MAX_TEXT_BODY = 4096; // WhatsApp text message ceiling
const MAX_TEMPLATE_BODY = 1024; // Meta template body ceiling
const MAX_TEMPLATE_NAME = 512; // Meta template name ceiling
/** Meta template names: lowercase letters, digits, underscores only. */
const TEMPLATE_NAME_RE = /^[a-z0-9_]+$/;

function reqString(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw badRequest(`${field} is required and must be a string`);
  }
  if (value.length > max) throw badRequest(`${field} must be at most ${max} characters`);
  return value;
}

/** Validate the ephemeral simulator state echoed by the client. */
function parseSimulateState(raw: unknown): {
  flowState?: { step: 'idle' | 'awaiting_name' | 'awaiting_service' | 'awaiting_treatment' | 'awaiting_datetime'; data: Record<string, string> };
  optedIn?: boolean; botPaused?: boolean;
} {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw badRequest('state must be an object');
  const st = raw as Record<string, unknown>;
  const out: ReturnType<typeof parseSimulateState> = {};
  if (st.optedIn !== undefined) {
    if (typeof st.optedIn !== 'boolean') throw badRequest('state.optedIn must be a boolean');
    out.optedIn = st.optedIn;
  }
  if (st.botPaused !== undefined) {
    if (typeof st.botPaused !== 'boolean') throw badRequest('state.botPaused must be a boolean');
    out.botPaused = st.botPaused;
  }
  if (st.flowState !== undefined) {
    const fs = st.flowState as Record<string, unknown> | null;
    const steps = ['idle', 'awaiting_name', 'awaiting_service', 'awaiting_treatment', 'awaiting_datetime'];
    if (!fs || typeof fs !== 'object' || Array.isArray(fs)
      || typeof fs.step !== 'string' || !steps.includes(fs.step)) {
      throw badRequest('state.flowState.step is invalid');
    }
    const data: Record<string, string> = {};
    if (fs.data !== undefined) {
      if (!fs.data || typeof fs.data !== 'object' || Array.isArray(fs.data)) {
        throw badRequest('state.flowState.data must be an object');
      }
      for (const [k, v] of Object.entries(fs.data as Record<string, unknown>).slice(0, 10)) {
        if (typeof v !== 'string' || v.length > 200) {
          throw badRequest('state.flowState.data values must be short strings');
        }
        data[k.slice(0, 40)] = v;
      }
    }
    out.flowState = { step: fs.step as never, data };
  }
  return out;
}
/** Optional string: undefined/null/'' -> undefined; wrong type/oversize -> 400. */
function optString(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw badRequest(`${field} must be a string`);
  if (value.length > max) throw badRequest(`${field} must be at most ${max} characters`);
  return value;
}
function reqId(value: unknown, field: string): string {
  return reqString(value, field, MAX_ID).trim();
}
/** Optional array of strings, count + per-item capped; elements never coerced. */
function optStringArray(value: unknown, field: string, maxItems: number, maxLen: number): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > maxItems
    || value.some((v) => typeof v !== 'string' || v.length > maxLen)) {
    throw badRequest(`${field} must be an array of at most ${maxItems} strings of at most ${maxLen} characters`);
  }
  return value as string[];
}

export interface AppContext {
  config: AppConfig;
  store: Store;
  queue: JobQueue;
  auth: AuthService;
  contacts: ContactsService;
  wallet: WalletService;
  sender: MetaSendService;
  flow: FlowEngine;
  webhook: WebhookService;
  campaigns: CampaignsService;
  templateSync: TemplateSyncService;
  contactsCsv: ContactsCsvService;
  reports: ReportsService;
  onboarding: OnboardingService;
  catalogue: CatalogueService;
  savedReplies: SavedRepliesService;
  catalogSync: CatalogSyncService;
  media: MediaService;
  audit: AuditService;
  settings: BusinessSettingsService;
  bookings: BookingsService;
  templatePack: TemplatePackService;
  billing: BillingService;
  /** Stage 3: set when DATABASE_URL configured; write-through to Postgres. */
  persister: StorePersister | null;
  /** WA-A1: live HTTP requests; store reload is skipped while others are in flight. */
  inFlightRequests: { count: number };
  ready: () => Promise<{ ok: boolean; store: string; queue: string; checks: Record<string, string>; durationMs: number }>;

}

export interface ContextOptions {
  queue?: JobQueue;
  /** Injected fetch for Meta client (tests). Default: global fetch, only used when token configured. */
  metaFetchFn?: FetchLike;
  /** Injected Postgres pool (tests). Default: created from DATABASE_URL in createContextAsync. */
  pgPool?: PgPoolLike;
}

/** Per-dependency budget for /ready probes (Team D monitoring). */
export const READY_CHECK_TIMEOUT_MS = 3_000;
class ReadyTimeoutError extends Error {}
function isReadyTimeout(e: unknown): boolean { return e instanceof ReadyTimeoutError; }
async function withReadyTimeout<T>(p: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ReadyTimeoutError('ready check timed out')), READY_CHECK_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

export function createContext(config: AppConfig = loadConfig(), opts: ContextOptions = {}): AppContext {
  const store = new Store();
  const queue = opts.queue || createQueue(config.redisUrl);
  // Wallet + campaign costs use GST-mode debit rates so preview == debit;
  // messageRatesPaise stays the ex-GST canonical rate for display/reports.
  const wallet = new WalletService(store, config.walletDebitRatesPaise,
    { freeServicePerMonth: config.freeServiceMessagesPerMonth,
      gstMode: config.gstMode, gstRatePercent: config.metaGstRatePercent });
  const billing = new BillingService(store, wallet, {
    trialDays: config.trialDays,
    lowBalanceThresholdPaise: config.lowBalanceThresholdPaise,
    platformAdminEmails: config.platformAdminEmails,
    paymentWebhookSecret: config.paymentWebhookSecret,
    metaRatesVerified: config.metaRatesVerified,
    rates: config.messageRatesPaise,
    ratesMilliPaise: config.messageRatesMilliPaise,
    gstRatePercent: config.metaGstRatePercent,
    gstMode: config.gstMode,
    walletDebitRatesPaise: config.walletDebitRatesPaise,
    invoiceSellerName: config.invoiceSellerName,
    invoiceSellerGstin: config.invoiceSellerGstin,
    invoiceSellerStateCode: config.invoiceSellerStateCode,
    invoiceGstSplit: config.invoiceGstSplit,
  });
  const auth = new AuthService(store, config.jwtSecret, {
    devMode: config.devMode,
    emailProvider: createEmailProvider(config.emailProvider, {
      from: config.emailFrom, apiKey: config.emailApiKey, apiBaseUrl: config.emailApiBaseUrl,
      sesRegion: config.sesRegion, sesAccessKeyId: config.sesAccessKeyId,
      sesSecretAccessKey: config.sesSecretAccessKey,
      smtpHost: config.smtpHost, smtpPort: config.smtpPort, smtpSecure: config.smtpSecure,
      smtpUser: config.smtpUser, smtpPass: config.smtpPass,
      smtpStartTls: config.smtpStartTls, smtpTimeoutMs: config.smtpTimeoutMs,
      smtpAllowInsecureAuth: config.smtpAllowInsecureAuth,
    }),
    publicBaseUrl: config.appBaseUrl || config.publicBaseUrl, trialDays: config.trialDays,
    platformAdminEmails: config.platformAdminEmails,
    platformOwnerClaimCode: config.platformOwnerClaimCode,
    platformOwnerClaimExpiresAt: config.platformOwnerClaimExpiresAt,
    // Invite quota: current users + pending invites must fit the plan
    // (billing.assertQuota('users') counts pending invites).
    assertInviteQuota: (tenantId: string) => billing.assertQuota(tenantId, 'users'),
    // Accept-time quota: users + pending (incl. this invite) must fit.
    assertInviteAcceptQuota: (tenantId: string) => {
      const tenant = billing.tenant(tenantId);
      const limit = billing.quotasFor(tenant).users;
      if (limit === null) return;
      if (billing.usage(tenantId).users + billing.pendingInviteCount(tenantId) > limit) {
        throw new AppError(402, 'plan_quota_exceeded',
          `users quota reached for the ${tenant.plan} plan (${limit}, including pending invites). Upgrade the plan to add more teammates.`);
      }
    },
  });
  const contacts = new ContactsService(store, billing);
  const sender = new MetaSendService(store, contacts, wallet, {
    accessToken: config.metaAccessToken,
    platformPhoneNumberId: config.metaPlatformPhoneNumberId,
    platformWabaId: config.metaPlatformWabaId,
    graphVersion: config.metaGraphVersion,
    baseUrl: config.metaApiBaseUrl, tokenEncryptionKey: config.tokenEncryptionKey,
    fetchFn: opts.metaFetchFn, billing,
  });
  const settings = new BusinessSettingsService(store, contacts);
  const bookings = new BookingsService(store, contacts, settings, queue);
  const templatePack = new TemplatePackService(store, {
    assertTemplateQuota: (tenantId, adding) => billing.assertQuota(tenantId, 'templates', adding),
  });
  const flow = new FlowEngine(store, contacts, sender, queue, settings, bookings, templatePack);
  const webhook = new WebhookService(store, contacts, flow, config.webhookVerifyToken, config.metaAppSecret,
    { maxEventAgeSeconds: config.webhookMaxEventAgeSeconds });
  const campaigns = new CampaignsService(store, contacts, sender, wallet, queue, config.walletDebitRatesPaise,
    { ratePerMinute: config.broadcastRatePerMinute, settings, billing,
      ratesMilliPaise: config.messageRatesMilliPaise,
      gstRatePercent: config.metaGstRatePercent,
      metaRatesVerified: config.metaRatesVerified,
      gstMode: config.gstMode });
  const templateSync = new TemplateSyncService(store, contacts, sender);
  const contactsCsv = new ContactsCsvService(store, contacts);
  // WA-A21: expected spend uses the actual wallet debit rates (GST mode applied),
  // so reconciliation does not mismatch in BILLING_GST_MODE=wallet.
  const reports = new ReportsService(store, config.walletDebitRatesPaise,
    { freeServicePerMonth: config.freeServiceMessagesPerMonth });
  const onboarding = new OnboardingService(store, contacts, {
    appId: config.metaAppId, appSecret: config.metaAppSecret,
    configId: config.metaEmbeddedSignupConfigId,
    graphVersion: config.metaGraphVersion, baseUrl: config.metaApiBaseUrl,
    tokenEncryptionKey: config.tokenEncryptionKey, publicBaseUrl: config.publicBaseUrl,
    fetchFn: opts.metaFetchFn,
  });
  const catalogue = new CatalogueService(store, contacts);
  const savedReplies = new SavedRepliesService(store, contacts);
  const catalogSync = new CatalogSyncService(store, contacts, sender);
  const media = new MediaService(store, contacts, sender, { appId: config.metaAppId, storage: createMediaStorage(config) });
  const audit = new AuditService(store);
  // Reminder/review workers (Slice 2 parameterised): resolve the booking,
  // skip stale jobs (cancelled/rescheduled/completed), build template
  // params from booking + business settings, send approved pack template.
  const sendBookingTemplate = (purpose: 'reminder' | 'review') => async (data: Record<string, unknown>) => {
    const contact = store.contacts.get(String(data.contactId));
    const booking = data.bookingId ? store.bookings.get(String(data.bookingId)) : undefined;
    if (!contact || !contact.optedIn) return;
    // Tenant consistency: a corrupt/forged job must never put one tenant's
    // booking details into another tenant's customer message.
    if (data.tenantId && String(data.tenantId) !== contact.tenantId) return;
    if (booking && (booking.tenantId !== contact.tenantId || booking.projectId !== contact.projectId)) return;
    if (booking) {
      if (booking.status !== 'confirmed') return; // cancelled/completed: no reminder/review
      if (data.appointmentAt && booking.appointmentAt !== String(data.appointmentAt)) return; // rescheduled: stale job
      if (purpose === 'reminder' && new Date(booking.appointmentAt).getTime() <= Date.now()) return;
    }
    const template = templatePack.approvedFor(contact.projectId, purpose);
    if (!template) return; // pack template not Meta-approved yet: stay silent, never fake-send
    const project = store.projects.get(contact.projectId);
    const params = booking && project
      ? bookingTemplateParams(purpose, booking, settings.forProject(project))
      : [contact.name || 'Customer'];
    await sender.sendTemplate(contact, template, undefined, params);
  };
  const ctxRef: { persister: StorePersister | null } = { persister: null };
  const inFlightRequests = { count: 0 };
  // WA-A1: jobs serialise through one chain so a reload-before-job can
  // never clobber another in-flight job's unpersisted mutations.
  let jobChain: Promise<unknown> = Promise.resolve();
  const withSync = (fn: (data: Record<string, unknown>) => Promise<unknown>) => (data: Record<string, unknown>): Promise<void> => {
    const run = jobChain.then(async () => {
      await runWithCorrelationId(`job-${randomUUID()}`, async () => {
        if (ctxRef.persister) { await ctxRef.persister.persist(); await ctxRef.persister.reload(); }
        await fn(data);
        if (ctxRef.persister) await ctxRef.persister.persist();
      });
    }, async () => {
      await runWithCorrelationId(`job-${randomUUID()}`, async () => {
        if (ctxRef.persister) { await ctxRef.persister.persist(); await ctxRef.persister.reload(); }
        await fn(data);
        if (ctxRef.persister) await ctxRef.persister.persist();
      });
    });
    jobChain = run.catch(() => undefined);
    return run.then(() => undefined);
  };
  // WA-A1 interim single queue consumer: with Redis, an 'api' process
  // is producer-only and must NOT register BullMQ workers — the
  // separate worker process consumes. In-memory queue (no Redis) is
  // single-process, so handlers always register there.
  const consumeQueue = !(config.redisUrl && config.processRole === 'api');
  if (consumeQueue) {
    queue.process('appointment.reminder', withSync(sendBookingTemplate('reminder')));
    queue.process('appointment.review-request', withSync(sendBookingTemplate('review')));
    queue.process('campaign.send', withSync((data) => campaigns.processRecipient(data)));
  } else {
    logger.info('queue.producer_only', { processRole: config.processRole });
  }
  const ctx: AppContext = {
    config, store, queue, auth, contacts, wallet, sender, flow, webhook,
    campaigns, templateSync, contactsCsv, reports, onboarding, catalogue, savedReplies, catalogSync, media, audit,
    settings, bookings, templatePack, billing,
    persister: null,
    inFlightRequests,
    ready: async () => {
      // Team D: each dependency check is time-bounded and they run in
      // parallel — a hung Postgres/Redis must make /ready answer 503
      // quickly (so monitors/Render see "not ready"), never hang the
      // probe itself. Check values stay coarse ('down', 'down: timeout'):
      // no hostnames, URLs or driver errors leak to unauthenticated
      // callers; detail goes to the server log only.
      const started = Date.now();
      const checks: Record<string, string> = {};
      const checkStore = async (): Promise<boolean> => {
        if (!ctxRef.persister) { checks.store = 'in-memory'; return true; }
        try { await withReadyTimeout(ctxRef.persister.check()); checks.store = 'ok'; return true; }
        catch (e) {
          checks.store = isReadyTimeout(e) ? 'down: timeout' : 'down';
          logger.error('ready.store_down', { error: e instanceof Error ? e.message : 'unknown' });
          return false;
        }
      };
      const checkQueue = async (): Promise<boolean> => {
        if (!config.redisUrl) { checks.queue = 'in-memory'; return true; }
        try {
          const pong = queue.ping ? await withReadyTimeout(queue.ping()) : false;
          checks.queue = pong ? 'ok' : 'down: no PONG';
          return pong;
        } catch (e) {
          checks.queue = isReadyTimeout(e) ? 'down: timeout' : 'down';
          logger.error('ready.queue_down', { error: e instanceof Error ? e.message : 'unknown' });
          return false;
        }
      };
      const [storeOk, queueOk] = await Promise.all([checkStore(), checkQueue()]);
      return {
        durationMs: Date.now() - started,
        ok: storeOk && queueOk,
        store: ctxRef.persister ? 'postgres' : 'in-memory',
        queue: config.redisUrl ? 'redis/bullmq' : 'in-memory',
        checks,
      };
    },
  };
  Object.defineProperty(ctx, 'persister', {
    get: () => ctxRef.persister,
    set: (v: StorePersister | null) => { ctxRef.persister = v; },
    enumerable: true,
  });
  return ctx;
}

/**
 * Stage 3 async context: when DATABASE_URL is set (or a pool is injected),
 * run migrations, hydrate the store from Postgres and attach the
 * write-through persister so API + worker share state. Without DATABASE_URL
 * this is exactly the in-memory Stage 1/2 behaviour.
 */
export async function createContextAsync(
  config: AppConfig = loadConfig(), opts: ContextOptions = {},
): Promise<AppContext> {
  const ctx = createContext(config, opts);
  const pool = opts.pgPool || (config.databaseUrl ? await createPgPool(config.databaseUrl) : null);
  if (pool) {
    const applied = await runMigrations(pool);
    const loaded = await loadStoreFromPg(pool, ctx.store);
    // Wallet balances: recompute from the ledger SUM, not the last row's
    // balanceAfter. Ledger rows written in the same millisecond can load
    // in either order (ORDER BY created_at ties), which could resurrect a
    // pre-refund/pre-debit balance; the sum is order-proof.
    // Known remaining LWW risk (pg-sync, row-level last-writer-wins):
    // persister.reload() in the worker re-derives balances the same
    // order-sensitive way, and two processes mutating the same row
    // concurrently keep only the later persist. Mitigations in place:
    // advisory-lock single-writer persist, reload-before-job in worker,
    // persist-before-response in API. A true fix needs row-level locking
    // / an async repository — required before multi-instance API scaling.
    ctx.store.walletBalances.clear();
    for (const e of ctx.store.walletLedger) {
      ctx.store.walletBalances.set(e.projectId,
        (ctx.store.walletBalances.get(e.projectId) ?? 0) + e.amountPaise);
    }
    ctx.persister = createPgPersister(pool, ctx.store, { loadedClean: true });
    logger.info('store.postgres_ready', { migrationsApplied: applied, rowsLoaded: loaded });
  }
  return ctx;
}

/** Applied to EVERY API response (JSON, CSV, legal HTML, webhook verify). */
export const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'cache-control': 'no-store',
  // Browsers ignore HSTS over plain http; on the https API domain it pins
  // TLS for a year. No preload (owner decision, hard to undo).
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'x-permitted-cross-domain-policies': 'none',
  // API serves JSON/CSV/legal HTML only and never opens popups, so strict
  // COOP is safe here (the WEB app needs same-origin-allow-popups instead,
  // for the FB.login Embedded Signup popup — see web/public/_headers).
  'cross-origin-opener-policy': 'same-origin',
};

/** CORS: echo origin only if allowlisted (empty allowlist = dev '*'). */
export function corsOrigin(origin: string | undefined, allowlist: string[]): string | null {
  if (!allowlist.length) return '*';
  return origin && allowlist.includes(origin) ? origin : null;
}

function sendJson(res: ServerResponse, status: number, body: unknown,
  cors: { origin?: string; allowlist?: string[] } = {},
  extraHeaders: Record<string, string> = {}) {
  const allow = corsOrigin(cors.origin, cors.allowlist || []);
  res.writeHead(status, {
    'content-type': 'application/json', ...SECURITY_HEADERS,
    ...(allow ? { 'access-control-allow-origin': allow, vary: 'Origin' } : {}),
    'access-control-allow-headers': 'content-type,authorization,idempotency-key',
    'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    'access-control-expose-headers': 'x-request-id',
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage, maxBytes = 1_000_000): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    total += (chunk as Buffer).length;
    if (total > maxBytes) {
      // Drain and discard the rest instead of throwing mid-stream:
      // responding while the client is still sending resets the
      // connection and the client never sees the 413. Cap the drain so
      // an endless body cannot pin the socket forever.
      tooLarge = true;
      if (total > maxBytes + 8 * 1024 * 1024) { req.destroy(); break; }
      continue;
    }
    chunks.push(chunk as Buffer);
  }
  if (tooLarge) throw new AppError(413, 'body_too_large', `Request body exceeds ${maxBytes} bytes`);
  return Buffer.concat(chunks).toString('utf8');
}

const segPaymentWebhook = (path: string) => /^\/payments\/webhook\/[^/]+$/.test(path);

/** Concurrent Idempotency-Key executions, keyed tenant|scope|key. */
const idempotencyInFlight = new Map<string, Promise<unknown>>();

export const IDEMPOTENCY_MAX_STORED_BYTES = 32 * 1024 * 1024;

/**
 * Wave3 (BUG-8): bound the idempotency store. Removes records past their
 * TTL (expiresAt, or createdAt + ttlMs for pre-009 rows), then evicts
 * oldest-first beyond the record-count / stored-bytes budgets.
 * Note: pg-sync does not propagate deletions, so expired rows may reload
 * from Postgres — they are pruned again here and never replayed.
 */
export function pruneIdempotencyKeys(
  store: Store,
  opts: { now?: number; ttlMs: number; maxRecords: number; maxBytes?: number },
): number {
  const now = opts.now ?? Date.now();
  const maxBytes = opts.maxBytes ?? IDEMPOTENCY_MAX_STORED_BYTES;
  let removed = 0;
  for (const [mapKey, rec] of store.idempotencyKeys) {
    const expiresAt = rec.expiresAt
      ? new Date(rec.expiresAt).getTime()
      : new Date(rec.createdAt).getTime() + opts.ttlMs;
    if (!Number.isFinite(expiresAt) || expiresAt <= now) {
      store.idempotencyKeys.delete(mapKey);
      removed += 1;
    }
  }
  const entries = [...store.idempotencyKeys.entries()]
    .sort((a, b) => a[1].createdAt.localeCompare(b[1].createdAt));
  let totalBytes = entries.reduce((sum, [, r]) => sum + (r.responseJson?.length || 0), 0);
  let remaining = entries.length;
  for (const [mapKey, rec] of entries) {
    if (remaining <= opts.maxRecords && totalBytes <= maxBytes) break;
    store.idempotencyKeys.delete(mapKey);
    totalBytes -= rec.responseJson?.length || 0;
    remaining -= 1;
    removed += 1;
  }
  return removed;
}

export function createHandler(ctx: AppContext) {
  // Per-handler (per API instance) general rate limiter. See rate-limit.ts
  // for the multi-instance Redis caveat.
  const rateLimiter = new FixedWindowRateLimiter();
  const handle = async (req: IncomingMessage, res: ServerResponse, requestId: string) => {
    ctx.inFlightRequests.count += 1;
    let inFlightDone = false;
    const finishInFlight = () => {
      if (!inFlightDone) { inFlightDone = true; ctx.inFlightRequests.count -= 1; }
    };
    const requestStartedAt = Date.now();
    const logPath = (req.url || '/').split('?')[0];
    const logRequest = () => logger.info('http.request', {
      requestId, method: req.method, path: logPath,
      status: res.statusCode, ms: Date.now() - requestStartedAt,
    });
    // Slice 3 write-through with failure surfacing: capture status/headers/body,
    // persist to Postgres BEFORE flushing on mutating requests. If persist
    // fails, a would-be success becomes 503 persistence_failed so clients
    // (and Meta/payment webhooks) retry instead of believing a lost write.
    const origWriteHead = res.writeHead.bind(res);
    const origEnd = res.end.bind(res);
    let capturedHead: unknown[] | null = null;
    (res as unknown as { writeHead: unknown }).writeHead = (...args: unknown[]) => {
      capturedHead = args;
      res.statusCode = Number(args[0]) || 200;
      return res;
    };
    (res as unknown as { end: unknown }).end = (chunk?: unknown, ...rest: unknown[]) => {
      const flush = (statusOverride?: number, bodyOverride?: string) => {
        finishInFlight();
        if (statusOverride !== undefined) {
          (origWriteHead as (...a: unknown[]) => unknown)(statusOverride, {
            'content-type': 'application/json', ...SECURITY_HEADERS,
          });
          return (origEnd as (...a: unknown[]) => unknown)(bodyOverride);
        }
        if (capturedHead) (origWriteHead as (...a: unknown[]) => unknown)(...capturedHead);
        return (origEnd as (...a: unknown[]) => unknown)(chunk, ...rest);
      };
      const reqPath = (req.url || '/').split('?')[0];
      const mutating = ((req.method || 'GET') !== 'GET' && (req.method || 'GET') !== 'OPTIONS')
        // Root-access audit entries are written by GET /platform/*;
        // persist them before responding so the audit is durable.
        || ((req.method || 'GET') === 'GET' && reqPath.startsWith('/platform/'));
      if (ctx.persister && mutating) {
        ctx.persister.persist()
          .then(() => {
            logRequest();
            flush();
          })
          .catch(async (e) => {
            logger.error('store.persist_failed', { error: e instanceof Error ? e.message : 'unknown' });
            // Discard the un-persisted in-memory mutation by reloading
            // from Postgres, so a client retry does not collide with a
            // phantom row (e.g. register retry -> email conflict).
            // WA-A1: never reload while other requests are in flight —
            // it would clobber their unpersisted mutations. Their own
            // persist (or failure path) reconciles the store.
            if (ctx.inFlightRequests.count <= 1) {
              await ctx.persister!.reload().catch(() => undefined);
            } else {
              logger.warn('store.reload_skipped_in_flight', { inFlight: ctx.inFlightRequests.count });
            }
            if (res.statusCode < 400) {
              const detail = (e as { code?: string })?.code;
              const table = (e as { table?: string })?.table;
              flush(503, JSON.stringify({
                error: 'persistence_failed', requestId,
                ...(detail ? { detail } : {}), ...(table ? { table } : {}),
                message: 'Write could not be persisted; please retry. No success was recorded.',
              }));
            } else flush();
          });
        return res;
      }
      logRequest();
      return flush();
    };
    const url = new URL(req.url || '/', 'http://localhost');
    const path = url.pathname;
    const method = req.method || 'GET';
    const startedAt = Date.now();
    const cors = { origin: req.headers.origin, allowlist: ctx.config.corsOrigins };
    const json = (status: number, body: unknown) => sendJson(res, status, body, cors);
    // Rate-limit identity: socket IP, or X-Forwarded-For resolved through
    // the configured trusted-proxy hop count (see resolveClientIp).
    const clientIp = resolveClientIp(
      req.socket.remoteAddress, req.headers['x-forwarded-for'], ctx.config.trustProxyHops);
    const assertRateLimit = (key: string, limitPerMinute: number) => {
      const r = rateLimiter.hit(key, limitPerMinute);
      if (!r.allowed) {
        throw new AppError(429, 'rate_limited',
          `Too many requests. Try again in ${r.retryAfterSeconds} seconds.`,
          { 'retry-after': String(r.retryAfterSeconds) });
      }
    };
    try {
      if (method === 'OPTIONS') return json(204, {});
      // Public, unauthenticated, rate-limit-exempt: health checks (Render),
      // legal pages (Meta review), HMAC-verified webhooks (Meta bursts +
      // retries must never be throttled by us).
      const publicPath = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
      if (publicPath === '/health' && (method === 'GET' || method === 'HEAD')) {
        if (method === 'HEAD') { res.writeHead(200, { 'content-type': 'application/json', ...SECURITY_HEADERS }); return res.end(); }
        // Liveness only (process up) — no dependency checks, so a DB
        // outage does not make Render kill/restart a healthy process.
        // uptimeSeconds lets monitors tell "just woke from sleep"
        // (small uptime) apart from a crash loop. Nothing sensitive:
        // no env, host, counts or tenant data.
        return json(200, {
          ok: true, service: 'akspira-whatsapp-ts', stage: APP_STAGE, version: APP_VERSION,
          uptimeSeconds: Math.floor(process.uptime()), time: new Date().toISOString(),
        });
      }
      if (publicPath === '/ready' && (method === 'GET' || method === 'HEAD')) {
        const r = await ctx.ready();
        if (method === 'HEAD') {
          res.writeHead(r.ok ? 200 : 503, { 'content-type': 'application/json', ...SECURITY_HEADERS });
          return res.end();
        }
        return json(r.ok ? 200 : 503, {
          ...r, stage: APP_STAGE, version: APP_VERSION,
          uptimeSeconds: Math.floor(process.uptime()), checkedAt: new Date().toISOString(),
        });
      }
      if ((method === 'GET' || method === 'HEAD')
        && (publicPath === '/privacy' || publicPath === '/terms' || publicPath === '/data-deletion')) {
        const html = publicPath === '/privacy' ? PRIVACY_HTML
          : publicPath === '/terms' ? TERMS_HTML : DATA_DELETION_HTML;
        return sendHtml(res, html, method === 'HEAD');
      }
      if (publicPath === '/webhook' && method === 'GET') {
        const challenge = ctx.webhook.handleVerify(url.searchParams);
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
        return res.end(challenge);
      }
      const isWebhookPost = method === 'POST' && (publicPath === '/webhook' || segPaymentWebhook(path));
      if (!isWebhookPost) {
        // General per-IP ceiling before body parsing (shed load early),
        // plus a stricter bucket for credential endpoints.
        assertRateLimit(`ip:${clientIp}`, ctx.config.rateLimitPerMinute);
        if (method === 'POST' && path.startsWith('/auth/')) {
          assertRateLimit(`auth-ip:${clientIp}`, ctx.config.authRateLimitPerMinute);
        }
      }
      // Media uploads are base64-in-JSON: they get a larger route-specific
      // cap (24 MiB default ~ 18 MB decoded) instead of raising the global
      // 1 MB JSON cap for every route. WhatsApp kind limits still apply.
      const isMediaUpload = method === 'POST'
        && /^\/projects\/[^/]+\/media\/(upload|resumable-upload)$/.test(path);
      const raw = (method === 'GET' || method === 'HEAD') ? ''
        : await readBody(req, isMediaUpload ? ctx.config.mediaMaxBodyBytes : ctx.config.maxBodyBytes);
      if (publicPath === '/webhook' && method === 'POST') {
        const result = await ctx.webhook.handleEvent(raw, req.headers['x-hub-signature-256'] as string | undefined);
        return json(200, result);
      }
      if (segPaymentWebhook(path) && method === 'POST') {
        const provider = decodeURIComponent(path.split('/')[3] || 'provider');
        return json(200, ctx.billing.handleProviderWebhook(
          provider, raw, req.headers['x-payment-signature'] as string | undefined));
      }
      const parsedBody: unknown = raw ? JSON.parse(raw) : {};
      if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
        throw badRequest('Request body must be a JSON object');
      }
      const body = parsedBody as any; // shape validated per-route by services

      if (path === '/auth/register' && method === 'POST') {
        // Tenant-name/email caps (type checks live in AuthService).
        if (typeof body.tenantName === 'string' && body.tenantName.trim().length > MAX_NAME) {
          throw badRequest(`Business name must be at most ${MAX_NAME} characters`);
        }
        if (typeof body.email === 'string' && body.email.trim().length > 254) {
          throw badRequest('Email must be at most 254 characters');
        }
        return json(201, ctx.auth.register(body));
      }
      if (path === '/auth/login' && method === 'POST') return json(200, ctx.auth.login(body.email, body.password, clientIp));
      if (path === '/auth/refresh' && method === 'POST') return json(200, ctx.auth.refresh(body.refreshToken));
      if (path === '/auth/logout' && method === 'POST') return json(200, ctx.auth.logout(body.refreshToken));
      if (path === '/auth/password-reset/request' && method === 'POST') return json(200, ctx.auth.requestPasswordReset(body.email, clientIp));
      if (path === '/auth/password-reset/confirm' && method === 'POST') return json(200, ctx.auth.resetPassword(body.token, body.newPassword));
      if (path === '/auth/invites/accept' && method === 'POST') return json(201, ctx.auth.acceptInvite(body));

      // Everything below requires JWT. Tenant scope comes from the token, never the body.
      const authHeader = req.headers.authorization || '';
      if (!authHeader.startsWith('Bearer ')) throw unauthorized('Bearer token required');
      const claims: JwtPayload = verifyJwt(authHeader.slice(7), ctx.config.jwtSecret);
      // Wave2 (BUG-5): recheck the user/tenant rows on EVERY request.
      // Role/email come from the store, not the 1h token, so demotion,
      // deletion and tenant changes take effect immediately.
      const currentUser = ctx.store.users.get(claims.sub);
      if (!currentUser || currentUser.tenantId !== claims.tenantId) {
        throw unauthorized('User no longer exists; please log in again');
      }
      // Access-token revocation: password reset / logout bump the user's
      // tokenVersion, so tokens minted before that die immediately.
      if ((claims.tv ?? 0) !== (currentUser.tokenVersion ?? 0)) {
        throw unauthorized('Session revoked; please log in again');
      }
      const currentTenant = ctx.store.tenants.get(claims.tenantId);
      if (!currentTenant) throw unauthorized('Workspace no longer exists; please log in again');
      const auth: JwtPayload = { ...claims, role: currentUser.role, email: currentUser.email };
      const tenantId = auth.tenantId;
      // Per-user ceiling as well as per-IP: rotating IPs does not reset it.
      assertRateLimit(`user:${tenantId}:${auth.sub}`, ctx.config.rateLimitPerMinute);
      // Suspension takes effect immediately for mutations, while reads +
      // billing/payment paths stay open so the owner can see the problem
      // and pay to reactivate (no lock-out trap).
      if (method !== 'GET' && method !== 'OPTIONS'
        && ctx.billing.effectiveStatus(currentTenant) === 'suspended'
        && !path.startsWith('/billing/') && !path.startsWith('/platform/')
        && path !== '/wallet/topup') {
        throw new AppError(402, 'subscription_suspended',
          `Account is suspended (${currentTenant.suspendedReason || 'unpaid'}). Billing is open to renew; other changes are blocked until reactivation.`);
      }
      const seg = path.split('/').filter(Boolean);
      // Stage 4 idempotency: Idempotency-Key header on send/campaign-create.
      // Same key + same body replays the stored response; same key + other body = 409.
      const idemKey = req.headers['idempotency-key'] as string | undefined;
      const idempotent = async (rawScope: string, status: number, fn: () => Promise<unknown> | unknown) => {
        if (!idemKey) return json(status, await fn());
        if (idemKey.length > 200) throw badRequest('Idempotency-Key too long');
        // Wave3 (BUG-8): keys are bound to the acting user (an agent cannot
        // replay an owner's stored response), and the store is TTL/size
        // bounded — prune before lookup so expired keys re-execute.
        const scope = `${rawScope}|u:${auth.sub}`;
        pruneIdempotencyKeys(ctx.store, {
          ttlMs: ctx.config.idempotencyTtlMs,
          maxRecords: ctx.config.idempotencyMaxRecords,
        });
        const mapKey = `${tenantId}|${scope}|${idemKey}`;
        const requestHash = createHash('sha256').update(raw).digest('hex');
        const findExisting = () => ctx.store.idempotencyKeys.get(mapKey)
          // After a Postgres load/reload the map is keyed by row id, not
          // tenant|scope|key — fall back to a field match so a replay
          // after restart still replays instead of double-sending.
          || [...ctx.store.idempotencyKeys.values()].find(
            (r) => r.tenantId === tenantId && r.scope === scope && r.key === idemKey);
        const replay = () => {
          const existing = findExisting();
          if (!existing) return false;
          if (existing.requestHash !== requestHash) {
            throw conflict('Idempotency-Key already used with a different request body');
          }
          json(existing.status, JSON.parse(existing.responseJson));
          return true;
        };
        if (replay()) return;
        // Concurrent same-key requests: first executes, others wait and
        // replay its stored response (previously both executed: double
        // send + double debit). In-process only; cross-process replay is
        // covered once the first response is persisted.
        const inFlight = idempotencyInFlight.get(mapKey);
        if (inFlight) {
          await inFlight.catch(() => undefined);
          if (replay()) return;
        }
        const run = (async () => {
          const result = await fn();
          const createdAt = ctx.store.now();
          ctx.store.idempotencyKeys.set(mapKey, {
            id: ctx.store.id(), tenantId, scope, key: idemKey, requestHash,
            status, responseJson: JSON.stringify(result), createdAt,
            expiresAt: new Date(new Date(createdAt).getTime() + ctx.config.idempotencyTtlMs).toISOString(),
          });
          pruneIdempotencyKeys(ctx.store, {
            ttlMs: ctx.config.idempotencyTtlMs,
            maxRecords: ctx.config.idempotencyMaxRecords,
          });
          return result;
        })();
        idempotencyInFlight.set(mapKey, run);
        try {
          return json(status, await run);
        } finally {
          if (idempotencyInFlight.get(mapKey) === run) idempotencyInFlight.delete(mapKey);
        }
      };

      // Platform root area. Guard runs before route matching (any
      // /platform/* path or method: anon already 401 above, non-root
      // 403 here) and is exempt from tenant suspension above, so a
      // suspended root workspace can still inspect/operate the
      // platform. Root identity is rechecked from the store row
      // (currentUser), never from JWT claims. Summaries are counts /
      // plan / status only: no tokens, secrets, contacts, messages or
      // other tenants' user emails ever leave through here.
      if (seg[0] === 'platform') {
        try {
          ctx.auth.requirePlatformRoot(currentUser);
        } catch (e) {
          ctx.store.auditLog(tenantId, auth.email, 'platform.root_access_denied', `${method} ${path}`);
          throw e;
        }
        if (method === 'GET' && path === '/platform/status') {
          ctx.store.auditLog(tenantId, auth.email, 'platform.root_access', 'GET /platform/status');
          return json(200, {
            rootEmail: currentUser.email,
            version: APP_VERSION,
            tenants: ctx.store.tenants.size,
            users: ctx.store.users.size,
            projects: ctx.store.projects.size,
            connectedProjects: [...ctx.store.projects.values()]
              .filter((pr) => Boolean(pr.metaTokenEncrypted)).length,
            suspendedTenants: [...ctx.store.tenants.values()]
              .filter((t) => ctx.billing.effectiveStatus(t) === 'suspended').length,
            claimCodeConfigured: ctx.auth.claimCodeConfigured,
          });
        }
        if (method === 'GET' && path === '/platform/tenants') {
          ctx.store.auditLog(tenantId, auth.email, 'platform.root_access', 'GET /platform/tenants');
          const countByTenant = (rows: Iterable<{ tenantId: string }>) => {
            const counts = new Map<string, number>();
            for (const r of rows) counts.set(r.tenantId, (counts.get(r.tenantId) || 0) + 1);
            return counts;
          };
          const userCounts = countByTenant(ctx.store.users.values());
          const projectCounts = countByTenant(ctx.store.projects.values());
          return json(200, [...ctx.store.tenants.values()]
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
            .map((t) => {
              const subscriptionStatus = ctx.billing.effectiveStatus(t);
              return {
                id: t.id, name: t.name, plan: t.plan, subscriptionStatus,
                suspendedReason: subscriptionStatus === 'suspended'
                  ? (t.suspendedReason ?? null) : null,
                users: userCounts.get(t.id) || 0,
                projects: projectCounts.get(t.id) || 0,
                createdAt: t.createdAt,
              };
            }));
        }
        if (method === 'GET' && path === '/platform/subscription-requests') {
          return json(200, ctx.billing.platformChangeRequests());
        }
        if (method === 'POST' && seg[1] === 'subscription-requests' && seg[3] === 'approve') {
          return json(200, ctx.billing.decideChangeRequest(seg[2], auth.email, true, body.reason));
        }
        if (method === 'POST' && seg[1] === 'subscription-requests' && seg[3] === 'reject') {
          return json(200, ctx.billing.decideChangeRequest(seg[2], auth.email, false, body.reason));
        }
        throw notFound(`No route ${method} ${path}`);
      }
      if (path === '/me' && method === 'GET') {
        const user = ctx.store.users.get(auth.sub);
        if (!user || user.tenantId !== tenantId) throw unauthorized('User not found');
        return json(200, { user: ctx.auth.publicUser(user), tenant: ctx.store.tenants.get(tenantId) });
      }
      if (path === '/dashboard' && method === 'GET') {
        const projects = ctx.contacts.listProjects(tenantId);
        return json(200, {
          projects: projects.length,
          contacts: ctx.contacts.listContacts(tenantId).length,
          conversations: ctx.contacts.listConversations(tenantId).length,
          bookings: [...ctx.store.bookings.values()].filter((b) => b.tenantId === tenantId).length,
          // Agents never see wallet/billing data (BUG-13): null + no alerts.
          walletBalancePaise: auth.role === 'agent' ? null
            : projects.reduce((sum, p) => sum + ctx.wallet.balancePaise(p.id), 0),
          queuedJobs: ctx.queue.list().filter((j) => j.status === 'scheduled' && j.data?.tenantId === tenantId).length,
          unreadConversations: ctx.contacts.listConversations(tenantId).reduce((n, c) => n + c.unreadCount, 0),
          billingAlerts: auth.role === 'agent' ? [] : ctx.billing.alerts(tenantId),
          failedMessages: ctx.sender.listFailed(tenantId, { limit: 200 }).length,
        });
      }
      if (path === '/projects' && method === 'GET') return json(200, ctx.contacts.listProjects(tenantId).map(publicProject));
      if (path === '/projects' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        // Pack provisioning below creates TEMPLATE_PACK.length templates;
        // check that quota BEFORE creating the project (no half-created
        // project when the template quota is full).
        const projectInput = {
          name: reqString(body.name, 'name', MAX_NAME).trim(),
          displayName: optString(body.displayName, 'displayName', MAX_NAME)?.trim() || undefined,
        };
        ctx.billing.assertQuota(tenantId, 'templates', TEMPLATE_PACK.length);
        const project = ctx.contacts.createProject(tenantId, projectInput);
        // Slice 2: generic business settings + pending template pack from day one.
        ctx.settings.ensure(project);
        ctx.templatePack.provision(project);
        return json(201, publicProject(project));
      }
      if (seg[0] === 'projects' && seg[2] === 'settings' && seg.length === 3 && method === 'GET') {
        return json(200, ctx.settings.view(tenantId, seg[1]));
      }
      if (seg[0] === 'projects' && seg[2] === 'settings' && seg.length === 3 && method === 'PATCH') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        ctx.settings.update(tenantId, seg[1], body, auth.email);
        return json(200, ctx.settings.view(tenantId, seg[1]));
      }
      if (seg[0] === 'projects' && seg[2] === 'template-pack' && seg[3] === 'provision' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        const project = ctx.contacts.getProject(tenantId, seg[1]);
        const r = ctx.templatePack.provision(project,
          body.language === undefined ? 'en' : body.language);
        return json(200, {
          created: r.created.map((t) => t.name),
          existing: r.existing.map((t) => ({ name: t.name, status: t.status })),
          note: 'Pack templates start pending; submit to Meta and wait for approval before sending.',
        });
      }
      if (seg[0] === 'projects' && seg[2] === 'demo-seed' && seg.length === 3 && method === 'POST') {
        // One-click mock demo data. Owner only; service refuses
        // connected projects and never sends WhatsApp.
        ctx.auth.requireRole(auth, ['owner']);
        const project = ctx.contacts.getProject(tenantId, seg[1]);
        ctx.settings.ensure(project);
        return json(200, seedDemoProject(
          { store: ctx.store, templatePack: ctx.templatePack, savedReplies: ctx.savedReplies,
            catalogue: ctx.catalogue, settings: ctx.settings,
            contacts: ctx.contacts, wallet: ctx.wallet },
          project, { actorEmail: auth.email, reset: body.reset === true }));
      }
      if (seg[0] === 'projects' && seg[2] === 'meta' && method === 'POST') {
        // Connect Meta: store waba/phone ids + ENCRYPTED token. Token never echoed back.
        // Wave2: validate format + cross-tenant uniqueness + token
        // encryption ALL before mutating, so a rejected claim leaves the
        // project untouched and can never poison Postgres persists.
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        const project = ctx.contacts.assertCanConnectMeta(tenantId, seg[1]);
        const nextWabaId = body.wabaId !== undefined ? validateMetaId(body.wabaId, 'wabaId') : project.wabaId;
        const nextPhoneNumberId = body.phoneNumberId !== undefined
          ? validateMetaId(body.phoneNumberId, 'phoneNumberId') : project.phoneNumberId;
        if (body.displayPhone !== undefined && body.displayPhone !== null
          && typeof body.displayPhone !== 'string') throw badRequest('displayPhone must be a string');
        if (body.accessToken !== undefined && body.accessToken !== null
          && typeof body.accessToken !== 'string') throw badRequest('accessToken must be a string');
        if (typeof body.displayPhone === 'string' && body.displayPhone.length > 32) {
          throw badRequest('displayPhone must be at most 32 characters');
        }
        if (typeof body.accessToken === 'string' && body.accessToken.length > 4096) {
          throw badRequest('accessToken must be at most 4096 characters');
        }
        assertMetaIdsAvailable(ctx.store, project.id, {
          wabaId: nextWabaId, phoneNumberId: nextPhoneNumberId,
        });
        let nextTokenEncrypted: string | null | undefined;
        if (body.accessToken) {
          if (!ctx.config.tokenEncryptionKey) throw badRequest('TOKEN_ENCRYPTION_KEY env is required to store a Meta token');
          nextTokenEncrypted = encryptSecret(body.accessToken, ctx.config.tokenEncryptionKey);
        }
        project.wabaId = nextWabaId;
        project.phoneNumberId = nextPhoneNumberId;
        if (body.displayPhone !== undefined) {
          project.displayPhone = body.displayPhone || null;
        }
        if (nextTokenEncrypted !== undefined) project.metaTokenEncrypted = nextTokenEncrypted;
        ctx.store.auditLog(tenantId, auth.email, 'project.meta_connected', project.id);
        return json(200, publicProject(project));
      }
      if (path === '/contacts/import' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        if (!body.projectId || typeof body.csv !== 'string') throw badRequest('projectId and csv (string) are required');
        if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') throw badRequest('dryRun must be a boolean');
        const dryRun = body.dryRun === true || url.searchParams.get('dryRun') === '1';
        return json(200, ctx.contactsCsv.importCsv(tenantId, body.projectId, body.csv,
          { optInSource: body.optInSource, dryRun }));
      }
      if (path === '/contacts/tags' && method === 'GET') {
        return json(200, ctx.contacts.tagCounts(tenantId,
          url.searchParams.get('projectId') || undefined));
      }
      if (path === '/contacts/export' && method === 'GET') {
        ctx.auth.requireRole(auth, ['owner', 'admin']); // bulk PII export: not for agents
        const csv = ctx.contactsCsv.exportCsv(tenantId, url.searchParams.get('projectId') || undefined);
        const allow = corsOrigin(cors.origin, cors.allowlist || []);
        res.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="contacts.csv"',
          ...SECURITY_HEADERS, ...(allow ? { 'access-control-allow-origin': allow, vary: 'Origin' } : {}) });
        ctx.store.auditLog(tenantId, auth.email, 'contacts.exported', url.searchParams.get('projectId') || 'all-projects');
        return res.end(csv);
      }
      if (path === '/contacts' && method === 'GET') {
        const limit = url.searchParams.get('limit');
        const offset = url.searchParams.get('offset');
        return json(200, ctx.contacts.listContacts(tenantId, {
          projectId: url.searchParams.get('projectId') || undefined,
          tag: url.searchParams.get('tag') || undefined,
          search: url.searchParams.get('search') || undefined,
          ...(limit !== null ? { limit: Number(limit) } : {}),
          ...(offset !== null ? { offset: Number(offset) } : {}),
        }));
      }
      if (path === '/contacts' && method === 'POST') {
        // Agents may record a contact but cannot assert opt-in consent:
        // agent-created contacts start opted OUT until the customer
        // messages in / replies START, or owner/admin records opt-in
        // (same rule as the opt-in endpoint). Owner/admin creation is
        // the consent assertion, as before.
        return json(201, ctx.contacts.createContact(tenantId, body,
          auth.role === 'agent' ? { optedIn: false } : {}));
      }
      if (seg[0] === 'contacts' && seg[1] && method === 'GET') return json(200, ctx.contacts.getContact(tenantId, seg[1]));
      if (seg[0] === 'contacts' && seg[1] && method === 'PATCH') return json(200, ctx.contacts.updateContact(tenantId, seg[1], body));
      if (seg[0] === 'contacts' && seg[2] === 'opt-out' && method === 'POST') return json(200, ctx.contacts.setOptIn(tenantId, seg[1], false));
      if (seg[0] === 'contacts' && seg[2] === 'opt-in' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']); // re-opt-in needs consent evidence; agents cannot flip it
        return json(200, ctx.contacts.setOptIn(tenantId, seg[1], true));
      }

      if (path === '/users' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        if (typeof body.email !== 'string' || typeof body.password !== 'string'
          || (body.role !== undefined && typeof body.role !== 'string')) {
          throw badRequest('email, password and role must be strings');
        }
        const email = body.email.trim().toLowerCase();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw badRequest('Valid email is required');
        ctx.auth.assertNotPlatformAdminEmail(email);
        if (body.password.length < 8 || body.password.length > 256) throw badRequest('Password must be 8-256 characters');
        if (!['admin', 'agent'].includes(body.role)) throw badRequest('role must be admin or agent');
        // Only the owner can mint another admin (admins may add agents).
        if (body.role === 'admin' && auth.role !== 'owner') {
          throw new AppError(403, 'forbidden', 'Only the owner can create an admin. Admins can create agents.');
        }
        if ([...ctx.store.users.values()].some((u) => u.email === email)) throw conflict('Email already registered');
        // Counts pending invites too (see BillingService.assertQuota).
        ctx.billing.assertQuota(tenantId, 'users');
        const user = {
          id: ctx.store.id(), tenantId, email,
          passwordHash: hashPassword(body.password),
          role: body.role as 'admin' | 'agent', createdAt: ctx.store.now(),
        };
        ctx.store.users.set(user.id, user);
        ctx.store.auditLog(tenantId, auth.email, 'user.invited', `${email}/${body.role}`);
        return json(201, ctx.auth.publicUser(user));
      }
      if (path === '/users' && method === 'GET') {
        ctx.auth.requireRole(auth, ['owner', 'admin']); // team emails/roles: not for agents
        return json(200, [...ctx.store.users.values()]
          .filter((u) => u.tenantId === tenantId).map((u) => ctx.auth.publicUser(u)));
      }
      if (path === '/users/invites' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(201, ctx.auth.createInvite(tenantId, body, auth.email, auth.role));
      }
      if (path === '/users/invites' && method === 'GET') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, ctx.auth.listInvites(tenantId));
      }
      if (seg[0] === 'users' && seg[1] === 'invites' && seg[3] === 'revoke' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, ctx.auth.revokeInvite(tenantId, seg[2], auth.email));
      }
      if (path === '/conversations' && method === 'GET') {
        const q = url.searchParams;
        const boolParam = (name: string) => q.get(name) === null ? undefined : q.get(name) === 'true';
        const assignedRaw = q.get('assignedTo') || undefined;
        return json(200, ctx.contacts.listConversations(tenantId, {
          projectId: q.get('projectId') || undefined,
          status: q.get('status') || undefined,
          search: q.get('search') || undefined,
          assignedTo: assignedRaw === 'me' ? auth.email : assignedRaw,
          botPaused: boolParam('botPaused'),
          unreadOnly: boolParam('unreadOnly'),
          windowOpen: boolParam('windowOpen'),
          optedOut: boolParam('optedOut'),
          ...(q.get('limit') !== null ? { limit: Number(q.get('limit')) } : {}),
          ...(q.get('offset') !== null ? { offset: Number(q.get('offset')) } : {}),
        }));
      }
      if (seg[0] === 'conversations' && seg[1] && !seg[2] && method === 'GET') {
        const conv = ctx.contacts.getConversation(tenantId, seg[1]);
        return json(200, {
          conversation: ctx.contacts.enrichConversation(conv),
          contact: ctx.contacts.getContact(tenantId, conv.contactId),
          messages: ctx.contacts.listMessages(tenantId, seg[1]),
        });
      }
      if (seg[0] === 'conversations' && seg[2] === 'messages' && method === 'GET') {
        return json(200, ctx.contacts.listMessages(tenantId, seg[1]));
      }
      if (seg[0] === 'conversations' && seg[2] === 'read' && method === 'POST') {
        return json(200, ctx.contacts.markConversationRead(tenantId, seg[1]));
      }
      if (seg[0] === 'conversations' && seg[1] && !seg[2] && method === 'PATCH') {
        return json(200, ctx.contacts.updateConversation(tenantId, seg[1], {
          assignedTo: body.assignedTo === 'me' ? auth.email : body.assignedTo,
          status: body.status, botPaused: body.botPaused,
        }, auth.email));
      }
      if (seg[0] === 'conversations' && seg[2] === 'handoff' && method === 'POST') {
        // Human handoff: pause/resume the bot on this thread.
        return json(200, ctx.contacts.updateConversation(tenantId, seg[1],
          { botPaused: body.paused !== false, assignedTo: body.paused === false ? undefined : (body.assignedTo === 'me' || body.assignedTo === undefined ? auth.email : body.assignedTo) },
          auth.email));
      }
      if (seg[0] === 'conversations' && seg[2] === 'reply' && method === 'POST') {
        const text = reqString(body.body, 'body', MAX_TEXT_BODY);
        return await idempotent(`conversations.reply:${seg[1]}`, 201, async () => {
          const conv = ctx.contacts.getConversation(tenantId, seg[1]);
          const contact = ctx.contacts.getContact(tenantId, conv.contactId);
          // WA-A7: human reply serialises with webhook flow handling
          // for this contact (flowState/unread/bot-pause cannot race).
          const result = await ctx.contacts.withContactLock(contact.id,
            () => ctx.sender.sendText(contact, text));
          // A human reply takes over: pause bot + claim thread if unassigned.
          if (!conv.assignedTo) conv.assignedTo = auth.email;
          if (!conv.botPaused) { conv.botPaused = true; conv.botPausedBy = auth.email; }
          conv.unreadCount = 0;
          ctx.store.auditLog(tenantId, auth.email, 'conversation.human_reply', conv.id);
          return { ...result, conversation: ctx.contacts.enrichConversation(conv) };
        });
      }
      if (seg[0] === 'conversations' && seg[2] === 'template' && method === 'POST') {
        // Template send from inbox: the outside-24h path. Approved template
        // only, opt-in + wallet + billing gates inside sender.sendTemplate.
        // Owner/admin only: templates debit the wallet and can be
        // marketing — agents reply free-form inside the 24h window.
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        const templateId = reqId(body.templateId, 'templateId');
        const params = optStringArray(body.params, 'params', 20, 500) ?? [];
        return await idempotent(`conversations.template:${seg[1]}`, 201, async () => {
          const conv = ctx.contacts.getConversation(tenantId, seg[1]);
          const contact = ctx.contacts.getContact(tenantId, conv.contactId);
          const template = ctx.campaigns.getTemplate(tenantId, templateId);
          const result = await ctx.sender.sendTemplate(contact, template, undefined, params);
          if (!conv.assignedTo) conv.assignedTo = auth.email;
          if (!conv.botPaused) { conv.botPaused = true; conv.botPausedBy = auth.email; }
          conv.unreadCount = 0;
          ctx.store.auditLog(tenantId, auth.email, 'conversation.template_sent', `${conv.id} ${template.name}`);
          return { ...result, conversation: ctx.contacts.enrichConversation(conv) };
        });
      }
      if (path === '/messages/failed' && method === 'GET') {
        return json(200, ctx.sender.listFailed(tenantId, {
          projectId: url.searchParams.get('projectId') || undefined,
          limit: Number(url.searchParams.get('limit') || 50),
        }));
      }
      if (seg[0] === 'messages' && seg[2] === 'retry' && method === 'POST') {
        // Retrying a failed TEMPLATE is a template send: owner/admin only.
        const original = ctx.store.messages.get(seg[1]);
        if (original && original.tenantId === tenantId && original.type === 'template') {
          ctx.auth.requireRole(auth, ['owner', 'admin']);
        }
        return await idempotent(`messages.retry:${seg[1]}`, 201,
          () => ctx.sender.retryFailed(tenantId, seg[1], auth.email));
      }
      if (path === '/messages/send' && method === 'POST') {
        return await idempotent('messages.send', 201, async () => {
          const contact = ctx.contacts.getContact(tenantId, reqId(body.contactId, 'contactId'));
          return ctx.sender.sendText(contact, reqString(body.body, 'body', MAX_TEXT_BODY));
        });
      }
      if (path === '/messages/template' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']); // wallet-debiting send
        return await idempotent('messages.template', 201, async () => {
          const contact = ctx.contacts.getContact(tenantId, reqId(body.contactId, 'contactId'));
          const template = ctx.campaigns.getTemplate(tenantId, reqId(body.templateId, 'templateId'));
          return ctx.sender.sendTemplate(contact, template,
            optString(body.renderedBody, 'renderedBody', MAX_TEXT_BODY),
            optStringArray(body.params, 'params', 20, 500) ?? []);
        });
      }
      if (path === '/flows' && method === 'GET') {
        return json(200, [...ctx.store.flows.values()].filter((f) => f.tenantId === tenantId));
      }
      if (path === '/flows/simulate' && method === 'POST') {
        // Owner/admin only (agents must not fabricate customer messages).
        // Production = dry-run: exact flow replies, zero sends/writes, so
        // Karuna/clients can test safely on the live app. Outside
        // production it records the test inbound like a real message.
        if (!ctx.config.allowFlowSimulate) throw notFound('No route POST /flows/simulate');
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        const contact = ctx.contacts.getContact(tenantId, reqId(body.contactId, 'contactId'));
        const text = reqString(body.text, 'text', MAX_TEXT_BODY);
        if (ctx.config.nodeEnv === 'production') {
          return json(200, await ctx.flow.simulate(contact, text, parseSimulateState(body.state)));
        }
        contact.lastInboundAt = ctx.store.now();
        const conv = ctx.contacts.conversationFor(contact);
        ctx.contacts.recordMessage({
          tenantId, projectId: contact.projectId, conversationId: conv.id, contactId: contact.id,
          direction: 'in', type: 'text', body: text, category: 'service',
          status: 'received', metaMessageId: null,
        });
        return json(200, await ctx.flow.handleInbound(contact, text));
      }
      if (path === '/templates' && method === 'GET') return json(200, ctx.campaigns.listTemplates(tenantId));
      if (path === '/templates' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        const name = reqString(body.name, 'name', MAX_TEMPLATE_NAME).trim();
        if (!TEMPLATE_NAME_RE.test(name)) {
          throw badRequest('Template name must use only lowercase letters, digits and underscores (Meta format, e.g. order_update_1)');
        }
        return json(201, ctx.campaigns.createTemplate(tenantId, {
          projectId: reqId(body.projectId, 'projectId'),
          name,
          category: reqString(body.category, 'category', 32),
          language: optString(body.language, 'language', 16),
          body: reqString(body.body, 'body', MAX_TEMPLATE_BODY),
          purpose: body.purpose,
          paramLabels: optStringArray(body.paramLabels, 'paramLabels', 20, 60),
        }));
      }
      if (path === '/templates/sync' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, await ctx.templateSync.syncFromMeta(tenantId, body.projectId));
      }
      if (seg[0] === 'templates' && seg[2] === 'submit' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, await ctx.templateSync.submitToMeta(tenantId, seg[1]));
      }
      if (path === '/campaigns' && method === 'GET') {
        return json(200, ctx.campaigns.listCampaigns(tenantId,
          { includeCost: auth.role !== 'agent' }));
      }
      if (path === '/campaigns' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']); // agents: read-only campaigns
        const campaignInput = {
          projectId: reqId(body.projectId, 'projectId'),
          templateId: reqId(body.templateId, 'templateId'),
          name: optString(body.name, 'name', MAX_NAME) ?? '',
          audienceTag: optString(body.audienceTag, 'audienceTag', 50),
          scheduledAt: optString(body.scheduledAt, 'scheduledAt', 64),
          params: optStringArray(body.params, 'params', 20, 500),
        };
        return await idempotent('campaigns.create', 201, () => ctx.campaigns.createCampaign(tenantId, campaignInput));
      }
      if (seg[0] === 'campaigns' && seg[2] === 'send' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return await idempotent(`campaigns.send:${seg[1]}`, 200,
          () => ctx.campaigns.sendCampaign(tenantId, seg[1]));
      }
      if (seg[0] === 'campaigns' && seg[2] === 'pause' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, ctx.campaigns.pauseCampaign(tenantId, seg[1]));
      }
      if (seg[0] === 'campaigns' && seg[2] === 'resume' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, await ctx.campaigns.resumeCampaign(tenantId, seg[1]));
      }
      if (seg[0] === 'campaigns' && seg[2] === 'cancel' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, ctx.campaigns.cancelCampaign(tenantId, seg[1]));
      }
      if (seg[0] === 'campaigns' && seg[2] === 'preview' && method === 'GET') {
        ctx.auth.requireRole(auth, ['owner', 'admin']); // preview exposes audience + cost
        return json(200, ctx.campaigns.previewCampaign(tenantId, seg[1],
          Number(url.searchParams.get('sample') || 5)));
      }
      if (seg[0] === 'campaigns' && seg[2] === 'test-send' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        const testSendInput = {
          contactId: optString(body.contactId, 'contactId', MAX_ID),
          waId: optString(body.waId, 'waId', 32),
          name: optString(body.name, 'name', MAX_NAME),
        };
        return await idempotent(`campaigns.test-send:${seg[1]}`, 200,
          () => ctx.campaigns.testSendToSelf(tenantId, seg[1], testSendInput));
      }
      if (seg[0] === 'campaigns' && seg[2] === 'recipients' && seg.length === 3 && method === 'GET') {
        ctx.auth.requireRole(auth, ['owner', 'admin']); // recipient PII: not for agents
        return json(200, {
          counts: ctx.campaigns.recipientCounts(tenantId, seg[1]),
          recipients: ctx.campaigns.recipients(tenantId, seg[1]),
        });
      }
      if (seg[0] === 'campaigns' && seg[2] === 'recipients' && seg[4] === 'retry' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return await idempotent(`campaigns.recipient-retry:${seg[1]}:${seg[3]}`, 200,
          () => ctx.campaigns.retryRecipient(tenantId, seg[1], seg[3], auth.email));
      }
      if (path === '/reports/export.csv' && method === 'GET') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        const csv = ctx.reports.exportCsv(tenantId, {
          from: url.searchParams.get('from') || undefined,
          to: url.searchParams.get('to') || undefined,
          projectId: url.searchParams.get('projectId') || undefined,
          timezone: url.searchParams.get('timezone') || undefined,
        });
        const allow = corsOrigin(cors.origin, cors.allowlist || []);
        res.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="akspira-report.csv"',
          ...SECURITY_HEADERS, ...(allow ? { 'access-control-allow-origin': allow, vary: 'Origin' } : {}) });
        ctx.store.auditLog(tenantId, auth.email, 'reports.exported', url.searchParams.get('projectId') || 'all-projects');
        return res.end(csv);
      }
      if (path === '/reports/summary' && method === 'GET') {
        ctx.auth.requireRole(auth, ['owner', 'admin']); // includes wallet spend
        return json(200, ctx.reports.summary(tenantId, {
          from: url.searchParams.get('from') || undefined,
          to: url.searchParams.get('to') || undefined,
          projectId: url.searchParams.get('projectId') || undefined,
          timezone: url.searchParams.get('timezone') || undefined,
        }));
      }
      if (path === '/bookings' && method === 'GET') {
        return json(200, ctx.bookings.list(tenantId, {
          projectId: url.searchParams.get('projectId') || undefined,
          status: url.searchParams.get('status') || undefined,
          from: url.searchParams.get('from') || undefined,
          to: url.searchParams.get('to') || undefined,
        }));
      }
      if (path === '/bookings' && method === 'POST') {
        return json(201, await ctx.bookings.create(tenantId, body, auth.email));
      }
      if (seg[0] === 'bookings' && seg[1] && !seg[2] && method === 'GET') {
        return json(200, ctx.bookings.get(tenantId, seg[1]));
      }
      if (seg[0] === 'bookings' && seg[2] === 'cancel' && method === 'POST') {
        return json(200, ctx.bookings.cancel(tenantId, seg[1], auth.email));
      }
      if (seg[0] === 'bookings' && seg[2] === 'reschedule' && method === 'POST') {
        if (!body.appointmentAt) throw badRequest('appointmentAt is required');
        return json(200, await ctx.bookings.reschedule(tenantId, seg[1], body.appointmentAt, auth.email));
      }
      if (seg[0] === 'bookings' && seg[2] === 'complete' && method === 'POST') {
        return json(200, ctx.bookings.complete(tenantId, seg[1], auth.email));
      }
      if (path === '/wallet' && method === 'GET') {
        ctx.auth.requireRole(auth, ['owner', 'admin']); // balance + ledger: not for agents
        const projectId = url.searchParams.get('projectId') || ctx.contacts.listProjects(tenantId)[0]?.id;
        if (!projectId) throw notFound('No project');
        ctx.contacts.getProject(tenantId, projectId);
        return json(200, {
          projectId, balancePaise: ctx.wallet.balancePaise(projectId),
          ledger: ctx.wallet.ledger(tenantId, projectId),
          alerts: ctx.billing.alerts(tenantId).filter((a) => !a.projectId || a.projectId === projectId),
          metaRatesPaise: ctx.config.messageRatesPaise,
          metaRatesMilliPaise: ctx.config.messageRatesMilliPaise,
          metaGstRatePercent: ctx.config.metaGstRatePercent,
          metaRatesExcludingGst: true,
          metaRatesVerified: ctx.config.metaRatesVerified,
          serviceAllowance: ctx.wallet.serviceAllowance(projectId),
        });
      }
      if (path === '/wallet/topup' && method === 'POST') {
        // Slice 3: creates a PENDING top-up order/invoice. No credit until
        // manual payment is platform-approved or provider webhook verifies.
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        const order = ctx.billing.createOrder(tenantId, {
          kind: 'wallet_topup', projectId: body.projectId,
          amountPaise: body.amountPaise, reference: body.reference,
        }, auth.email);
        return json(201, {
          order, balancePaise: ctx.wallet.balancePaise(body.projectId),
          note: 'Pending: pay by UPI/bank and submit the reference; wallet credits only after Akspira approves.',
        });
      }
      if (path === '/billing' && method === 'GET') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, ctx.billing.view(tenantId));
      }
      if (path === '/billing/change-requests' && method === 'GET') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, ctx.billing.listChangeRequests(tenantId));
      }
      if (path === '/billing/change-requests' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner']); // client owner requests; admin view-only, agent no access
        return json(201, ctx.billing.createChangeRequest(tenantId, body, auth.email));
      }
      if (seg[0] === 'billing' && seg[1] === 'change-requests' && seg[3] === 'cancel' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner']);
        return json(200, ctx.billing.cancelChangeRequest(tenantId, seg[2], auth.email));
      }
      if (path === '/billing/alerts' && method === 'GET') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, ctx.billing.alerts(tenantId));
      }
      if (path === '/billing/orders' && method === 'GET') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, ctx.billing.listOrders(tenantId));
      }
      if (path === '/billing/orders' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(201, ctx.billing.createOrder(tenantId, body, auth.email));
      }
      if (seg[0] === 'billing' && seg[1] === 'orders' && seg[3] === 'reference' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, ctx.billing.submitReference(tenantId, seg[2], body.reference, auth.email));
      }
      if (seg[0] === 'billing' && seg[1] === 'orders' && seg[3] === 'approve' && method === 'POST') {
        ctx.auth.requirePlatformRoot(currentUser); // platform root only
        return json(200, ctx.billing.approveOrder(seg[2], auth.email));
      }
      if (seg[0] === 'billing' && seg[1] === 'orders' && seg[3] === 'reject' && method === 'POST') {
        ctx.auth.requirePlatformRoot(currentUser);
        return json(200, ctx.billing.rejectOrder(seg[2], auth.email, body.reason));
      }
      if (path === '/billing/admin/assign' && method === 'POST') {
        ctx.auth.requirePlatformRoot(currentUser);
        ctx.billing.requirePlatformAdmin(auth.email);
        if (!body.tenantId) throw badRequest('tenantId is required');
        const t = ctx.billing.assignPlan(body.tenantId, body.plan, auth.email,
          { status: body.status, periodDays: body.periodDays });
        return json(200, { tenantId: t.id, plan: t.plan, subscriptionStatus: t.subscriptionStatus, currentPeriodEndsAt: t.currentPeriodEndsAt });
      }
      if (path === '/billing/admin/suspend' && method === 'POST') {
        ctx.auth.requirePlatformRoot(currentUser);
        ctx.billing.requirePlatformAdmin(auth.email);
        if (!body.tenantId) throw badRequest('tenantId is required');
        const t = ctx.billing.suspend(body.tenantId, auth.email, body.reason);
        return json(200, { tenantId: t.id, subscriptionStatus: t.subscriptionStatus, suspendedReason: t.suspendedReason });
      }
      if (path === '/billing/admin/reactivate' && method === 'POST') {
        ctx.auth.requirePlatformRoot(currentUser);
        ctx.billing.requirePlatformAdmin(auth.email);
        if (!body.tenantId) throw badRequest('tenantId is required');
        const t = ctx.billing.reactivate(body.tenantId, auth.email, body.periodDays);
        return json(200, { tenantId: t.id, plan: t.plan, subscriptionStatus: t.subscriptionStatus, currentPeriodEndsAt: t.currentPeriodEndsAt });
      }
      if (path === '/messages/media' && method === 'POST') {
        const mediaInput = {
          contactId: reqId(body.contactId, 'contactId'),
          kind: reqString(body.kind, 'kind', 16),
          link: optString(body.link, 'link', 2048),
          id: optString(body.mediaId, 'mediaId', MAX_ID),
          caption: optString(body.caption, 'caption', 1024),
          filename: optString(body.filename, 'filename', 255),
        };
        return await idempotent('messages.media', 201, async () => {
          const contact = ctx.contacts.getContact(tenantId, mediaInput.contactId);
          return ctx.sender.sendMedia(contact, mediaInput.kind as MediaKind, {
            link: mediaInput.link, id: mediaInput.id,
            caption: mediaInput.caption, filename: mediaInput.filename,
          });
        });
      }
      if (path === '/messages/interactive' && method === 'POST') {
        const interactiveInput = {
          contactId: reqId(body.contactId, 'contactId'),
          body: reqString(body.body, 'body', 1024),
          options: optStringArray(body.options, 'options', 10, 64) ?? [],
        };
        return await idempotent('messages.interactive', 201, async () => {
          const contact = ctx.contacts.getContact(tenantId, interactiveInput.contactId);
          return ctx.sender.sendInteractive(contact, interactiveInput.body, interactiveInput.options);
        });
      }
      if (path === '/messages/catalogue' && method === 'POST') {
        const catalogueInput = {
          contactId: reqId(body.contactId, 'contactId'),
          body: optString(body.body, 'body', 1024) || 'Browse our catalogue',
          productIds: optStringArray(body.productIds, 'productIds', 30, MAX_ID) ?? [],
        };
        return await idempotent('messages.catalogue', 201, async () => {
          const contact = ctx.contacts.getContact(tenantId, catalogueInput.contactId);
          const sel = ctx.catalogue.cataloguePayload(tenantId, contact.projectId, contact.waId,
            catalogueInput.body, catalogueInput.productIds);
          return ctx.sender.sendCatalogue(contact, catalogueInput.body, sel.retailerIds);
        });
      }
      if (path === '/products' && method === 'GET') {
        return json(200, ctx.catalogue.listProducts(tenantId, url.searchParams.get('projectId') || undefined));
      }
      if (path === '/products' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(201, ctx.catalogue.createProduct(tenantId, body));
      }
      if (seg[0] === 'products' && seg[1] && method === 'PATCH') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, ctx.catalogue.updateProduct(tenantId, seg[1], body));
      }
      if (seg[0] === 'products' && seg[1] && method === 'DELETE') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, ctx.catalogue.deleteProduct(tenantId, seg[1], auth.email));
      }
      if (seg[0] === 'projects' && seg[2] === 'catalog' && seg[3] === 'readiness' && method === 'GET') {
        // Read-only checklist (no Meta call, no wallet data): agents may
        // view it like the sync report; sync/pull stay owner/admin.
        return json(200, ctx.catalogue.readiness(tenantId, seg[1]));
      }
      // Wave5 saved replies: team-shared canned responses, tenant+project
      // scoped. Every role reads/inserts (agents work the inbox) and may
      // add one; edit/delete is creator-or-owner/admin (service-enforced).
      if (path === '/saved-replies' && method === 'GET') {
        return json(200, ctx.savedReplies.list(tenantId,
          url.searchParams.get('projectId') || undefined));
      }
      if (path === '/saved-replies' && method === 'POST') {
        return json(201, ctx.savedReplies.create(tenantId,
          { email: auth.email, role: auth.role }, body));
      }
      if (seg[0] === 'saved-replies' && seg[1] && method === 'PATCH') {
        return json(200, ctx.savedReplies.update(tenantId,
          { email: auth.email, role: auth.role }, seg[1], body));
      }
      if (seg[0] === 'saved-replies' && seg[1] && method === 'DELETE') {
        return json(200, ctx.savedReplies.delete(tenantId,
          { email: auth.email, role: auth.role }, seg[1]));
      }
      if (path === '/onboarding/config' && method === 'GET') return json(200, ctx.onboarding.signupConfig());
      if (seg[0] === 'projects' && seg[2] === 'onboarding' && seg[3] === 'status' && method === 'GET') {
        ctx.auth.requireRole(auth, ['owner', 'admin']); // completeness includes wallet balance
        return json(200, ctx.onboarding.status(tenantId, seg[1]));
      }
      if (seg[0] === 'projects' && seg[2] === 'onboarding' && seg[3] === 'completeness' && method === 'GET') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, ctx.onboarding.completeness(tenantId, seg[1]));
      }
      if (seg[0] === 'projects' && seg[2] === 'onboarding' && seg[3] === 'complete' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        ctx.contacts.assertCanConnectMeta(tenantId, seg[1]);
        return json(200, await ctx.onboarding.completeEmbeddedSignup(tenantId, seg[1], body, auth.email));
      }
      if (seg[0] === 'projects' && seg[2] === 'onboarding' && seg[3] === 'register' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, await ctx.onboarding.registerNumber(tenantId, seg[1], body.pin));
      }
      if (seg[0] === 'projects' && seg[2] === 'onboarding' && seg[3] === 'subscribe' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, await ctx.onboarding.subscribeWebhook(tenantId, seg[1]));
      }
      if (seg[0] === 'projects' && seg[2] === 'catalog' && seg.length === 3 && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        const project = ctx.contacts.getProject(tenantId, seg[1]);
        // Wave4 BUG-QA1: format + cross-tenant uniqueness, validate-before-
        // mutate — a duplicate catalog claim is a 409 and leaves this
        // project untouched (same rule as phoneNumberId/wabaId).
        const nextCatalogId = validateMetaId(body.catalogId, 'catalogId');
        assertMetaIdsAvailable(ctx.store, project.id, { catalogId: nextCatalogId });
        project.catalogId = nextCatalogId;
        ctx.store.auditLog(tenantId, auth.email, 'project.catalog_connected', project.id);
        return json(200, publicProject(project));
      }
      if (seg[0] === 'projects' && seg[2] === 'catalog' && seg[3] === 'sync' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, await ctx.catalogSync.pushToMeta(tenantId, seg[1], auth.email));
      }
      if (seg[0] === 'projects' && seg[2] === 'catalog' && seg[3] === 'pull' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, await ctx.catalogSync.pullFromMeta(tenantId, seg[1], auth.email));
      }
      if (seg[0] === 'projects' && seg[2] === 'catalog' && seg[3] === 'sync-report' && method === 'GET') {
        return json(200, ctx.catalogSync.syncReport(tenantId, seg[1]));
      }
      if (seg[0] === 'projects' && seg[2] === 'catalog' && seg[3] === 'batch-status' && method === 'GET') {
        return json(200, await ctx.catalogSync.batchStatus(tenantId, seg[1], url.searchParams.get('handle') || ''));
      }
      if (seg[0] === 'projects' && seg[2] === 'media' && seg[3] === 'upload' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin', 'agent']);
        return json(201, await ctx.media.uploadOutbound(tenantId, seg[1], {
          filename: reqString(body.filename, 'filename', 255),
          mimeType: reqString(body.mimeType, 'mimeType', 100),
          base64: reqString(body.base64, 'base64', ctx.config.mediaMaxBodyBytes),
        }, auth.email));
      }
      if (seg[0] === 'projects' && seg[2] === 'media' && seg[3] === 'resumable-upload' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(201, await ctx.media.uploadResumable(tenantId, seg[1], {
          filename: reqString(body.filename, 'filename', 255),
          mimeType: reqString(body.mimeType, 'mimeType', 100),
          base64: reqString(body.base64, 'base64', ctx.config.mediaMaxBodyBytes),
        }, auth.email));
      }
      if (seg[0] === 'projects' && seg[2] === 'media' && seg[3] === 'download' && method === 'POST') {
        return json(200, await ctx.media.downloadInbound(
          tenantId, seg[1], reqId(body.mediaId, 'mediaId'), auth.email));
      }
      if (path === '/media/assets' && method === 'GET') {
        return json(200, ctx.media.listAssets(tenantId, url.searchParams.get('projectId') || undefined));
      }
      if (path === '/audit' && method === 'GET') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, ctx.audit.list(tenantId, {
          actor: url.searchParams.get('actor') || undefined,
          action: url.searchParams.get('action') || undefined,
          from: url.searchParams.get('from') || undefined,
          to: url.searchParams.get('to') || undefined,
          limit: Number(url.searchParams.get('limit') || 100),
          offset: Number(url.searchParams.get('offset') || 0),
        }));
      }
      if (path === '/audit/facets' && method === 'GET') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, ctx.audit.facets(tenantId));
      }
      if (path === '/jobs/failed' && method === 'GET') {
        // Dead-letter inspection: exhausted jobs (in-memory list merged
        // with the queue's dead-letter store, e.g. BullMQ failed set in
        // Redis when the worker is a separate process). Tenant-scoped and
        // sanitized exactly like /jobs; failed work is never invisible.
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        const byKey = new Map<string, ReturnType<typeof ctx.queue.list>[number]>();
        for (const j of ctx.queue.list()) if (j.status === 'failed') byKey.set(`${j.name}|${j.id}`, j);
        if (ctx.queue.deadLetters) {
          for (const j of await ctx.queue.deadLetters()) byKey.set(`${j.name}|${j.id}`, j);
        }
        return json(200, [...byKey.values()]
          .filter((j) => j.data?.tenantId === tenantId)
          .map((j) => ({
            id: j.id, name: j.name, status: j.status, runAt: j.runAt,
            attempts: j.attempts ?? 0, error: j.error ?? null,
            projectId: (j.data?.projectId as string) ?? null,
            campaignId: (j.data?.campaignId as string) ?? null,
            contactId: (j.data?.contactId as string) ?? null,
            recipientId: (j.data?.recipientId as string) ?? null,
            bookingId: (j.data?.bookingId as string) ?? null,
          })));
      }
      if (path === '/jobs' && method === 'GET') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        // Tenant-scoped + sanitized: never leak other tenants' jobs or raw payloads.
        return json(200, ctx.queue.list()
          .filter((j) => j.data?.tenantId === tenantId)
          .map((j) => ({
            id: j.id, name: j.name, status: j.status, runAt: j.runAt,
            attempts: j.attempts ?? 0, error: j.error ?? null,
            projectId: (j.data?.projectId as string) ?? null,
            campaignId: (j.data?.campaignId as string) ?? null,
            contactId: (j.data?.contactId as string) ?? null,
          })));
      }
      throw notFound(`No route ${method} ${path}`);
    } catch (err) {
      if (err instanceof AppError) return sendJson(res, err.status, { error: err.code, message: err.message, requestId }, cors, err.headers || {});
      if (err instanceof SyntaxError) return json(400, { error: 'bad_json', message: 'Request body is not valid JSON', requestId });
      logger.error('http.internal_error', { requestId, method, path, error: err instanceof Error ? err.message : 'unknown', ms: Date.now() - startedAt });
      return json(500, { error: 'internal', message: 'Internal error', requestId });
    }
  };
  return (req: IncomingMessage, res: ServerResponse) => {
    // Correlation id on every response (x-request-id header + error
    // bodies) so a user-reported "ref xxxxxxxx" matches one log line.
    // Server-generated only — a client-supplied id is never echoed into
    // logs (log-injection / spoofed correlation). WA-A21: it also
    // propagates into every log line of this request via ALS.
    const requestId = randomUUID();
    try { res.setHeader('x-request-id', requestId); } catch { /* mocked res in tests */ }
    return runWithCorrelationId(requestId, () => handle(req, res, requestId));
  };
}

function sendHtml(res: ServerResponse, html: string, headOnly = false) {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...SECURITY_HEADERS, 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" });
  return res.end(headOnly ? undefined : html);
}

// Public legal pages served on the API host for Meta app review. These are
// the same final texts as the web host pages (privacy / terms /
// data-deletion) so reviewers see identical wording on either domain.
// No draft wording, no placeholder contact: the WhatsApp number below is
// the published Akspira support contact.
const legalPage = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8">`
  + `<meta name="viewport" content="width=device-width, initial-scale=1">`
  + `<title>${title} — Akspira WhatsApp</title></head>`
  + `<body style="font-family:system-ui;max-width:720px;margin:40px auto;padding:0 16px;line-height:1.6">`
  + `<h1>${title}</h1><p><em>Akspira WhatsApp — last updated 1 January 2027.</em></p>${body}`
  + `<h2>Contact</h2><p>Akspira — email akspira.support@gmail.com, WhatsApp: +91 91235 40915.</p>`
  + `<p><a href="/privacy">Privacy Policy</a> · <a href="/terms">Terms of Service</a> · `
  + `<a href="/data-deletion">Data Deletion</a></p></body></html>`;

const PRIVACY_HTML = legalPage('Privacy Policy', `
<p>Akspira ("we") provides WhatsApp automation software for local businesses ("clients") using the official WhatsApp Business Platform (Meta Cloud API).</p>
<h2>What we process</h2>
<p>Client account data (business name, owner/admin email, project settings); WhatsApp data the client authorises (business phone number ID, WABA ID, message templates, contacts the client adds or imports with name, WhatsApp number, tags and opt-in source, conversations and messages sent or received through the client's number, bookings created via flows, campaign recipient status); billing data (wallet ledger entries for Meta per-message charges); and access tokens for the client's WhatsApp Business Account, stored encrypted (AES-256-GCM) and never shown in the product UI.</p>
<h2>Why we process it</h2>
<p>To deliver the service the client subscribed to: instant replies, appointment booking, reminders and review requests, and opted-in campaigns, plus support and billing reconciliation.</p>
<h2>Opt-in / opt-out</h2>
<p>Clients must only message people who opted in. STOP/unsubscribe is honoured immediately and permanently until the person replies START.</p>
<h2>Sharing</h2>
<p>We share data with Meta Platforms as required to send and receive WhatsApp messages. We do not sell personal data. Sub-processors Oracle Cloud (hosting/database, India region) and Cloudflare (web hosting/content delivery) process data only to run the service.</p>
<h2>Retention and deletion</h2>
<p>Data is kept while the client account is active. Clients can request an export (contacts CSV) and deletion of their project data — see our <a href="/data-deletion">Data Deletion</a> page for how to request it and what is removed.</p>
<h2>Security</h2>
<p>Tenant isolation on every query, encrypted tokens at rest, webhook signature verification, role-based access, audit logs, and secrets held only in environment variables.</p>`);

const TERMS_HTML = legalPage('Terms of Service', `
<h2>Service</h2>
<p>Akspira provides WhatsApp automation software (reply, booking, reminder, review and campaign tools) on the official WhatsApp Business Platform. Packages: Starter Rs.2,500/month (reply only), Growth Rs.4,999/month (booking/reminder/review), Premium Rs.7,999/month (repeat sales). Meta per-message charges are billed separately at actuals via wallet.</p>
<h2>Client responsibilities</h2>
<p>Own the WhatsApp number and business data (no lock-in — export available); only message opted-in contacts; honour STOP; follow the WhatsApp Business Messaging Policy and applicable Indian law including the DPDP Act; keep account credentials and two-step PIN secure (the PIN is asked only once at number registration, passed directly to Meta, and never stored by Akspira). Content of messages and templates is the client's responsibility.</p>
<h2>Fair use / suspension</h2>
<p>Spam, deceptive messaging or policy violations may lead to Meta restricting the client's number and/or Akspira suspending the account to protect the platform. Message quality and limits are set by Meta, not Akspira.</p>
<h2>Billing</h2>
<p>Monthly subscription in advance; wallet top-ups for Meta charges are consumed per message category. Unused wallet balance is refundable on account closure minus charges already incurred.</p>
<h2>Availability and liability</h2>
<p>We aim for high availability but do not guarantee uninterrupted service; Meta platform outages are outside our control. To the extent permitted by law, liability is limited to fees paid in the preceding month.</p>`);

const DATA_DELETION_HTML = legalPage('Data Deletion', `
<p>You can ask us to delete your Akspira WhatsApp data at any time. This page explains how, and exactly what is removed.</p>
<h2>How to request deletion</h2>
<p>Message us on WhatsApp at +91 91235 40915 from the business number connected to your Akspira account, saying you want your data deleted. If you are a customer of one of our clients and want your contact details removed from that business, message that business directly on WhatsApp with STOP, or contact us and we will pass the request to the client who owns the data.</p>
<h2>What we delete</h2>
<p>For a client project: contacts, conversations and messages, bookings, templates, campaign history, project settings, and the stored WhatsApp access token for that project. For a full account closure we additionally delete the workspace, its users and its billing records, except records we must retain to meet legal or tax obligations.</p>
<h2>What happens next</h2>
<p>We confirm your request on the same WhatsApp thread, complete the deletion, and confirm again when it is done. Deletion is permanent and cannot be undone, so we recommend asking for a contacts export first if you may need your list later. Messages already delivered on WhatsApp remain in the recipient's WhatsApp app; deleting Akspira data does not recall them.</p>`);
