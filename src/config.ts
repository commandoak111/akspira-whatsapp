/** Wave3 release identity, surfaced on /health + /ready. Keep in sync with package.json. */
export const APP_VERSION = '0.6.0';
export const APP_STAGE = 5;

export interface AppConfig {
  port: number;
  /** NODE_ENV. 'production' disables demo-only endpoints (flow simulate). */
  nodeEnv: string;
  /** Explicit opt-in for /flows/simulate outside production. Never honoured in production. */
  allowFlowSimulate: boolean;
  jwtSecret: string;
  webhookVerifyToken: string;
  metaAppSecret: string;
  databaseUrl: string | null;
  redisUrl: string | null;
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
  /** Stage 4 hardening: CORS allowlist (comma-separated origins). Empty = allow any (dev only). */
  corsOrigins: string[];
  /** Max JSON request body bytes (413 beyond this). */
  maxBodyBytes: number;
  /** Webhook events older than this are ignored as replays. 0 = disabled. */
  webhookMaxEventAgeSeconds: number;
  /** Password-reset email provider: 'console' (dev log) | 'none'. Real SMTP/SES is a later wiring. */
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
  /** Slice 3 billing. */
  trialDays: number;
  lowBalanceThresholdPaise: number;
  /** Emails allowed to approve manual payments / assign plans / suspend (Akspira owner). */
  platformAdminEmails: string[];
  /** HMAC secret for payment-provider webhooks. Null = webhook endpoint disabled. */
  paymentWebhookSecret: string | null;
  /** Slice 3 storage/email adapters (mock-safe defaults). */
  storageProvider: string; // memory | s3
  s3Bucket: string | null; s3Region: string; s3Endpoint: string | null;
  s3AccessKeyId: string | null; s3SecretAccessKey: string | null;
  emailApiKey: string | null; emailApiBaseUrl: string | null;
  sesRegion: string; sesAccessKeyId: string | null; sesSecretAccessKey: string | null;
}


/** Researched India defaults (milli-paise, ex-GST). NOT verified — see above. */
export const DEFAULT_RATES_MILLI_PAISE = {
  service: 11_500, utility: 11_500, marketing: 86_310, authentication: 11_500,
} as const;

function loadRates(env: NodeJS.ProcessEnv) {
  const milli = (name: string, paiseName: string, fallback: number): number => {
    if (env[name] !== undefined) return Math.max(0, Number(env[name]));
    if (env[paiseName] !== undefined) return Math.max(0, Number(env[paiseName])) * 1000;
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
    metaGstRatePercent: Math.max(0, Number(env.META_GST_RATE_PERCENT ?? 18)),
    freeServiceMessagesPerMonth: Math.max(0, Math.floor(Number(env.META_FREE_SERVICE_PER_MONTH ?? 1000))),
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

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    port: Number(env.PORT || 4174),
    nodeEnv: (env.NODE_ENV || 'development').toLowerCase(),
    allowFlowSimulate: env.NODE_ENV !== 'production' && env.ALLOW_FLOW_SIMULATE !== 'false',
    jwtSecret: env.JWT_SECRET || 'dev-only-change-me',
    webhookVerifyToken: env.WEBHOOK_VERIFY_TOKEN || 'dev-only-verify-token',
    metaAppSecret: env.META_APP_SECRET || 'dev-only-app-secret',
    databaseUrl: env.DATABASE_URL || null,
    redisUrl: env.REDIS_URL || null,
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
    metaGraphVersion: env.META_GRAPH_VERSION || 'v21.0',
    metaApiBaseUrl: env.META_API_BASE_URL || 'https://graph.facebook.com',
    tokenEncryptionKey: env.TOKEN_ENCRYPTION_KEY || null,
    devMode: env.DEV_MODE === 'true',
    broadcastRatePerMinute: Math.max(1, Number(env.BROADCAST_RATE_PER_MINUTE || 60)),
    metaAppId: env.META_APP_ID || null,
    metaEmbeddedSignupConfigId: env.META_EMBEDDED_SIGNUP_CONFIG_ID || null,
    publicBaseUrl: env.PUBLIC_BASE_URL || null,
    corsOrigins: (env.CORS_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean),
    maxBodyBytes: intEnv(env.MAX_BODY_BYTES, 1_000_000, 1024, 16 * 1024 * 1024),
    webhookMaxEventAgeSeconds: Math.max(0, Number(env.WEBHOOK_MAX_EVENT_AGE_SECONDS ?? 7 * 24 * 3600)),
    emailProvider: (env.EMAIL_PROVIDER || 'console').toLowerCase(),
    emailFrom: env.EMAIL_FROM || null,
    ...loadRates(env),
    metaRatesVerified: env.META_RATES_VERIFIED === 'true',
    trialDays: Math.max(0, Number(env.TRIAL_DAYS ?? 14)),
    lowBalanceThresholdPaise: Math.max(0, Number(env.LOW_BALANCE_THRESHOLD_PAISE ?? 20_000)),
    platformAdminEmails: (env.PLATFORM_ADMIN_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean),
    paymentWebhookSecret: env.PAYMENT_WEBHOOK_SECRET || null,
    storageProvider: (env.STORAGE_PROVIDER || 'memory').toLowerCase(),
    s3Bucket: env.S3_BUCKET || null,
    s3Region: env.S3_REGION || 'ap-south-1',
    s3Endpoint: env.S3_ENDPOINT || null,
    s3AccessKeyId: env.S3_ACCESS_KEY_ID || null,
    s3SecretAccessKey: env.S3_SECRET_ACCESS_KEY || null,
    emailApiKey: env.EMAIL_API_KEY || null,
    emailApiBaseUrl: env.EMAIL_API_BASE_URL || null,
    sesRegion: env.SES_REGION || env.S3_REGION || 'ap-south-1',
    sesAccessKeyId: env.SES_ACCESS_KEY_ID || null,
    sesSecretAccessKey: env.SES_SECRET_ACCESS_KEY || null,
  };
}

