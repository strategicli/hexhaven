// End-to-end smoke test against a real server process.
//   node scripts/smoke.ts                 (starts its own server on a free port, temp DB)
//   node scripts/smoke.ts --url http://127.0.0.1:8100   (test a running server; creates a throwaway room)

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { parseArgs } from 'node:util';
import assert from 'node:assert/strict';
import { legalCommands } from '../engine/index.ts';

const { values } = parseArgs({ options: { url: { type: 'string' } } });

async function freePort(): Promise<number> {
  return new Promise((ok) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => ok(port));
    });
  });
}

let base = values.url;
let child: ReturnType<typeof spawn> | undefined;
let tmp: string | undefined;

if (!base) {
  tmp = mkdtempSync(join(tmpdir(), 'hexhaven-smoke-'));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['server/main.ts'], {
    env: { ...process.env, HEXHAVEN_PORT: String(port), HEXHAVEN_DB: join(tmp, 'smoke.db') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  for (let i = 0; i < 100; i++) {
    const up = await fetch(`${base}/api/health`).then((r) => r.ok, () => false);
    if (up) break;
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function call(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { 'x-seat-token': token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(`${method} ${path} -> ${res.status} ${data.error}`), { status: res.status });
  return data;
}

/** Collect SSE messages from a room stream until `until` matches or timeout. */
function watch(code: string) {
  const messages: any[] = [];
  const ctrl = new AbortController();
  const done = (async () => {
    const res = await fetch(`${base}/api/rooms/${code}/stream`, { signal: ctrl.signal });
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buf += value;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const line = chunk.split('\n').find((l) => l.startsWith('data: '));
        if (line) messages.push(JSON.parse(line.slice(6)));
      }
    }
  })().catch(() => {});
  return {
    messages,
    async waitFor(pred: (m: any) => boolean, ms = 3000) {
      const t = Date.now();
      while (Date.now() - t < ms) {
        const hit = messages.find(pred);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error('timed out waiting for SSE message');
    },
    stop: () => {
      ctrl.abort();
      return done;
    },
  };
}

let failed = false;
try {
  const health = await call('GET', '/api/health');
  assert.equal(health.ok, true);

  const host = await call('POST', '/api/rooms', { name: 'Smoke test', playerName: 'Host' });
  const p2 = await call('POST', `/api/rooms/${host.code}/join`, { playerName: 'Two' });
  const p3 = await call('POST', `/api/rooms/${host.code}/join`, { playerName: 'Three' });

  const stream = watch(host.code);
  await stream.waitFor((m) => m.kind === 'hello');

  await call('POST', `/api/rooms/${host.code}/start`, { seed: 1 }, host.token);
  await stream.waitFor((m) => m.kind === 'room' && m.room.started);

  // Setup phase: everyone takes the first legal placement until the main game starts.
  const tokens = [host.token, p2.token, p3.token];
  for (;;) {
    const { room } = await call('GET', `/api/rooms/${host.code}`);
    if (room.state.phase !== 'setup') break;
    const seat = room.state.current;
    await call('POST', `/api/rooms/${host.code}/command`, { command: legalCommands(room.state, seat)[0] }, tokens[seat]);
  }

  await assert.rejects(call('POST', `/api/rooms/${host.code}/command`, { command: { type: 'roll' } }, p2.token), /Not your turn/);
  await call('POST', `/api/rooms/${host.code}/command`, { command: { type: 'admin.forceDice', dice: [4, 4] } }, host.token);
  await call('POST', `/api/rooms/${host.code}/command`, { command: { type: 'roll' } }, host.token);
  await stream.waitFor((m) => m.kind === 'room' && m.room.state?.dice?.total === 8);

  await call('POST', `/api/rooms/${host.code}/chat`, { text: 'hello table' }, p2.token);
  await stream.waitFor((m) => m.kind === 'chat' && m.chat.text === 'hello table');

  await call('POST', `/api/rooms/${host.code}/undo`, { count: 1 }, host.token); // undoes the roll
  const after = await call('GET', `/api/rooms/${host.code}`, undefined, host.token);
  assert.equal(after.room.state.hasRolled, false);
  assert.equal(after.me.admin, true);

  const file = await call('GET', `/api/rooms/${host.code}/export?token=${host.token}`);
  assert.equal(file.format, 'hexhaven-game');
  const imported = await call('POST', '/api/rooms/import?seat=0', file);
  const reloaded = await call('GET', `/api/rooms/${imported.code}`, undefined, imported.token); // same seat, same view
  assert.deepEqual(reloaded.room.state, after.room.state);

  await stream.stop();
  console.log(`smoke ok: ${base} (room ${host.code}, imported as ${imported.code})`);
} catch (e) {
  failed = true;
  console.error('smoke FAILED:', e);
} finally {
  child?.kill();
  if (tmp) {
    await new Promise((r) => setTimeout(r, 200));
    rmSync(tmp, { recursive: true, force: true });
  }
}
process.exit(failed ? 1 : 0);
