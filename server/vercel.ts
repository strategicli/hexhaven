// Vercel Function entry. Bundled by scripts/build-vercel.ts into
// .vercel/output/functions/api.func; static files are served by Vercel's CDN.

import { createApp } from './app.ts';
import { PgStore } from './store-pg.ts';
import { HubResults } from './family.ts';

const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL;
if (!url) throw new Error('DATABASE_URL is not set (connect a Neon database to the project)');

const { handler } = createApp({
  store: new PgStore(url),
  passphrase: process.env.HEXHAVEN_PASSPHRASE || undefined,
  familySecret: process.env.SESSION_SECRET || undefined,
  results: process.env.RESULTS_SECRET ? new HubResults(process.env.RESULTS_SECRET) : undefined,
  streamMaxMs: 280_000, // Hobby functions are capped at 300 s
});

export default handler;
