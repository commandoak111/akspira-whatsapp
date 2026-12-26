/**
 * Meta WhatsApp Cloud API client (Graph API shape).
 * Mock mode is the default in MetaSendService when no token is configured;
 * this client is only constructed with a real token and is NEVER called in
 * tests against the network — tests inject a fake `fetchFn`.
 *
 * Docs shape: POST https://graph.facebook.com/{version}/{phone-number-id}/messages
 * Authorization: Bearer <token>
 * Text:     { messaging_product:'whatsapp', recipient_type:'individual', to, type:'text', text:{ body, preview_url:false } }
 * Template: { ..., type:'template', template:{ name, language:{ code }, components:[{type:'body', parameters:[{type:'text', text}]}] } }
 * Templates: GET/POST /{waba-id}/message_templates
 */

export type FetchLike = (url: string, init: {
  method: string;
  headers: Record<string, string>;
  body?: string;
}) => Promise<{ status: number; json: () => Promise<unknown> }>;

export interface MetaClientOptions {
  accessToken: string;
  phoneNumberId: string;
  wabaId?: string | null;
  graphVersion?: string; // e.g. 'v21.0'
  baseUrl?: string; // default https://graph.facebook.com
  fetchFn?: FetchLike;
}

export type MetaErrorKind =
  | 'rate_limit' | 'window_closed' | 'invalid_number' | 'template_not_approved'
  | 'auth' | 'bad_request' | 'server' | 'network' | 'unknown';

export class MetaApiError extends Error {
  httpStatus: number;
  code: number | null;
  subcode: number | null;
  kind: MetaErrorKind;
  retryable: boolean;
  constructor(message: string, opts: { httpStatus: number; code?: number | null; subcode?: number | null; kind: MetaErrorKind; retryable: boolean }) {
    super(message);
    this.httpStatus = opts.httpStatus;
    this.code = opts.code ?? null;
    this.subcode = opts.subcode ?? null;
    this.kind = opts.kind;
    this.retryable = opts.retryable;
  }
}

/** Classify a Meta Graph error payload. Pure + tested. */
export function classifyMetaError(httpStatus: number, payload: unknown): MetaApiError {
  const err = (payload as { error?: { message?: string; code?: number; error_subcode?: number } } | null)?.error;
  const code = typeof err?.code === 'number' ? err.code : null;
  const subcode = typeof err?.error_subcode === 'number' ? err.error_subcode : null;
  const message = err?.message || `Meta API error (HTTP ${httpStatus})`;
  // Known WhatsApp Cloud API codes:
  // 131056 pair rate limit, 130429 throughput limit, 80007 rate limit, 4/17/32 app/user rate limit
  // 131047 re-engagement: 24h window closed, template required
  // 131026 message undeliverable (invalid/not on WhatsApp), 131009 parameter invalid (often number)
  // 132001 template does not exist / not approved for language, 132005/132007 template issues
  // 190/102 access token invalid/expired, 10/200 permission
  let kind: MetaErrorKind = 'unknown';
  let retryable = false;
  if (httpStatus === 429 || [131056, 130429, 80007, 4, 17, 32, 613].includes(code ?? -1)) {
    kind = 'rate_limit'; retryable = true;
  } else if (code === 131047) {
    kind = 'window_closed';
  } else if (code === 131026 || code === 131009) {
    kind = 'invalid_number';
  } else if ([132001, 132005, 132007, 132012, 132015].includes(code ?? -1)) {
    kind = 'template_not_approved';
  } else if (httpStatus === 401 || httpStatus === 403 || [190, 102, 10, 200].includes(code ?? -1)) {
    kind = 'auth';
  } else if (httpStatus >= 500) {
    kind = 'server'; retryable = true;
  } else if (httpStatus >= 400) {
    kind = 'bad_request';
  }
  return new MetaApiError(message, { httpStatus, code, subcode, kind, retryable });
}

export interface MetaSendResult { metaMessageId: string; raw: unknown }
export interface MetaTemplate {
  name: string; language: string; category: string; status: string;
  body: string; components?: unknown;
}

export function buildTextPayload(to: string, body: string) {
  return {
    messaging_product: 'whatsapp', recipient_type: 'individual', to,
    type: 'text', text: { body, preview_url: false },
  };
}

export function buildTemplatePayload(
  to: string, templateName: string, language: string, params: string[] = [],
  headerParams: string[] = [],
) {
  const components: Array<Record<string, unknown>> = [];
  if (headerParams.length) {
    components.push({ type: 'header', parameters: headerParams.map((text) => ({ type: 'text', text })) });
  }
  if (params.length) {
    components.push({ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) });
  }
  return {
    messaging_product: 'whatsapp', recipient_type: 'individual', to,
    type: 'template',
    template: { name: templateName, language: { code: language }, ...(components.length ? { components } : {}) },
  };
}

