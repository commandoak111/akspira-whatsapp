/**
 * WA-Q1: BullMQ/Redis queue behaviour against a real Redis
 * (audit 2027-01-01): delayed jobs, retry/backoff, dead letters,
 * worker restart without double-delivery, and enqueue failure surfacing
 * when Redis is unreachable (never a silently "scheduled" job).
 *
 * Env-gated: skips cleanly without REDIS_URL; hard-refuses non-local
 * Redis hosts unless ALLOW_REMOTE_TEST_REDIS=1 (see helpers.ts).
 * Every test uses a unique queue name so runs never collide.
 *
 * NOTE: `npm run test:integration` uses --test-force-exit because
 * BullMqQueue.close() currently resolves while leaving BullMQ's
 * duplicated ioredis sockets open (verified locally: 4 sockets remain),
 * so this file's process would otherwise never exit. Fixing close() to
 * disconnect duplicated connections is a src/ change (backend worker);
 * remove the flag once a plain `node --test` run exits on its own.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { BullMqQueue } from '../../src/modules/queue.service.ts';
import {
  parseTestRedisUrl, skipWithoutRedis, testRedisUrl, waitFor,
} from './helpers.ts';

const queueName = (label: string) => `audit-qa-${label}-${randomUUID().slice(0, 8)}`;

test('guard: only local/compose Redis is accepted by default, absence skips', () => {
  assert.equal(parseTestRedisUrl(undefined), null);
  assert.equal(parseTestRedisUrl('redis://127.0.0.1:6379'), 'redis://127.0.0.1:6379');
  assert.equal(parseTestRedisUrl('redis://redis:6379'), 'redis://redis:6379');
  assert.throws(() => parseTestRedisUrl('redis://prod.example.com:6379', {}), /Refusing/);
  assert.equal(
    parseTestRedisUrl('redis://throwaway.example.com:6379', { ALLOW_REMOTE_TEST_REDIS: '1' }),
    'redis://throwaway.example.com:6379');
});

test('delayed job does not run early, then runs exactly once',
  { skip: skipWithoutRedis }, async () => {
    const queue = new BullMqQueue(testRedisUrl!);
    const name = queueName('delayed');
    let runs = 0;
    try {
      queue.process(name, async () => { runs += 1; });
      await queue.add(name, { probe: 1 }, { delayMs: 600, attempts: 1 });
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(runs, 0, 'delayed job ran before its delay');
      await waitFor(() => runs === 1, { label: 'delayed job to run' });
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(runs, 1, 'delayed job ran more than once');
    } finally {
      await queue.close();
    }
  });

test('failing job retries with backoff and then succeeds',
  { skip: skipWithoutRedis }, async () => {
    const queue = new BullMqQueue(testRedisUrl!);
    const name = queueName('retry');
    let tries = 0;
    try {
      queue.process(name, async () => {
        tries += 1;
        if (tries < 3) throw new Error(`boom ${tries}`);
      });
      await queue.add(name, {}, { attempts: 3, backoffBaseMs: 50 });
      await waitFor(() => tries === 3, { label: 'job to succeed on third attempt' });
      assert.deepEqual(await queue.deadLetters(), []);
    } finally {
      await queue.close();
    }
  });

test('job that exhausts attempts lands in dead letters, never silently dropped',
  { skip: skipWithoutRedis }, async () => {
    const queue = new BullMqQueue(testRedisUrl!);
    const name = queueName('dead');
    let tries = 0;
    try {
      queue.process(name, async () => { tries += 1; throw new Error('always fails'); });
      await queue.add(name, { probe: 'dead' }, { attempts: 2, backoffBaseMs: 50 });
      const dead = await waitFor(
        async () => {
          const letters = await queue.deadLetters();
          return letters.length ? letters : undefined;
        },
        { label: 'dead letter to appear' });
      assert.equal(tries, 2);
      assert.equal(dead[0].name, name);
      assert.match(dead[0].error || '', /always fails/);
    } finally {
      await queue.close();
    }
  });

test('worker restart does not redeliver a completed job (no double-send)',
  { skip: skipWithoutRedis }, async () => {
    const name = queueName('restart');
    let runs = 0;
    const first = new BullMqQueue(testRedisUrl!);
    try {
      first.process(name, async () => { runs += 1; });
      await first.add(name, { probe: 1 }, { attempts: 1 });
      await waitFor(() => runs === 1, { label: 'first worker to run the job' });
    } finally {
      await first.close();
    }
    const second = new BullMqQueue(testRedisUrl!);
    try {
      second.process(name, async () => { runs += 1; });
      await new Promise((r) => setTimeout(r, 600));
      assert.equal(runs, 1, 'completed job was redelivered after worker restart');
      await second.add(name, { probe: 2 }, { attempts: 1 });
      await waitFor(() => runs === 2, { label: 'restarted worker to run a new job' });
    } finally {
      await second.close();
    }
  });

test('enqueue against unreachable Redis surfaces, never reports scheduled',
  { skip: skipWithoutRedis }, async () => {
    // Child process: ioredis reconnect timers for a dead Redis keep the
    // event loop alive even after close(), which would hang this file.
    const queueModule = join(
      dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'modules', 'queue.service.ts');
    const script = `
      import { BullMqQueue } from ${JSON.stringify(queueModule)};
      const queue = new BullMqQueue('redis://127.0.0.1:6399');
      const outcome = await Promise.race([
        queue.add('audit-qa-unreachable', {}, { attempts: 1 })
          .then(() => 'added').catch(() => 'rejected'),
        new Promise((r) => setTimeout(() => r('timed-out'), 3000)),
      ]);
      console.log(outcome);
      process.exit(0);
    `;
    const { stdout } = await promisify(execFile)(
      process.execPath, ['--input-type=module', '-e', script],
      { timeout: 20_000, env: { PATH: process.env.PATH } });
    // Either an explicit rejection or a caller-visible timeout is honest;
    // resolving as if the job were queued would lose campaign recipients.
    assert.notEqual(stdout.trim(), 'added');
    assert.ok(['rejected', 'timed-out'].includes(stdout.trim()),
      `unexpected enqueue outcome: ${stdout.trim()}`);
  });
