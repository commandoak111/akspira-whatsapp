/** Wave3 release identity, surfaced on /health + /ready. Keep in sync with package.json. */
export const APP_VERSION = '0.6.0';
export const APP_STAGE = 5;

export interface AppConfig {
  port: number;
  nodeEnv: string;
  /**
   * Flow simulator availability. In production it runs as a dry-run
   * (no sends, no writes); outside production it records test messages
   * like a real inbound. ALLOW_FLOW_SIMULATE=false disables it anywhere.
   */
  allowFlowSimulate: boolean;
  jwtSecret: string;
  webhookVerifyToken: string;
  metaAppSecret: string;
  databaseUrl: string | null;
  redisUrl: string | null;
  /**
   * WA-A1 interim single-consumer constraint: 'api' processes must NOT
   * register BullMQ workers when REDIS_URL is set (the separate 'worker'
   * process is the only queue consumer); 'all' is single-process dev/test
   * only. Deploy exactly ONE api instance + ONE worker until the store
   * is a row repository — each process holds a full in-memory copy.
   */
  processRole: 'api' | 'worker' | 'all';
  /** Stage 2 Meta Cloud API. Null token => mock send (default, safe). */
  metaAccessToken: string | null;
  /**
   * Wave2 security: the ONLY phoneNumberId the env META_ACCESS_TOKEN may be
   * used for (platform-owned number). A tenant typing any other
   * phoneNumberId into their project never gets the env token; projects
   * without their own encrypted token stay in mock mode. Null = env token
   * is never used as a fallback.
   */
  metaPlatformPhoneNumberId: string | null;
  /** Optional WABA binding for the env token; when set it must also match. */
  metaPlatformWabaId: string | null;
  /** Trust X-Forwarded-For for rate-limit IP (only behind a known proxy). */
  trustProxy: boolean;
  /**
   * Number of trusted proxy hops in front of the API (TRUST_PROXY=true => 1,
   * TRUST_PROXY=2 => 2, unset/false => 0). Client IP is taken that many
   * entries from the END of X-Forwarded-For (entries a client spoofs sit at
   * the start and are ignored). Render alone = 1; Cloudflare + Render = 2.
   */
  trustProxyHops: number;
  /** General API rate limit per IP and per authenticated user, per minute. 0 = disabled (load tests only). */
  rateLimitPerMinute: number;
  /** Stricter per-IP limit for /auth/* POSTs, per minute. 0 = disabled. */
  authRateLimitPerMinute: number;
  /** Route-specific body cap for media upload routes (base64 JSON). */
  mediaMaxBodyBytes: number;
  /** Idempotency-Key replay window + stored-record bound (Wave3 BUG-8). */
  idempotencyTtlMs: number;
  idempotencyMaxRecords: number;
  metaGraphVersion: string;
  metaApiBaseUrl: string;
  /** Key material for AES-256-GCM token encryption at rest. */
  tokenEncryptionKey: string | null;
  /** Dev mode: password-reset endpoint returns the token (no email sender yet). NEVER enable in prod. */
  devMode: boolean;
  /** Broadcast pacing: max campaign messages per minute per tenant. */
  broadcastRatePerMinute: number;
  /** Stage 3 embedded signup: Meta app id + config id (public identifiers, not secrets). */
  metaAppId: string | null;
  metaEmbeddedSignupConfigId: string | null;
  /** Public base URL of this API, used to build the webhook callback URL shown in onboarding. */
  publicBaseUrl: string | null;
  appBaseUrl: string | null;
  /** Stage 4 hardening: CORS allowlist (comma-separated origins). Empty = allow any (dev only). */
  corsOrigins: string[];
  /** Max JSON request body bytes (413 beyond this). */
  maxBodyBytes: number;
  /** Webhook events older than this are ignored as replays. 0 = disabled. */
  webhookMaxEventAgeSeconds: number;
  /** Email provider: console|none (mock defaults) | http/resend | ses | smtp. Live only when env-configured. */
  emailProvider: string;
  emailFrom: string | null;
  /**
   * Meta per-message rates. Canonical unit is MILLI-paise (1/1000 paise)
   * because researched India rates are fractional paise (marketing 86.31p,
   * utility/auth/service 11.5p, ex-GST; docs/overnight-research-competitors
   * -2026-12-28.md). messageRatesPaise is the integer-paise amount actually
   * debited per message = round(milli/1000) (86p / 12p) so preview totals
   * always equal wallet debits. GST (18%) is NOT included in the debit yet
   * — see metaGstRatePercent; Karuna must decide GST recovery + verify the
   * rate card before META_RATES_VERIFIED=true.
   */
  messageRatesMilliPaise: Record<'service' | 'utility' | 'marketing' | 'authentication', number>;
  messageRatesPaise: Record<'service' | 'utility' | 'marketing' | 'authentication', number>;
  /** GST % Meta adds on top of the ex-GST rates above (India). */
  metaGstRatePercent: number;
  /** Free service replies per project/number per calendar month (IST). */
  freeServiceMessagesPerMonth: number;
  /** True only after owner verifies rates vs current Meta pricing. Default false. */
  metaRatesVerified: boolean;
  /**
   * GST recovery mode (BILLING_GST_MODE). Default 'invoice_only' (SAFE):
   * wallet debits the ex-GST whole-paise rate and GST appears only as an
   * invoice breakup. 'wallet' debits rate+GST per message. Owner/CA must
   * confirm treatment before switching; invalid values fall back to
   * invoice_only and fail the production guard.
   */
  gstMode: 'invoice_only' | 'wallet';
  /** Per-message wallet debit (whole paise) after GST mode is applied. */
  walletDebitRatesPaise: Record<'service' | 'utility' | 'marketing' | 'authentication', number>;
  /** Invoice seller identity (GSTIN unset = document is NOT a tax invoice). */
  invoiceSellerName: string;
  invoiceSellerGstin: string | null;
  invoiceSellerStateCode: string | null;
  /** How invoice GST splits when place of supply is not captured per buyer. */
  invoiceGstSplit: 'undetermined' | 'cgst_sgst' | 'igst';
  /** Slice 3 billing. */
  trialDays: number;
  lowBalanceThresholdPaise: number;
  /** Emails allowed to approve manual payments / assign plans / suspend (Akspira owner). */
  platformAdminEmails: string[];
  /** One-time owner claim code (env) to register a platform-admin email. Null = claim disabled. */
  platformOwnerClaimCode: string | null;
  /** WA-A11: claim-code expiry (epoch ms). Null = no expiry configured (boot warning in prod). */
  platformOwnerClaimExpiresAt: number | null;
  /** HMAC secret for payment-provider webhooks. Null = webhook endpoint disabled. */
  paymentWebhookSecret: string | null;
  /** Slice 3 storage/email adapters (mock-safe defaults). */
  storageProvider: string; // memory | s3 | r2 (r2 = s3 adapter + R2 endpoint)
  s3Bucket: string | null; s3Region: string; s3Endpoint: string | null;
  s3AccessKeyId: string | null; s3SecretAccessKey: string | null;
  s3SessionToken: string | null;
  emailApiKey: string | null; emailApiBaseUrl: string | null;
  sesRegion: string; sesAccessKeyId: string | null; sesSecretAccessKey: string | null;
  smtpHost: string | null; smtpPort: number; smtpSecure: boolean;
  smtpUser: string | null; smtpPass: string | null;
  smtpStartTls: 'auto' | 'required' | 'off'; smtpTimeoutMs: number; smtpAllowInsecureAuth: boolean;
}


