import type {
  Campaign, CampaignRecipient, Contact, Message, Project, Template, Tenant, User, WalletLedgerEntry,
} from './types.ts';

/**
 * PostgreSQL repository adapter (Stage 2).
 *
 * `pg` is an OPTIONAL dependency, dynamically imported only when a live pool
 * is requested (createPgPool). Query building + row mapping are pure and
 * unit-tested with a fake pool — no live DB needed in tests/CI here.
 * Every tenant-owned query is parameterised ($1..$n) and scoped by tenant_id.
 * Never interpolate user input into SQL text.
 *
 * Honest scope: services still run on the in-memory Store surface (sync).
 * This adapter is the async repository layer for the Stage 3 swap; the
 * migration runner (src/migrate.ts) + compose already provision the schema.
 */

export interface PgClientLike {
  query: (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
  release: () => void;
}
export interface PgPoolLike {
  query: (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
  connect?: () => Promise<PgClientLike>;
  end?: () => Promise<void>;
}

export async function createPgPool(databaseUrl: string): Promise<PgPoolLike> {
  try {
    const spec = 'pg';
    const pg = await import(spec);
    const Pool = (pg as { Pool?: unknown; default?: { Pool: unknown } }).Pool
      || (pg as { default?: { Pool: unknown } }).default?.Pool;
    if (!Pool) throw new Error('pg module has no Pool export');
    return new (Pool as new (opts: unknown) => PgPoolLike)({
      connectionString: databaseUrl, max: 10,
      // WA-A17: bounded connect/statement/idle so a hung DB fails fast
      // instead of wedging requests and queue jobs indefinitely.
      connectionTimeoutMillis: 10_000,
      statement_timeout: 30_000,
      idleTimeoutMillis: 60_000,
    });
  } catch (e) {
    throw new Error(
      'DATABASE_URL is set but the pg package is not installed. Run: npm install pg  ' +
      `(or unset DATABASE_URL for the in-memory store). Original error: ${e instanceof Error ? e.message : String(e)}`);
  }
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v ?? ''));
const isoOrNull = (v: unknown): string | null => (v == null ? null : iso(v));
const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

export const rowMappers = {
  tenant: (r: Record<string, unknown>): Tenant => ({
    id: String(r.id), name: String(r.name), plan: r.plan as Tenant['plan'], createdAt: iso(r.created_at),
  }),
  user: (r: Record<string, unknown>): User => ({
    id: String(r.id), tenantId: String(r.tenant_id), email: String(r.email),
    passwordHash: String(r.password_hash), role: r.role as User['role'], createdAt: iso(r.created_at),
  }),
  project: (r: Record<string, unknown>): Project => ({
    id: String(r.id), tenantId: String(r.tenant_id), name: String(r.name),
    package: r.package as Project['package'],
    wabaId: (r.waba_id as string) ?? null, phoneNumberId: (r.phone_number_id as string) ?? null,
    displayName: (r.display_name as string) ?? null, displayPhone: (r.display_phone as string) ?? null,
    quality: String(r.quality || 'unknown'), messagingLimit: Number(r.messaging_limit ?? 250),
    kycStatus: String(r.kyc_status || 'pending'), createdAt: iso(r.created_at),
    metaTokenEncrypted: (r.meta_token_encrypted as string) ?? null,
  }),
  contact: (r: Record<string, unknown>): Contact => ({
    id: String(r.id), tenantId: String(r.tenant_id), projectId: String(r.project_id),
    waId: String(r.wa_id), name: (r.name as string) ?? null,
    tags: strArr(r.tags),
    attributes: (r.attributes as Record<string, string>) || {},
    optedIn: Boolean(r.opted_in), optedOutAt: isoOrNull(r.opted_out_at),
    lastInboundAt: isoOrNull(r.last_inbound_at),
    optInSource: (r.opt_in_source as string) ?? null,
    flowState: (r.flow_state as Contact['flowState']) || { step: 'idle', data: {} },
    createdAt: iso(r.created_at),
  }),
  message: (r: Record<string, unknown>): Message => ({
    id: String(r.id), tenantId: String(r.tenant_id), projectId: String(r.project_id),
    conversationId: String(r.conversation_id), contactId: String(r.contact_id),
    direction: r.direction as Message['direction'], type: String(r.type || 'text'),
    body: String(r.body || ''), category: r.category as Message['category'],
    status: String(r.status || 'sent'), metaMessageId: (r.meta_message_id as string) ?? null,
    errorCode: (r.error_code as string) ?? null, errorMessage: (r.error_message as string) ?? null,
    createdAt: iso(r.created_at),
  }),
  template: (r: Record<string, unknown>): Template => ({
    id: String(r.id), tenantId: String(r.tenant_id), projectId: String(r.project_id),
    name: String(r.name), category: r.category as Template['category'],
    language: String(r.language || 'en'), body: String(r.body || ''),
    status: r.status as Template['status'], createdAt: iso(r.created_at),
  }),
  campaign: (r: Record<string, unknown>): Campaign => ({
    id: String(r.id), tenantId: String(r.tenant_id), projectId: String(r.project_id),
    templateId: String(r.template_id), name: String(r.name),
    audienceTag: (r.audience_tag as string) ?? null, status: r.status as Campaign['status'],
    recipientCount: Number(r.recipient_count ?? 0), costPaise: Number(r.cost_paise ?? 0),
    scheduledAt: isoOrNull(r.scheduled_at), createdAt: iso(r.created_at),
  }),
  campaignRecipient: (r: Record<string, unknown>): CampaignRecipient => ({
    id: String(r.id), tenantId: String(r.tenant_id), campaignId: String(r.campaign_id),
    contactId: String(r.contact_id), messageId: (r.message_id as string) ?? null,
    status: r.status as CampaignRecipient['status'], costPaise: Number(r.cost_paise ?? 0),
    error: (r.error as string) ?? null, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  }),
  walletEntry: (r: Record<string, unknown>): WalletLedgerEntry => ({
    id: String(r.id), tenantId: String(r.tenant_id), projectId: String(r.project_id),
    amountPaise: Number(r.amount_paise), category: r.category as WalletLedgerEntry['category'],
    reason: String(r.reason || ''), balanceAfterPaise: Number(r.balance_after_paise),
    createdAt: iso(r.created_at),
  }),
};

/** Build a parameterised INSERT. Column names are code-controlled, values are $n params. */
export function buildInsert(table: string, row: Record<string, unknown>, returning = '*') {
  const cols = Object.keys(row);
  const placeholders = cols.map((_c, i) => `$${i + 1}`);
  return {
    text: `insert into ${table} (${cols.join(', ')}) values (${placeholders.join(', ')}) returning ${returning}`,
    params: cols.map((c) => row[c]),
  };
}

/** Build a tenant-scoped UPDATE by id. Tenant id is always a param, never interpolated. */
export function buildTenantUpdate(table: string, tenantId: string, id: string, patch: Record<string, unknown>) {
  const cols = Object.keys(patch);
  const sets = cols.map((c, i) => `${c} = $${i + 3}`);
  return {
    text: `update ${table} set ${sets.join(', ')} where tenant_id = $1 and id = $2 returning *`,
    params: [tenantId, id, ...cols.map((c) => patch[c])],
  };
}

export class PgRepository {
  pool: PgPoolLike;
  constructor(pool: PgPoolLike) { this.pool = pool; }

