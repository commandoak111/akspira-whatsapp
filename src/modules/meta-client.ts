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
  body?: string | Uint8Array;
  redirect?: 'manual' | 'follow' | 'error';
}) => Promise<{ status: number; json: () => Promise<unknown>; arrayBuffer?: () => Promise<ArrayBuffer>; headers?: { get?: (n: string) => string | null } }>;

export interface MetaClientOptions {
  accessToken: string;
  phoneNumberId: string;
  wabaId?: string | null;
  graphVersion?: string; // e.g. 'v25.0'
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
  /**
   * WA-A6: true when Meta may have accepted the message but we never
   * learned the outcome (network timeout/reset, HTTP 5xx, 200 with no
   * message id). Such sends must NOT be refunded or auto-retried —
   * either would risk a duplicate customer message / unbilled send.
   * Definite rejections (4xx incl. 429 rate-limit) are not unknown.
   */
  unknownOutcome: boolean;
  constructor(message: string, opts: { httpStatus: number; code?: number | null; subcode?: number | null; kind: MetaErrorKind; retryable: boolean; unknownOutcome?: boolean }) {
    super(message);
    this.httpStatus = opts.httpStatus;
    this.code = opts.code ?? null;
    this.subcode = opts.subcode ?? null;
    this.kind = opts.kind;
    this.retryable = opts.retryable;
    this.unknownOutcome = Boolean(opts.unknownOutcome);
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
    // 5xx after the request reached Meta: acceptance is unknown (WA-A6),
    // so this is NOT auto-retryable for message sends.
    kind = 'server'; retryable = false;
  } else if (httpStatus >= 400) {
    kind = 'bad_request';
  }
  return new MetaApiError(message, {
    httpStatus, code, subcode, kind, retryable,
    unknownOutcome: httpStatus >= 500,
  });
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


export type MediaKind = 'image' | 'document' | 'audio' | 'video';

/** Media message payload: by public link OR uploaded media id (exactly one). */
export function buildMediaPayload(
  to: string, kind: MediaKind,
  media: { link?: string; id?: string; caption?: string; filename?: string },
) {
  if (!media.link && !media.id) throw new Error('Media message needs a link or a media id');
  const obj: Record<string, unknown> = media.id ? { id: media.id } : { link: media.link };
  if (media.caption && kind !== 'audio') obj.caption = media.caption;
  if (media.filename && kind === 'document') obj.filename = media.filename;
  return { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: kind, [kind]: obj };
}

/** Interactive reply-buttons payload (max 3 buttons, title max 20 chars per Meta rules). */
export function buildButtonsPayload(to: string, body: string, buttons: string[]) {
  const titles = buttons.slice(0, 3).map((b) => b.slice(0, 20));
  return {
    messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'interactive',
    interactive: {
      type: 'button', body: { text: body },
      action: { buttons: titles.map((title, i) => ({ type: 'reply', reply: { id: `btn_${i}`, title } })) },
    },
  };
}

/** Interactive list payload (max 10 rows). */
export function buildListPayload(
  to: string, body: string, buttonText: string,
  rows: Array<{ id: string; title: string; description?: string }>, sectionTitle = 'Options',
) {
  return {
    messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'interactive',
    interactive: {
      type: 'list', body: { text: body },
      action: {
        button: buttonText.slice(0, 20),
        sections: [{ title: sectionTitle.slice(0, 24), rows: rows.slice(0, 10).map((r) => ({
          id: r.id.slice(0, 200), title: r.title.slice(0, 24),
          ...(r.description ? { description: r.description.slice(0, 72) } : {}),
        })) }],
      },
    },
  };
}

/** Catalogue message: whole catalogue or specific products (retailer ids). */
export function buildCataloguePayload(
  to: string, body: string, catalogId: string, productRetailerIds: string[] = [], footer?: string,
) {
  if (!productRetailerIds.length) {
    return {
      messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'interactive',
      interactive: {
        type: 'catalog_message', body: { text: body },
        ...(footer ? { footer: { text: footer } } : {}),
        action: { name: 'catalog_message' },
      },
    };
  }
  if (productRetailerIds.length === 1) {
    return {
      messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'interactive',
      interactive: {
        type: 'product', body: { text: body },
        ...(footer ? { footer: { text: footer } } : {}),
        action: { catalog_id: catalogId, product_retailer_id: productRetailerIds[0] },
      },
    };
  }
  return {
    messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'interactive',
    interactive: {
      type: 'product_list', body: { text: body },
      ...(footer ? { footer: { text: footer } } : {}),
      action: {
        catalog_id: catalogId,
        sections: [{ title: 'Products', product_items: productRetailerIds.slice(0, 30).map((id) => ({ product_retailer_id: id })) }],
      },
    },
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

/**
 * Wave3 (BUG-7d): inbound media download URLs come from Meta's media-info
 * response and are fetched WITH the Bearer token, so the host must be
 * allowlisted — otherwise a poisoned/attacker-influenced URL would leak
 * the token to an arbitrary host (SSRF + credential leak). Meta serves
 * media from facebook.com / fbsbx.com (lookaside) / fbcdn.net hosts.
 * The operator-configured Graph base host is also allowed (tests/proxy).
 */
const MEDIA_DOWNLOAD_HOST_SUFFIXES = ['.facebook.com', '.fbsbx.com', '.fbcdn.net'];
const MEDIA_DOWNLOAD_HOSTS = new Set(['facebook.com', 'fbsbx.com', 'fbcdn.net']);

export function isAllowedMediaDownloadUrl(rawUrl: string, configuredBaseUrl?: string): boolean {
  let url: URL;
  try { url = new URL(rawUrl); } catch { return false; }
  if (url.username || url.password) return false; // embedded credentials: never
  const host = url.hostname.toLowerCase();
  if (url.protocol === 'https:'
    && (MEDIA_DOWNLOAD_HOSTS.has(host)
      || MEDIA_DOWNLOAD_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix)))) {
    return true;
  }
  // Operator-configured base (e.g. a test double or egress proxy): exact
  // origin match only, so configuration — not the response — decides trust.
  if (configuredBaseUrl) {
    try {
      const base = new URL(configuredBaseUrl);
      return url.protocol === base.protocol && url.host === base.host;
    } catch { return false; }
  }
  return false;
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
      graphVersion: opts.graphVersion || 'v25.0',
      baseUrl: (opts.baseUrl || 'https://graph.facebook.com').replace(/\/$/, ''),
    };
    this.fetchFn = opts.fetchFn || ((url, init) => fetch(url, { ...(init as RequestInit), signal: AbortSignal.timeout(10_000) }) as unknown as ReturnType<FetchLike>);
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
        httpStatus: 0, kind: 'network', retryable: false, unknownOutcome: true,
      });
    }
    const json = await res.json().catch(() => null);
    if (res.status < 200 || res.status >= 300) throw classifyMetaError(res.status, json);
    return json;
  }

  async sendText(to: string, body: string): Promise<MetaSendResult> {
    const json = await this.request(`/${encodeURIComponent(this.opts.phoneNumberId)}/messages`, 'POST', buildTextPayload(to, body)) as
      { messages?: Array<{ id: string }> };
    const id = json?.messages?.[0]?.id;
    if (!id) throw new MetaApiError('Meta response missing message id', { httpStatus: 200, kind: 'unknown', retryable: false, unknownOutcome: true });
    return { metaMessageId: id, raw: json };
  }

  async sendTemplate(to: string, templateName: string, language: string, params: string[] = []): Promise<MetaSendResult> {
    const json = await this.request(
      `/${encodeURIComponent(this.opts.phoneNumberId)}/messages`, 'POST',
      buildTemplatePayload(to, templateName, language, params),
    ) as { messages?: Array<{ id: string }> };
    const id = json?.messages?.[0]?.id;
    if (!id) throw new MetaApiError('Meta response missing message id', { httpStatus: 200, kind: 'unknown', retryable: false, unknownOutcome: true });
    return { metaMessageId: id, raw: json };
  }


  private async sendPayload(payload: Record<string, unknown>): Promise<MetaSendResult> {
    const json = await this.request(`/${encodeURIComponent(this.opts.phoneNumberId)}/messages`, 'POST', payload) as
      { messages?: Array<{ id: string }> };
    const id = json?.messages?.[0]?.id;
    if (!id) throw new MetaApiError('Meta response missing message id', { httpStatus: 200, kind: 'unknown', retryable: false, unknownOutcome: true });
    return { metaMessageId: id, raw: json };
  }

  async sendMedia(to: string, kind: MediaKind, media: { link?: string; id?: string; caption?: string; filename?: string }) {
    return this.sendPayload(buildMediaPayload(to, kind, media));
  }

  async sendButtons(to: string, body: string, buttons: string[]) {
    return this.sendPayload(buildButtonsPayload(to, body, buttons));
  }

  async sendList(to: string, body: string, buttonText: string, rows: Array<{ id: string; title: string; description?: string }>) {
    return this.sendPayload(buildListPayload(to, body, buttonText, rows));
  }

  async sendCatalogue(to: string, body: string, catalogId: string, productRetailerIds: string[] = []) {
    return this.sendPayload(buildCataloguePayload(to, body, catalogId, productRetailerIds));
  }

  /** Resolve an inbound media id to a short-lived download URL + mime/size. */
  async getMediaInfo(mediaId: string): Promise<{ url: string; mimeType: string; fileSize: number | null; sha256: string | null }> {
    const json = await this.request(`/${encodeURIComponent(mediaId)}`, 'GET') as
      { url?: string; mime_type?: string; file_size?: number; sha256?: string };
    if (!json?.url) throw new MetaApiError('Meta media response missing url', { httpStatus: 200, kind: 'unknown', retryable: true });
    return { url: json.url, mimeType: json.mime_type || 'application/octet-stream', fileSize: json.file_size ?? null, sha256: json.sha256 ?? null };
  }

  /**
   * Download inbound media bytes (URL from getMediaInfo, Bearer required
   * by Meta). Host-allowlisted before the token is attached, and the
   * body is size-capped (content-length pre-check + post-read check;
   * FetchLike has no streaming body, so the cap is enforced on the
   * buffered bytes as a hard reject, never stored).
   */
  async downloadMedia(url: string, opts: { maxBytes?: number } = {}): Promise<{ bytes: Uint8Array; contentType: string | null }> {
    if (!isAllowedMediaDownloadUrl(url, this.opts.baseUrl)) {
      throw new MetaApiError('Refusing to download media from a non-Meta host', {
        httpStatus: 0, kind: 'bad_request', retryable: false,
      });
    }
    const maxBytes = opts.maxBytes ?? 32 * 1024 * 1024;
    type MediaRes = { status: number; json: () => Promise<unknown>; arrayBuffer?: () => Promise<ArrayBuffer>; headers?: { get?: (n: string) => string | null } };
    let res: MediaRes;
    // WA-Q7: never let fetch follow redirects blindly with the Bearer
    // token attached. Follow manually (max 5), re-validating every hop
    // against the same host allowlist before the token is sent again.
    let currentUrl = url;
    for (let hop = 0; ; hop++) {
      if (!isAllowedMediaDownloadUrl(currentUrl, this.opts.baseUrl)) {
        throw new MetaApiError('Refusing to download media from a non-Meta host', {
          httpStatus: 0, kind: 'bad_request', retryable: false,
        });
      }
      try {
        res = await this.fetchFn(currentUrl, {
          method: 'GET', redirect: 'manual',
          headers: { authorization: `Bearer ${this.opts.accessToken}` },
        }) as MediaRes;
      } catch (e) {
        throw new MetaApiError(e instanceof Error ? e.message : 'Network error downloading media', {
          httpStatus: 0, kind: 'network', retryable: true,
        });
      }
      if (![301, 302, 303, 307, 308].includes(res.status)) break;
      const location = res.headers?.get?.('location');
      if (!location || hop >= 5) {
        throw new MetaApiError('Media download redirect loop or missing Location', {
          httpStatus: res.status, kind: 'bad_request', retryable: false,
        });
      }
      currentUrl = new URL(location, currentUrl).toString();
    }
    if (res.status < 200 || res.status >= 300) throw classifyMetaError(res.status, await res.json().catch(() => null));
    const declaredLength = Number(res.headers?.get?.('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      throw new MetaApiError(`Media download is ${declaredLength} bytes; limit is ${maxBytes} bytes`, {
        httpStatus: 200, kind: 'bad_request', retryable: false,
      });
    }
    if (!res.arrayBuffer) throw new MetaApiError('Fetch implementation cannot read binary body', { httpStatus: 200, kind: 'unknown', retryable: false });
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > maxBytes) {
      throw new MetaApiError(`Media download is ${bytes.length} bytes; limit is ${maxBytes} bytes`, {
        httpStatus: 200, kind: 'bad_request', retryable: false,
      });
    }
    return { bytes, contentType: res.headers?.get?.('content-type') ?? null };
  }


  // ---- Stage 4: Meta Catalog API (batch items) ----
  /** POST /{catalog-id}/batch with item requests. Returns batch handles. */
  async pushCatalogItems(catalogId: string, requests: CatalogItemRequest[]): Promise<{ handles: string[]; raw: unknown }> {
    const json = await this.request(`/${encodeURIComponent(catalogId)}/batch`, 'POST', {
      requests: requests.map((r) => ({
        method: r.method, retailer_id: r.retailerId, data: r.data,
      })),
    }) as { handles?: string[] };
    return { handles: json?.handles || [], raw: json };
  }

  /** GET /{catalog-id}/products — items currently on Meta (for pull/sync status). */
  async listCatalogItems(catalogId: string, limit = 200): Promise<Array<{ retailerId: string; name: string | null; availability: string | null; price: string | null }>> {
    const json = await this.request(
      `/${encodeURIComponent(catalogId)}/products?fields=retailer_id,name,availability,price&limit=${limit}`, 'GET',
    ) as { data?: Array<Record<string, unknown>> };
    return (json?.data || []).map((d) => ({
      retailerId: String(d.retailer_id || ''),
      name: d.name ? String(d.name) : null,
      availability: d.availability ? String(d.availability) : null,
      price: d.price ? String(d.price) : null,
    })).filter((d) => d.retailerId);
  }

  /** GET /{catalog-id}/check_batch_request_status?handle=... */
  async catalogBatchStatus(catalogId: string, handle: string): Promise<{ status: string; errors: string[]; raw: unknown }> {
    const json = await this.request(
      `/${encodeURIComponent(catalogId)}/check_batch_request_status?handle=${encodeURIComponent(handle)}`, 'GET',
    ) as { data?: Array<Record<string, unknown>> };
    const first = json?.data?.[0] || {};
    const errors = ((first.errors as Array<Record<string, unknown>> | undefined) || [])
      .map((e) => String(e.message || e.error_message || 'catalog item error'));
    return { status: String(first.status || 'unknown'), errors, raw: json };
  }

  // ---- Stage 4: resumable upload (Graph upload sessions) ----
  /** POST /{app-id}/uploads?file_length&file_type&file_name -> upload session id. */
  async createUploadSession(appId: string, input: { fileLength: number; fileType: string; fileName: string }): Promise<string> {
    const q = new URLSearchParams({
      file_length: String(input.fileLength), file_type: input.fileType, file_name: input.fileName,
    });
    const json = await this.request(`/${encodeURIComponent(appId)}/uploads?${q.toString()}`, 'POST', {}) as { id?: string };
    if (!json?.id) throw new MetaApiError('Upload session response missing id', { httpStatus: 200, kind: 'unknown', retryable: true });
    return json.id;
  }

  /** POST /{upload-session-id} with file_offset header + raw bytes. Returns next offset or final handle. */
  async uploadChunk(sessionId: string, offset: number, bytes: Uint8Array): Promise<{ fileOffset: number | null; handle: string | null }> {
    // WA-A21: session ids are Meta-issued 'upload:<id>'; validate the
    // shape instead of interpolating an arbitrary string into the path
    // (encoding the colon breaks the Graph upload protocol).
    if (!/^[A-Za-z0-9:_-]{3,200}$/.test(sessionId)) {
      throw new MetaApiError('Invalid upload session id', { httpStatus: 400, kind: 'bad_request', retryable: false });
    }
    let res: { status: number; json: () => Promise<unknown> };
    try {
      res = await this.fetchFn(`${this.opts.baseUrl}/${this.opts.graphVersion}/${sessionId}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.opts.accessToken}`,
          file_offset: String(offset),
          'content-type': 'application/octet-stream',
        },
        body: bytes,
      });
    } catch (e) {
      throw new MetaApiError(e instanceof Error ? e.message : 'Network error uploading chunk', {
        httpStatus: 0, kind: 'network', retryable: true,
      });
    }
    const json = await res.json().catch(() => null) as { file_offset?: number; h?: string } | null;
    if (res.status < 200 || res.status >= 300) throw classifyMetaError(res.status, json);
    return { fileOffset: typeof json?.file_offset === 'number' ? json.file_offset : null, handle: json?.h || null };
  }

  /** Full resumable upload: session + chunks until Meta returns the file handle (h:...). */
  async uploadResumable(appId: string, bytes: Uint8Array, mimeType: string, fileName: string,
    chunkSize = 1024 * 1024): Promise<{ handle: string; chunks: number }> {
    const sessionId = await this.createUploadSession(appId, { fileLength: bytes.length, fileType: mimeType, fileName });
    let offset = 0; let chunks = 0;
    while (offset < bytes.length) {
      const slice = bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize));
      const r = await this.uploadChunk(sessionId, offset, slice);
      chunks += 1;
      if (r.handle) return { handle: r.handle, chunks };
      // Meta may report a different next offset (resume); trust it, but never go backwards forever.
      const next = r.fileOffset !== null && r.fileOffset > offset ? r.fileOffset : offset + slice.length;
      offset = next;
      if (chunks > 10_000) throw new MetaApiError('Resumable upload did not finish', { httpStatus: 200, kind: 'unknown', retryable: true });
    }
    // Final empty-offset call to fetch the handle if Meta did not return it with the last chunk.
    const fin = await this.uploadChunk(sessionId, offset, new Uint8Array(0));
    if (fin.handle) return { handle: fin.handle, chunks };
    throw new MetaApiError('Resumable upload finished without a file handle', { httpStatus: 200, kind: 'unknown', retryable: true });
  }

  /**
   * WhatsApp media upload: POST /{phone-number-id}/media (multipart).
   * Returns the media id usable in sendMedia. Multipart body built manually
   * so no runtime dependency is needed.
   */
  async uploadWhatsAppMedia(bytes: Uint8Array, mimeType: string, fileName: string): Promise<{ mediaId: string }> {
    const boundary = `----akspira${Date.now().toString(36)}`;
    const enc = new TextEncoder();
    const head = enc.encode(
      `--${boundary}
Content-Disposition: form-data; name="messaging_product"

whatsapp
`
      + `--${boundary}
Content-Disposition: form-data; name="type"

${mimeType}
`
      + `--${boundary}
Content-Disposition: form-data; name="file"; filename="${fileName.replace(/["\r\n]/g, '')}"
`
      + `Content-Type: ${mimeType}

`);
    const tail = enc.encode(`
--${boundary}--
`);
    const body = new Uint8Array(head.length + bytes.length + tail.length);
    body.set(head, 0); body.set(bytes, head.length); body.set(tail, head.length + bytes.length);
    let res: { status: number; json: () => Promise<unknown> };
    try {
      res = await this.fetchFn(`${this.opts.baseUrl}/${this.opts.graphVersion}/${encodeURIComponent(this.opts.phoneNumberId)}/media`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.opts.accessToken}`,
          'content-type': `multipart/form-data; boundary=${boundary}`,
        },
        body,
      });
    } catch (e) {
      throw new MetaApiError(e instanceof Error ? e.message : 'Network error uploading media', {
        httpStatus: 0, kind: 'network', retryable: true,
      });
    }
    const json = await res.json().catch(() => null) as { id?: string } | null;
    if (res.status < 200 || res.status >= 300) throw classifyMetaError(res.status, json);
    if (!json?.id) throw new MetaApiError('Media upload response missing id', { httpStatus: 200, kind: 'unknown', retryable: true });
    return { mediaId: json.id };
  }

  private requireWaba(): string {
    if (!this.opts.wabaId) throw new MetaApiError('WABA id not configured for this project', { httpStatus: 400, kind: 'bad_request', retryable: false });
    return this.opts.wabaId;
  }

  async listTemplates(limit = 100): Promise<MetaTemplate[]> {
    const wabaId = this.requireWaba();
    // WA-A21: page through Meta's cursor instead of silently capping
    // sync at the first page (templates beyond page 1 never synced).
    const out: MetaTemplate[] = [];
    let after: string | null = null;
    for (let page = 0; page < 20; page++) {
      const json = await this.request(
        `/${encodeURIComponent(wabaId)}/message_templates?limit=${limit}`
        + (after ? `&after=${encodeURIComponent(after)}` : ''), 'GET') as
        { data?: Array<Record<string, unknown>>;
          paging?: { cursors?: { after?: string }; next?: string } };
      const data = json?.data || [];
      out.push(...data.map((t) => mapMetaTemplate(t)));
      after = json?.paging?.next ? (json.paging.cursors?.after || null) : null;
      if (!after || data.length === 0) break;
    }
    return out;
  }

  async createTemplate(input: { name: string; category: string; language: string; body: string }): Promise<{ id: string | null; status: string }> {
    const wabaId = this.requireWaba();
    const json = await this.request(`/${encodeURIComponent(wabaId)}/message_templates`, 'POST', {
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
// 'unknown' (WA-A6) ranks below sent so a later delivered/read/failed
// callback reconciles it; 'mock' (WA-A2) never transitions via webhook.
const STATUS_RANK: Record<string, number> = { mock: -1, unknown: 0, queued: 0, sent: 1, delivered: 2, read: 3, failed: 4 };
export function applyMessageStatus(
  msg: { status: string; errorCode?: string | null; errorMessage?: string | null },
  status: string,
  errors?: Array<{ code?: number; title?: string; message?: string }>,
): boolean {
  const next = (status || '').toLowerCase();
  if (!(next in STATUS_RANK) || msg.status === 'mock') return false;
  if (msg.status === 'failed' && next !== 'failed') return false;
  // A delivered/read message cannot later become failed: that callback is
  // out-of-order or a replay and must not downgrade a proven delivery.
  if (next === 'failed' && (STATUS_RANK[msg.status] ?? 0) >= STATUS_RANK.delivered) return false;
  if (next !== 'failed' && (STATUS_RANK[next] ?? 0) < (STATUS_RANK[msg.status] ?? 0)) return false;
  const changed = msg.status !== next;
  msg.status = next;
  if (next === 'failed' && errors?.length) {
    msg.errorCode = errors[0].code != null ? String(errors[0].code) : null;
    msg.errorMessage = errors[0].message || errors[0].title || null;
  }
  return changed;
}

export interface CatalogItemRequest {
  method: 'UPDATE' | 'DELETE';
  retailerId: string;
  data: Record<string, unknown>;
}

/** Build one Meta Catalog batch UPDATE request from a local product shape. Pure + tested. */
export function buildCatalogItemRequest(p: {
  retailerId: string; name: string; description: string; pricePaise: number;
  currency: string; imageUrl: string | null; availability: string; active: boolean;
}): CatalogItemRequest {
  if (!p.active) return { method: 'DELETE', retailerId: p.retailerId, data: {} };
  return {
    method: 'UPDATE',
    retailerId: p.retailerId,
    data: {
      name: p.name,
      description: p.description || p.name,
      price: p.pricePaise, // Meta catalog price is in minor units (paise for INR)
      currency: p.currency || 'INR',
      availability: p.availability === 'out of stock' ? 'out of stock' : 'in stock',
      ...(p.imageUrl ? { image_url: p.imageUrl } : {}),
    },
  };
}
