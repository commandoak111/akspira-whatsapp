import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { startTestApp } from './helpers.ts';
import { loadConfig, productionConfigProblems, parseGstMode, walletDebitRates } from '../src/config.ts';
import { S3MediaStorage, createMediaStorage, storageStatus } from '../src/modules/storage.service.ts';
import { MemoryMediaStorage } from '../src/modules/media.service.ts';
import {
  createEmailProvider, emailStatus, SmtpEmailProvider, type SmtpSocketLike,
} from '../src/modules/email.service.ts';
import { gstBreakup, formatInr } from '../src/modules/billing.service.ts';
import { WalletService } from '../src/modules/wallet.service.ts';
import { Store } from '../src/store/store.ts';

/**
 * Team C pre-Meta-approval: env-gated S3/R2 storage, SMTP/Resend email,
 * GST wallet-vs-invoice-only toggle, rates-verified surface, invoice
 * GST breakup. All network is mocked (injected fetch / fake SMTP socket).
 */

test('teamC storage: R2 path-style SigV4 put/get/delete with mocked fetch', async () => {
  const calls: Array<{ url: string; method: string; headers: Record<string, string>; body?: Uint8Array }> = [];
  const s3 = new S3MediaStorage({
    bucket: 'akspira-media', region: 'auto',
    endpoint: 'https://acct123.r2.cloudflarestorage.com/',
    accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'test-secret', sessionToken: 'sess-token',
    fetchFn: async (url, init) => {
      calls.push({ url, ...init });
      const missing = url.includes('missing');
      return {
        ok: !missing, status: missing ? 404 : 200,
        arrayBuffer: async () => new Uint8Array([9, 8]).buffer as ArrayBuffer,
        text: async () => '',
      };
    },
  });
  assert.equal(s3.endpointKind, 'r2');
  await s3.put('tenant/proj/my file.jpg', new Uint8Array([1, 2]), 'image/jpeg');
  assert.equal(calls[0].url,
    'https://acct123.r2.cloudflarestorage.com/akspira-media/tenant/proj/my%20file.jpg');
  assert.match(calls[0].headers.authorization,
    /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/auto\/s3\/aws4_request/);
  assert.equal(calls[0].headers['x-amz-security-token'], 'sess-token');
  assert.deepEqual([...(await s3.get('tenant/proj/my file.jpg'))!], [9, 8]);
  assert.equal(await s3.get('missing/key'), null); // 404 -> null, not throw
  await s3.delete('tenant/proj/my file.jpg');
  assert.equal(calls.at(-1)!.method, 'DELETE');
  await s3.delete('missing/key'); // idempotent delete
});

test('teamC storage: memory fallback default, r2 gating, secret-free status', async () => {
  const mem = loadConfig({} as NodeJS.ProcessEnv);
  assert.equal(mem.storageProvider, 'memory');
  assert.ok(createMediaStorage(mem) instanceof MemoryMediaStorage);
  const st = storageStatus(mem);
  assert.equal(st.durable, false);
  assert.match(st.warning!, /lost on restart/);

  // R2 endpoint defaults signing region to 'auto'
  const r2 = loadConfig({
    STORAGE_PROVIDER: 'r2', S3_BUCKET: 'b',
    S3_ENDPOINT: 'https://acct.r2.cloudflarestorage.com',
    S3_ACCESS_KEY_ID: 'id', S3_SECRET_ACCESS_KEY: 'secret-value',
  } as NodeJS.ProcessEnv);
  assert.equal(r2.s3Region, 'auto');
  assert.ok(createMediaStorage(r2) instanceof S3MediaStorage);
  const r2Status = storageStatus(r2);
  assert.deepEqual(
    { provider: r2Status.provider, durable: r2Status.durable, configured: r2Status.configured, kind: r2Status.endpointKind },
    { provider: 'r2', durable: true, configured: true, kind: 'r2' });
  assert.ok(!JSON.stringify(r2Status).includes('secret-value'));

  const noEndpoint = loadConfig({
    STORAGE_PROVIDER: 'r2', S3_BUCKET: 'b',
    S3_ACCESS_KEY_ID: 'id', S3_SECRET_ACCESS_KEY: 'x',
  } as NodeJS.ProcessEnv);
  assert.throws(() => createMediaStorage(noEndpoint), /requires S3_ENDPOINT/);
  const unknown = loadConfig({ STORAGE_PROVIDER: 'ftp' } as NodeJS.ProcessEnv);
  assert.throws(() => createMediaStorage(unknown), /not supported/);

  const memory = new MemoryMediaStorage();
  await memory.put('k', new Uint8Array([1]), 'image/png');
  await memory.delete('k');
  assert.equal(await memory.get('k'), null);
});

