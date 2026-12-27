import type { IncomingMessage, ServerResponse } from 'node:http';
import { loadConfig, type AppConfig } from './config.ts';
import { Store } from './store/store.ts';
import { AppError, badRequest, conflict, notFound, unauthorized } from './core/errors.ts';
import { verifyJwt, type JwtPayload } from './core/jwt.ts';
import { AuthService, publicUser } from './modules/auth.service.ts';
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
import { logger } from './core/logger.ts';
import { createPgPool, type PgPoolLike } from './store/pg-store.ts';
import { createPgPersister, loadStoreFromPg, type StorePersister } from './store/pg-sync.ts';
import { runMigrations } from './migrate.ts';
import type { FetchLike } from './modules/meta-client.ts';
import { CatalogSyncService } from './modules/catalog-sync.service.ts';
import { MediaService } from './modules/media.service.ts';
import { AuditService } from './modules/audit.service.ts';
import { createEmailProvider } from './modules/email.service.ts';
import { BillingService } from './modules/billing.service.ts';
import { createMediaStorage } from './modules/storage.service.ts';
import { hashPassword } from './core/password.ts';
import { createHash } from 'node:crypto';
import { BusinessSettingsService } from './modules/business-settings.service.ts';
import { BookingsService } from './modules/bookings.service.ts';
import { TemplatePackService, bookingTemplateParams } from './modules/template-pack.service.ts';
import type { Project } from './store/types.ts';

/** Never expose encrypted Meta token (or any secret) via API. */
export function publicProject(p: Project) {
  const { metaTokenEncrypted, ...rest } = p;
  return { ...rest, metaConnected: Boolean(metaTokenEncrypted) };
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
  catalogSync: CatalogSyncService;
  media: MediaService;
  audit: AuditService;
  settings: BusinessSettingsService;
  bookings: BookingsService;
  templatePack: TemplatePackService;
  billing: BillingService;
  /** Stage 3: set when DATABASE_URL configured; write-through to Postgres. */
  persister: StorePersister | null;
  ready: () => Promise<{ ok: boolean; store: string; queue: string; checks: Record<string, string> }>;
}

export interface ContextOptions {
  queue?: JobQueue;
  /** Injected fetch for Meta client (tests). Default: global fetch, only used when token configured. */
  metaFetchFn?: FetchLike;
  /** Injected Postgres pool (tests). Default: created from DATABASE_URL in createContextAsync. */
  pgPool?: PgPoolLike;
}

