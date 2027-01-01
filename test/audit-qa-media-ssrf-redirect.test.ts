/**
 * WA-Q7 (audit 2027-01-01): inbound media download SSRF via redirect.
 * The initial URL is host-allowlisted before the Bearer token is attached,
 * but a 302 from an allowed host to an evil/internal host must not be
 * followed with the token. Intended post-fix behaviour:
 * `redirect: 'manual'`, re-validate every hop against the allowlist,
 * bounded hops, size cap still enforced.
 * Fake fetch only; no network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MetaClient, isAllowedMediaDownloadUrl, type FetchLike,
} from '../src/modules/meta-client.ts';

interface RecordedCall {
  url: string;
  init: { method: string; headers: Record<string, string>; redirect?: string };
}
interface FakeResponse {
  status: number;
  location?: string;
  bytes?: Uint8Array;
  headers?: Record<string, string>;
}

function clientWith(responses: FakeResponse[]) {
  const calls: RecordedCall[] = [];
  const queue = [...responses];
  const fetchFn = (async (url: string, init: RecordedCall['init']) => {
    calls.push({ url, init });
    const next = queue.shift() || { status: 500 };
    const headers = new Map(Object.entries(next.headers || {}));
    if (next.location) headers.set('location', next.location);
    return {
      status: next.status,
      json: async () => ({}),
      arrayBuffer: async () => (next.bytes || new Uint8Array()).buffer as ArrayBuffer,
      headers: { get: (n: string) => headers.get(n.toLowerCase()) ?? null },
    };
  }) as unknown as FetchLike;
  const client = new MetaClient({
    accessToken: 'audit-qa-token', phoneNumberId: '12345', fetchFn,
  });
  return { client, calls };
}

const ALLOWED = 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1';

test('Q7 allowlist: suffix spoofs, userinfo and http are rejected', () => {
  assert.equal(isAllowedMediaDownloadUrl(ALLOWED), true);
  assert.equal(isAllowedMediaDownloadUrl('https://scontent.fbcdn.net/v/file.jpg'), true);
  assert.equal(isAllowedMediaDownloadUrl('https://evilfacebook.com/file'), false);
  assert.equal(isAllowedMediaDownloadUrl('https://facebook.com.evil.example/file'), false);
  assert.equal(isAllowedMediaDownloadUrl('https://user:pass@lookaside.fbsbx.com/file'), false);
  assert.equal(isAllowedMediaDownloadUrl('http://lookaside.fbsbx.com/file'), false);
  assert.equal(isAllowedMediaDownloadUrl('https://169.254.169.254/latest/meta-data/'), false);
});

test('Q7 redirect to evil host: rejected, token never sent to the second host', async () => {
  const { client, calls } = clientWith([
    { status: 302, location: 'https://evil.example/steal' },
    { status: 200, bytes: new Uint8Array([1, 2, 3]) },
  ]);
  await assert.rejects(() => client.downloadMedia(ALLOWED));
  assert.equal(calls.length, 1, 'redirect target was never fetched');
  assert.equal(calls[0].init.redirect, 'manual',
    'fetch must not auto-follow redirects with the Bearer token');
});

test('Q7 redirect to cloud metadata IP: rejected, never fetched', async () => {
  const { client, calls } = clientWith([
    { status: 302, location: 'http://169.254.169.254/latest/meta-data/iam/' },
    { status: 200, bytes: new Uint8Array([1]) },
  ]);
  await assert.rejects(() => client.downloadMedia(ALLOWED));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.redirect, 'manual');
});

test('Q7 redirect downgrading to http on an allowed host: rejected', async () => {
  const { client, calls } = clientWith([
    { status: 302, location: 'http://lookaside.fbsbx.com/file' },
    { status: 200, bytes: new Uint8Array([1]) },
  ]);
  await assert.rejects(() => client.downloadMedia(ALLOWED));
  assert.equal(calls.length, 1);
});

test('Q7 redirect between allowed Meta hosts: followed after re-validation', async () => {
  const { client, calls } = clientWith([
    { status: 302, location: 'https://scontent.fbcdn.net/v/media.jpg' },
    { status: 200, bytes: new Uint8Array([9, 8, 7]), headers: { 'content-type': 'image/jpeg' } },
  ]);
  const out = await client.downloadMedia(ALLOWED);
  assert.deepEqual([...out.bytes], [9, 8, 7]);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((c) => c.init.redirect === 'manual'));
  assert.ok(calls.every((c) => isAllowedMediaDownloadUrl(c.url)),
    'every fetched hop is on the allowlist');
});

test('Q7 redirect loop on allowed host: bounded hops, then rejected', async () => {
  const loop = Array.from({ length: 12 }, () => ({ status: 302, location: ALLOWED }));
  const { client, calls } = clientWith(loop);
  await assert.rejects(() => client.downloadMedia(ALLOWED));
  assert.ok(calls.length <= 6, `redirect hops bounded, saw ${calls.length} fetches`);
  assert.equal(calls[0].init.redirect, 'manual');
});

test('Q7 oversized body without content-length: rejected by buffered cap', async () => {
  const { client } = clientWith([
    { status: 200, bytes: new Uint8Array(2048) },
  ]);
  await assert.rejects(
    () => client.downloadMedia(ALLOWED, { maxBytes: 1024 }), /limit is 1024/);
});

test('Q7 lying content-length (small header, big body): rejected', async () => {
  const { client } = clientWith([
    { status: 200, bytes: new Uint8Array(2048), headers: { 'content-length': '10' } },
  ]);
  await assert.rejects(
    () => client.downloadMedia(ALLOWED, { maxBytes: 1024 }), /limit is 1024/);
});
