export interface Job { id: string; name: string; data: Record<string, unknown>; runAt: string; status: 'scheduled' | 'done' | 'failed' | 'retrying'; error?: string; attempts?: number }
export interface JobOptions {
  delayMs?: number; attempts?: number; backoffBaseMs?: number;
  /** WA-A16 deterministic id (e.g. campaign recipientId): duplicate adds while pending dedupe. */
  jobId?: string;
}
export interface JobQueue {
  add(name: string, data: Record<string, unknown>, opts?: JobOptions): Promise<Job>;
  process(name: string, handler: (data: Record<string, unknown>) => Promise<void>): void;
  list(): Job[];
  /** Dead-letter view: jobs that exhausted retries. Must never silently drop. */
  deadLetters?(): Promise<Job[]>;
  /** WA-A16: jobs visible in the backing store (waiting/delayed/active), incl. other processes'. */
  remoteJobs?(): Promise<Job[]>;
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
  /** Due jobs waiting for a handler to register (name -> run closures). */
  private waitingForHandler = new Map<string, Array<() => Promise<void>>>();

  async add(name: string, data: Record<string, unknown>, opts: JobOptions = {}): Promise<Job> {
    const delay = Math.max(0, opts.delayMs ?? 0);
    const maxAttempts = Math.max(1, opts.attempts ?? 3);
    if (opts.jobId) {
      const existing = this.jobs.find((j) => j.id === opts.jobId && j.name === name
        && ['scheduled', 'retrying'].includes(j.status));
      if (existing) return existing; // deterministic-id dedupe (WA-A16)
    }
    const job: Job = {
      id: opts.jobId || `job_${++this.seq}`, name, data,
      runAt: new Date(Date.now() + delay).toISOString(), status: 'scheduled', attempts: 0,
    };
    this.jobs.push(job);
    const run = async () => {
      const handler = this.handlers.get(name);
      if (!handler) {
        // Park until process() registers: previously such a job stayed
        // 'scheduled' forever and silently never ran.
        const parked = this.waitingForHandler.get(name) || [];
        parked.push(run); this.waitingForHandler.set(name, parked);
        return;
      }
      job.attempts = (job.attempts ?? 0) + 1;
      try { await handler(data); job.status = 'done'; job.error = undefined; this.pruneDone(); }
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
    const parked = this.waitingForHandler.get(name) || [];
    this.waitingForHandler.delete(name);
    for (const run of parked) void run();
  }

  /** Bound memory: keep only the newest 1000 done jobs; failed/scheduled/retrying are never pruned. */
  private pruneDone(): void {
    const done = this.jobs.filter((j) => j.status === 'done');
    if (done.length <= 1000) return;
    const drop = new Set(done.slice(0, done.length - 1000).map((j) => j.id));
    this.jobs = this.jobs.filter((j) => !drop.has(j.id));
  }

  list(): Job[] { return [...this.jobs]; }

  async deadLetters(): Promise<Job[]> {
    return this.jobs.filter((j) => j.status === 'failed');
  }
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
  // Seeded with the app's job names so an API process that never
  // consumed (WA-A1) can still list worker-queued jobs after restart.
  private knownNames = new Set<string>(['appointment.reminder', 'appointment.review-request', 'campaign.send']);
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
    this.knownNames.add(name);
    const queue = await this.queueFor(name);
    const delay = Math.max(0, opts.delayMs ?? 0);
    const added = await queue.add(name, data, {
      delay,
      ...(opts.jobId ? { jobId: opts.jobId } : {}),
      attempts: Math.max(1, opts.attempts ?? 3),
      backoff: { type: 'exponential', delay: opts.backoffBaseMs ?? 1000 },
      // Completed jobs are removed so a deterministic jobId (recipientId)
      // can be re-used by a later resume/retry; failed jobs are kept as
      // dead letters. Cross-process visibility: remoteJobs()/deadLetters().
      removeOnComplete: true, removeOnFail: 5000,
    });
    const job: Job = {
      id: String(added.id ?? `job_${++this.seq}`), name, data,
      runAt: new Date(Date.now() + delay).toISOString(), status: 'scheduled', attempts: 0,
    };
    this.jobs.push(job);
    return job;
  }

