import { createServer } from 'node:http';
import { createContext, createHandler } from './app.ts';
import { seedDemo } from './seed.ts';

const ctx = createContext();
if (process.env.SEED_DEMO !== 'false') seedDemo(ctx);
createServer(createHandler(ctx)).listen(ctx.config.port, () => {
  console.log(`Akspira WhatsApp TS API http://localhost:${ctx.config.port} (health: /health)`);
  console.log('Demo login: demo@akspira.local / demo-password (local only)');
});