/** Researched India defaults (milli-paise, ex-GST). NOT verified — see above. */
export const DEFAULT_RATES_MILLI_PAISE = {
  service: 11_500, utility: 11_500, marketing: 86_310, authentication: 11_500,
} as const;

/** NODE_ENV is case/space-insensitive: 'Production' must never bypass prod guards. */
export function normalizeNodeEnv(raw: string | undefined): string {
  return (raw || '').trim().toLowerCase() || 'development';
}
export function isProductionEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return normalizeNodeEnv(env.NODE_ENV) === 'production';
}

/** Parse a bounded numeric env var; invalid/NaN/Infinity fall back, never NaN. */
export function numEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function loadRates(env: NodeJS.ProcessEnv) {
  const milli = (name: string, paiseName: string, fallback: number): number => {
    // NaN guard: 'banana'/'' rates previously propagated NaN into wallet
    // debits and billing maths. Invalid values fall back to the researched
    // default (and fail the production guard — see below); valid values are
    // clamped to a sane per-message ceiling (Rs.100/message in milli-paise).
    if (env[name] !== undefined && env[name]!.trim() !== '') {
      return numEnv(env[name], fallback, 0, 10_000_000);
    }
    if (env[paiseName] !== undefined && env[paiseName]!.trim() !== '') {
      return numEnv(env[paiseName], fallback / 1000, 0, 10_000) * 1000;
    }
    return fallback;
  };
  const messageRatesMilliPaise = {
    service: milli('META_RATE_SERVICE_MILLI_PAISE', 'META_RATE_SERVICE_PAISE', DEFAULT_RATES_MILLI_PAISE.service),
    utility: milli('META_RATE_UTILITY_MILLI_PAISE', 'META_RATE_UTILITY_PAISE', DEFAULT_RATES_MILLI_PAISE.utility),
    marketing: milli('META_RATE_MARKETING_MILLI_PAISE', 'META_RATE_MARKETING_PAISE', DEFAULT_RATES_MILLI_PAISE.marketing),
    authentication: milli('META_RATE_AUTHENTICATION_MILLI_PAISE', 'META_RATE_AUTHENTICATION_PAISE', DEFAULT_RATES_MILLI_PAISE.authentication),
  };
  const roundPaise = (m: number) => (Number.isFinite(m) ? Math.round(m / 1000) : NaN);
  return {
    messageRatesMilliPaise,
    messageRatesPaise: {
      service: roundPaise(messageRatesMilliPaise.service),
      utility: roundPaise(messageRatesMilliPaise.utility),
      marketing: roundPaise(messageRatesMilliPaise.marketing),
      authentication: roundPaise(messageRatesMilliPaise.authentication),
    },
    metaGstRatePercent: numEnv(env.META_GST_RATE_PERCENT, 18, 0, 100),
    freeServiceMessagesPerMonth: intEnv(env.META_FREE_SERVICE_PER_MONTH, 1000, 0, 1_000_000),
  };
}

