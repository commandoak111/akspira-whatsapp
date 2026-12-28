import { createServer } from 'node:http';
import { createContext, createHandler, type AppContext } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { seedDemo } from '../src/seed.ts';

export async function startTestApp() {
  // Explicit minimal env (BUG-12): never inherit shell DATABASE_URL /
  // REDIS_URL / META_ACCESS_TOKEN, or tests could touch real services.
  const config = loadConfig({ JWT_SECRET: 'test-secret', WEBHOOK_VERIFY_TOKEN: 'test-verify', META_APP_SECRET: 'test-app-secret', PLATFORM_ADMIN_EMAILS: 'demo@akspira.local', PAYMENT_WEBHOOK_SECRET: 'test-payment-secret' } as NodeJS.ProcessEnv);
  const ctx: AppContext = createContext(config);
  const seeded = seedDemo(ctx)!;
  const server = createServer(createHandler(ctx));
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  const call = async (method: string, path: string, body?: unknown, token?: string, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* plain text */ }
    return { status: res.status, json, text };
  };
  const login = async () => {
    const r = await call('POST', '/auth/login', { email: 'demo@akspira.local', password: 'demo-password' });
    return r.json.token as string;
  };
  return {
    ctx, seeded, server, base, call, login,
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

export function futureDateTime(days = 3): string {
  // Slice 2: bookings enforce opening hours (demo Mon-Sat 10:00-20:00 IST),
  // so pick 11:00 IST on a non-Sunday at least `days` ahead. Deterministic
  // regardless of when the suite runs.
  const d = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  for (;;) {
    const ist = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
    if (ist.getUTCDay() !== 0) {
      const y = ist.getUTCFullYear(); const m = ist.getUTCMonth(); const day = ist.getUTCDate();
      return new Date(Date.UTC(y, m, day, 5, 30)).toISOString(); // 11:00 IST
    }
    d.setTime(d.getTime() + 24 * 60 * 60 * 1000);
  }
}
