import { test } from 'node:test';
import assert from 'node:assert/strict';
import { productionConfigProblems } from '../src/config.ts';

const goodProd = {
  NODE_ENV: 'production',
  JWT_SECRET: 'x'.repeat(40),
  WEBHOOK_VERIFY_TOKEN: 'y'.repeat(24),
  META_APP_SECRET: 'z'.repeat(24),
  TOKEN_ENCRYPTION_KEY: 'k'.repeat(32),
  DATABASE_URL: 'postgres://akspira:secret@postgres:5432/akspira_whatsapp',
  REDIS_URL: 'redis://redis:6379',
  META_APP_ID: '1234567890',
  META_EMBEDDED_SIGNUP_CONFIG_ID: '0987654321',
  PUBLIC_BASE_URL: 'https://api.akspira.in',
  CORS_ORIGINS: 'https://app.akspira.in',
  SEED_DEMO: 'false',
  DEV_MODE: 'false',
  PLATFORM_ADMIN_EMAILS: 'owner@akspira.in',
};

test('stage5 guard: non-production always passes', () => {
  assert.deepEqual(productionConfigProblems({}), []);
  assert.deepEqual(productionConfigProblems({ NODE_ENV: 'development' }), []);
});

test('stage5 guard: complete production env passes', () => {
  assert.deepEqual(productionConfigProblems(goodProd), []);
});

test('stage5 guard: dev defaults and placeholders are rejected', () => {
  const problems = productionConfigProblems({
    ...goodProd,
    JWT_SECRET: 'dev-only-change-me',
    META_APP_SECRET: 'CHANGE_ME_meta_app_secret',
    TOKEN_ENCRYPTION_KEY: 'short',
  });
  assert.ok(problems.some((p) => p.includes('JWT_SECRET')));
  assert.ok(problems.some((p) => p.includes('META_APP_SECRET')));
  assert.ok(problems.some((p) => p.includes('TOKEN_ENCRYPTION_KEY')));
});

test('stage5 guard: demo seed, dev mode, http webhook, open CORS rejected', () => {
  const problems = productionConfigProblems({
    ...goodProd,
    SEED_DEMO: 'true',
    DEV_MODE: 'true',
    PUBLIC_BASE_URL: 'http://localhost:4174',
    CORS_ORIGINS: '',
  });
  assert.equal(problems.length, 4);
});

test('stage5 guard: missing store/queue/meta ids rejected', () => {
  const { DATABASE_URL, REDIS_URL, META_APP_ID, ...rest } = goodProd;
  const problems = productionConfigProblems(rest);
  assert.ok(problems.some((p) => p.includes('DATABASE_URL')));
  assert.ok(problems.some((p) => p.includes('REDIS_URL')));
  assert.ok(problems.some((p) => p.includes('META_APP_ID')));
});
