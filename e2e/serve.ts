// Builds the web app, then starts the real server on web/dist with a throwaway SQLite db.
import { execSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const port = process.env.E2E_PORT ?? '18321';
const db = join(tmpdir(), `hexhaven-e2e-${port}.db`);
for (const s of ['', '-wal', '-shm']) rmSync(db + s, { force: true });
execSync('npm run build', { stdio: 'inherit' });
process.env.HEXHAVEN_PORT = port;
process.env.HEXHAVEN_DB = db;
await import('../server/main.ts');