/** BILLING_GST_MODE parse: only exact 'wallet' opts in; anything else is the safe default. */
export function parseGstMode(raw: string | undefined): 'invoice_only' | 'wallet' {
  return (raw || '').trim().toLowerCase() === 'wallet' ? 'wallet' : 'invoice_only';
}

/** Whole-paise debit per category for a GST mode (invoice_only = ex-GST rate unchanged). */
export function walletDebitRates(
  ratesPaise: Record<'service' | 'utility' | 'marketing' | 'authentication', number>,
  gstMode: 'invoice_only' | 'wallet', gstRatePercent: number,
) {
  const f = gstMode === 'wallet' ? 1 + Math.max(0, gstRatePercent) / 100 : 1;
  return {
    service: Math.round(ratesPaise.service * f),
    utility: Math.round(ratesPaise.utility * f),
    marketing: Math.round(ratesPaise.marketing * f),
    authentication: Math.round(ratesPaise.authentication * f),
  };
}

/** Parse a bounded integer env var; invalid values fall back, never NaN. */
export function intEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/** TRUST_PROXY: 'true' => 1 hop, a positive integer => that many hops, else 0. */
export function parseTrustProxyHops(raw: string | undefined): number {
  if (!raw) return 0;
  const v = raw.trim().toLowerCase();
  if (v === 'true') return 1;
  if (v === 'false' || v === '0') return 0;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 10 ? n : 0;
}

/**
 * Normalise a secret copied into a hosting dashboard (Render etc.):
 * trim surrounding whitespace/newlines and one pair of surrounding
 * quotes. Copy-paste from docs/terminals commonly adds these, which
 * silently breaks exact-match checks (Meta webhook verify 403) while
 * the value looks correct in the dashboard.
 */
