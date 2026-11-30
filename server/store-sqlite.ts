// node:sqlite store for local dev, tests and scripts. Built into Node; no deps.

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ChatRow, EventRow, ImportData, RoomRow, SeatRow, Store } from './store.ts';

const SCHEMA = `
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS rooms (
    code TEXT PRIMARY KEY, name TEXT NOT NULL, created INTEGER NOT NULL,
    rules TEXT NOT NULL DEFAULT '{}', version INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS seats (
    room TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
    seat INTEGER NOT NULL, name TEXT NOT NULL, color TEXT NOT NULL,
    token TEXT UNIQUE, admin INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (room, seat)
  );
  CREATE TABLE IF NOT EXISTS events (
    room TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
    seq INTEGER NOT NULL, ts INTEGER NOT NULL, actor TEXT NOT NULL,
    json TEXT NOT NULL, reverted INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (room, seq)
  );
  CREATE TABLE IF NOT EXISTS chat (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
    ts INTEGER NOT NULL, seat INTEGER NOT NULL, text TEXT NOT NULL
  );
`;

const isUnique = (e: unknown) => /UNIQUE|PRIMARY KEY/i.test(String((e as Error)?.message));

export class SqliteStore implements Store {
  db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA);
    const cols = this.db.prepare('PRAGMA table_info(seats)').all() as { name: string }[];
    const ecols = this.db.prepare('PRAGMA table_info(events)').all() as { name: string }[];
    if (!ecols.some((c) => c.name === 'batch')) this.db.exec('ALTER TABLE events ADD COLUMN batch INTEGER');
    if (!cols.some((c) => c.name === 'person')) this.db.exec('ALTER TABLE seats ADD COLUMN person INTEGER');
    if (!cols.some((c) => c.name === 'bot')) this.db.exec('ALTER TABLE seats ADD COLUMN bot TEXT');
  }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  private bump(code: string) {
    this.db.prepare('UPDATE rooms SET version = version + 1 WHERE code = ?').run(code);
  }

  private insertSeat(code: string, s: SeatRow) {
    this.db.prepare('INSERT INTO seats (room, seat, name, color, token, admin, person, bot) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(code, s.seat, s.name, s.color, s.token, s.admin, s.person ?? null, s.bot ?? null);
  }

  async getRoom(code: string) {
    return this.db.prepare('SELECT code, name, created, rules, version FROM rooms WHERE code = ?').get(code) as RoomRow | undefined;
  }

  async version(code: string) {
    const row = this.db.prepare('SELECT version FROM rooms WHERE code = ?').get(code) as { version: number } | undefined;
    return row?.version;
  }

  async seats(code: string) {
    return this.db.prepare('SELECT seat, name, color, token, admin, person, bot FROM seats WHERE room = ? ORDER BY seat').all(code) as unknown as SeatRow[];
  }

  async events(code: string) {
    return this.db.prepare('SELECT seq, ts, actor, json, reverted, batch FROM events WHERE room = ? ORDER BY seq').all(code) as unknown as EventRow[];
  }

  async chatSince(code: string, afterId: number) {
    return this.db.prepare('SELECT id, ts, seat, text FROM chat WHERE room = ? AND id > ? ORDER BY id').all(code, afterId) as unknown as ChatRow[];
  }

  async createRoom(room: Omit<RoomRow, 'version'>, host: SeatRow) {
    try {
      this.tx(() => {
        this.db.prepare('INSERT INTO rooms (code, name, created, rules) VALUES (?, ?, ?, ?)').run(room.code, room.name, room.created, room.rules);
        this.insertSeat(room.code, host);
      });
      return true;
    } catch (e) {
      if (isUnique(e)) return false;
      throw e;
    }
  }

  async addSeat(code: string, seat: SeatRow) {
    try {
      this.tx(() => {
        this.insertSeat(code, seat);
        this.bump(code);
      });
      return true;
    } catch (e) {
      if (isUnique(e)) return false;
      throw e;
    }
  }

  async claimSeat(code: string, seat: number, token: string, name: string, person: number | null = null) {
    return this.tx(() => {
      const n = Number(this.db.prepare('UPDATE seats SET token = ?, name = ?, person = ? WHERE room = ? AND seat = ? AND token IS NULL').run(token, name, person, code, seat).changes);
      if (n === 1) this.bump(code);
      return n === 1;
    });
  }

  async setAdmin(code: string, seat: number, admin: boolean) {
    this.tx(() => {
      this.db.prepare('UPDATE seats SET admin = ? WHERE room = ? AND seat = ?').run(admin ? 1 : 0, code, seat);
      this.bump(code);
    });
  }

  async removeBotSeat(code: string, seat: number) {
    return this.tx(() => {
      const n = Number(this.db.prepare('DELETE FROM seats WHERE room = ? AND seat = ? AND bot IS NOT NULL').run(code, seat).changes);
      if (n !== 1) return false;
      // Two steps so no two rows ever share a seat number mid-update.
      this.db.prepare('UPDATE seats SET seat = -seat WHERE room = ? AND seat > ?').run(code, seat);
      this.db.prepare('UPDATE seats SET seat = -seat - 1 WHERE room = ? AND seat < 0').run(code);
      this.bump(code);
      return true;
    });
  }

  async appendEvents(code: string, rows: EventRow[], revert: number[] = []) {
    try {
      this.tx(() => {
        for (const seq of revert) this.db.prepare('UPDATE events SET reverted = 1 WHERE room = ? AND seq = ?').run(code, seq);
        for (const e of rows) {
          this.db.prepare('INSERT INTO events (room, seq, ts, actor, json, reverted, batch) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(code, e.seq, e.ts, e.actor, e.json, e.reverted, e.batch ?? null);
        }
        this.bump(code);
      });
      return true;
    } catch (e) {
      if (isUnique(e)) return false;
      throw e;
    }
  }

  async addChat(code: string, ts: number, seat: number, text: string) {
    return this.tx(() => {
      const id = Number(this.db.prepare('INSERT INTO chat (room, ts, seat, text) VALUES (?, ?, ?, ?)').run(code, ts, seat, text).lastInsertRowid);
      this.bump(code);
      return { id, ts, seat, text };
    });
  }

  async importRoom(d: ImportData) {
    try {
      this.tx(() => {
        this.db.prepare('INSERT INTO rooms (code, name, created, rules) VALUES (?, ?, ?, ?)').run(d.room.code, d.room.name, d.room.created, d.room.rules);
        for (const s of d.seats) this.insertSeat(d.room.code, s);
        for (const e of d.events) {
          this.db.prepare('INSERT INTO events (room, seq, ts, actor, json, reverted, batch) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(d.room.code, e.seq, e.ts, e.actor, e.json, e.reverted, e.batch ?? null);
        }
        for (const c of d.chat) this.db.prepare('INSERT INTO chat (room, ts, seat, text) VALUES (?, ?, ?, ?)').run(d.room.code, c.ts, c.seat, c.text);
      });
      return true;
    } catch (e) {
      if (isUnique(e)) return false;
      throw e;
    }
  }

  async roomCount() {
    return Number((this.db.prepare('SELECT COUNT(*) AS n FROM rooms').get() as { n: number }).n);
  }

  async close() {
    this.db.close();
  }
}
