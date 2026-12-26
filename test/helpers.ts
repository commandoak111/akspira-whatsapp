import { createServer } from 'node:http';
import { createContext, createHandler, type AppContext } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { seedDemo } from '../src/seed.ts';

export async function startTestApp() {
  const config = loadConfig({ ...process.env, JWT_SECRET: 'test-secret', WEBHOOK_VERIFY_TOKEN: 'test-verify', META_APP_SECRET: 'test-app-secret' });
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
  const d = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return d.toISOString();
}
