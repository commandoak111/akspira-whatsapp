import { createHmac, timingSafeEqual } from 'node:crypto';
import { unauthorized } from './errors.ts';

export interface JwtPayload {
  sub: string;
  tenantId: string;
  role: 'owner' | 'admin' | 'agent';
  email: string;
  /** Token-version epoch at issue time; absent on pre-012 tokens = 0. */
  tv?: number;
  iat: number;
  exp: number;
}

const b64url = (buf: Buffer | string) =>
  Buffer.from(buf).toString('base64url');

export function signJwt(
  payload: Omit<JwtPayload, 'iat' | 'exp'>,
  secret: string,
  ttlSeconds = 60 * 60 * 12,
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ ...payload, iat: now, exp: now + ttlSeconds }));
  const sig = createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

export function verifyJwt(token: string, secret: string): JwtPayload {
  const parts = token.split('.');
  if (parts.length !== 3) throw unauthorized('Invalid token');
  const [header, body, sig] = parts;
  const expected = createHmac('sha256', secret).update(`${header}.${body}`).digest();
  const actual = Buffer.from(sig, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw unauthorized('Invalid token signature');
  }
  let payload: JwtPayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    throw unauthorized('Invalid token payload');
  }
  const roles = ['owner', 'admin', 'agent'];
  if (typeof payload.sub !== 'string' || !payload.sub
    || typeof payload.tenantId !== 'string' || !payload.tenantId
    || typeof payload.email !== 'string'
    || !roles.includes(payload.role)
    || (payload.tv !== undefined && (!Number.isInteger(payload.tv) || payload.tv < 0))
    || typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)
    || payload.exp < Math.floor(Date.now() / 1000)) {
    throw unauthorized('Token expired or incomplete');
  }
  return payload;
}
