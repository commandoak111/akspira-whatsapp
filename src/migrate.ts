import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPgPool, type PgPoolLike } from './store/pg-store.ts';

/**
 * Migration runner: applies db/migrations/*.sql in filename order, once each,
 * tracked in schema_migrations. Run: DATABASE_URL=... npm run migrate
 * (requires optional `pg` package). Compose also auto-applies on first boot
 * via docker-entrypoint-initdb.d, but this runner is the upgrade path.
 */
export async function runMigrations(pool: PgPoolLike, migrationsDir?: string): Promise<string[]> {
  const dir = migrationsDir || join(dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations');
  await pool.query(`create table if not exists schema_migrations (
    name text primary key, applied_at timestamptz not null default now())`);
  const { rows } = await pool.query('select name from schema_migrations');
  const applied = new Set(rows.map((r) => String(r.name)));
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const done: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(join(dir, file), 'utf8');
    await pool.query(sql);
    await pool.query('insert into schema_migrations (name) values ($1)', [file]);
    done.push(file);
  }
  return done;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.DATABASE_URL;
  if (!url) { console.error('DATABASE_URL is required for migrations'); process.exit(1); }
  const pool = await createPgPool(url);
  try {
    const done = await runMigrations(pool);
    console.log(done.length ? `Applied migrations: ${done.join(', ')}` : 'No pending migrations');
  } finally {
    await pool.end?.();
  }
}