test('teamC email: mock default + Resend-style mocked fetch (html/reply_to)', async () => {
  const mock = createEmailProvider('console');
  const r = await mock.send({ to: 'a@test.in', subject: 'Hi', text: 'Vanakkam' });
  assert.deepEqual(r, { delivered: false, provider: 'console' });
  assert.equal(emailStatus(loadConfig({} as NodeJS.ProcessEnv)).live, false);

  const sent: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  const resend = createEmailProvider('resend', {
    apiKey: 'test-key', from: 'Akspira <support@akspira.in>',
    fetchFn: async (url, init) => {
      sent.push({ url, ...init });
      return { ok: true, status: 200, text: async () => '{"id":"1"}' };
    },
  });
  const ok = await resend.send({
    to: 'a@test.in', subject: 'Reset', text: 'link', html: '<p>link</p>', replyTo: 'help@akspira.in',
  });
  assert.deepEqual(ok, { delivered: true, provider: 'resend' });
  assert.equal(sent[0].url, 'https://api.resend.com/emails');
  assert.equal(sent[0].headers.authorization, 'Bearer test-key');
  const body = JSON.parse(sent[0].body);
  assert.equal(body.html, '<p>link</p>');
  assert.equal(body.reply_to, 'help@akspira.in');
  assert.throws(() => createEmailProvider('smtp', {}), /requires SMTP_HOST/);
  assert.throws(() => createEmailProvider('pigeon', {}), /not supported/);
});

/** Scripted fake SMTP server socket (no network). */
class FakeSmtpSocket extends EventEmitter {
  written: string[] = [];
  upgraded = false;
  authStep = 0;
  ehloCount = 0;
  opts: { offerStartTls?: boolean };
  constructor(opts: { offerStartTls?: boolean } = {}) { super(); this.opts = opts; }
  greet() { this.reply('220 fake.smtp ESMTP'); }
  reply(line: string) { setImmediate(() => this.emit('data', `${line}\r\n`)); }
  write(data: string) {
    this.written.push(data);
    if (data.includes('\r\n.\r\n')) return this.reply('250 queued');
    const line = data.trim();
    if (line.startsWith('EHLO')) {
      this.ehloCount += 1;
      if (this.ehloCount === 1 && this.opts.offerStartTls !== false) {
        setImmediate(() => this.emit('data', '250-fake.smtp\r\n250 STARTTLS\r\n'));
      } else this.reply('250 fake.smtp');
    } else if (line === 'STARTTLS') this.reply('220 go ahead');
    else if (line === 'AUTH LOGIN') { this.authStep = 1; this.reply('334 VXNlcm5hbWU6'); }
    else if (this.authStep === 1) { this.authStep = 2; this.reply('334 UGFzc3dvcmQ6'); }
    else if (this.authStep === 2) { this.authStep = 0; this.reply('235 authenticated'); }
    else if (line.startsWith('MAIL FROM') || line.startsWith('RCPT TO')) this.reply('250 ok');
    else if (line === 'DATA') this.reply('354 end with .');
    // QUIT: no reply needed
  }
  end() { /* closed */ }
}

