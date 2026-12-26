import type { IncomingMessage, ServerResponse } from 'node:http';
import { loadConfig, type AppConfig } from './config.ts';
import { Store } from './store/store.ts';
import { AppError, badRequest, notFound, unauthorized } from './core/errors.ts';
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
import type { FetchLike } from './modules/meta-client.ts';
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
}

export interface ContextOptions {
  queue?: JobQueue;
  /** Injected fetch for Meta client (tests). Default: global fetch, only used when token configured. */
  metaFetchFn?: FetchLike;
}

export function createContext(config: AppConfig = loadConfig(), opts: ContextOptions = {}): AppContext {
  const store = new Store();
  const queue = opts.queue || createQueue(config.redisUrl);
  const auth = new AuthService(store, config.jwtSecret, { devMode: config.devMode });
  const contacts = new ContactsService(store);
  const wallet = new WalletService(store, config.messageRatesPaise);
  const sender = new MetaSendService(store, contacts, wallet, {
    accessToken: config.metaAccessToken, graphVersion: config.metaGraphVersion,
    baseUrl: config.metaApiBaseUrl, tokenEncryptionKey: config.tokenEncryptionKey,
    fetchFn: opts.metaFetchFn,
  });
  const flow = new FlowEngine(store, contacts, sender, queue);
  const webhook = new WebhookService(store, contacts, flow, config.webhookVerifyToken, config.metaAppSecret);
  const campaigns = new CampaignsService(store, contacts, sender, wallet, queue, config.messageRatesPaise,
    { ratePerMinute: config.broadcastRatePerMinute });
  const templateSync = new TemplateSyncService(store, contacts, sender);
  const contactsCsv = new ContactsCsvService(store, contacts);
  const reports = new ReportsService(store, config.messageRatesPaise);
  // Reminder/review workers: send approved utility template if one exists.
  const sendUtilityTemplate = (templateName: string) => async (data: Record<string, unknown>) => {
    const contact = store.contacts.get(String(data.contactId));
    const template = [...store.templates.values()]
      .find((t) => t.tenantId === data.tenantId && t.name === templateName && t.status === 'approved');
    if (contact && template && contact.optedIn) await sender.sendTemplate(contact, template);
  };
  queue.process('appointment.reminder', sendUtilityTemplate('appointment_reminder'));
  queue.process('appointment.review-request', sendUtilityTemplate('review_request'));
  queue.process('campaign.send', (data) => campaigns.processRecipient(data));
  return { config, store, queue, auth, contacts, wallet, sender, flow, webhook, campaigns, templateSync, contactsCsv, reports };
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type,authorization', 'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS' });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string> {
  let body = '';
  for await (const chunk of req) body += chunk;
  if (body.length > 1_000_000) throw badRequest('Body too large');
  return body;
}