export function normalizeSecret(raw: string | undefined): string {
  let v = (raw ?? '').trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    v = v.slice(1, -1).trim();
  }
  return v;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = normalizeNodeEnv(env.NODE_ENV);
  const rates = loadRates(env);
  return {
    port: intEnv(env.PORT, 4174, 1, 65_535),
    nodeEnv,
    allowFlowSimulate: env.ALLOW_FLOW_SIMULATE !== 'false',
    jwtSecret: normalizeSecret(env.JWT_SECRET) || 'dev-only-change-me',
    webhookVerifyToken: normalizeSecret(env.WEBHOOK_VERIFY_TOKEN) || 'dev-only-verify-token',
    metaAppSecret: normalizeSecret(env.META_APP_SECRET) || 'dev-only-app-secret',
    databaseUrl: env.DATABASE_URL || null,
    redisUrl: env.REDIS_URL || null,
    processRole: (['api', 'worker'].includes((env.PROCESS_ROLE || '').trim().toLowerCase())
      ? (env.PROCESS_ROLE as string).trim().toLowerCase() : 'all') as AppConfig['processRole'],
    metaAccessToken: env.META_ACCESS_TOKEN || null,
    metaPlatformPhoneNumberId: env.META_PLATFORM_PHONE_NUMBER_ID || null,
    metaPlatformWabaId: env.META_PLATFORM_WABA_ID || null,
    trustProxy: parseTrustProxyHops(env.TRUST_PROXY) > 0,
    trustProxyHops: parseTrustProxyHops(env.TRUST_PROXY),
    rateLimitPerMinute: intEnv(env.RATE_LIMIT_PER_MINUTE, 3000, 0, 1_000_000),
    authRateLimitPerMinute: intEnv(env.AUTH_RATE_LIMIT_PER_MINUTE, 120, 0, 100_000),
    mediaMaxBodyBytes: intEnv(env.MEDIA_MAX_BODY_BYTES, 24 * 1024 * 1024, 1024, 64 * 1024 * 1024),
    idempotencyTtlMs: intEnv(env.IDEMPOTENCY_TTL_HOURS, 24, 1, 24 * 30) * 60 * 60 * 1000,
    idempotencyMaxRecords: intEnv(env.IDEMPOTENCY_MAX_RECORDS, 10_000, 10, 1_000_000),
    metaGraphVersion: env.META_GRAPH_VERSION || 'v25.0',
    metaApiBaseUrl: env.META_API_BASE_URL || 'https://graph.facebook.com',
    tokenEncryptionKey: normalizeSecret(env.TOKEN_ENCRYPTION_KEY) || null,
    devMode: env.DEV_MODE === 'true',
    broadcastRatePerMinute: intEnv(env.BROADCAST_RATE_PER_MINUTE, 60, 1, 100_000),
    metaAppId: env.META_APP_ID || null,
    metaEmbeddedSignupConfigId: env.META_EMBEDDED_SIGNUP_CONFIG_ID || null,
    publicBaseUrl: env.PUBLIC_BASE_URL || null,
    // UI origin for reset/invite links; defaults to first CORS origin (Pages).
    appBaseUrl: env.APP_BASE_URL || (env.CORS_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean)[0] || null,
    corsOrigins: (env.CORS_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean),
    maxBodyBytes: intEnv(env.MAX_BODY_BYTES, 1_000_000, 1024, 16 * 1024 * 1024),
    webhookMaxEventAgeSeconds: intEnv(env.WEBHOOK_MAX_EVENT_AGE_SECONDS, 7 * 24 * 3600, 0, 365 * 24 * 3600),
    emailProvider: (env.EMAIL_PROVIDER || 'console').toLowerCase(),
    emailFrom: env.EMAIL_FROM || null,
    ...rates,
    metaRatesVerified: env.META_RATES_VERIFIED === 'true',
    gstMode: parseGstMode(env.BILLING_GST_MODE),
    walletDebitRatesPaise: walletDebitRates(
      rates.messageRatesPaise, parseGstMode(env.BILLING_GST_MODE), rates.metaGstRatePercent),
    invoiceSellerName: (env.INVOICE_SELLER_NAME || 'Akspira').trim() || 'Akspira',
    invoiceSellerGstin: (env.INVOICE_SELLER_GSTIN || '').trim().toUpperCase() || null,
    invoiceSellerStateCode: (env.INVOICE_SELLER_STATE_CODE || '').trim() || null,
    invoiceGstSplit: (['cgst_sgst', 'igst'].includes((env.INVOICE_GST_SPLIT || '').trim().toLowerCase())
      ? (env.INVOICE_GST_SPLIT as string).trim().toLowerCase()
      : 'undetermined') as AppConfig['invoiceGstSplit'],
    trialDays: intEnv(env.TRIAL_DAYS, 14, 0, 3650),
    lowBalanceThresholdPaise: intEnv(env.LOW_BALANCE_THRESHOLD_PAISE, 20_000, 0, 1_000_000_000),
    platformAdminEmails: (env.PLATFORM_ADMIN_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean),
    platformOwnerClaimCode: normalizeSecret(env.PLATFORM_OWNER_CLAIM_CODE) || null,
    platformOwnerClaimExpiresAt: (() => {
      const raw = (env.PLATFORM_OWNER_CLAIM_EXPIRES_AT || '').trim();
      if (!raw) return null;
      const t = Date.parse(raw);
      return Number.isFinite(t) ? t : null;
    })(),
    paymentWebhookSecret: normalizeSecret(env.PAYMENT_WEBHOOK_SECRET) || null,
    storageProvider: (env.STORAGE_PROVIDER || 'memory').toLowerCase(),
    s3Bucket: env.S3_BUCKET || null,
    // R2 signs with region 'auto'; default to it when an R2 endpoint is set
    // and no explicit region was given (ap-south-1 would fail R2 SigV4).
    s3Region: env.S3_REGION
      || ((env.S3_ENDPOINT || '').includes('r2.cloudflarestorage.com') ? 'auto' : 'ap-south-1'),
    s3Endpoint: env.S3_ENDPOINT || null,
    s3AccessKeyId: env.S3_ACCESS_KEY_ID || null,
    s3SecretAccessKey: env.S3_SECRET_ACCESS_KEY || null,
    s3SessionToken: env.S3_SESSION_TOKEN || null,
    emailApiKey: env.EMAIL_API_KEY || null,
    emailApiBaseUrl: env.EMAIL_API_BASE_URL || null,
    sesRegion: env.SES_REGION || env.S3_REGION || 'ap-south-1',
    sesAccessKeyId: env.SES_ACCESS_KEY_ID || null,
    sesSecretAccessKey: env.SES_SECRET_ACCESS_KEY || null,
    smtpHost: env.SMTP_HOST || null,
    smtpPort: intEnv(env.SMTP_PORT, env.SMTP_SECURE === 'true' ? 465 : 587, 1, 65535),
    smtpSecure: env.SMTP_SECURE === 'true',
    smtpUser: env.SMTP_USER || null,
    smtpPass: env.SMTP_PASS || null,
    smtpStartTls: (['auto', 'off'].includes((env.SMTP_STARTTLS || '').trim().toLowerCase())
      ? (env.SMTP_STARTTLS as string).trim().toLowerCase()
      : 'required') as AppConfig['smtpStartTls'],
    smtpTimeoutMs: intEnv(env.SMTP_TIMEOUT_MS, 15_000, 1000, 120_000),
    smtpAllowInsecureAuth: env.SMTP_ALLOW_INSECURE_AUTH === 'true',
  };
}