  process(name: string, handler: (data: Record<string, unknown>) => Promise<void>): void {
    this.knownNames.add(name);
    void (async () => {
      const bullmq = await this.load();
      const worker = new bullmq.Worker(name, async (job: { data: Record<string, unknown> }) => handler(job.data),
        { connection: this.connection, concurrency: 5 });
      // Keep the local list honest when worker + producer share a process;
      // cross-process truth comes from deadLetters() reading Redis.
      worker.on?.('completed', (job: { id?: string }) => {
        const local = this.jobs.find((j) => j.id === String(job?.id));
        if (local) { local.status = 'done'; local.error = undefined; }
      });
      worker.on?.('failed', (job: { id?: string; attemptsMade?: number } | undefined, err: Error) => {
        const local = this.jobs.find((j) => j.id === String(job?.id));
        if (local) {
          local.attempts = job?.attemptsMade ?? local.attempts;
          local.error = err?.message || 'failed';
          local.status = 'failed';
        }
      });
      this.workers.push(worker);
    })();
  }

  list(): Job[] { return [...this.jobs]; }

  /**
   * Dead letters from Redis (removeOnFail keeps 5000): the API process can
   * inspect jobs the separate worker process exhausted, instead of /jobs
   * showing them as 'scheduled' forever.
   */
  async deadLetters(): Promise<Job[]> {
    const out: Job[] = [];
    for (const name of this.knownNames) {
      const queue = await this.queueFor(name) as unknown as {
        getJobs: (types: string[], start: number, end: number) => Promise<Array<{
          id?: string; name: string; data: Record<string, unknown>;
          failedReason?: string; attemptsMade?: number; timestamp?: number;
        }>>;
      };
      const failed = await queue.getJobs(['failed'], 0, 499);
      for (const j of failed) {
        out.push({
          id: String(j.id ?? ''), name: j.name || name, data: j.data || {},
          runAt: new Date(j.timestamp || Date.now()).toISOString(),
          status: 'failed', error: j.failedReason || 'failed',
          attempts: j.attemptsMade ?? 0,
        });
      }
    }
    return out;
  }

  /** WA-A16: waiting/delayed/active/paused jobs from Redis (any process). */
  async remoteJobs(): Promise<Job[]> {
    const out: Job[] = [];
    for (const name of this.knownNames) {
      const queue = await this.queueFor(name) as unknown as {
        getJobs: (types: string[], start: number, end: number) => Promise<Array<{
          id?: string; name: string; data: Record<string, unknown>;
          attemptsMade?: number; timestamp?: number; delay?: number;
        }>>;
      };
      const pending = await queue.getJobs(['waiting', 'delayed', 'active', 'paused', 'prioritized'], 0, 499);
      for (const j of pending) {
        out.push({
          id: String(j.id ?? ''), name: j.name || name, data: j.data || {},
          runAt: new Date((j.timestamp || Date.now()) + (j.delay || 0)).toISOString(),
          status: 'scheduled', attempts: j.attemptsMade ?? 0,
        });
      }
    }
    return out;
  }

  async ping(): Promise<boolean> {
    await this.load();
    const conn = this.connection as { ping?: () => Promise<string> } | null;
    if (!conn?.ping) return false;
    return (await conn.ping()) === 'PONG';
  }

  async close(): Promise<void> {
    for (const w of this.workers as Array<{ close?: () => Promise<void> }>) await w.close?.();
    for (const q of this.queues.values() as Iterable<{ close?: () => Promise<void> }>) await q.close?.();
    this.workers = [];
    this.queues.clear();
    // BullMQ duplicates the shared ioredis connection per Queue/Worker;
    // quit() alone leaves those sockets open and the process never
    // exits gracefully (found by integration suite). disconnect() is
    // the hard close for every duplicated socket.
    const conn = this.connection as { quit?: () => Promise<void>; disconnect?: () => void } | null;
    try { await conn?.quit?.(); } catch { /* already closed */ }
    conn?.disconnect?.();
    this.connection = null;
    this.bullmq = null;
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