/** Extract {{1}}..{{n}} placeholder count from a template body. */
export function templateParamCount(body: string): number {
  const nums = [...(body || '').matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
  return nums.length ? Math.max(...nums) : 0;
}

export function renderTemplateBody(body: string, params: string[]): string {
  return (body || '').replace(/\{\{(\d+)\}\}/g, (_m, n) => params[Number(n) - 1] ?? `{{${n}}}`);
}

export class MetaClient {
  private opts: Required<Omit<MetaClientOptions, 'wabaId' | 'fetchFn'>> & { wabaId: string | null };
  private fetchFn: FetchLike;
  constructor(opts: MetaClientOptions) {
    if (!opts.accessToken) throw new Error('MetaClient requires an access token');
    if (!opts.phoneNumberId) throw new Error('MetaClient requires a phoneNumberId');
    this.opts = {
      accessToken: opts.accessToken,
      phoneNumberId: opts.phoneNumberId,
      wabaId: opts.wabaId ?? null,
      graphVersion: opts.graphVersion || 'v21.0',
      baseUrl: (opts.baseUrl || 'https://graph.facebook.com').replace(/\/$/, ''),
    };
    this.fetchFn = opts.fetchFn || ((url, init) => fetch(url, init) as ReturnType<FetchLike>);
  }

  private async request(path: string, method: string, payload?: unknown): Promise<unknown> {
    let res: { status: number; json: () => Promise<unknown> };
    try {
      res = await this.fetchFn(`${this.opts.baseUrl}/${this.opts.graphVersion}${path}`, {
        method,
        headers: { authorization: `Bearer ${this.opts.accessToken}`, 'content-type': 'application/json' },
        body: payload === undefined ? undefined : JSON.stringify(payload),
      });
    } catch (e) {
      throw new MetaApiError(e instanceof Error ? e.message : 'Network error calling Meta', {
        httpStatus: 0, kind: 'network', retryable: true,
      });
    }
    const json = await res.json().catch(() => null);
    if (res.status < 200 || res.status >= 300) throw classifyMetaError(res.status, json);
    return json;
  }

  async sendText(to: string, body: string): Promise<MetaSendResult> {
    const json = await this.request(`/${this.opts.phoneNumberId}/messages`, 'POST', buildTextPayload(to, body)) as
      { messages?: Array<{ id: string }> };
    const id = json?.messages?.[0]?.id;
    if (!id) throw new MetaApiError('Meta response missing message id', { httpStatus: 200, kind: 'unknown', retryable: true });
    return { metaMessageId: id, raw: json };
  }

  async sendTemplate(to: string, templateName: string, language: string, params: string[] = []): Promise<MetaSendResult> {
    const json = await this.request(
      `/${this.opts.phoneNumberId}/messages`, 'POST',
      buildTemplatePayload(to, templateName, language, params),
    ) as { messages?: Array<{ id: string }> };
    const id = json?.messages?.[0]?.id;
    if (!id) throw new MetaApiError('Meta response missing message id', { httpStatus: 200, kind: 'unknown', retryable: true });
    return { metaMessageId: id, raw: json };
  }

  private requireWaba(): string {
    if (!this.opts.wabaId) throw new MetaApiError('WABA id not configured for this project', { httpStatus: 400, kind: 'bad_request', retryable: false });
    return this.opts.wabaId;
  }

  async listTemplates(limit = 100): Promise<MetaTemplate[]> {
    const wabaId = this.requireWaba();
    const json = await this.request(`/${wabaId}/message_templates?limit=${limit}`, 'GET') as
      { data?: Array<Record<string, unknown>> };
    return (json?.data || []).map((t) => mapMetaTemplate(t));
  }

  async createTemplate(input: { name: string; category: string; language: string; body: string }): Promise<{ id: string | null; status: string }> {
    const wabaId = this.requireWaba();
    const json = await this.request(`/${wabaId}/message_templates`, 'POST', {
      name: input.name,
      category: input.category.toUpperCase(), // UTILITY | MARKETING | AUTHENTICATION
      language: input.language,
      components: [{ type: 'BODY', text: input.body }],
    }) as { id?: string; status?: string };
    return { id: json?.id ?? null, status: json?.status || 'PENDING' };
  }
}

export function mapMetaTemplate(t: Record<string, unknown>): MetaTemplate {
  const components = (t.components as Array<Record<string, unknown>> | undefined) || [];
  const bodyComp = components.find((c) => String(c.type).toUpperCase() === 'BODY');
  return {
    name: String(t.name || ''),
    language: String(t.language || 'en'),
    category: String(t.category || 'UTILITY').toLowerCase(),
    status: String(t.status || 'PENDING'),
    body: String(bodyComp?.text || ''),
    components,
  };
}

/** Meta template status -> local status. Pure + tested. */
export function mapTemplateStatus(metaStatus: string): 'approved' | 'pending' | 'rejected' | 'draft' {
  switch ((metaStatus || '').toUpperCase()) {
    case 'APPROVED': return 'approved';
    case 'REJECTED': case 'DISABLED': case 'PAUSED': return 'rejected';
    case 'PENDING': case 'IN_APPEAL': case 'PENDING_DELETION': return 'pending';
    default: return 'pending';
  }
}

/**
 * Apply a webhook status callback to a stored message shape.
 * Meta statuses: sent | delivered | read | failed. Never downgrade read/delivered
 * on out-of-order callbacks. Returns true if changed. Pure + tested.
 */
const STATUS_RANK: Record<string, number> = { queued: 0, sent: 1, delivered: 2, read: 3, failed: 4 };
export function applyMessageStatus(
  msg: { status: string; errorCode?: string | null; errorMessage?: string | null },
  status: string,
  errors?: Array<{ code?: number; title?: string; message?: string }>,
): boolean {
  const next = (status || '').toLowerCase();
  if (!(next in STATUS_RANK)) return false;
  if (msg.status === 'failed' && next !== 'failed') return false;
  if (next !== 'failed' && (STATUS_RANK[next] ?? 0) < (STATUS_RANK[msg.status] ?? 0)) return false;
  const changed = msg.status !== next;
  msg.status = next;
  if (next === 'failed' && errors?.length) {
    msg.errorCode = errors[0].code != null ? String(errors[0].code) : null;
    msg.errorMessage = errors[0].message || errors[0].title || null;
  }
  return changed;
}
