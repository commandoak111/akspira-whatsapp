import { createServer } from 'node:http';
import { createContextAsync, createHandler } from './app.ts';
import { seedDemo } from './seed.ts';
import { assertProductionConfig } from './config.ts';
import { logger } from './core/logger.ts';

// WA-A1: API is producer-only when Redis is set; the worker consumes.
if (!process.env.PROCESS_ROLE) process.env.PROCESS_ROLE = 'api';
assertProductionConfig();
const ctx = await createContextAsync();
if (process.env.SEED_DEMO !== 'false') {
  const seeded = seedDemo(ctx);
  if (seeded && ctx.persister) await ctx.persister.persist();
}
const server = createServer(createHandler(ctx));
server.listen(ctx.config.port, () => {
  logger.info('api.started', {
    port: ctx.config.port,
    store: ctx.persister ? 'postgres' : 'in-memory',
    queue: ctx.config.redisUrl ? 'redis/bullmq' : 'in-memory',
    metaMode: ctx.config.metaAccessToken ? 'live-env-token' : 'mock-or-project-token',
  });
  if (!ctx.persister) console.log('Demo login: demo@akspira.local / demo-password (local only)');
});

// Graceful shutdown: stop accepting, drain, persist, close queue/pool.
let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('api.shutdown_started', { signal });
  server.close(async () => {
    try {
      if (ctx.persister) { await ctx.persister.persist(); await ctx.persister.close(); }
      await ctx.queue.close?.();
      logger.info('api.shutdown_complete', {});
      process.exit(0);
    } catch (e) {
      logger.error('api.shutdown_failed', { error: e instanceof Error ? e.message : 'unknown' });
      process.exit(1);
    }
  });
  setTimeout(() => process.exit(1), 15_000).unref();
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