test('teamC email: SMTP STARTTLS + AUTH + dot-stuffing via fake socket', async () => {
  const socket = new FakeSmtpSocket();
  const provider = new SmtpEmailProvider({
    host: 'smtp.example.in', from: 'Akspira <support@akspira.in>',
    user: 'smtp-user', pass: 'smtp-pass',
    connectFn: async () => { setImmediate(() => socket.greet()); return socket as unknown as SmtpSocketLike; },
    upgradeFn: async (s) => { socket.upgraded = true; return s; },
  });
  const r = await provider.send({
    to: 'client@test.in', subject: 'Reset\r\nBcc: evil@test.in',
    text: 'Line one\n.hidden line\nBye',
  });
  assert.deepEqual(r, { delivered: true, provider: 'smtp' });
  assert.equal(socket.upgraded, true);
  const wire = socket.written.join('');
  assert.match(wire, /STARTTLS/);
  assert.match(wire, /AUTH LOGIN/);
  assert.ok(wire.includes(Buffer.from('smtp-user').toString('base64')));
  assert.ok(!wire.includes('smtp-pass')); // only base64 on the wire
  assert.match(wire, /MAIL FROM:<support@akspira\.in>/);
  assert.match(wire, /\r\n\.\.hidden line\r\n/); // dot-stuffed
  assert.ok(!wire.includes('\r\nBcc:')); // header injection stripped
});

test('teamC email: SMTP refuses plaintext credentials / missing STARTTLS', async () => {
  const noTls = new FakeSmtpSocket({ offerStartTls: false });
  const required = new SmtpEmailProvider({
    host: 'smtp.example.in', from: 'support@akspira.in', user: 'u', pass: 'p',
    connectFn: async () => { setImmediate(() => noTls.greet()); return noTls as unknown as SmtpSocketLike; },
  });
  await assert.rejects(
    required.send({ to: 'a@test.in', subject: 'Hi', text: 'x' }), /does not offer STARTTLS/);

  const plain = new FakeSmtpSocket({ offerStartTls: false });
  const insecure = new SmtpEmailProvider({
    host: 'smtp.example.in', from: 'support@akspira.in', user: 'u', pass: 'p', startTls: 'off',
    connectFn: async () => { setImmediate(() => plain.greet()); return plain as unknown as SmtpSocketLike; },
  });
  await assert.rejects(
    insecure.send({ to: 'a@test.in', subject: 'Hi', text: 'x' }), /plaintext/);
  assert.throws(() => new SmtpEmailProvider({ host: 'h', from: 'a@b.in', user: 'u' }),
    /must be set together/);
});

test('teamC GST: invoice_only default safe, wallet mode debits incl. GST', () => {
  const def = loadConfig({} as NodeJS.ProcessEnv);
  assert.equal(def.gstMode, 'invoice_only');
  assert.deepEqual(def.walletDebitRatesPaise, def.messageRatesPaise); // ex-GST debit
  assert.equal(def.metaRatesVerified, false);
  assert.equal(parseGstMode('bogus'), 'invoice_only');
  assert.equal(parseGstMode(' WALLET '), 'wallet');

  const walletCfg = loadConfig({ BILLING_GST_MODE: 'wallet' } as NodeJS.ProcessEnv);
  assert.equal(walletCfg.walletDebitRatesPaise.marketing, Math.round(86 * 1.18)); // 101
  assert.equal(walletCfg.walletDebitRatesPaise.utility, Math.round(12 * 1.18)); // 14
  assert.deepEqual(walletDebitRates(def.messageRatesPaise, 'invoice_only', 18), def.messageRatesPaise);

  // Actual wallet debits in both modes + ledger reason truth.
  for (const [cfg, expected, reason] of [
    [def, 86, /ex-GST; GST invoice-only/],
    [walletCfg, 101, /incl\. GST 18%/],
  ] as const) {
    const store = new Store();
    const wallet = new WalletService(store, cfg.walletDebitRatesPaise,
      { gstMode: cfg.gstMode, gstRatePercent: cfg.metaGstRatePercent });
    store.walletBalances.set('proj1', 10_000);
    const cost = wallet.debitMessage('t1', 'proj1', 'marketing', 'Campaign send', 'ref1');
    assert.equal(cost, expected);
    assert.match(store.walletLedger.at(-1)!.reason, reason);
  }
});

test('teamC GST breakup: sums to charged total, split only when configured', () => {
  const b = gstBreakup(499_900, 18);
  assert.equal(b.taxableValuePaise + b.gstAmountPaise, 499_900);
  assert.equal(b.taxableValuePaise, Math.round(499_900 / 1.18));
  assert.equal(b.cgstPaise, null);
  assert.equal(b.sgstPaise, null);
  assert.equal(b.igstPaise, null);
  const intra = gstBreakup(118_000, 18, 'cgst_sgst');
  assert.equal(intra.taxableValuePaise, 100_000);
  assert.equal(intra.cgstPaise! + intra.sgstPaise!, 18_000);
  assert.equal(intra.igstPaise, 0);
  const inter = gstBreakup(118_000, 18, 'igst');
  assert.equal(inter.igstPaise, 18_000);
  assert.equal(formatInr(499_900), 'Rs.4,999.00');
  assert.equal(formatInr(10_000_000), 'Rs.1,00,000.00');
});