export function createHandler(ctx: AppContext) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const path = url.pathname;
    const method = req.method || 'GET';
    try {
      if (method === 'OPTIONS') return sendJson(res, 204, {});
      if (path === '/health') return sendJson(res, 200, { ok: true, service: 'akspira-whatsapp-ts', stage: 2 });

      if (path === '/webhook' && method === 'GET') {
        const challenge = ctx.webhook.handleVerify(url.searchParams);
        res.writeHead(200, { 'content-type': 'text/plain' });
        return res.end(challenge);
      }
      const raw = method === 'GET' ? '' : await readBody(req);
      if (path === '/webhook' && method === 'POST') {
        const result = await ctx.webhook.handleEvent(raw, req.headers['x-hub-signature-256'] as string | undefined);
        return sendJson(res, 200, result);
      }
      const body = raw ? JSON.parse(raw) : {};

      if (path === '/auth/register' && method === 'POST') return sendJson(res, 201, ctx.auth.register(body));
      if (path === '/auth/login' && method === 'POST') return sendJson(res, 200, ctx.auth.login(body.email, body.password));
      if (path === '/auth/refresh' && method === 'POST') return sendJson(res, 200, ctx.auth.refresh(body.refreshToken));
      if (path === '/auth/logout' && method === 'POST') return sendJson(res, 200, ctx.auth.logout(body.refreshToken));
      if (path === '/auth/password-reset/request' && method === 'POST') return sendJson(res, 200, ctx.auth.requestPasswordReset(body.email));
      if (path === '/auth/password-reset/confirm' && method === 'POST') return sendJson(res, 200, ctx.auth.resetPassword(body.token, body.newPassword));

      // Everything below requires JWT. Tenant scope comes from the token, never the body.
      const authHeader = req.headers.authorization || '';
      if (!authHeader.startsWith('Bearer ')) throw unauthorized('Bearer token required');
      const auth: JwtPayload = verifyJwt(authHeader.slice(7), ctx.config.jwtSecret);
      const tenantId = auth.tenantId;
      const seg = path.split('/').filter(Boolean);

      if (path === '/me' && method === 'GET') {
        const user = ctx.store.users.get(auth.sub);
        if (!user || user.tenantId !== tenantId) throw unauthorized('User not found');
        return sendJson(res, 200, { user: publicUser(user), tenant: ctx.store.tenants.get(tenantId) });
      }
      if (path === '/dashboard' && method === 'GET') {
        const projects = ctx.contacts.listProjects(tenantId);
        return sendJson(res, 200, {
          projects: projects.length,
          contacts: ctx.contacts.listContacts(tenantId).length,
          conversations: ctx.contacts.listConversations(tenantId).length,
          bookings: [...ctx.store.bookings.values()].filter((b) => b.tenantId === tenantId).length,
          walletBalancePaise: projects.reduce((sum, p) => sum + ctx.wallet.balancePaise(p.id), 0),
          queuedJobs: ctx.queue.list().filter((j) => j.status === 'scheduled').length,
        });
      }
      if (path === '/projects' && method === 'GET') return sendJson(res, 200, ctx.contacts.listProjects(tenantId).map(publicProject));
      if (path === '/projects' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return sendJson(res, 201, publicProject(ctx.contacts.createProject(tenantId, body)));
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
        return sendJson(res, 200, publicProject(project));
      }
      if (path === '/contacts/import' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        if (!body.projectId || typeof body.csv !== 'string') throw badRequest('projectId and csv (string) are required');
        return sendJson(res, 200, ctx.contactsCsv.importCsv(tenantId, body.projectId, body.csv, { optInSource: body.optInSource }));
      }
      if (path === '/contacts/export' && method === 'GET') {
        const csv = ctx.contactsCsv.exportCsv(tenantId, url.searchParams.get('projectId') || undefined);
        res.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="contacts.csv"', 'access-control-allow-origin': '*' });
        return res.end(csv);
      }
      if (path === '/contacts' && method === 'GET') {
        return sendJson(res, 200, ctx.contacts.listContacts(tenantId, {
          projectId: url.searchParams.get('projectId') || undefined,
          tag: url.searchParams.get('tag') || undefined,
          search: url.searchParams.get('search') || undefined,
        }));
      }
      if (path === '/contacts' && method === 'POST') return sendJson(res, 201, ctx.contacts.createContact(tenantId, body));
      if (seg[0] === 'contacts' && seg[1] && method === 'GET') return sendJson(res, 200, ctx.contacts.getContact(tenantId, seg[1]));
      if (seg[0] === 'contacts' && seg[1] && method === 'PATCH') return sendJson(res, 200, ctx.contacts.updateContact(tenantId, seg[1], body));
      if (seg[0] === 'contacts' && seg[2] === 'opt-out' && method === 'POST') return sendJson(res, 200, ctx.contacts.setOptIn(tenantId, seg[1], false));
      if (seg[0] === 'contacts' && seg[2] === 'opt-in' && method === 'POST') return sendJson(res, 200, ctx.contacts.setOptIn(tenantId, seg[1], true));

      if (path === '/conversations' && method === 'GET') return sendJson(res, 200, ctx.contacts.listConversations(tenantId));
      if (seg[0] === 'conversations' && seg[2] === 'messages' && method === 'GET') {
        return sendJson(res, 200, ctx.contacts.listMessages(tenantId, seg[1]));
      }
      if (path === '/messages/send' && method === 'POST') {
        const contact = ctx.contacts.getContact(tenantId, body.contactId);
        if (!body.body?.trim()) throw badRequest('body is required');
        return sendJson(res, 201, await ctx.sender.sendText(contact, body.body));
      }
      if (path === '/messages/template' && method === 'POST') {
        const contact = ctx.contacts.getContact(tenantId, body.contactId);
        const template = ctx.campaigns.getTemplate(tenantId, body.templateId);
        return sendJson(res, 201, await ctx.sender.sendTemplate(contact, template, body.renderedBody, Array.isArray(body.params) ? body.params.map(String) : []));
      }
      if (path === '/flows' && method === 'GET') {
        return sendJson(res, 200, [...ctx.store.flows.values()].filter((f) => f.tenantId === tenantId));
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
        return sendJson(res, 200, await ctx.flow.handleInbound(contact, String(body.text || '')));
      }
      if (path === '/templates' && method === 'GET') return sendJson(res, 200, ctx.campaigns.listTemplates(tenantId));
      if (path === '/templates' && method === 'POST') return sendJson(res, 201, ctx.campaigns.createTemplate(tenantId, body));
      if (path === '/templates/sync' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return sendJson(res, 200, await ctx.templateSync.syncFromMeta(tenantId, body.projectId));
      }
      if (seg[0] === 'templates' && seg[2] === 'submit' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return sendJson(res, 200, await ctx.templateSync.submitToMeta(tenantId, seg[1]));
      }
      if (path === '/campaigns' && method === 'GET') return sendJson(res, 200, ctx.campaigns.listCampaigns(tenantId));
      if (path === '/campaigns' && method === 'POST') return sendJson(res, 201, ctx.campaigns.createCampaign(tenantId, body));
      if (seg[0] === 'campaigns' && seg[2] === 'send' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return sendJson(res, 200, await ctx.campaigns.sendCampaign(tenantId, seg[1]));
      }
      if (seg[0] === 'campaigns' && seg[2] === 'pause' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return sendJson(res, 200, ctx.campaigns.pauseCampaign(tenantId, seg[1]));
      }
      if (seg[0] === 'campaigns' && seg[2] === 'resume' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return sendJson(res, 200, await ctx.campaigns.resumeCampaign(tenantId, seg[1]));
      }
      if (seg[0] === 'campaigns' && seg[2] === 'cancel' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        return sendJson(res, 200, ctx.campaigns.cancelCampaign(tenantId, seg[1]));
      }
      if (seg[0] === 'campaigns' && seg[2] === 'recipients' && method === 'GET') {
        return sendJson(res, 200, {
          counts: ctx.campaigns.recipientCounts(tenantId, seg[1]),
          recipients: ctx.campaigns.recipients(tenantId, seg[1]),
        });
      }
      if (path === '/reports/summary' && method === 'GET') {
        return sendJson(res, 200, ctx.reports.summary(tenantId, {
          from: url.searchParams.get('from') || undefined,
          to: url.searchParams.get('to') || undefined,
          projectId: url.searchParams.get('projectId') || undefined,
        }));
      }
      if (path === '/bookings' && method === 'GET') {
        return sendJson(res, 200, [...ctx.store.bookings.values()].filter((b) => b.tenantId === tenantId));
      }
      if (path === '/wallet' && method === 'GET') {
        const projectId = url.searchParams.get('projectId') || ctx.contacts.listProjects(tenantId)[0]?.id;
        if (!projectId) throw notFound('No project');
        ctx.contacts.getProject(tenantId, projectId);
        return sendJson(res, 200, { projectId, balancePaise: ctx.wallet.balancePaise(projectId), ledger: ctx.wallet.ledger(tenantId, projectId) });
      }
      if (path === '/wallet/topup' && method === 'POST') {
        ctx.auth.requireRole(auth, ['owner', 'admin']);
        ctx.contacts.getProject(tenantId, body.projectId);
        return sendJson(res, 200, { balancePaise: ctx.wallet.topUp(tenantId, body.projectId, body.amountPaise, auth.email) });
      }
      if (path === '/jobs' && method === 'GET') return sendJson(res, 200, ctx.queue.list());
      throw notFound(`No route ${method} ${path}`);
    } catch (err) {
      if (err instanceof AppError) return sendJson(res, err.status, { error: err.code, message: err.message });
      if (err instanceof SyntaxError) return sendJson(res, 400, { error: 'bad_json', message: 'Request body is not valid JSON' });
      console.error(err);
      return sendJson(res, 500, { error: 'internal', message: 'Internal error' });
    }
  };
}
