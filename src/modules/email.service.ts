import { connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { logger } from '../core/logger.ts';
import { signSigV4 } from '../core/sigv4.ts';
import type { AppConfig } from '../config.ts';

/**
 * Password-reset / notification email abstraction (Stage 4).
 * Providers: console (dev mock — logs to/subject only, delivered:false),
 * none (drops mail), http/resend (Resend-style JSON API), ses (SES v2
 * SigV4), smtp (SDK-free SMTP with STARTTLS). Selected by EMAIL_PROVIDER
 * env; mock default, live sending only when fully env-configured with a
 * sender Karuna approves. No real sending happens in tests.
 */
export interface EmailMessage {
  to: string; subject: string; text: string;
  html?: string; replyTo?: string;
}
export interface EmailProvider {
  name: string;
  send(msg: EmailMessage): Promise<{ delivered: boolean; provider: string }>;
}

export class ConsoleEmailProvider implements EmailProvider {
  name = 'console';
  sent: EmailMessage[] = []; // inspectable in tests/dev
  async send(msg: EmailMessage) {
    this.sent.push(msg);
    logger.warn('email.console_provider', { to: msg.to, subject: msg.subject });
    return { delivered: false, provider: this.name }; // logged only, not delivered
  }
}

export class NoopEmailProvider implements EmailProvider {
  name = 'none';
  async send(_msg: EmailMessage) { return { delivered: false, provider: this.name }; }
}

export type EmailFetchLike = (url: string, init: {
  method: string; headers: Record<string, string>; body: string; signal?: AbortSignal;
}) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** WA-A17: every external email fetch is time-bounded (10s). */
export const EMAIL_FETCH_TIMEOUT_MS = 10_000;
export function emailFetchWithTimeout(fetchFn: EmailFetchLike): EmailFetchLike {
  return (url, init) => fetchFn(url, { ...init, signal: AbortSignal.timeout(EMAIL_FETCH_TIMEOUT_MS) });
}

/** Generic HTTP email API adapter (Resend-style JSON). Mock-safe: fetch injectable. */
export class HttpEmailProvider implements EmailProvider {
  name: string;
  apiKey: string; from: string; baseUrl: string; fetchFn: EmailFetchLike;
  constructor(opts: { apiKey: string; from: string; baseUrl?: string | null; fetchFn?: EmailFetchLike; name?: string }) {
    this.name = opts.name || 'http';
    this.apiKey = opts.apiKey; this.from = opts.from;
    this.baseUrl = (opts.baseUrl || 'https://api.resend.com').replace(/\/$/, '');
    this.fetchFn = emailFetchWithTimeout(opts.fetchFn || (globalThis.fetch as unknown as EmailFetchLike));
  }
  async send(msg: EmailMessage) {
    const res = await this.fetchFn(`${this.baseUrl}/emails`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from: this.from, to: [msg.to], subject: msg.subject, text: msg.text,
        ...(msg.html ? { html: msg.html } : {}),
        ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
      }),
    });
    if (!res.ok) throw new Error(`Email API send failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
    return { delivered: true, provider: this.name };
  }
}

/** Amazon SES v2 adapter (SigV4). Mock-safe: fetch injectable, no call unless configured. */
export class SesEmailProvider implements EmailProvider {
  name = 'ses';
  region: string; from: string; accessKeyId: string; secretAccessKey: string; fetchFn: EmailFetchLike;
  constructor(opts: { region: string; from: string; accessKeyId: string; secretAccessKey: string; fetchFn?: EmailFetchLike }) {
    this.region = opts.region; this.from = opts.from;
    this.accessKeyId = opts.accessKeyId; this.secretAccessKey = opts.secretAccessKey;
    this.fetchFn = emailFetchWithTimeout(opts.fetchFn || (globalThis.fetch as unknown as EmailFetchLike));
  }
  async send(msg: EmailMessage) {
    const url = `https://email.${this.region}.amazonaws.com/v2/email/outbound-emails`;
    const body = JSON.stringify({
      FromEmailAddress: this.from,
      Destination: { ToAddresses: [msg.to] },
      ...(msg.replyTo ? { ReplyToAddresses: [msg.replyTo] } : {}),
      Content: { Simple: { Subject: { Data: msg.subject }, Body: {
        Text: { Data: msg.text },
        ...(msg.html ? { Html: { Data: msg.html } } : {}),
      } } },
    });
    const headers = signSigV4({
      method: 'POST', url, region: this.region, service: 'ses',
      accessKeyId: this.accessKeyId, secretAccessKey: this.secretAccessKey,
      headers: { 'content-type': 'application/json' }, body,
    });
    const res = await this.fetchFn(url, { method: 'POST', headers, body });
    if (!res.ok) throw new Error(`SES send failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
    return { delivered: true, provider: this.name };
  }
}

/** Minimal socket surface the SMTP client needs (net/tls sockets + test fakes). */
export interface SmtpSocketLike {
  write(data: string): void;
  end(): void;
  on(event: 'data', cb: (chunk: Buffer | string) => void): unknown;
  on(event: 'error', cb: (err: Error) => void): unknown;
  on(event: 'close' | 'end', cb: () => void): unknown;
}
export interface SmtpOptions {
  host: string; port?: number; secure?: boolean; // secure = implicit TLS (465)
  user?: string | null; pass?: string | null; from: string;
  /** required (default): fail if STARTTLS not offered; auto: use if offered; off: plaintext. */
  startTls?: 'auto' | 'required' | 'off';
  /** Never send AUTH credentials over plaintext unless explicitly allowed. */
  allowInsecureAuth?: boolean;
  timeoutMs?: number; heloName?: string;
  connectFn?: (o: { host: string; port: number; secure: boolean; timeoutMs: number }) => Promise<SmtpSocketLike>;
  upgradeFn?: (socket: SmtpSocketLike, host: string) => Promise<SmtpSocketLike>;
}

function defaultSmtpConnect(o: { host: string; port: number; secure: boolean; timeoutMs: number }): Promise<SmtpSocketLike> {
  return new Promise((resolve, reject) => {
    const socket = o.secure
      ? tlsConnect({ host: o.host, port: o.port, servername: o.host })
      : netConnect({ host: o.host, port: o.port });
    socket.setTimeout(o.timeoutMs);
    const onError = (e: Error) => reject(e);
    socket.once('error', onError);
    socket.once(o.secure ? 'secureConnect' : 'connect', () => {
      socket.removeListener('error', onError);
      resolve(socket as unknown as SmtpSocketLike);
    });
  });
}
function defaultSmtpUpgrade(socket: SmtpSocketLike, host: string): Promise<SmtpSocketLike> {
  return new Promise((resolve, reject) => {
    const tls = tlsConnect({ socket: socket as unknown as Socket, servername: host });
    tls.once('error', reject);
    tls.once('secureConnect', () => resolve(tls as unknown as SmtpSocketLike));
  });
}

/** Strip CR/LF so message fields can never inject extra SMTP headers/commands. */
const headerSafe = (v: string) => v.replace(/[\r\n]+/g, ' ').trim();
/** Bare addr-spec from `Name <a@b>` or `a@b`; throws on anything unusable. */
export function smtpAddress(raw: string): string {
  const m = headerSafe(raw).match(/<([^<>\s]+@[^<>\s]+)>/);
  const addr = m ? m[1] : headerSafe(raw);
  if (!/^[^@\s<>]+@[^@\s<>]+$/.test(addr)) throw new Error(`Invalid email address: ${addr.slice(0, 80)}`);
  return addr;
}

/**
 * SDK-free SMTP provider (EHLO / STARTTLS / AUTH LOGIN / DATA).
 * Env-gated: constructed only for EMAIL_PROVIDER=smtp with SMTP_HOST +
 * EMAIL_FROM. Socket factory injectable so tests run a scripted fake
 * server with zero network. Credentials are never logged or echoed in
 * errors (only the server reply line is surfaced).
 */
export class SmtpEmailProvider implements EmailProvider {
  name = 'smtp';
  opts: Required<Pick<SmtpOptions, 'host' | 'from'>> & SmtpOptions;
  constructor(opts: SmtpOptions) {
    if (!opts.host || !opts.from) throw new Error('EMAIL_PROVIDER=smtp requires SMTP_HOST and EMAIL_FROM');
    if (Boolean(opts.user) !== Boolean(opts.pass)) {
      throw new Error('SMTP_USER and SMTP_PASS must be set together (or both unset)');
    }
    this.opts = opts;
  }

  async send(msg: EmailMessage) {
    const o = this.opts;
    const port = o.port ?? (o.secure ? 465 : 587);
    const timeoutMs = o.timeoutMs ?? 15_000;
    const connectFn = o.connectFn || defaultSmtpConnect;
    const upgradeFn = o.upgradeFn || defaultSmtpUpgrade;
    let socket = await connectFn({ host: o.host, port, secure: Boolean(o.secure), timeoutMs });
    let buffer = '';
    let lines: string[] = [];
    let waiter: ((line: string) => void) | null = null;
    let failure: Error | null = null;
    const attached = new Set<SmtpSocketLike>();
    const attach = (s: SmtpSocketLike) => {
      if (attached.has(s)) return; // STARTTLS upgrade may return the same object in tests
      attached.add(s);
      s.on('data', (chunk) => {
        buffer += chunk.toString();
        let idx: number;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx).replace(/\r$/, '');
          buffer = buffer.slice(idx + 1);
          if (waiter) { const w = waiter; waiter = null; w(line); } else lines.push(line);
        }
      });
      s.on('error', (e) => { failure = e; if (waiter) { const w = waiter; waiter = null; w(''); } });
      s.on('close', () => { if (waiter) { const w = waiter; waiter = null; w(''); } });
    };
    attach(socket);
    const nextLine = (): Promise<string> => new Promise((resolve, reject) => {
      if (failure) return reject(failure);
      const queued = lines.shift();
      if (queued !== undefined) return resolve(queued);
      const timer = setTimeout(() => reject(new Error(`SMTP timeout after ${timeoutMs}ms`)), timeoutMs);
      waiter = (line) => { clearTimeout(timer); failure ? reject(failure) : resolve(line); };
    });
    /** Read a (possibly multiline) SMTP reply; returns code + all lines. */
    const reply = async (): Promise<{ code: number; lines: string[] }> => {
      const out: string[] = [];
      for (;;) {
        const line = await nextLine();
        if (!line) throw new Error('SMTP connection closed unexpectedly');
        out.push(line);
        const m = line.match(/^(\d{3})([ -])/);
        if (!m) throw new Error(`Malformed SMTP reply: ${line.slice(0, 120)}`);
        if (m[2] === ' ') return { code: Number(m[1]), lines: out };
      }
    };
    const command = async (line: string, expect: number[], what: string) => {
      socket.write(`${line}\r\n`);
      const r = await reply();
      if (!expect.includes(r.code)) {
        throw new Error(`SMTP ${what} failed (${r.code}): ${r.lines.join(' ').slice(0, 200)}`);
      }
      return r;
    };
    try {
      const greeting = await reply();
      if (greeting.code !== 220) throw new Error(`SMTP greeting failed (${greeting.code})`);
      const helo = headerSafe(o.heloName || 'akspira.local');
      let ehlo = await command(`EHLO ${helo}`, [250], 'EHLO');
      let encrypted = Boolean(o.secure);
      const startTls = o.startTls ?? 'required';
      if (!encrypted && startTls !== 'off') {
        const offered = ehlo.lines.some((l) => /STARTTLS/i.test(l));
        if (offered) {
          await command('STARTTLS', [220], 'STARTTLS');
          socket = await upgradeFn(socket, o.host);
          buffer = ''; lines = []; failure = null;
          attach(socket);
          encrypted = true;
          ehlo = await command(`EHLO ${helo}`, [250], 'EHLO after STARTTLS');
        } else if (startTls === 'required') {
          throw new Error('SMTP server does not offer STARTTLS and SMTP_STARTTLS=required; refusing plaintext');
        }
      }
      if (o.user && o.pass) {
        if (!encrypted && !o.allowInsecureAuth) {
          throw new Error('Refusing to send SMTP credentials over a plaintext connection (enable TLS or SMTP_ALLOW_INSECURE_AUTH)');
        }
        await command('AUTH LOGIN', [334], 'AUTH LOGIN');
        await command(Buffer.from(o.user).toString('base64'), [334], 'AUTH username');
        await command(Buffer.from(o.pass).toString('base64'), [235], 'AUTH password');
      }
      const fromAddr = smtpAddress(o.from);
      const toAddr = smtpAddress(msg.to);
      await command(`MAIL FROM:<${fromAddr}>`, [250], 'MAIL FROM');
      await command(`RCPT TO:<${toAddr}>`, [250, 251], 'RCPT TO');
      await command('DATA', [354], 'DATA');
      const boundary = `akspira-${Date.now().toString(36)}`;
      const headers = [
        `From: ${headerSafe(o.from)}`,
        `To: ${headerSafe(msg.to)}`,
        ...(msg.replyTo ? [`Reply-To: ${headerSafe(msg.replyTo)}`] : []),
        `Subject: ${headerSafe(msg.subject)}`,
        `Date: ${new Date().toUTCString()}`,
        'MIME-Version: 1.0',
        msg.html
          ? `Content-Type: multipart/alternative; boundary="${boundary}"`
          : 'Content-Type: text/plain; charset=utf-8',
      ];
      const body = msg.html
        ? [`--${boundary}`, 'Content-Type: text/plain; charset=utf-8', '', msg.text,
           `--${boundary}`, 'Content-Type: text/html; charset=utf-8', '', msg.html,
           `--${boundary}--`].join('\r\n')
        : msg.text;
      // Dot-stuffing: a lone '.' line must not end DATA early.
      const stuffed = body.replace(/\r\n/g, '\n').split('\n')
        .map((l) => (l.startsWith('.') ? `.${l}` : l)).join('\r\n');
      socket.write(`${headers.join('\r\n')}\r\n\r\n${stuffed}\r\n.\r\n`);
      const done = await reply();
      if (done.code !== 250) throw new Error(`SMTP message rejected (${done.code}): ${done.lines.join(' ').slice(0, 200)}`);
      try { socket.write('QUIT\r\n'); } catch { /* already delivered */ }
      return { delivered: true, provider: this.name };
    } finally {
      try { socket.end(); } catch { /* ignore */ }
    }
  }
}

export interface EmailProviderOptions {
  from?: string | null; apiKey?: string | null; apiBaseUrl?: string | null;
  sesRegion?: string; sesAccessKeyId?: string | null; sesSecretAccessKey?: string | null;
  smtpHost?: string | null; smtpPort?: number; smtpSecure?: boolean;
  smtpUser?: string | null; smtpPass?: string | null;
  smtpStartTls?: 'auto' | 'required' | 'off'; smtpTimeoutMs?: number; smtpAllowInsecureAuth?: boolean;
  smtpConnectFn?: SmtpOptions['connectFn']; smtpUpgradeFn?: SmtpOptions['upgradeFn'];
  fetchFn?: EmailFetchLike;
}

export function createEmailProvider(kind: string, opts: EmailProviderOptions = {}): EmailProvider {
  switch ((kind || 'console').toLowerCase()) {
    case 'console': return new ConsoleEmailProvider();
    case 'none': case 'noop': return new NoopEmailProvider();
    case 'http': case 'resend': {
      if (!opts.apiKey || !opts.from) throw new Error('EMAIL_PROVIDER=http|resend requires EMAIL_API_KEY and EMAIL_FROM');
      return new HttpEmailProvider({
        apiKey: opts.apiKey, from: opts.from, baseUrl: opts.apiBaseUrl,
        fetchFn: opts.fetchFn, name: (kind || '').toLowerCase(),
      });
    }
    case 'smtp': {
      if (!opts.smtpHost || !opts.from) throw new Error('EMAIL_PROVIDER=smtp requires SMTP_HOST and EMAIL_FROM');
      return new SmtpEmailProvider({
        host: opts.smtpHost, port: opts.smtpPort, secure: opts.smtpSecure,
        user: opts.smtpUser, pass: opts.smtpPass, from: opts.from,
        startTls: opts.smtpStartTls, timeoutMs: opts.smtpTimeoutMs,
        allowInsecureAuth: opts.smtpAllowInsecureAuth,
        connectFn: opts.smtpConnectFn, upgradeFn: opts.smtpUpgradeFn,
      });
    }
    case 'ses': {
      if (!opts.from || !opts.sesAccessKeyId || !opts.sesSecretAccessKey) {
        throw new Error('EMAIL_PROVIDER=ses requires EMAIL_FROM, SES_ACCESS_KEY_ID and SES_SECRET_ACCESS_KEY');
      }
      return new SesEmailProvider({
        region: opts.sesRegion || 'ap-south-1', from: opts.from,
        accessKeyId: opts.sesAccessKeyId, secretAccessKey: opts.sesSecretAccessKey, fetchFn: opts.fetchFn,
      });
    }
    default:
      // Unknown provider must not silently drop password resets in prod.
      throw new Error(`EMAIL_PROVIDER=${kind} is not supported (use console|none|http|resend|ses|smtp)`);
  }
}

/** Secret-free email status for ops/UI data (never includes keys/passwords). */
export function emailStatus(config: AppConfig) {
  const kind = config.emailProvider;
  const live = ['http', 'resend', 'ses', 'smtp'].includes(kind);
  const configured = !live
    || (['http', 'resend'].includes(kind) && Boolean(config.emailApiKey && config.emailFrom))
    || (kind === 'ses' && Boolean(config.emailFrom && config.sesAccessKeyId && config.sesSecretAccessKey))
    || (kind === 'smtp' && Boolean(config.smtpHost && config.emailFrom));
  return {
    provider: kind, live, configured,
    fromConfigured: Boolean(config.emailFrom),
    ...(live ? {} : { warning: 'Mock email provider: password-reset/invite mail is not delivered. Configure EMAIL_PROVIDER=resend|ses|smtp with a verified sender before client onboarding.' }),
  };
}

export function passwordResetEmail(to: string, resetUrl: string): EmailMessage {
  return {
    to,
    subject: 'Reset your Akspira WhatsApp password',
    text: [
      'Vanakkam,',
      '',
      'A password reset was requested for your Akspira WhatsApp account.',
      `Reset link (valid 1 hour, single use): ${resetUrl}`,
      '',
      'If you did not request this, ignore this email — your password is unchanged.',
      '— Akspira',
    ].join('\n'),
  };
}

export function inviteEmail(to: string, businessName: string, role: string, inviteUrl: string): EmailMessage {
  return {
    to,
    subject: `You are invited to ${businessName} on Akspira WhatsApp`,
    text: [
      'Vanakkam,', '',
      `You have been invited to join ${businessName} on Akspira WhatsApp as ${role}.`,
      `Accept the invite (valid 7 days, single use): ${inviteUrl}`, '',
      'If you did not expect this invite, ignore this email.',
      '— Akspira',
    ].join('\n'),
  };
}