export function createContext(config: AppConfig = loadConfig(), opts: ContextOptions = {}): AppContext {
  const store = new Store();
  const queue = opts.queue || createQueue(config.redisUrl);
  const wallet = new WalletService(store, config.messageRatesPaise);
  const billing = new BillingService(store, wallet, {
    trialDays: config.trialDays,
    lowBalanceThresholdPaise: config.lowBalanceThresholdPaise,
    platformAdminEmails: config.platformAdminEmails,
    paymentWebhookSecret: config.paymentWebhookSecret,
    metaRatesVerified: config.metaRatesVerified,
    rates: config.messageRatesPaise,
  });
  const auth = new AuthService(store, config.jwtSecret, {
    devMode: config.devMode,
    emailProvider: createEmailProvider(config.emailProvider, {
      from: config.emailFrom, apiKey: config.emailApiKey, apiBaseUrl: config.emailApiBaseUrl,
      sesRegion: config.sesRegion, sesAccessKeyId: config.sesAccessKeyId,
      sesSecretAccessKey: config.sesSecretAccessKey,
    }),
    publicBaseUrl: config.publicBaseUrl, trialDays: config.trialDays,
    // Invite quota: current users + pending invites must fit the plan.
    assertInviteQuota: (tenantId: string) => {
      const tenant = billing.tenant(tenantId);
      const limit = billing.quotasFor(tenant).users;
      if (limit === null) return;
      const pending = [...store.userInvites.values()]
        .filter((i) => i.tenantId === tenantId && i.status === 'pending'
          && new Date(i.expiresAt).getTime() > Date.now()).length;
      if (billing.usage(tenantId).users + pending + 1 > limit) {
        throw new AppError(402, 'plan_quota_exceeded',
          `users quota reached for the ${tenant.plan} plan (${limit}, including pending invites). Upgrade the plan to invite more teammates.`);
      }
    },
  });
  const contacts = new ContactsService(store, billing);
  const sender = new MetaSendService(store, contacts, wallet, {
    accessToken: config.metaAccessToken, graphVersion: config.metaGraphVersion,
    baseUrl: config.metaApiBaseUrl, tokenEncryptionKey: config.tokenEncryptionKey,
    fetchFn: opts.metaFetchFn, billing,
  });
  const settings = new BusinessSettingsService(store, contacts);
  const bookings = new BookingsService(store, contacts, settings, queue);
  const templatePack = new TemplatePackService(store);
  const flow = new FlowEngine(store, contacts, sender, queue, settings, bookings, templatePack);
  const webhook = new WebhookService(store, contacts, flow, config.webhookVerifyToken, config.metaAppSecret,
    { maxEventAgeSeconds: config.webhookMaxEventAgeSeconds });
  const campaigns = new CampaignsService(store, contacts, sender, wallet, queue, config.messageRatesPaise,
    { ratePerMinute: config.broadcastRatePerMinute, settings, billing });
  const templateSync = new TemplateSyncService(store, contacts, sender);
  const contactsCsv = new ContactsCsvService(store, contacts);
  const reports = new ReportsService(store, config.messageRatesPaise);
  const onboarding = new OnboardingService(store, contacts, {
    appId: config.metaAppId, appSecret: config.metaAppSecret,
    configId: config.metaEmbeddedSignupConfigId,
    graphVersion: config.metaGraphVersion, baseUrl: config.metaApiBaseUrl,
    tokenEncryptionKey: config.tokenEncryptionKey, publicBaseUrl: config.publicBaseUrl,
    fetchFn: opts.metaFetchFn,
  });
  const catalogue = new CatalogueService(store, contacts);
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
  const withSync = (fn: (data: Record<string, unknown>) => Promise<unknown>) => async (data: Record<string, unknown>): Promise<void> => {
    if (ctxRef.persister) await ctxRef.persister.reload(); // worker sees API-written state
    await fn(data);
    if (ctxRef.persister) await ctxRef.persister.persist();
  };
  queue.process('appointment.reminder', withSync(sendBookingTemplate('reminder')));
  queue.process('appointment.review-request', withSync(sendBookingTemplate('review')));
  queue.process('campaign.send', withSync((data) => campaigns.processRecipient(data)));
  const ctx: AppContext = {
    config, store, queue, auth, contacts, wallet, sender, flow, webhook,
    campaigns, templateSync, contactsCsv, reports, onboarding, catalogue, catalogSync, media, audit,
    settings, bookings, templatePack, billing,
    persister: null,
    ready: async () => {
      const checks: Record<string, string> = {};
      let ok = true;
      if (ctxRef.persister) {
        try { await ctxRef.persister.check(); checks.store = 'ok'; }
        catch (e) {
          ok = false; checks.store = 'down';
          logger.error('ready.store_down', { error: e instanceof Error ? e.message : 'unknown' });
        }
      } else checks.store = 'in-memory';
      if (config.redisUrl) {
        try {
          const pong = queue.ping ? await queue.ping() : false;
          checks.queue = pong ? 'ok' : 'down: no PONG';
          if (!pong) ok = false;
        } catch (e) {
          ok = false; checks.queue = 'down';
          logger.error('ready.queue_down', { error: e instanceof Error ? e.message : 'unknown' });
        }
      } else checks.queue = 'in-memory';
      return {
        ok,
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
    ctx.persister = createPgPersister(pool, ctx.store);
    logger.info('store.postgres_ready', { migrationsApplied: applied, rowsLoaded: loaded });
  }
  return ctx;
}

const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'cache-control': 'no-store',
};

/** CORS: echo origin only if allowlisted (empty allowlist = dev '*'). */
export function corsOrigin(origin: string | undefined, allowlist: string[]): string | null {
  if (!allowlist.length) return '*';
  return origin && allowlist.includes(origin) ? origin : null;
}

function sendJson(res: ServerResponse, status: number, body: unknown,
  cors: { origin?: string; allowlist?: string[] } = {}) {
  const allow = corsOrigin(cors.origin, cors.allowlist || []);
  res.writeHead(status, {
    'content-type': 'application/json', ...SECURITY_HEADERS,
    ...(allow ? { 'access-control-allow-origin': allow, vary: 'Origin' } : {}),
    'access-control-allow-headers': 'content-type,authorization,idempotency-key',
    'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS',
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
      if (total > maxBytes + 64 * 1024 * 1024) { req.destroy(); break; }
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

export function createHandler(ctx: AppContext) {
  return async (req: IncomingMessage, res: ServerResponse) => {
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
        if (statusOverride !== undefined) {
          (origWriteHead as (...a: unknown[]) => unknown)(statusOverride, {
            'content-type': 'application/json', ...SECURITY_HEADERS,
          });
          return (origEnd as (...a: unknown[]) => unknown)(bodyOverride);
        }
        if (capturedHead) (origWriteHead as (...a: unknown[]) => unknown)(...capturedHead);
        return (origEnd as (...a: unknown[]) => unknown)(chunk, ...rest);
      };
      const mutating = (req.method || 'GET') !== 'GET' && (req.method || 'GET') !== 'OPTIONS';
      if (ctx.persister && mutating) {
        ctx.persister.persist()
          .then(() => {
            logger.info('http.request', { method: req.method, path: req.url, status: res.statusCode });
            flush();
          })
          .catch((e) => {
            logger.error('store.persist_failed', { error: e instanceof Error ? e.message : 'unknown' });
            if (res.statusCode < 400) {
              flush(503, JSON.stringify({
                error: 'persistence_failed',
                message: 'Write could not be persisted; please retry. No success was recorded.',
              }));
            } else flush();
          });
        return res;
      }
      logger.info('http.request', { method: req.method, path: req.url, status: res.statusCode });
      return flush();
    };
    const url = new URL(req.url || '/', 'http://localhost');
    const path = url.pathname;
    const method = req.method || 'GET';
    const startedAt = Date.now();
    const cors = { origin: req.headers.origin, allowlist: ctx.config.corsOrigins };
    const json = (status: number, body: unknown) => sendJson(res, status, body, cors);
    try {
      if (method === 'OPTIONS') return json(204, {});
      if (path === '/health') return json(200, { ok: true, service: 'akspira-whatsapp-ts', stage: 4 });
      if (path === '/ready') {
        const r = await ctx.ready();
        return json(r.ok ? 200 : 503, { ...r, stage: 4 });
      }
      if (path === '/privacy' && method === 'GET') return sendHtml(res, PRIVACY_HTML);
      if (path === '/terms' && method === 'GET') return sendHtml(res, TERMS_HTML);

      if (path === '/webhook' && method === 'GET') {
        const challenge = ctx.webhook.handleVerify(url.searchParams);
        res.writeHead(200, { 'content-type': 'text/plain' });
        return res.end(challenge);
      }
      const raw = method === 'GET' ? '' : await readBody(req, ctx.config.maxBodyBytes);
      if (path === '/webhook' && method === 'POST') {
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

      if (path === '/auth/register' && method === 'POST') return json(201, ctx.auth.register(body));
      if (path === '/auth/login' && method === 'POST') return json(200, ctx.auth.login(body.email, body.password));
      if (path === '/auth/refresh' && method === 'POST') return json(200, ctx.auth.refresh(body.refreshToken));
      if (path === '/auth/logout' && method === 'POST') return json(200, ctx.auth.logout(body.refreshToken));
      if (path === '/auth/password-reset/request' && method === 'POST') return json(200, ctx.auth.requestPasswordReset(body.email));
      if (path === '/auth/password-reset/confirm' && method === 'POST') return json(200, ctx.auth.resetPassword(body.token, body.newPassword));
      if (path === '/auth/invites/accept' && method === 'POST') return json(201, ctx.auth.acceptInvite(body));

      // Everything below requires JWT. Tenant scope comes from the token, never the body.
      const authHeader = req.headers.authorization || '';
      if (!authHeader.startsWith('Bearer ')) throw unauthorized('Bearer token required');
      const auth: JwtPayload = verifyJwt(authHeader.slice(7), ctx.config.jwtSecret);
      const tenantId = auth.tenantId;
      const seg = path.split('/').filter(Boolean);
      // Stage 4 idempotency: Idempotency-Key header on send/campaign-create.
      // Same key + same body replays the stored response; same key + other body = 409.
      const idemKey = req.headers['idempotency-key'] as string | undefined;
      const idempotent = async (scope: string, status: number, fn: () => Promise<unknown> | unknown) => {
        if (!idemKey) return json(status, await fn());
        if (idemKey.length > 200) throw badRequest('Idempotency-Key too long');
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
          ctx.store.idempotencyKeys.set(mapKey, {
            id: ctx.store.id(), tenantId, scope, key: idemKey, requestHash,
            status, responseJson: JSON.stringify(result), createdAt: ctx.store.now(),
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

      if (path === '/me' && method === 'GET') {
        const user = ctx.store.users.get(auth.sub);
        if (!user || user.tenantId !== tenantId) throw unauthorized('User not found');
        return json(200, { user: publicUser(user), tenant: ctx.store.tenants.get(tenantId) });
      }
      if (path === '/dashboard' && method === 'GET') {
        const projects = ctx.contacts.listProjects(tenantId);
        return json(200, {
          projects: projects.length,
          contacts: ctx.contacts.listContacts(tenantId).length,
          conversations: ctx.contacts.listConversations(tenantId).length,
          bookings: [...ctx.store.bookings.values()].filter((b) => b.tenantId === tenantId).length,
          walletBalancePaise: projects.reduce((sum, p) => sum + ctx.wallet.balancePaise(p.id), 0),
          queuedJobs: ctx.queue.list().filter((j) => j.status === 'scheduled' && j.data?.tenantId === tenantId).length,
          unreadConversations: ctx.contacts.listConversations(tenantId).reduce((n, c) => n + c.unreadCount, 0),
          billingAlerts: ctx.billing.alerts(tenantId),
          failedMessages: ctx.sender.listFailed(tenantId, { limit: 200 }).length,
        });
      }
      if (path === '/projects' && method === 'GET') return json(200, ctx.contacts.listProjects(tenantId).map(publicProject));
      if (path === '/projects' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        const project = ctx.contacts.createProject(tenantId, body);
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
        const r = ctx.templatePack.provision(project, body.language || 'en');
        return json(200, {
          created: r.created.map((t) => t.name),
          existing: r.existing.map((t) => ({ name: t.name, status: t.status })),
          note: 'Pack templates start pending; submit to Meta and wait for approval before sending.',
        });
      }
      if (seg[0] === 'projects' && seg[2] === 'meta' && method === 'POST') {
        // Connect Meta: store waba/phone ids + ENCRYPTED token. Token never echoed back.
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        const project = ctx.contacts.getProject(tenantId, seg[1]);
        if (body.wabaId !== undefined) project.wabaId = body.wabaId || null;
        if (body.phoneNumberId !== undefined) project.phoneNumberId = body.phoneNumberId || null;
        if (body.displayPhone !== undefined) project.displayPhone = body.displayPhone || null;
        if (body.accessToken) {
          if (!ctx.config.tokenEncryptionKey) throw badRequest('TOKEN_ENCRYPTION_KEY env is required to store a Meta token');
          project.metaTokenEncrypted = encryptSecret(String(body.accessToken), ctx.config.tokenEncryptionKey);
        }
        ctx.store.auditLog(tenantId, auth.email, 'project.meta_connected', project.id);
        return json(200, publicProject(project));
      }
      if (path === '/contacts/import' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        if (!body.projectId || typeof body.csv !== 'string') throw badRequest('projectId and csv (string) are required');
        return json(200, ctx.contactsCsv.importCsv(tenantId, body.projectId, body.csv, { optInSource: body.optInSource }));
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
        return json(200, ctx.contacts.listContacts(tenantId, {
          projectId: url.searchParams.get('projectId') || undefined,
          tag: url.searchParams.get('tag') || undefined,
          search: url.searchParams.get('search') || undefined,
        }));
      }
      if (path === '/contacts' && method === 'POST') return json(201, ctx.contacts.createContact(tenantId, body));
      if (seg[0] === 'contacts' && seg[1] && method === 'GET') return json(200, ctx.contacts.getContact(tenantId, seg[1]));
      if (seg[0] === 'contacts' && seg[1] && method === 'PATCH') return json(200, ctx.contacts.updateContact(tenantId, seg[1], body));
      if (seg[0] === 'contacts' && seg[2] === 'opt-out' && method === 'POST') return json(200, ctx.contacts.setOptIn(tenantId, seg[1], false));
      if (seg[0] === 'contacts' && seg[2] === 'opt-in' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']); // re-opt-in needs consent evidence; agents cannot flip it
        return json(200, ctx.contacts.setOptIn(tenantId, seg[1], true));
      }

      if (path === '/users' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        const email = String(body.email || '').trim().toLowerCase();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw badRequest('Valid email is required');
        if (!body.password || String(body.password).length < 8) throw badRequest('Password must be at least 8 characters');
        if (!['admin', 'agent'].includes(body.role)) throw badRequest('role must be admin or agent');
        if ([...ctx.store.users.values()].some((u) => u.email === email)) throw conflict('Email already registered');
        ctx.billing.assertQuota(tenantId, 'users');
        const user = {
          id: ctx.store.id(), tenantId, email,
          passwordHash: hashPassword(String(body.password)),
          role: body.role as 'admin' | 'agent', createdAt: ctx.store.now(),
        };
        ctx.store.users.set(user.id, user);
        ctx.store.auditLog(tenantId, auth.email, 'user.invited', `${email}/${body.role}`);
        return json(201, publicUser(user));
      }
      if (path === '/users' && method === 'GET') {
        return json(200, [...ctx.store.users.values()]
          .filter((u) => u.tenantId === tenantId).map((u) => publicUser(u)));
      }
      if (path === '/users/invites' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(201, ctx.auth.createInvite(tenantId, body, auth.email));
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
        return json(200, ctx.contacts.listConversations(tenantId, {
          projectId: url.searchParams.get('projectId') || undefined,
          status: url.searchParams.get('status') || undefined,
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
        return await idempotent(`conversations.reply:${seg[1]}`, 201, async () => {
          const conv = ctx.contacts.getConversation(tenantId, seg[1]);
          if (!body.body?.trim()) throw badRequest('body is required');
          const contact = ctx.contacts.getContact(tenantId, conv.contactId);
          const result = await ctx.sender.sendText(contact, String(body.body));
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
        return await idempotent(`conversations.template:${seg[1]}`, 201, async () => {
          const conv = ctx.contacts.getConversation(tenantId, seg[1]);
          const contact = ctx.contacts.getContact(tenantId, conv.contactId);
          const template = ctx.campaigns.getTemplate(tenantId, body.templateId);
          const params = Array.isArray(body.params) ? body.params.map(String) : [];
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
        return await idempotent(`messages.retry:${seg[1]}`, 201,
          () => ctx.sender.retryFailed(tenantId, seg[1], auth.email));
      }
      if (path === '/messages/send' && method === 'POST') {
        return await idempotent('messages.send', 201, async () => {
          const contact = ctx.contacts.getContact(tenantId, body.contactId);
          if (!body.body?.trim()) throw badRequest('body is required');
          return ctx.sender.sendText(contact, body.body);
        });
      }
      if (path === '/messages/template' && method === 'POST') {
        return await idempotent('messages.template', 201, async () => {
          const contact = ctx.contacts.getContact(tenantId, body.contactId);
          const template = ctx.campaigns.getTemplate(tenantId, body.templateId);
          return ctx.sender.sendTemplate(contact, template, body.renderedBody, Array.isArray(body.params) ? body.params.map(String) : []);
        });
      }
      if (path === '/flows' && method === 'GET') {
        return json(200, [...ctx.store.flows.values()].filter((f) => f.tenantId === tenantId));
      }
      if (path === '/flows/simulate' && method === 'POST') {
        // Demo/test endpoint: fakes an inbound message. Never in production,
        // and owner/admin only (agents must not fabricate customer messages).
        if (!ctx.config.allowFlowSimulate) throw notFound('No route POST /flows/simulate');
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        const contact = ctx.contacts.getContact(tenantId, body.contactId);
        contact.lastInboundAt = ctx.store.now();
        const conv = ctx.contacts.conversationFor(contact);
        ctx.contacts.recordMessage({
          tenantId, projectId: contact.projectId, conversationId: conv.id, contactId: contact.id,
          direction: 'in', type: 'text', body: String(body.text || ''), category: 'service',
          status: 'received', metaMessageId: null,
        });
        return json(200, await ctx.flow.handleInbound(contact, String(body.text || '')));
      }
      if (path === '/templates' && method === 'GET') return json(200, ctx.campaigns.listTemplates(tenantId));
      if (path === '/templates' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(201, ctx.campaigns.createTemplate(tenantId, body));
      }
      if (path === '/templates/sync' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, await ctx.templateSync.syncFromMeta(tenantId, body.projectId));
      }
      if (seg[0] === 'templates' && seg[2] === 'submit' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, await ctx.templateSync.submitToMeta(tenantId, seg[1]));
      }
      if (path === '/campaigns' && method === 'GET') return json(200, ctx.campaigns.listCampaigns(tenantId));
      if (path === '/campaigns' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']); // agents: read-only campaigns
        return await idempotent('campaigns.create', 201, () => ctx.campaigns.createCampaign(tenantId, body));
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
        return await idempotent(`campaigns.test-send:${seg[1]}`, 200,
          () => ctx.campaigns.testSendToSelf(tenantId, seg[1], body));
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
        const projectId = url.searchParams.get('projectId') || ctx.contacts.listProjects(tenantId)[0]?.id;
        if (!projectId) throw notFound('No project');
        ctx.contacts.getProject(tenantId, projectId);
        return json(200, {
          projectId, balancePaise: ctx.wallet.balancePaise(projectId),
          ledger: ctx.wallet.ledger(tenantId, projectId),
          alerts: ctx.billing.alerts(tenantId).filter((a) => !a.projectId || a.projectId === projectId),
          metaRatesPaise: ctx.config.messageRatesPaise,
          metaRatesVerified: ctx.config.metaRatesVerified,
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
      if (path === '/billing' && method === 'GET') return json(200, ctx.billing.view(tenantId));
      if (path === '/billing/alerts' && method === 'GET') return json(200, ctx.billing.alerts(tenantId));
      if (path === '/billing/orders' && method === 'GET') return json(200, ctx.billing.listOrders(tenantId));
      if (path === '/billing/orders' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(201, ctx.billing.createOrder(tenantId, body, auth.email));
      }
      if (seg[0] === 'billing' && seg[1] === 'orders' && seg[3] === 'reference' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, ctx.billing.submitReference(tenantId, seg[2], body.reference, auth.email));
      }
      if (seg[0] === 'billing' && seg[1] === 'orders' && seg[3] === 'approve' && method === 'POST') {
        return json(200, ctx.billing.approveOrder(seg[2], auth.email)); // platform owner only
      }
      if (seg[0] === 'billing' && seg[1] === 'orders' && seg[3] === 'reject' && method === 'POST') {
        return json(200, ctx.billing.rejectOrder(seg[2], auth.email, body.reason));
      }
      if (path === '/billing/admin/assign' && method === 'POST') {
        ctx.billing.requirePlatformAdmin(auth.email);
        if (!body.tenantId) throw badRequest('tenantId is required');
        const t = ctx.billing.assignPlan(body.tenantId, body.plan, auth.email,
          { status: body.status, periodDays: body.periodDays });
        return json(200, { tenantId: t.id, plan: t.plan, subscriptionStatus: t.subscriptionStatus, currentPeriodEndsAt: t.currentPeriodEndsAt });
      }
      if (path === '/billing/admin/suspend' && method === 'POST') {
        ctx.billing.requirePlatformAdmin(auth.email);
        if (!body.tenantId) throw badRequest('tenantId is required');
        const t = ctx.billing.suspend(body.tenantId, auth.email, body.reason);
        return json(200, { tenantId: t.id, subscriptionStatus: t.subscriptionStatus, suspendedReason: t.suspendedReason });
      }
      if (path === '/billing/admin/reactivate' && method === 'POST') {
        ctx.billing.requirePlatformAdmin(auth.email);
        if (!body.tenantId) throw badRequest('tenantId is required');
        const t = ctx.billing.reactivate(body.tenantId, auth.email, body.periodDays);
        return json(200, { tenantId: t.id, plan: t.plan, subscriptionStatus: t.subscriptionStatus, currentPeriodEndsAt: t.currentPeriodEndsAt });
      }
      if (path === '/messages/media' && method === 'POST') {
        return await idempotent('messages.media', 201, async () => {
          const contact = ctx.contacts.getContact(tenantId, body.contactId);
          return ctx.sender.sendMedia(contact, body.kind, {
            link: body.link, id: body.mediaId, caption: body.caption, filename: body.filename,
          });
        });
      }
      if (path === '/messages/interactive' && method === 'POST') {
        return await idempotent('messages.interactive', 201, async () => {
          const contact = ctx.contacts.getContact(tenantId, body.contactId);
          return ctx.sender.sendInteractive(contact, body.body, body.options || []);
        });
      }
      if (path === '/messages/catalogue' && method === 'POST') {
        return await idempotent('messages.catalogue', 201, async () => {
          const contact = ctx.contacts.getContact(tenantId, body.contactId);
          const sel = ctx.catalogue.cataloguePayload(tenantId, contact.projectId, contact.waId,
            body.body || 'Browse our catalogue', Array.isArray(body.productIds) ? body.productIds : []);
          return ctx.sender.sendCatalogue(contact, body.body || 'Browse our catalogue', sel.retailerIds);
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
      if (path === '/onboarding/config' && method === 'GET') return json(200, ctx.onboarding.signupConfig());
      if (seg[0] === 'projects' && seg[2] === 'onboarding' && seg[3] === 'status' && method === 'GET') {
        return json(200, ctx.onboarding.status(tenantId, seg[1]));
      }
      if (seg[0] === 'projects' && seg[2] === 'onboarding' && seg[3] === 'complete' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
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
        project.catalogId = body.catalogId || null;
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
        return json(201, await ctx.media.uploadOutbound(tenantId, seg[1], body, auth.email));
      }
      if (seg[0] === 'projects' && seg[2] === 'media' && seg[3] === 'resumable-upload' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(201, await ctx.media.uploadResumable(tenantId, seg[1], body, auth.email));
      }
      if (seg[0] === 'projects' && seg[2] === 'media' && seg[3] === 'download' && method === 'POST') {
        return json(200, await ctx.media.downloadInbound(tenantId, seg[1], body.mediaId, auth.email));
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
      if (err instanceof AppError) return json(err.status, { error: err.code, message: err.message });
      if (err instanceof SyntaxError) return json(400, { error: 'bad_json', message: 'Request body is not valid JSON' });
      logger.error('http.internal_error', { method, path, error: err instanceof Error ? err.message : 'unknown', ms: Date.now() - startedAt });
      return json(500, { error: 'internal', message: 'Internal error' });
    }
  };
}

function sendHtml(res: ServerResponse, html: string) {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...SECURITY_HEADERS, 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" });
  return res.end(html);
}

// Draft legal pages served for Meta app review (source: docs/privacy-policy.md, docs/terms.md).
// Owner must review + add support email before production.
const legalPage = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title} — Akspira WhatsApp</title></head>`
  + `<body style="font-family:system-ui;max-width:720px;margin:40px auto;padding:0 16px;line-height:1.6">`
  + `<h1>${title}</h1>${body}<p>Contact: Akspira, WhatsApp +91 91235 40915.</p></body></html>`;

const PRIVACY_HTML = legalPage('Privacy Policy', `
<p><em>DRAFT FOR OWNER REVIEW — last updated 2026-12-26. Support email: [OWNER TO CONFIRM before production].</em></p>
<p>Akspira provides WhatsApp automation software for local businesses using the official WhatsApp Business Platform (Meta Cloud API).</p>
<h2>What we process</h2><p>Client account data; WhatsApp data the client authorises (WABA/phone IDs, templates, contacts with opt-in source, conversations/messages, bookings, campaign status); wallet ledger for Meta charges; access tokens stored encrypted (AES-256-GCM), never shown in the UI.</p>
<h2>Why</h2><p>To deliver replies, booking/reminders/reviews and opted-in campaigns, plus support and billing reconciliation.</p>
<h2>Opt-in / opt-out</h2><p>Clients must only message opted-in people. STOP is honoured immediately until START.</p>
<h2>Sharing</h2><p>Shared with Meta as required to send/receive WhatsApp messages. We do not sell personal data.</p>
<h2>Retention &amp; deletion</h2><p>Kept while the account is active. Export (contacts CSV) and project deletion available on request.</p>
<h2>Security</h2><p>Tenant isolation, encrypted tokens, webhook signature verification, role-based access, audit logs.</p>`);

const TERMS_HTML = legalPage('Terms of Service', `
<p><em>DRAFT FOR OWNER REVIEW — last updated 2026-12-26. Support email: [OWNER TO CONFIRM before production].</em></p>
<p>Packages: Starter Rs.2,500/month reply only; Growth Rs.4,999/month booking/reminder/review; Premium Rs.7,999/month repeat sales. Meta per-message charges separate at actuals via wallet.</p>
<h2>Client responsibilities</h2><p>Own the number/data (no lock-in, export available); only message opted-in contacts; honour STOP; follow WhatsApp Business Messaging Policy and Indian law including DPDP Act; keep credentials/PIN secure (PIN never stored by Akspira).</p>
<h2>Fair use</h2><p>Spam or policy violations may lead to Meta restricting the number and/or account suspension. Quality/limits are set by Meta.</p>
<h2>Billing</h2><p>Subscription monthly in advance; wallet consumed per message category; unused wallet refundable on closure minus incurred charges.</p>
<h2>Availability &amp; liability</h2><p>High availability aimed for, not guaranteed; Meta outages are outside our control. Liability limited to prior month fees where permitted by law.</p>`);
