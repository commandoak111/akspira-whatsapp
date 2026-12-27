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
import { createHash } from 'node:crypto';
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
  /** Stage 3: set when DATABASE_URL configured; write-through to Postgres. */
  persister: StorePersister | null;
  ready: () => Promise<{ ok: boolean; store: string; queue: string }>;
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
  const auth = new AuthService(store, config.jwtSecret, {
    devMode: config.devMode, emailProvider: createEmailProvider(config.emailProvider),
    publicBaseUrl: config.publicBaseUrl,
  });
  const contacts = new ContactsService(store);
  const wallet = new WalletService(store, config.messageRatesPaise);
  const sender = new MetaSendService(store, contacts, wallet, {
    accessToken: config.metaAccessToken, graphVersion: config.metaGraphVersion,
    baseUrl: config.metaApiBaseUrl, tokenEncryptionKey: config.tokenEncryptionKey,
    fetchFn: opts.metaFetchFn,
  });
  const flow = new FlowEngine(store, contacts, sender, queue);
  const webhook = new WebhookService(store, contacts, flow, config.webhookVerifyToken, config.metaAppSecret,
    { maxEventAgeSeconds: config.webhookMaxEventAgeSeconds });
  const campaigns = new CampaignsService(store, contacts, sender, wallet, queue, config.messageRatesPaise,
    { ratePerMinute: config.broadcastRatePerMinute });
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
  const media = new MediaService(store, contacts, sender, { appId: config.metaAppId });
  const audit = new AuditService(store);
  // Reminder/review workers: send approved utility template if one exists.
  const sendUtilityTemplate = (templateName: string) => async (data: Record<string, unknown>) => {
    const contact = store.contacts.get(String(data.contactId));
    const template = [...store.templates.values()]
      .find((t) => t.tenantId === data.tenantId && t.name === templateName && t.status === 'approved');
    if (contact && template && contact.optedIn) await sender.sendTemplate(contact, template);
  };
  const ctxRef: { persister: StorePersister | null } = { persister: null };
  const withSync = (fn: (data: Record<string, unknown>) => Promise<unknown>) => async (data: Record<string, unknown>): Promise<void> => {
    if (ctxRef.persister) await ctxRef.persister.reload(); // worker sees API-written state
    await fn(data);
    if (ctxRef.persister) await ctxRef.persister.persist();
  };
  queue.process('appointment.reminder', withSync(sendUtilityTemplate('appointment_reminder')));
  queue.process('appointment.review-request', withSync(sendUtilityTemplate('review_request')));
  queue.process('campaign.send', withSync((data) => campaigns.processRecipient(data)));
  const ctx: AppContext = {
    config, store, queue, auth, contacts, wallet, sender, flow, webhook,
    campaigns, templateSync, contactsCsv, reports, onboarding, catalogue, catalogSync, media, audit,
    persister: null,
    ready: async () => ({
      ok: true,
      store: ctxRef.persister ? 'postgres' : 'in-memory',
      queue: config.redisUrl ? 'redis/bullmq' : 'in-memory',
    }),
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
  for await (const chunk of req) {
    total += (chunk as Buffer).length;
    if (total > maxBytes) throw new AppError(413, 'body_too_large', `Request body exceeds ${maxBytes} bytes`);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createHandler(ctx: AppContext) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    // Write-through: persist to Postgres before the response is flushed on
    // mutating requests, so a following worker job/read sees the state.
    const origEnd = res.end.bind(res);
    let persisted = false;
    (res as unknown as { end: unknown }).end = (chunk?: unknown, ...rest: unknown[]) => {
      const finish = () => (origEnd as (...a: unknown[]) => unknown)(chunk, ...rest);
      if (!persisted && ctx.persister && (req.method || 'GET') !== 'GET' && res.statusCode < 400) {
        persisted = true;
        ctx.persister.persist()
          .then(() => { logger.info('http.request', { method: req.method, path: req.url, status: res.statusCode }); finish(); })
          .catch((e) => { logger.error('store.persist_failed', { error: e instanceof Error ? e.message : 'unknown' }); finish(); });
        return res;
      }
      logger.info('http.request', { method: req.method, path: req.url, status: res.statusCode });
      return finish();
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
      const body = raw ? JSON.parse(raw) : {};

      if (path === '/auth/register' && method === 'POST') return json(201, ctx.auth.register(body));
      if (path === '/auth/login' && method === 'POST') return json(200, ctx.auth.login(body.email, body.password));
      if (path === '/auth/refresh' && method === 'POST') return json(200, ctx.auth.refresh(body.refreshToken));
      if (path === '/auth/logout' && method === 'POST') return json(200, ctx.auth.logout(body.refreshToken));
      if (path === '/auth/password-reset/request' && method === 'POST') return json(200, ctx.auth.requestPasswordReset(body.email));
      if (path === '/auth/password-reset/confirm' && method === 'POST') return json(200, ctx.auth.resetPassword(body.token, body.newPassword));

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
        const existing = ctx.store.idempotencyKeys.get(mapKey);
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw conflict('Idempotency-Key already used with a different request body');
          }
          return json(existing.status, JSON.parse(existing.responseJson));
        }
        const result = await fn();
        ctx.store.idempotencyKeys.set(mapKey, {
          id: ctx.store.id(), tenantId, scope, key: idemKey, requestHash,
          status, responseJson: JSON.stringify(result), createdAt: ctx.store.now(),
        });
        return json(status, result);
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
          queuedJobs: ctx.queue.list().filter((j) => j.status === 'scheduled').length,
        });
      }
      if (path === '/projects' && method === 'GET') return json(200, ctx.contacts.listProjects(tenantId).map(publicProject));
      if (path === '/projects' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(201, publicProject(ctx.contacts.createProject(tenantId, body)));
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
        const csv = ctx.contactsCsv.exportCsv(tenantId, url.searchParams.get('projectId') || undefined);
        res.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="contacts.csv"', 'access-control-allow-origin': '*' });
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
      if (seg[0] === 'contacts' && seg[2] === 'opt-in' && method === 'POST') return json(200, ctx.contacts.setOptIn(tenantId, seg[1], true));

      if (path === '/conversations' && method === 'GET') return json(200, ctx.contacts.listConversations(tenantId));
      if (seg[0] === 'conversations' && seg[2] === 'messages' && method === 'GET') {
        return json(200, ctx.contacts.listMessages(tenantId, seg[1]));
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
        // Demo/test endpoint: simulates an inbound WhatsApp message for a contact.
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
      if (path === '/templates' && method === 'POST') return json(201, ctx.campaigns.createTemplate(tenantId, body));
      if (path === '/templates/sync' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, await ctx.templateSync.syncFromMeta(tenantId, body.projectId));
      }
      if (seg[0] === 'templates' && seg[2] === 'submit' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, await ctx.templateSync.submitToMeta(tenantId, seg[1]));
      }
      if (path === '/campaigns' && method === 'GET') return json(200, ctx.campaigns.listCampaigns(tenantId));
      if (path === '/campaigns' && method === 'POST') return await idempotent('campaigns.create', 201, () => ctx.campaigns.createCampaign(tenantId, body));
      if (seg[0] === 'campaigns' && seg[2] === 'send' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return json(200, await ctx.campaigns.sendCampaign(tenantId, seg[1]));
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
      if (seg[0] === 'campaigns' && seg[2] === 'recipients' && method === 'GET') {
        return json(200, {
          counts: ctx.campaigns.recipientCounts(tenantId, seg[1]),
          recipients: ctx.campaigns.recipients(tenantId, seg[1]),
        });
      }
      if (path === '/reports/summary' && method === 'GET') {
        return json(200, ctx.reports.summary(tenantId, {
          from: url.searchParams.get('from') || undefined,
          to: url.searchParams.get('to') || undefined,
          projectId: url.searchParams.get('projectId') || undefined,
        }));
      }
      if (path === '/bookings' && method === 'GET') {
        return json(200, [...ctx.store.bookings.values()].filter((b) => b.tenantId === tenantId));
      }
      if (path === '/wallet' && method === 'GET') {
        const projectId = url.searchParams.get('projectId') || ctx.contacts.listProjects(tenantId)[0]?.id;
        if (!projectId) throw notFound('No project');
        ctx.contacts.getProject(tenantId, projectId);
        return json(200, { projectId, balancePaise: ctx.wallet.balancePaise(projectId), ledger: ctx.wallet.ledger(tenantId, projectId) });
      }
      if (path === '/wallet/topup' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        ctx.contacts.getProject(tenantId, body.projectId);
        return json(200, { balancePaise: ctx.wallet.topUp(tenantId, body.projectId, body.amountPaise, auth.email) });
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
        const contact = ctx.contacts.getContact(tenantId, body.contactId);
        return json(201, await ctx.sender.sendInteractive(contact, body.body, body.options || []));
      }
      if (path === '/messages/catalogue' && method === 'POST') {
        const contact = ctx.contacts.getContact(tenantId, body.contactId);
        const sel = ctx.catalogue.cataloguePayload(tenantId, contact.projectId, contact.waId,
          body.body || 'Browse our catalogue', Array.isArray(body.productIds) ? body.productIds : []);
        return json(201, await ctx.sender.sendCatalogue(contact, body.body || 'Browse our catalogue', sel.retailerIds));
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
      if (path === '/jobs' && method === 'GET') return json(200, ctx.queue.list());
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
