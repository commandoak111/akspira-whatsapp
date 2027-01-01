/** Structured JSON logging (one line per event). Never log secrets/tokens/passwords. */
import { AsyncLocalStorage } from 'node:async_hooks';

// WA-A21: correlation id propagates through async request/job handling
// so every log line in a request carries the x-request-id.
const correlation = new AsyncLocalStorage<string>();
export function runWithCorrelationId<T>(id: string, fn: () => T): T {
  return correlation.run(id, fn);
}
export function currentCorrelationId(): string | undefined {
  return correlation.getStore();
}
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MIN = ORDER[(process.env.LOG_LEVEL as LogLevel) || 'info'] ?? 20;

const REDACT_KEYS = /token|secret|password|passwd|authorization|pin|code|api[-_]?key|access[-_]?key|cookie|database[-_]?url|connection[-_]?string|credential|private[-_]?key/i;

// Scrub secrets embedded inside string values (URLs, error messages).
function redactString(value: string): string {
  return value
    .replace(/([?&](?:[^=&#]*(?:token|secret|password|api[-_]?key|code|pin)[^=&#]*)=)[^&#]*/gi, '$1[redacted]')
    .replace(/\b(password|passwd|secret|token|api[-_]?key|authorization)\s*[:=]\s*\S+/gi, '$1=[redacted]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/(\w+:\/\/[^:/@\s]+:)[^@\s]+(@)/g, '$1[redacted]$2');
}

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [
      k, REDACT_KEYS.test(k) ? '[redacted]' : redact(v),
    ]));
  }
  if (typeof value === 'string') return redactString(value);
  return value;
}

export function log(level: LogLevel, event: string, fields: Record<string, unknown> = {}): void {
  if (ORDER[level] < MIN) return;
  const requestId = correlation.getStore();
  const line = JSON.stringify({
    ts: new Date().toISOString(), level, event,
    ...(requestId ? { requestId } : {}),
    ...(redact(fields) as Record<string, unknown>),
  });
  if (level === 'error') console.error(line);
  else console.log(line);
}

export const logger = {
  debug: (event: string, fields?: Record<string, unknown>) => log('debug', event, fields),
  info: (event: string, fields?: Record<string, unknown>) => log('info', event, fields),
  warn: (event: string, fields?: Record<string, unknown>) => log('warn', event, fields),
  error: (event: string, fields?: Record<string, unknown>) => log('error', event, fields),
};
