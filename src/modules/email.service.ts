import { logger } from '../core/logger.ts';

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

export function createEmailProvider(kind: string): EmailProvider {
  switch ((kind || 'console').toLowerCase()) {
    case 'console': return new ConsoleEmailProvider();
    case 'none': case 'noop': return new NoopEmailProvider();
    default:
      // Unknown provider must not silently drop password resets in prod.
      throw new Error(`EMAIL_PROVIDER=${kind} is not implemented yet (use console|none, or wire SES/SMTP)`);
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