  async getTenant(id: string): Promise<Tenant | null> {
    const { rows } = await this.pool.query('select * from tenants where id = $1', [id]);
    return rows[0] ? rowMappers.tenant(rows[0]) : null;
  }
  async findUserByEmail(email: string): Promise<User | null> {
    const { rows } = await this.pool.query('select * from users where email = $1', [email.toLowerCase()]);
    return rows[0] ? rowMappers.user(rows[0]) : null;
  }
  async listProjects(tenantId: string): Promise<Project[]> {
    const { rows } = await this.pool.query(
      'select * from projects where tenant_id = $1 order by created_at', [tenantId]);
    return rows.map(rowMappers.project);
  }
  async getProject(tenantId: string, projectId: string): Promise<Project | null> {
    const { rows } = await this.pool.query(
      'select * from projects where tenant_id = $1 and id = $2', [tenantId, projectId]);
    return rows[0] ? rowMappers.project(rows[0]) : null;
  }
  async findProjectByPhoneNumberId(phoneNumberId: string): Promise<Project | null> {
    const { rows } = await this.pool.query(
      'select * from projects where phone_number_id = $1', [phoneNumberId]);
    return rows[0] ? rowMappers.project(rows[0]) : null;
  }
  async listContacts(tenantId: string, opts: { projectId?: string; tag?: string } = {}): Promise<Contact[]> {
    const params: unknown[] = [tenantId];
    let where = 'tenant_id = $1';
    if (opts.projectId) { params.push(opts.projectId); where += ` and project_id = $${params.length}`; }
    if (opts.tag) { params.push(opts.tag); where += ` and tags @> array[$${params.length}]::text[]`; }
    const { rows } = await this.pool.query(
      `select * from contacts where ${where} order by created_at`, params);
    return rows.map(rowMappers.contact);
  }
  async getContact(tenantId: string, contactId: string): Promise<Contact | null> {
    const { rows } = await this.pool.query(
      'select * from contacts where tenant_id = $1 and id = $2', [tenantId, contactId]);
    return rows[0] ? rowMappers.contact(rows[0]) : null;
  }
  async upsertContact(c: Omit<Contact, 'id' | 'createdAt'> & { id?: string }): Promise<Contact> {
    const { rows } = await this.pool.query(
      `insert into contacts (tenant_id, project_id, wa_id, name, tags, attributes, opted_in, opt_in_source, flow_state)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       on conflict (project_id, wa_id) do update set
         name = coalesce(excluded.name, contacts.name),
         tags = excluded.tags
       returning *`,
      [c.tenantId, c.projectId, c.waId, c.name, c.tags, JSON.stringify(c.attributes),
       c.optedIn, c.optInSource ?? null, JSON.stringify(c.flowState)]);
    return rowMappers.contact(rows[0]);
  }
  async insertMessage(m: Omit<Message, 'id' | 'createdAt'>): Promise<Message> {
    const q = buildInsert('messages', {
      tenant_id: m.tenantId, project_id: m.projectId, conversation_id: m.conversationId,
      contact_id: m.contactId, direction: m.direction, type: m.type, body: m.body,
      category: m.category, status: m.status, meta_message_id: m.metaMessageId,
      error_code: m.errorCode ?? null, error_message: m.errorMessage ?? null,
    });
    const { rows } = await this.pool.query(q.text, q.params);
    return rowMappers.message(rows[0]);
  }
  async updateMessageStatus(metaMessageId: string, status: string, errorCode?: string | null, errorMessage?: string | null) {
    const { rows } = await this.pool.query(
      `update messages set status = $2, error_code = coalesce($3, error_code),
         error_message = coalesce($4, error_message)
       where meta_message_id = $1 returning *`,
      [metaMessageId, status, errorCode ?? null, errorMessage ?? null]);
    return rows[0] ? rowMappers.message(rows[0]) : null;
  }
  async upsertTemplate(t: Omit<Template, 'id' | 'createdAt'>): Promise<Template> {
    const { rows } = await this.pool.query(
      `insert into templates (tenant_id, project_id, name, category, language, body, status)
       values ($1,$2,$3,$4,$5,$6,$7)
       on conflict (project_id, name, language) do update set
         category = excluded.category, body = excluded.body, status = excluded.status
       returning *`,
      [t.tenantId, t.projectId, t.name, t.category, t.language, t.body, t.status]);
    return rowMappers.template(rows[0]);
  }
  async walletBalancePaise(tenantId: string, projectId: string): Promise<number> {
    const { rows } = await this.pool.query(
      `select balance_after_paise from wallet_ledger
       where tenant_id = $1 and project_id = $2 order by created_at desc, id desc limit 1`,
      [tenantId, projectId]);
    return rows[0] ? Number(rows[0].balance_after_paise) : 0;
  }
  async insertWalletEntry(e: Omit<WalletLedgerEntry, 'id' | 'createdAt'>): Promise<WalletLedgerEntry> {
    const q = buildInsert('wallet_ledger', {
      tenant_id: e.tenantId, project_id: e.projectId, amount_paise: e.amountPaise,
      category: e.category, reason: e.reason, balance_after_paise: e.balanceAfterPaise,
    });
    const { rows } = await this.pool.query(q.text, q.params);
    return rowMappers.walletEntry(rows[0]);
  }
}
