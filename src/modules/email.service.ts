import { logger } from '../core/logger.ts';
import { signSigV4 } from '../core/sigv4.ts';

/**
 * Password-reset / notification email abstraction (Stage 4).
 * Providers: console (dev — logs the message, NEVER use in prod because the
 * reset link is sensitive), none (drops mail; reset token only via DEV_MODE).
 * A real provider (SES/SMTP/Resend) implements EmailProvider and is selected
 * by EMAIL_PROVIDER env once Karuna approves a sender domain/account.
 * No real sending happens in tests or by default.
 */
export interface EmailMessage { to: string; subject: string; text: string }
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
  method: string; headers: Record<string, string>; body: string;
}) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** Generic HTTP email API adapter (Resend-style JSON). Mock-safe: fetch injectable. */
export class HttpEmailProvider implements EmailProvider {
  name = 'http';
  apiKey: string; from: string; baseUrl: string; fetchFn: EmailFetchLike;
  constructor(opts: { apiKey: string; from: string; baseUrl?: string | null; fetchFn?: EmailFetchLike }) {
    this.apiKey = opts.apiKey; this.from = opts.from;
    this.baseUrl = (opts.baseUrl || 'https://api.resend.com').replace(/\/$/, '');
    this.fetchFn = opts.fetchFn || (globalThis.fetch as unknown as EmailFetchLike);
  }
  async send(msg: EmailMessage) {
    const res = await this.fetchFn(`${this.baseUrl}/emails`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: this.from, to: [msg.to], subject: msg.subject, text: msg.text }),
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
    this.fetchFn = opts.fetchFn || (globalThis.fetch as unknown as EmailFetchLike);
  }
  async send(msg: EmailMessage) {
    const url = `https://email.${this.region}.amazonaws.com/v2/email/outbound-emails`;
    const body = JSON.stringify({
      FromEmailAddress: this.from,
      Destination: { ToAddresses: [msg.to] },
      Content: { Simple: { Subject: { Data: msg.subject }, Body: { Text: { Data: msg.text } } } },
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

export interface EmailProviderOptions {
  from?: string | null; apiKey?: string | null; apiBaseUrl?: string | null;
  sesRegion?: string; sesAccessKeyId?: string | null; sesSecretAccessKey?: string | null;
  fetchFn?: EmailFetchLike;
}

export function createEmailProvider(kind: string, opts: EmailProviderOptions = {}): EmailProvider {
  switch ((kind || 'console').toLowerCase()) {
    case 'console': return new ConsoleEmailProvider();
    case 'none': case 'noop': return new NoopEmailProvider();
    case 'http': case 'resend': {
      if (!opts.apiKey || !opts.from) throw new Error('EMAIL_PROVIDER=http requires EMAIL_API_KEY and EMAIL_FROM');
      return new HttpEmailProvider({ apiKey: opts.apiKey, from: opts.from, baseUrl: opts.apiBaseUrl, fetchFn: opts.fetchFn });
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
      throw new Error(`EMAIL_PROVIDER=${kind} is not supported (use console|none|http|ses)`);
  }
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
