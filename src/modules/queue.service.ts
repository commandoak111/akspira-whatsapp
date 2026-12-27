export interface Job { id: string; name: string; data: Record<string, unknown>; runAt: string; status: 'scheduled' | 'done' | 'failed' | 'retrying'; error?: string; attempts?: number }
export interface JobOptions { delayMs?: number; attempts?: number; backoffBaseMs?: number }
export interface JobQueue {
  add(name: string, data: Record<string, unknown>, opts?: JobOptions): Promise<Job>;
  process(name: string, handler: (data: Record<string, unknown>) => Promise<void>): void;
  list(): Job[];
  ping?(): Promise<boolean>;
  close?(): Promise<void>;
}

/** Exponential backoff with cap. Pure + tested. attempt is 1-based retry number. */
export function backoffDelayMs(attempt: number, baseMs = 1000, capMs = 60_000): number {
  if (attempt < 1) return 0;
  return Math.min(capMs, baseMs * 2 ** (attempt - 1));
}

/**
 * Token bucket rate limiter (per key, e.g. tenantId). Pure logic with
 * injectable clock; used to pace broadcast sends under Meta tier limits.
 */
export class TokenBucket {
  private buckets = new Map<string, { tokens: number; updatedAt: number }>();
  capacity: number;
  refillPerMs: number;
  nowFn: () => number;
  constructor(opts: { capacity: number; refillPerMinute: number; nowFn?: () => number }) {
    this.capacity = Math.max(1, opts.capacity);
    this.refillPerMs = Math.max(0, opts.refillPerMinute) / 60_000;
    this.nowFn = opts.nowFn || (() => Date.now());
  }
  private state(key: string) {
    const now = this.nowFn();
    let b = this.buckets.get(key);
    if (!b) { b = { tokens: this.capacity, updatedAt: now }; this.buckets.set(key, b); }
    const elapsed = Math.max(0, now - b.updatedAt);
    b.tokens = Math.min(this.capacity, b.tokens + elapsed * this.refillPerMs);
    b.updatedAt = now;
    return b;
  }
  /** Consume 1 token if available. */
  tryConsume(key: string): boolean {
    const b = this.state(key);
    if (b.tokens >= 1) { b.tokens -= 1; return true; }
    return false;
  }
  /** Milliseconds until the next token is available (0 if available now). */
  delayForNextMs(key: string): number {
    const b = this.state(key);
    if (b.tokens >= 1) return 0;
    if (this.refillPerMs <= 0) return Number.POSITIVE_INFINITY;
    return Math.ceil((1 - b.tokens) / this.refillPerMs);
  }
  /** Reserve a slot: returns delay ms after which the caller may send (consumes future token). */
  reserve(key: string): number {
    const b = this.state(key);
    if (b.tokens >= 1) { b.tokens -= 1; return 0; }
    const wait = this.delayForNextMs(key);
    // Borrow against refill so consecutive reservations pace out evenly.
    b.tokens -= 1;
    return wait;
  }
}

/** Local/test adapter. Jobs kept in memory; delayed jobs use timers; failures retry with backoff. */
export class InMemoryQueue implements JobQueue {
  jobs: Job[] = [];
  handlers = new Map<string, (data: Record<string, unknown>) => Promise<void>>();
  private seq = 0;