const DEV_DEFAULTS = new Set(['dev-only-change-me', 'dev-only-verify-token', 'dev-only-app-secret']);

/**
 * Stage 5 deploy guard: in production, refuse to boot with dev-default or
 * missing secrets, demo seeding, dev mode, or in-memory store/queue.
 * Returns a list of problems (empty = safe to boot). Pure + unit-tested.
 */
export function productionConfigProblems(env: NodeJS.ProcessEnv = process.env): string[] {
  if (!isProductionEnv(env)) return [];
  const problems: string[] = [];
  const need = (name: string, minLen = 1) => {
    const v = normalizeSecret(env[name]);
    if (!v || DEV_DEFAULTS.has(v) || v.startsWith('CHANGE_ME')) problems.push(`${name} is missing or still a placeholder`);
    else if (v.length < minLen) problems.push(`${name} must be at least ${minLen} characters`);
  };
  need('JWT_SECRET', 32);
  need('WEBHOOK_VERIFY_TOKEN', 16);
  need('META_APP_SECRET', 16);
  need('TOKEN_ENCRYPTION_KEY', 16);
  need('DATABASE_URL');
  need('REDIS_URL');
  need('META_APP_ID');
  need('META_EMBEDDED_SIGNUP_CONFIG_ID');
  if (!env.PUBLIC_BASE_URL?.startsWith('https://')) problems.push('PUBLIC_BASE_URL must be an https:// URL (Meta webhook)');
  if (!env.CORS_ORIGINS?.trim()) problems.push('CORS_ORIGINS must list the web origin (empty = allow any)');
  if (env.SEED_DEMO !== 'false') problems.push('SEED_DEMO must be explicitly "false" in production');
  if (env.DEV_MODE === 'true') problems.push('DEV_MODE must not be true in production');
  if (!(env.PLATFORM_ADMIN_EMAILS || '').trim()) problems.push('PLATFORM_ADMIN_EMAILS must list the Akspira owner email (manual payment approval)');
  // WA-A1 interim: with Redis, exactly one queue consumer. Entrypoints
  // default main->api / worker->worker; an explicit PROCESS_ROLE=all in
  // production would make API + worker both consume BullMQ jobs against
  // separate in-memory store copies (double debit/send risk).
  const role = (env.PROCESS_ROLE || '').trim().toLowerCase();
  if (role && !['api', 'worker', 'all'].includes(role)) problems.push('PROCESS_ROLE must be api, worker or all');
  if (role === 'all' && env.REDIS_URL) problems.push('PROCESS_ROLE=all must not be used in production with REDIS_URL: run one api (PROCESS_ROLE=api) + one worker (PROCESS_ROLE=worker) so only the worker consumes queues');
  // WA-A11: a claim code left set forever is a standing root-registration
  // credential. Expiry is enforced when configured (missing expiry only
  // warns at boot via AuthService, so an existing deployment is not
  // bricked); a malformed expiry must fail loudly, never silently never-expire.
  const claimExp = (env.PLATFORM_OWNER_CLAIM_EXPIRES_AT || '').trim();
  if (claimExp && !Number.isFinite(Date.parse(claimExp))) {
    problems.push('PLATFORM_OWNER_CLAIM_EXPIRES_AT must be an ISO date/time');
  }
  if (env.RATE_LIMIT_PER_MINUTE !== undefined && intEnv(env.RATE_LIMIT_PER_MINUTE, 3000, 0, 1_000_000) === 0) problems.push('RATE_LIMIT_PER_MINUTE must not be 0 (disabled) in production');
  if (env.AUTH_RATE_LIMIT_PER_MINUTE !== undefined && intEnv(env.AUTH_RATE_LIMIT_PER_MINUTE, 120, 0, 100_000) === 0) problems.push('AUTH_RATE_LIMIT_PER_MINUTE must not be 0 (disabled) in production');
  if (env.TRUST_PROXY !== undefined && env.TRUST_PROXY.trim() !== '' && parseTrustProxyHops(env.TRUST_PROXY) === 0
    && !['false', '0'].includes(env.TRUST_PROXY.trim().toLowerCase())) problems.push('TRUST_PROXY must be true, false, or a positive hop count (1 = Caddy only, 2 = Cloudflare + Caddy)');
  // Numeric envs: loadConfig falls back/clamps so nothing is ever NaN at
  // runtime, but in production a typo'd number must FAIL boot loudly
  // instead of silently running on a default rate/limit/port.
  const numericEnvs: Array<[string, number, number]> = [
    ['PORT', 1, 65_535], ['RATE_LIMIT_PER_MINUTE', 0, 1_000_000],
    ['AUTH_RATE_LIMIT_PER_MINUTE', 0, 100_000], ['MEDIA_MAX_BODY_BYTES', 1024, 64 * 1024 * 1024],
    ['MAX_BODY_BYTES', 1024, 16 * 1024 * 1024], ['IDEMPOTENCY_TTL_HOURS', 1, 24 * 30],
    ['IDEMPOTENCY_MAX_RECORDS', 10, 1_000_000], ['BROADCAST_RATE_PER_MINUTE', 1, 100_000],
    ['WEBHOOK_MAX_EVENT_AGE_SECONDS', 0, 365 * 24 * 3600], ['TRIAL_DAYS', 0, 3650],
    ['LOW_BALANCE_THRESHOLD_PAISE', 0, 1_000_000_000], ['META_GST_RATE_PERCENT', 0, 100],
    ['META_FREE_SERVICE_PER_MONTH', 0, 1_000_000], ['SMTP_PORT', 1, 65_535],
    ['SMTP_TIMEOUT_MS', 1000, 120_000],
    ...(['SERVICE', 'UTILITY', 'MARKETING', 'AUTHENTICATION'] as const).flatMap((c): Array<[string, number, number]> => [
      [`META_RATE_${c}_MILLI_PAISE`, 0, 10_000_000], [`META_RATE_${c}_PAISE`, 0, 10_000],
    ]),
  ];
  for (const [name, min, max] of numericEnvs) {
    const raw = env[name];
    if (raw === undefined || raw.trim() === '') continue;
    const n = Number(raw);
    if (!Number.isFinite(n)) problems.push(`${name} must be a number (got a non-numeric value; refusing to silently use the default in production)`);
    else if (n < min || n > max) problems.push(`${name} must be between ${min} and ${max}`);
  }
  if (env.META_ACCESS_TOKEN && !env.META_PLATFORM_PHONE_NUMBER_ID) problems.push('META_ACCESS_TOKEN is set without META_PLATFORM_PHONE_NUMBER_ID: the env token must be bound to the platform-owned number, never usable for tenant-typed phoneNumberIds');
  if (env.EMAIL_PROVIDER && !['console','none','http','resend','ses','smtp'].includes(env.EMAIL_PROVIDER.toLowerCase())) problems.push('EMAIL_PROVIDER must be console|none|http|resend|ses|smtp');
  const emailKind = (env.EMAIL_PROVIDER || 'console').toLowerCase();
  if (['http', 'resend'].includes(emailKind) && (!env.EMAIL_API_KEY || !env.EMAIL_FROM)) problems.push('EMAIL_PROVIDER=http|resend requires EMAIL_API_KEY + EMAIL_FROM');
  if (emailKind === 'ses' && (!env.EMAIL_FROM || !env.SES_ACCESS_KEY_ID || !env.SES_SECRET_ACCESS_KEY)) problems.push('EMAIL_PROVIDER=ses requires EMAIL_FROM + SES_ACCESS_KEY_ID + SES_SECRET_ACCESS_KEY');
  if (emailKind === 'smtp' && (!env.SMTP_HOST || !env.EMAIL_FROM)) problems.push('EMAIL_PROVIDER=smtp requires SMTP_HOST + EMAIL_FROM');
  if (emailKind === 'smtp' && Boolean(env.SMTP_USER) !== Boolean(env.SMTP_PASS)) problems.push('SMTP_USER and SMTP_PASS must be set together (or both unset for an unauthenticated relay)');
  const storageKind = (env.STORAGE_PROVIDER || 'memory').toLowerCase();
  if (!['memory', 's3', 'r2'].includes(storageKind)) problems.push('STORAGE_PROVIDER must be memory|s3|r2');
  if (['s3', 'r2'].includes(storageKind) && (!env.S3_BUCKET || !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY)) problems.push('STORAGE_PROVIDER=s3|r2 requires S3_BUCKET + S3_ACCESS_KEY_ID + S3_SECRET_ACCESS_KEY');
  if (storageKind === 'r2' && !env.S3_ENDPOINT) problems.push('STORAGE_PROVIDER=r2 requires S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com');
  if (env.BILLING_GST_MODE && !['invoice_only', 'wallet'].includes(env.BILLING_GST_MODE.trim().toLowerCase())) problems.push('BILLING_GST_MODE must be invoice_only (default, safe) or wallet');
  if (env.INVOICE_GST_SPLIT && !['undetermined', 'cgst_sgst', 'igst'].includes(env.INVOICE_GST_SPLIT.trim().toLowerCase())) problems.push('INVOICE_GST_SPLIT must be undetermined|cgst_sgst|igst');
  if (env.INVOICE_SELLER_GSTIN && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(env.INVOICE_SELLER_GSTIN.trim().toUpperCase())) problems.push('INVOICE_SELLER_GSTIN does not look like a 15-character GSTIN');
  return problems;
}

export function assertProductionConfig(env: NodeJS.ProcessEnv = process.env): void {
  const problems = productionConfigProblems(env);
  if (problems.length) {
    throw new Error(`Refusing to start in production:\n- ${problems.join('\n- ')}`);
  }
}
