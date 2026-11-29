// Local / self-hosted server. Uses Postgres if DATABASE_URL is set, else SQLite.

import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { createApp } from './app.ts';
import type { Store } from './store.ts';
import { HubResults } from './family.ts';

const port = Number(process.env.HEXHAVEN_PORT ?? 8100);
const host = process.env.HEXHAVEN_HOST ?? '127.0.0.1';
const staticDir = resolve(process.env.HEXHAVEN_STATIC ?? 'web/dist');

let store: Store;
let where: string;
if (process.env.DATABASE_URL) {
  const { PgStore } = await import('./store-pg.ts');
  store = new PgStore(process.env.DATABASE_URL);
  where = 'postgres';
} else {
  const { SqliteStore } = await import('./store-sqlite.ts');
  where = resolve(process.env.HEXHAVEN_DB ?? 'data/hexhaven.db');
  store = new SqliteStore(where);
}

const { handler } = createApp({
  store,
  staticDir,
  passphrase: process.env.HEXHAVEN_PASSPHRASE || undefined,
  familySecret: process.env.SESSION_SECRET || undefined,
  results: process.env.RESULTS_SECRET ? new HubResults(process.env.RESULTS_SECRET) : undefined,
});
const server = createServer(handler);
server.listen(port, host, () => console.log(`Hexhaven listening on http://${host}:${port} (db: ${where})`));

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    server.close();
    store.close().finally(() => process.exit(0));
  });
}
