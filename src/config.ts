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
  /** Placeholder Meta per-message rates in paise. Verify against current Meta pricing before billing clients. */
  messageRatesPaise: Record<'service' | 'utility' | 'marketing' | 'authentication', number>;
  /** Slice 3: true only after owner verifies rates vs current Meta pricing. */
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
    metaGraphVersion: env.META_GRAPH_VERSION || 'v21.0',
    metaApiBaseUrl: env.META_API_BASE_URL || 'https://graph.facebook.com',
    tokenEncryptionKey: env.TOKEN_ENCRYPTION_KEY || null,
    devMode: env.DEV_MODE === 'true',
    broadcastRatePerMinute: Math.max(1, Number(env.BROADCAST_RATE_PER_MINUTE || 60)),
    metaAppId: env.META_APP_ID || null,
    metaEmbeddedSignupConfigId: env.META_EMBEDDED_SIGNUP_CONFIG_ID || null,
    publicBaseUrl: env.PUBLIC_BASE_URL || null,
    corsOrigins: (env.CORS_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean),
    maxBodyBytes: Math.max(1024, Number(env.MAX_BODY_BYTES || 1_000_000)),
    webhookMaxEventAgeSeconds: Math.max(0, Number(env.WEBHOOK_MAX_EVENT_AGE_SECONDS ?? 7 * 24 * 3600)),
    emailProvider: (env.EMAIL_PROVIDER || 'console').toLowerCase(),
    emailFrom: env.EMAIL_FROM || null,
    messageRatesPaise: {
      service: Math.max(0, Number(env.META_RATE_SERVICE_PAISE ?? 0)),
      utility: Math.max(0, Number(env.META_RATE_UTILITY_PAISE ?? 15)),
      marketing: Math.max(0, Number(env.META_RATE_MARKETING_PAISE ?? 80)),
      authentication: Math.max(0, Number(env.META_RATE_AUTHENTICATION_PAISE ?? 15)),
    },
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
