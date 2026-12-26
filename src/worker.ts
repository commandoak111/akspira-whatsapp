import { createContext } from './app.ts';
import { seedDemo } from './seed.ts';

/**
 * Worker process: BullMQ consumers for reminder/review/campaign jobs.
 * Run: REDIS_URL=redis://localhost:6379 npm run worker
 * (requires optional bullmq + ioredis packages).
 * Handlers are registered by createContext(); this process just keeps
 * the event loop alive and shuts down cleanly. NOTE: with the in-memory
 * store, worker and API do not share state — run worker only once the
 * Postgres store swap (Stage 3) lands, or single-process for demos.
 */
const ctx = createContext();
if (!ctx.config.redisUrl) {
  console.error('REDIS_URL is required for the worker (BullMQ). Unset = in-memory queue runs in the API process.');
  process.exit(1);
}
if (process.env.SEED_DEMO !== 'false') seedDemo(ctx);
console.log('Akspira WhatsApp worker started (appointment.reminder, appointment.review-request, campaign.send)');

const shutdown = async () => {
  console.log('Worker shutting down...');
  await ctx.queue.close?.();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
setInterval(() => undefined, 60_000); // keep alive
