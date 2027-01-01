import { createContextAsync } from './app.ts';
import { seedDemo } from './seed.ts';
import { assertProductionConfig } from './config.ts';
import { logger } from './core/logger.ts';

/**
 * Worker process: BullMQ consumers for reminder/review/campaign jobs.
 * Run: DATABASE_URL=<redacted>
 * Stage 3: with DATABASE_URL set, API + worker share state through Postgres
 * (worker reloads before each job, persists after). Without it the worker
 * has its own in-memory store — demo only, jobs will not see API data.
 */
// WA-A1: this process is the single BullMQ queue consumer.
if (!process.env.PROCESS_ROLE) process.env.PROCESS_ROLE = 'worker';
assertProductionConfig();
const ctx = await createContextAsync();
if (!ctx.config.redisUrl) {
  console.error('REDIS_URL is required for the worker (BullMQ). Unset = in-memory queue runs in the API process.');
  process.exit(1);
}
if (!ctx.persister) {
  logger.warn('worker.no_shared_store', { hint: 'Set DATABASE_URL so worker shares Postgres state with the API' });
}
if (process.env.SEED_DEMO !== 'false') {
  const seeded = seedDemo(ctx);
  if (seeded && ctx.persister) await ctx.persister.persist();
}
logger.info('worker.started', { jobs: ['appointment.reminder', 'appointment.review-request', 'campaign.send'] });

let shuttingDown = false;
const shutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('worker.shutdown_started', { signal });
  try {
    await ctx.queue.close?.();
    if (ctx.persister) { await ctx.persister.persist(); await ctx.persister.close(); }
    logger.info('worker.shutdown_complete', {});
    process.exit(0);
  } catch (e) {
    logger.error('worker.shutdown_failed', { error: e instanceof Error ? e.message : 'unknown' });
    process.exit(1);
  }
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
setInterval(() => undefined, 60_000); // keep alive
