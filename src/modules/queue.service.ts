export interface Job { id: string; name: string; data: Record<string, unknown>; runAt: string; status: 'scheduled' | 'done' | 'failed'; error?: string }
export interface JobQueue {
  add(name: string, data: Record<string, unknown>, opts?: { delayMs?: number }): Promise<Job>;
  process(name: string, handler: (data: Record<string, unknown>) => Promise<void>): void;
  list(): Job[];
}

/** Local/test adapter. Jobs are kept in memory; delayed jobs use timers. */
export class InMemoryQueue implements JobQueue {
  jobs: Job[] = [];
  handlers = new Map<string, (data: Record<string, unknown>) => Promise<void>>();
  private seq = 0;

  async add(name: string, data: Record<string, unknown>, opts: { delayMs?: number } = {}): Promise<Job> {
    const delay = Math.max(0, opts.delayMs ?? 0);
    const job: Job = {
      id: `job_${++this.seq}`, name, data,
      runAt: new Date(Date.now() + delay).toISOString(), status: 'scheduled',
    };
    this.jobs.push(job);
    const run = async () => {
      const handler = this.handlers.get(name);
      if (!handler) return; // stays scheduled until a worker registers (Stage 2 worker process)
      try { await handler(data); job.status = 'done'; }
      catch (e) { job.status = 'failed'; job.error = e instanceof Error ? e.message : String(e); }
    };
    if (delay === 0) void run();
    else { const t = setTimeout(() => void run(), delay); t.unref?.(); }
    return job;
  }

  process(name: string, handler: (data: Record<string, unknown>) => Promise<void>): void {
    this.handlers.set(name, handler);
  }

  list(): Job[] { return [...this.jobs]; }
}

/**
 * Production adapter boundary (Stage 2): BullMQ on Redis.
 * `bullmq` is intentionally NOT a Stage 1 dependency (VM limits + no Redis here).
 * To enable: `npm i bullmq ioredis`, implement JobQueue with
 * `new Queue(name, { connection })` / `new Worker(name, handler, { connection })`,
 * mapping delayMs -> BullMQ `delay`, and run workers in a separate process.
 */
export function createQueue(redisUrl: string | null): JobQueue {
  if (redisUrl) {
    throw new Error('REDIS_URL set but BullMQ adapter is Stage 2 work; unset REDIS_URL for in-memory queue');
  }
  return new InMemoryQueue();
}

/** Reminder 2h before appointment, review request 2h after. Pure + testable. */
export function reminderSchedule(appointmentAtIso: string, now = new Date()) {
  const appt = new Date(appointmentAtIso).getTime();
  const reminderAt = appt - 2 * 60 * 60 * 1000;
  const reviewAt = appt + 2 * 60 * 60 * 1000;
  return {
    reminderAt: new Date(reminderAt).toISOString(),
    reminderDelayMs: Math.max(0, reminderAt - now.getTime()),
    reviewAt: new Date(reviewAt).toISOString(),
    reviewDelayMs: Math.max(0, reviewAt - now.getTime()),
  };
}
