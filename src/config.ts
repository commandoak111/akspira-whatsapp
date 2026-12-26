export interface AppConfig {
  port: number;
  jwtSecret: string;
  webhookVerifyToken: string;
  metaAppSecret: string;
  databaseUrl: string | null;
  redisUrl: string | null;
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
    messageRatesPaise: { service: 0, utility: 15, marketing: 80, authentication: 15 },
  };
}