test('teamC billing API: rates-verified + GST mode + invoice breakup surfaced', async () => {
  const app = await startTestApp();
  try {
    const reg = await app.call('POST', '/auth/register',
      { tenantName: 'Biz', email: 'teamc@test.in', password: 'long-enough' });
    assert.equal(reg.status, 201, JSON.stringify(reg.json));
    const token = reg.json.token;
    const order = await app.call('POST', '/billing/orders',
      { kind: 'subscription', plan: 'growth' }, token);
    assert.equal(order.status, 201);
    // Invoice block: proforma (unpaid, no GSTIN), breakup sums to total.
    const inv = order.json.invoice;
    assert.equal(inv.documentType, 'proforma_invoice');
    assert.equal(inv.isTaxInvoice, false);
    assert.equal(inv.seller.gstin, null);
    assert.equal(inv.subtotalExGstPaise + inv.gstAmountPaise, order.json.amountPaise);
    assert.equal(inv.cgstPaise, null);
    assert.equal(inv.totalFormatted, 'Rs.4,999.00');
    assert.match(inv.notes.join(' '), /Not a GST tax invoice/);
    assert.equal(inv.lineItems[0].totalPaise, order.json.amountPaise);

    const billing = await app.call('GET', '/billing', undefined, token);
    assert.equal(billing.json.metaRatesVerified, false);
    assert.equal(billing.json.ratesVerified, false);
    assert.match(billing.json.metaRatesWarning, /UNVERIFIED/);
    assert.equal(billing.json.gstMode, 'invoice_only');
    assert.equal(billing.json.gstInWalletDebit, false);
    assert.deepEqual(billing.json.walletDebitRatesPaise, billing.json.metaRatesPaise);
    assert.match(billing.json.gstNote, /invoice breakup only/);
    assert.equal(billing.json.orders[0].invoice.invoiceNumber, order.json.invoiceNumber);

    // With seller GSTIN configured + paid, document becomes a tax invoice.
    app.ctx.billing.invoiceSellerGstin = '33ABCDE1234F1Z5';
    app.ctx.billing.invoiceGstSplit = 'cgst_sgst';
    await app.call('POST', `/billing/orders/${order.json.id}/reference`,
      { reference: 'UPI-TEAMC-1' }, token);
    const admin = await app.login();
    const approved = await app.call('POST', `/billing/orders/${order.json.id}/approve`, {}, admin);
    assert.equal(approved.json.invoice.documentType, 'tax_invoice');
    assert.equal(approved.json.invoice.isTaxInvoice, true);
    assert.equal(
      approved.json.invoice.cgstPaise + approved.json.invoice.sgstPaise,
      approved.json.invoice.gstAmountPaise);
  } finally { app.close(); }
});

test('teamC config guard: bad GST/storage/email env flagged in production', () => {
  const problems = productionConfigProblems({
    NODE_ENV: 'production',
    BILLING_GST_MODE: 'sometimes',
    INVOICE_GST_SPLIT: 'half',
    INVOICE_SELLER_GSTIN: 'not-a-gstin',
    STORAGE_PROVIDER: 'r2',
    EMAIL_PROVIDER: 'smtp',
    SMTP_USER: 'only-user',
  } as NodeJS.ProcessEnv);
  const joined = problems.join('\n');
  assert.match(joined, /BILLING_GST_MODE must be invoice_only/);
  assert.match(joined, /INVOICE_GST_SPLIT must be/);
  assert.match(joined, /INVOICE_SELLER_GSTIN/);
  assert.match(joined, /STORAGE_PROVIDER=r2 requires S3_ENDPOINT/);
  assert.match(joined, /EMAIL_PROVIDER=smtp requires SMTP_HOST/);
  assert.match(joined, /SMTP_USER and SMTP_PASS must be set together/);
});