  async add(name: string, data: Record<string, unknown>, opts: JobOptions = {}): Promise<Job> {
    const delay = Math.max(0, opts.delayMs ?? 0);
    const maxAttempts = Math.max(1, opts.attempts ?? 3);
    const job: Job = {
      id: `job_${++this.seq}`, name, data,
      runAt: new Date(Date.now() + delay).toISOString(), status: 'scheduled', attempts: 0,
    };
    this.jobs.push(job);
    const run = async () => {
      const handler = this.handlers.get(name);
      if (!handler) return; // stays scheduled until a worker registers
      job.attempts = (job.attempts ?? 0) + 1;
      try { await handler(data); job.status = 'done'; }
      catch (e) {
        job.error = e instanceof Error ? e.message : String(e);
        if ((job.attempts ?? 0) < maxAttempts) {
          job.status = 'retrying';
          const wait = backoffDelayMs(job.attempts ?? 1, opts.backoffBaseMs ?? 1000);
          const t = setTimeout(() => void run(), wait); t.unref?.();
        } else {
          job.status = 'failed';
        }
      }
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
 * BullMQ/Redis adapter (Stage 2). bullmq+ioredis are OPTIONAL dependencies,
 * dynamically imported only when REDIS_URL is set, so core install stays light.
 * If packages are missing, add/process throw a clear install instruction.
 * One BullMQ queue per job name; delay -> BullMQ delay, attempts -> attempts
 * with exponential backoff. Workers run via src/worker.ts (separate process)
 * or in-process when process() is called.
 */
export class BullMqQueue implements JobQueue {
  redisUrl: string;
  private queues = new Map<string, unknown>();
  private workers: unknown[] = [];
  private jobs: Job[] = [];
  private seq = 0;
  private bullmq: { Queue: new (name: string, opts: unknown) => any; Worker: new (name: string, fn: unknown, opts: unknown) => any } | null = null;
  private connection: unknown = null;

  constructor(redisUrl: string) { this.redisUrl = redisUrl; }

  private async load() {
    if (this.bullmq) return this.bullmq;
    try {
      // Dynamic specifiers via variables so tsc does not require the optional packages.
      const bullmqSpec = 'bullmq';
      const ioredisSpec = 'ioredis';
      const bullmq = await import(bullmqSpec);
      const IORedis = (await import(ioredisSpec)).default;
      this.connection = new IORedis(this.redisUrl, { maxRetriesPerRequest: null });
      this.bullmq = bullmq as never;
      return this.bullmq;
    } catch (e) {
      throw new Error(
        'REDIS_URL is set but BullMQ adapter packages are not installed. ' +
        'Run: npm install bullmq ioredis  (or unset REDIS_URL for the in-memory queue). ' +
        `Original error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private async queueFor(name: string) {
    const bullmq = await this.load();
    if (!this.queues.has(name)) {
      this.queues.set(name, new bullmq.Queue(name, { connection: this.connection }));
    }
    return this.queues.get(name) as { add: (n: string, d: unknown, o: unknown) => Promise<{ id?: string }> };
  }

  async add(name: string, data: Record<string, unknown>, opts: JobOptions = {}): Promise<Job> {
    const queue = await this.queueFor(name);
    const delay = Math.max(0, opts.delayMs ?? 0);
    const added = await queue.add(name, data, {
      delay,
      attempts: Math.max(1, opts.attempts ?? 3),
      backoff: { type: 'exponential', delay: opts.backoffBaseMs ?? 1000 },
      removeOnComplete: 1000, removeOnFail: 5000,
    });
    const job: Job = {
      id: String(added.id ?? `job_${++this.seq}`), name, data,
      runAt: new Date(Date.now() + delay).toISOString(), status: 'scheduled',
    };
    this.jobs.push(job);
    return job;
  }

  process(name: string, handler: (data: Record<string, unknown>) => Promise<void>): void {
    void (async () => {
      const bullmq = await this.load();
      const worker = new bullmq.Worker(name, async (job: { data: Record<string, unknown> }) => handler(job.data),
        { connection: this.connection, concurrency: 5 });
      this.workers.push(worker);
    })();
  }

  list(): Job[] { return [...this.jobs]; }

  async ping(): Promise<boolean> {
    await this.load();
    const conn = this.connection as { ping?: () => Promise<string> } | null;
    if (!conn?.ping) return false;
    return (await conn.ping()) === 'PONG';
  }

  async close(): Promise<void> {
    for (const w of this.workers as Array<{ close?: () => Promise<void> }>) await w.close?.();
    for (const q of this.queues.values() as Iterable<{ close?: () => Promise<void> }>) await q.close?.();
    const conn = this.connection as { quit?: () => Promise<void> } | null;
    await conn?.quit?.();
  }
}

export function createQueue(redisUrl: string | null): JobQueue {
  if (redisUrl) return new BullMqQueue(redisUrl);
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
