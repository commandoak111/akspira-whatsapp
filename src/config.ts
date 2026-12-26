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
    messageRatesPaise: { service: 0, utility: 15, marketing: 80, authentication: 15 },
  };
}
