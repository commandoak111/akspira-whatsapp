import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, normalizeSecret } from '../src/config.ts';
import { startTestApp } from './helpers.ts';

test('normalizeSecret trims whitespace/newlines and surrounding quotes', () => {
  assert.equal(normalizeSecret('  abc123 \n'), 'abc123');
  assert.equal(normalizeSecret('"abc123"'), 'abc123');
  assert.equal(normalizeSecret("'abc123' "), 'abc123');
  assert.equal(normalizeSecret('abc123'), 'abc123');
  assert.equal(normalizeSecret(undefined), '');
  assert.equal(normalizeSecret('  '), '');
  // inner quotes untouched
  assert.equal(normalizeSecret('ab"c'), 'ab"c');
});

test('loadConfig normalises WEBHOOK_VERIFY_TOKEN from dashboard paste', () => {
  const c = loadConfig({ WEBHOOK_VERIFY_TOKEN: ' "tok-1234567890abcdef"\n' } as NodeJS.ProcessEnv);
  assert.equal(c.webhookVerifyToken, 'tok-1234567890abcdef');
});

test('webhook verify: exact Meta params return challenge plain text; whitespace/quoted token accepted; wrong 403; trailing slash ok', async () => {
  const app = await startTestApp(); // token test-verify
  try {
    const enc = encodeURIComponent;
    let r = await app.call('GET', `/webhook?hub.mode=subscribe&hub.verify_token=${enc('test-verify')}&hub.challenge=1234567890`);
    assert.equal(r.status, 200);
    assert.equal(r.text, '1234567890');

    // token pasted into Meta form with trailing space / quotes
    r = await app.call('GET', `/webhook?hub.mode=subscribe&hub.verify_token=${enc(' test-verify ')}&hub.challenge=xyz`);
    assert.equal(r.status, 200);
    assert.equal(r.text, 'xyz');
    r = await app.call('GET', `/webhook?hub.mode=subscribe&hub.verify_token=${enc('"test-verify"')}&hub.challenge=xyz`);
    assert.equal(r.status, 200);

    // trailing slash callback URL
    r = await app.call('GET', `/webhook/?hub.mode=subscribe&hub.verify_token=${enc('test-verify')}&hub.challenge=slash`);
    assert.equal(r.status, 200);
    assert.equal(r.text, 'slash');

    // wrong / missing token and wrong mode still 403
    assert.equal((await app.call('GET', '/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=x')).status, 403);
    assert.equal((await app.call('GET', '/webhook?hub.mode=subscribe&hub.challenge=x')).status, 403);
    assert.equal((await app.call('GET', `/webhook?hub.mode=unsubscribe&hub.verify_token=${enc('test-verify')}&hub.challenge=x`)).status, 403);
  } finally { app.close(); }
});
