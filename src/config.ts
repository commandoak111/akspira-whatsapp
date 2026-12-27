export interface AppConfig {
  port: number;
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
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    port: Number(env.PORT || 4174),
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
    messageRatesPaise: { service: 0, utility: 15, marketing: 80, authentication: 15 },
  };
}
