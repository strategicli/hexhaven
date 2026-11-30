// Storage interface. Two implementations:
//   store-sqlite.ts  node:sqlite (local dev, tests, scripts; zero deps)
//   store-pg.ts      Neon Postgres over HTTP (production on Vercel)
//
// Every mutation bumps rooms.version, so any server instance can tell cheaply
// whether its cached copy of a room is stale. That's what makes this work on
// serverless, where each request may hit a different instance.

export interface RoomRow {
  code: string;
  name: string;
  created: number;
  rules: string; // JSON of house-rule overrides chosen in the lobby
  version: number;
}

export interface SeatRow {
  seat: number;
  name: string;
  color: string;
  token: string | null; // null = unclaimed (e.g. after import)
  admin: number;
  /** collinsgames.com family account on this seat; null for guests. */
  person?: number | null;
  /** Difficulty ('easy' | 'medium' | 'hard') when this seat is a computer player; null for people. */
  bot?: string | null;
}

export interface EventRow {
  seq: number;
  ts: number;
  actor: string; // "seat:N" | "admin:N"
  json: string;
  reverted: number;
  /** Commands append several events at once; they share a batch id (the batch's first seq). Null on older rows. */
  batch?: number | null;
}

export interface ChatRow {
  id: number;
  ts: number;
  seat: number;
  text: string;
}

export interface ImportData {
  room: Omit<RoomRow, 'version'>;
  seats: SeatRow[];
  events: EventRow[];
  chat: Omit<ChatRow, 'id'>[];
}

export interface Store {
  getRoom(code: string): Promise<RoomRow | undefined>;
  version(code: string): Promise<number | undefined>;
  seats(code: string): Promise<SeatRow[]>;
  events(code: string): Promise<EventRow[]>;
  chatSince(code: string, afterId: number): Promise<ChatRow[]>;

  /** False if the code is already taken. */
  createRoom(room: Omit<RoomRow, 'version'>, host: SeatRow): Promise<boolean>;
  /** False if that seat number was taken concurrently. */
  addSeat(code: string, seat: SeatRow): Promise<boolean>;
  /** False unless the seat existed and was unclaimed. */
  claimSeat(code: string, seat: number, token: string, name: string, person?: number | null): Promise<boolean>;
  setAdmin(code: string, seat: number, admin: boolean): Promise<void>;
  /** Replace the room's lobby settings (JSON of house rules, modules, options). */
  setRules(code: string, rules: string): Promise<void>;
  /** Delete a computer seat. Only the LAST seat can go (nothing is renumbered). False if it isn't a bot in the last seat. */
  removeBotSeat(code: string, seat: number): Promise<boolean>;
  /**
   * Atomically mark `revert` seqs reverted and insert `rows`.
   * False if a row's seq already exists (another instance appended first).
   */
  appendEvents(code: string, rows: EventRow[], revert?: number[]): Promise<boolean>;
  addChat(code: string, ts: number, seat: number, text: string): Promise<ChatRow>;
  /** False if the code is already taken. */
  importRoom(data: ImportData): Promise<boolean>;
  roomCount(): Promise<number>;
  close(): Promise<void>;
}
