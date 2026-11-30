// Neon Postgres store (production on Vercel). Uses Neon's HTTP driver: each
// query is one HTTPS round trip, with no connection pool to manage on serverless.

import { neon, type NeonQueryFunction } from '@neondatabase/serverless';
import type { ChatRow, EventRow, ImportData, RoomRow, SeatRow, Store } from './store.ts';

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS rooms (
     code TEXT PRIMARY KEY, name TEXT NOT NULL, created BIGINT NOT NULL,
     rules TEXT NOT NULL DEFAULT '{}', version INTEGER NOT NULL DEFAULT 1)`,
  `CREATE TABLE IF NOT EXISTS seats (
     room TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
     seat INTEGER NOT NULL, name TEXT NOT NULL, color TEXT NOT NULL,
     token TEXT UNIQUE, admin INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (room, seat))`,
  `CREATE TABLE IF NOT EXISTS events (
     room TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
     seq INTEGER NOT NULL, ts BIGINT NOT NULL, actor TEXT NOT NULL,
     json TEXT NOT NULL, reverted INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (room, seq))`,
  `CREATE TABLE IF NOT EXISTS chat (
     id BIGSERIAL PRIMARY KEY,
     room TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
     ts BIGINT NOT NULL, seat INTEGER NOT NULL, text TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS chat_room_id ON chat (room, id)`,
  `ALTER TABLE seats ADD COLUMN IF NOT EXISTS person INTEGER`,
  `ALTER TABLE events ADD COLUMN IF NOT EXISTS batch INTEGER`,
  `ALTER TABLE seats ADD COLUMN IF NOT EXISTS bot TEXT`,
];

const isUnique = (e: unknown) => (e as { code?: string })?.code === '23505';
const BUMP = 'UPDATE rooms SET version = version + 1 WHERE code = $1';

type Row = Record<string, unknown>;

export class PgStore implements Store {
  sql: NeonQueryFunction<false, false>;
  ready: Promise<void>;

  constructor(url: string) {
    this.sql = neon(url);
    this.ready = this.migrate();
  }

  private async migrate() {
    for (const stmt of SCHEMA) await this.sql.query(stmt);
  }

  private async q(text: string, params: unknown[] = []): Promise<Row[]> {
    await this.ready;
    return (await this.sql.query(text, params)) as Row[];
  }

  private async tx(queries: [string, unknown[]][]): Promise<Row[][]> {
    await this.ready;
    return (await this.sql.transaction(queries.map(([t, p]) => this.sql.query(t, p)))) as Row[][];
  }

  async getRoom(code: string) {
    const [r] = await this.q('SELECT code, name, created, rules, version FROM rooms WHERE code = $1', [code]);
    return r ? { code: String(r.code), name: String(r.name), created: Number(r.created), rules: String(r.rules), version: Number(r.version) } : undefined;
  }

  async version(code: string) {
    const [r] = await this.q('SELECT version FROM rooms WHERE code = $1', [code]);
    return r ? Number(r.version) : undefined;
  }

  async seats(code: string): Promise<SeatRow[]> {
    const rows = await this.q('SELECT seat, name, color, token, admin, person, bot FROM seats WHERE room = $1 ORDER BY seat', [code]);
    return rows.map((r) => ({ seat: Number(r.seat), name: String(r.name), color: String(r.color), token: (r.token as string | null) ?? null, admin: Number(r.admin), person: r.person == null ? null : Number(r.person), bot: r.bot == null ? null : String(r.bot) }));
  }

  async events(code: string): Promise<EventRow[]> {
    const rows = await this.q('SELECT seq, ts, actor, json, reverted, batch FROM events WHERE room = $1 ORDER BY seq', [code]);
    return rows.map((r) => ({ seq: Number(r.seq), ts: Number(r.ts), actor: String(r.actor), json: String(r.json), reverted: Number(r.reverted), batch: r.batch === null || r.batch === undefined ? null : Number(r.batch) }));
  }

  async chatSince(code: string, afterId: number): Promise<ChatRow[]> {
    const rows = await this.q('SELECT id, ts, seat, text FROM chat WHERE room = $1 AND id > $2 ORDER BY id', [code, afterId]);
    return rows.map((r) => ({ id: Number(r.id), ts: Number(r.ts), seat: Number(r.seat), text: String(r.text) }));
  }

  async createRoom(room: Omit<RoomRow, 'version'>, host: SeatRow) {
    try {
      await this.tx([
        ['INSERT INTO rooms (code, name, created, rules) VALUES ($1, $2, $3, $4)', [room.code, room.name, room.created, room.rules]],
        ['INSERT INTO seats (room, seat, name, color, token, admin, person, bot) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [room.code, host.seat, host.name, host.color, host.token, host.admin, host.person ?? null, host.bot ?? null]],
      ]);
      return true;
    } catch (e) {
      if (isUnique(e)) return false;
      throw e;
    }
  }

  async addSeat(code: string, s: SeatRow) {
    try {
      await this.tx([
        ['INSERT INTO seats (room, seat, name, color, token, admin, person, bot) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [code, s.seat, s.name, s.color, s.token, s.admin, s.person ?? null, s.bot ?? null]],
        [BUMP, [code]],
      ]);
      return true;
    } catch (e) {
      if (isUnique(e)) return false;
      throw e;
    }
  }

  async claimSeat(code: string, seat: number, token: string, name: string, person: number | null = null) {
    const rows = await this.q(
      `WITH c AS (UPDATE seats SET token = $1, name = $2, person = $5 WHERE room = $3 AND seat = $4 AND token IS NULL RETURNING seat)
       UPDATE rooms SET version = version + 1 WHERE code = $3 AND EXISTS (SELECT 1 FROM c) RETURNING code`,
      [token, name, code, seat, person],
    );
    return rows.length === 1;
  }

  async setAdmin(code: string, seat: number, admin: boolean) {
    await this.tx([
      ['UPDATE seats SET admin = $1 WHERE room = $2 AND seat = $3', [admin ? 1 : 0, code, seat]],
      [BUMP, [code]],
    ]);
  }

  async removeBotSeat(code: string, seat: number) {
    const rows = await this.q(
      `WITH d AS (DELETE FROM seats WHERE room = $1 AND seat = $2 AND bot IS NOT NULL RETURNING seat)
       UPDATE rooms SET version = version + 1 WHERE code = $1 AND EXISTS (SELECT 1 FROM d) RETURNING code`,
      [code, seat],
    );
    if (rows.length !== 1) return false;
    await this.tx([
      ['UPDATE seats SET seat = -seat WHERE room = $1 AND seat > $2', [code, seat]],
      ['UPDATE seats SET seat = -seat - 1 WHERE room = $1 AND seat < 0', [code]],
      [BUMP, [code]],
    ]);
    return true;
  }

  async appendEvents(code: string, rows: EventRow[], revert: number[] = []) {
    const queries: [string, unknown[]][] = [];
    if (revert.length) queries.push(['UPDATE events SET reverted = 1 WHERE room = $1 AND seq = ANY($2::int[])', [code, revert]]);
    for (const e of rows) {
      queries.push(['INSERT INTO events (room, seq, ts, actor, json, reverted, batch) VALUES ($1, $2, $3, $4, $5, $6, $7)', [code, e.seq, e.ts, e.actor, e.json, e.reverted, e.batch ?? null]]);
    }
    queries.push([BUMP, [code]]);
    try {
      await this.tx(queries);
      return true;
    } catch (e) {
      if (isUnique(e)) return false;
      throw e;
    }
  }

  async addChat(code: string, ts: number, seat: number, text: string) {
    const [r] = await this.q(
      `WITH i AS (INSERT INTO chat (room, ts, seat, text) VALUES ($1, $2, $3, $4) RETURNING id),
            u AS (${BUMP} RETURNING 1)
       SELECT id FROM i`,
      [code, ts, seat, text],
    );
    return { id: Number(r.id), ts, seat, text };
  }

  async importRoom(d: ImportData) {
    const code = d.room.code;
    const queries: [string, unknown[]][] = [
      ['INSERT INTO rooms (code, name, created, rules) VALUES ($1, $2, $3, $4)', [code, d.room.name, d.room.created, d.room.rules]],
    ];
    for (const s of d.seats) {
      queries.push(['INSERT INTO seats (room, seat, name, color, token, admin, person, bot) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [code, s.seat, s.name, s.color, s.token, s.admin, s.person ?? null, s.bot ?? null]]);
    }
    for (const e of d.events) {
      queries.push(['INSERT INTO events (room, seq, ts, actor, json, reverted, batch) VALUES ($1, $2, $3, $4, $5, $6, $7)', [code, e.seq, e.ts, e.actor, e.json, e.reverted, e.batch ?? null]]);
    }
    for (const c of d.chat) queries.push(['INSERT INTO chat (room, ts, seat, text) VALUES ($1, $2, $3, $4)', [code, c.ts, c.seat, c.text]]);
    try {
      await this.tx(queries);
      return true;
    } catch (e) {
      if (isUnique(e)) return false;
      throw e;
    }
  }

  async roomCount() {
    const [r] = await this.q('SELECT COUNT(*) AS n FROM rooms');
    return Number(r.n);
  }

  async close() {}
}