const DEV_DEFAULTS = new Set(['dev-only-change-me', 'dev-only-verify-token', 'dev-only-app-secret']);

/**
 * Stage 5 deploy guard: in production, refuse to boot with dev-default or
 * missing secrets, demo seeding, dev mode, or in-memory store/queue.
 * Returns a list of problems (empty = safe to boot). Pure + unit-tested.
 */
export function productionConfigProblems(env: NodeJS.ProcessEnv = process.env): string[] {
  if (env.NODE_ENV !== 'production') return [];
  const problems: string[] = [];
  const need = (name: string, minLen = 1) => {
    const v = env[name];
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
  if (env.RATE_LIMIT_PER_MINUTE !== undefined && intEnv(env.RATE_LIMIT_PER_MINUTE, 3000, 0, 1_000_000) === 0) problems.push('RATE_LIMIT_PER_MINUTE must not be 0 (disabled) in production');
  if (env.AUTH_RATE_LIMIT_PER_MINUTE !== undefined && intEnv(env.AUTH_RATE_LIMIT_PER_MINUTE, 120, 0, 100_000) === 0) problems.push('AUTH_RATE_LIMIT_PER_MINUTE must not be 0 (disabled) in production');
  if (env.TRUST_PROXY !== undefined && env.TRUST_PROXY.trim() !== '' && parseTrustProxyHops(env.TRUST_PROXY) === 0
    && !['false', '0'].includes(env.TRUST_PROXY.trim().toLowerCase())) problems.push('TRUST_PROXY must be true, false, or a positive hop count (1 = Render only, 2 = Cloudflare + Render)');
  if (env.META_ACCESS_TOKEN && !env.META_PLATFORM_PHONE_NUMBER_ID) problems.push('META_ACCESS_TOKEN is set without META_PLATFORM_PHONE_NUMBER_ID: the env token must be bound to the platform-owned number, never usable for tenant-typed phoneNumberIds');
  if (env.EMAIL_PROVIDER && !['console','none','http','resend','ses'].includes(env.EMAIL_PROVIDER.toLowerCase())) problems.push('EMAIL_PROVIDER must be console|none|http|resend|ses');
  if ((env.STORAGE_PROVIDER || 'memory').toLowerCase() === 's3' && (!env.S3_BUCKET || !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY)) problems.push('STORAGE_PROVIDER=s3 requires S3_BUCKET + S3_ACCESS_KEY_ID + S3_SECRET_ACCESS_KEY');
  return problems;
}

export function assertProductionConfig(env: NodeJS.ProcessEnv = process.env): void {
  const problems = productionConfigProblems(env);
  if (problems.length) {
    throw new Error(`Refusing to start in production:\n- ${problems.join('\n- ')}`);
  }
}
