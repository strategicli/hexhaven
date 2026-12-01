// HTTP layer: a tiny router over Node's req/res. The same handler runs under
// node:http locally and as a Vercel Function in production.
//
// Live updates are Server-Sent Events. Each stream checks the room's stored
// version about once a second and pushes changes. That works across serverless
// instances, which share no memory. Streams end before the platform's time
// limit, and the browser's EventSource reconnects on its own.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { HttpError, Rooms } from './rooms.ts';
import type { Store } from './store.ts';
import { HUB_URL, readSession, type ResultsSink } from './family.ts';

export interface AppOptions {
  store: Store;
  staticDir?: string;
  passphrase?: string;
  /** collinsgames.com SESSION_SECRET: lets signed-in family members play as themselves. */
  familySecret?: string;
  /** Where finished games are reported (collinsgames.com family board). */
  results?: ResultsSink;
  /** How long one SSE stream stays open (Vercel Hobby caps functions at 300 s). */
  streamMaxMs?: number;
  /** How often a stream checks for changes. */
  pollMs?: number;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
  '.ogg': 'audio/ogg',
};

type Handler = (req: IncomingMessage, res: ServerResponse, params: Record<string, string>, url: URL) => Promise<unknown>;

export function createApp(opts: AppOptions) {
  const rooms = new Rooms(opts.store, opts.results);
  const familyOf = (req: IncomingMessage) => readSession(req.headers.cookie, opts.familySecret);
  const streamMaxMs = opts.streamMaxMs ?? 280_000;
  const pollMs = opts.pollMs ?? 1000;
  const routes: { method: string; pattern: RegExp; keys: string[]; handler: Handler }[] = [];

  const route = (method: string, path: string, handler: Handler) => {
    const keys: string[] = [];
    const pattern = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
    routes.push({ method, pattern, keys, handler });
  };

  const tokenOf = (req: IncomingMessage, url: URL) =>
    (req.headers['x-seat-token'] as string | undefined) ?? url.searchParams.get('token') ?? '';

  // ---- routes ----

  route('GET', '/api/health', async () => ({ ok: true, rooms: await opts.store.roomCount() }));

  // Who is signed in to collinsgames.com on this device (null for guests).
  route('GET', '/api/family', async (req) => ({ enabled: !!opts.familySecret, hub: HUB_URL, person: familyOf(req) }));

  route('POST', '/api/unlock', async (req, res) => {
    const body = await readJson(req);
    if (!opts.passphrase) return { ok: true };
    if (!safeEqual(String(body.passphrase ?? ''), opts.passphrase)) throw new HttpError(401, 'Wrong passphrase');
    res.setHeader('set-cookie', `hh_pass=${encodeURIComponent(opts.passphrase)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000`);
    return { ok: true };
  });

  route('POST', '/api/rooms', async (req) => {
    const b = await readJson(req);
    return rooms.create(String(b.name ?? ''), String(b.playerName ?? ''), b.rules ?? {}, familyOf(req));
  });

  route('POST', '/api/rooms/import', async (req, _res, _p, url) => {
    const b = await readJson(req, 4_000_000);
    return rooms.import(b.file ?? b, Number(url.searchParams.get('seat') ?? b.seat ?? 0));
  });

  route('GET', '/api/rooms/:code', async (req, _res, p, url) => {
    const t = tokenOf(req, url);
    const room = await rooms.viewFor(p.code, t);
    const me = t ? await rooms.auth(p.code, t) : null;
    return { room, me: me ? room.seats.find((s) => s.seat === me.seat) ?? null : null };
  });

  route('POST', '/api/rooms/:code/join', async (req, _res, p) => {
    const b = await readJson(req);
    return rooms.join(p.code, String(b.playerName ?? ''), b.seat === undefined || b.seat === null ? undefined : Number(b.seat), familyOf(req));
  });

  route('POST', '/api/rooms/:code/start', async (req, _res, p, url) => {
    const b = await readJson(req);
    await rooms.start(p.code, tokenOf(req, url), b.seed === undefined ? undefined : Number(b.seed));
    return { ok: true };
  });

  route('POST', '/api/rooms/:code/command', async (req, _res, p, url) => {
    const b = await readJson(req);
    await rooms.command(p.code, tokenOf(req, url), b.command ?? b, { bots: b.bots !== false });
    return { ok: true, room: await rooms.viewFor(p.code, tokenOf(req, url)) };
  });

  // Computer players: add (admin, before start), remove (admin, before start), wake.
  route('POST', '/api/rooms/:code/bots', async (req, _res, p, url) => {
    const b = await readJson(req);
    return rooms.addBot(p.code, tokenOf(req, url), String(b.level ?? ''));
  });

  route('DELETE', '/api/rooms/:code/bots/:seat', async (req, _res, p, url) => {
    await rooms.removeBot(p.code, tokenOf(req, url), Number(p.seat));
    return { ok: true };
  });

  // Lobby settings (admin, before start): rule sets, their options, fixed board, house rules.
  route('POST', '/api/rooms/:code/rules', async (req, _res, p, url) => {
    const b = await readJson(req);
    return { rules: await rooms.setRules(p.code, tokenOf(req, url), b.rules ?? {}) };
  });

  route('POST', '/api/rooms/:code/bots/run', async (req, _res, p, url) => {
    const moves = await rooms.nudgeBots(p.code, tokenOf(req, url));
    return { moves, room: await rooms.viewFor(p.code, tokenOf(req, url)) };
  });

  route('POST', '/api/rooms/:code/shuffle', async (req, _res, p, url) => {
    const b = await readJson(req);
    return { rules: await rooms.shuffleBoard(p.code, tokenOf(req, url), b.what) };
  });

  route('POST', '/api/rooms/:code/undo', async (req, _res, p, url) => {
    const b = await readJson(req);
    await rooms.undo(p.code, tokenOf(req, url), Number(b.count ?? 1));
    return { ok: true };
  });

  route('POST', '/api/rooms/:code/admin-seat', async (req, _res, p, url) => {
    const b = await readJson(req);
    await rooms.setAdmin(p.code, tokenOf(req, url), Number(b.seat), !!b.admin);
    return { ok: true };
  });

  route('POST', '/api/rooms/:code/chat', async (req, _res, p, url) => {
    const b = await readJson(req);
    return rooms.postChat(p.code, tokenOf(req, url), String(b.text ?? ''));
  });

  route('GET', '/api/rooms/:code/export', async (req, res, p, url) => {
    if (!(await rooms.auth(p.code, tokenOf(req, url))).admin) throw new HttpError(403, 'Only the host can save the game');
    const file = await rooms.export(p.code);
    res.setHeader('content-disposition', `attachment; filename="hexhaven-${file.room.code}-${file.exportedAt.slice(0, 10)}.json"`);
    return file;
  });

  route('GET', '/api/rooms/:code/stream', async (req, res, p, url) => {
    // Read-only, so any visitor with the room code may watch; a seat token (?token=) shows that seat's own cards.
    const t = tokenOf(req, url);
    let room = await rooms.viewFor(p.code, t);
    const chat = await rooms.chat(p.code);
    let lastChat = chat.at(-1)?.id ?? 0;
    const send = (m: unknown) => res.write(`data: ${JSON.stringify(m)}\n\n`);

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 1000\n\n');
    send({ kind: 'hello', room, chat });

    let closed = false;
    req.on('close', () => (closed = true));
    const deadline = Date.now() + streamMaxMs;
    let lastWrite = Date.now();
    while (!closed && Date.now() < deadline) {
      await sleep(pollMs);
      if (closed) break;
      try {
        const v = await opts.store.version(room.code);
        if (v !== undefined && v !== room.version) {
          const fresh = await rooms.viewFor(room.code, t);
          const newChat = await opts.store.chatSince(room.code, lastChat);
          for (const c of newChat) send({ kind: 'chat', chat: c });
          lastChat = newChat.at(-1)?.id ?? lastChat;
          if (fresh.log.length !== room.log.length || JSON.stringify(fresh.seats) !== JSON.stringify(room.seats) || fresh.started !== room.started || JSON.stringify(fresh.rules) !== JSON.stringify(room.rules)) {
            send({ kind: 'room', room: fresh });
          }
          room = fresh;
          lastWrite = Date.now();
        } else if (Date.now() - lastWrite > 20_000) {
          res.write(': ping\n\n');
          lastWrite = Date.now();
        }
      } catch {
        // Transient database hiccup: keep the stream open and try again.
      }
    }
    res.end();
    return STREAMING;
  });

  // ---- dispatch ----

  async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    // Vercel routes /api/* to a single function and passes the original path.
    const forwarded = url.searchParams.get('__path');
    if (forwarded) {
      url.pathname = forwarded;
      url.searchParams.delete('__path');
    }
    try {
      if (url.pathname.startsWith('/api/')) {
        if (opts.passphrase && url.pathname !== '/api/health' && url.pathname !== '/api/unlock') {
          const cookie = /(?:^|;\s*)hh_pass=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
          const given = (req.headers['x-passphrase'] as string | undefined) ?? (cookie ? decodeURIComponent(cookie) : '');
          if (!safeEqual(given, opts.passphrase)) throw new HttpError(401, 'locked');
        }
        for (const r of routes) {
          if (r.method !== req.method) continue;
          const m = r.pattern.exec(url.pathname);
          if (!m) continue;
          const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
          const out = await r.handler(req, res, params, url);
          if (out !== STREAMING) json(res, 200, out);
          return;
        }
        throw new HttpError(404, 'No such endpoint');
      }
      await serveStatic(opts.staticDir, url.pathname, res);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) json(res, status, { error: status === 500 ? 'Server error' : (e as Error).message });
      else res.end();
    }
  }

  return { handler, rooms };
}

const STREAMING = Symbol('streaming');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage, limit = 100_000): Promise<Record<string, any>> {
  // Some hosts pre-parse the body.
  const pre = (req as IncomingMessage & { body?: unknown }).body;
  if (pre && typeof pre === 'object') return pre as Record<string, any>;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'Request too large');
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

async function serveStatic(dir: string | undefined, pathname: string, res: ServerResponse) {
  if (!dir) throw new HttpError(404, 'Not found');
  const root = resolve(dir);
  let file = normalize(join(root, decodeURIComponent(pathname)));
  if (!file.startsWith(root)) throw new HttpError(403, 'Forbidden');
  const isFile = await stat(file).then((s) => s.isFile(), () => false);
  if (!isFile) file = join(root, 'index.html'); // SPA fallback (room links like /r/ABCDE)
  const body = await readFile(file).catch(() => null);
  if (!body) throw new HttpError(404, 'Not found (did you run npm run build?)');
  res.writeHead(200, {
    'content-type': MIME[extname(file)] ?? 'application/octet-stream',
    'cache-control': file.startsWith(join(root, 'assets')) ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  res.end(body);
}
