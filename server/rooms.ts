// Room service: seats, game events, undo, chat, export/import.
// Independent of HTTP so it can be tested directly.
//
// Serverless-safe: rooms are cached per instance but re-validated against the
// stored `version` on every request. Writes use optimistic concurrency (the
// event seq is a primary key); on a conflict we reload and retry.

import { randomBytes } from 'node:crypto';
import {
  apply,
  createGameEvent,
  decide,
  describe,
  publicEvent,
  publicState,
  viewEvent,
  viewState,
  SEAT_COLORS,
  type Actor,
  type AdminCommand,
  type Command,
  type GameEvent,
  type GameState,
  randomSeed,
  secureRng,
  sanitizeRoomRules,
  type HouseRules,
} from '../engine/index.ts';
import { BOT_LEVELS, nextBotMove, type BotLevel } from '../engine/bots.ts';
import type { ChatRow, EventRow, SeatRow, Store } from './store.ts';
import { resultFor, type FamilyMember, type ResultsSink } from './family.ts';

export const MAX_SEATS = 6;
/** Hard cap on computer moves made inside one request (a safety net, a real game never gets near it). */
export const MAX_BOT_ACTIONS = 500;
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const RETRIES = 5;

/** Non-game entries in the event log (never passed to the engine). */
type MetaEvent = { type: 'meta.undo'; seqs: number[] };
type StoredEvent = GameEvent | MetaEvent;

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface LogLine {
  seq: number;
  ts: number;
  text: string;
  actor: string;
  /** Seat that acted (a person, an admin or a computer), or null for room-level lines. */
  seat: number | null;
  /** True when a computer player made this move, so the client can pace its animation. */
  bot: boolean;
  reverted: boolean;
  /** The event itself, for recent lines only, so the browser can replay computer moves step by step. */
  ev?: GameEvent;
}

export interface RoomView {
  code: string;
  name: string;
  version: number;
  started: boolean;
  seats: { seat: number; name: string; color: string; admin: boolean; claimed: boolean; bot: BotLevel | null }[];
  rules: Partial<HouseRules>;
  state: GameState | null;
  log: LogLine[];
  /** Whose eyes this view is for: a seat, null for a spectator, absent for the unhidden server-side view. */
  viewer?: number | null;
}

type Shuffle = 'tiles' | 'numbers' | 'ports' | 'all';

interface Loaded {
  code: string;
  name: string;
  version: number;
  rules: Partial<HouseRules>;
  seats: SeatRow[];
  events: EventRow[];
  state: GameState | null;
  log: LogLine[];
}

/** How many of the newest log lines carry their event in a room view. */
const RECENT_EVENTS = 80;
const token = () => randomBytes(18).toString('base64url');
/** How long a computer waits for a person to answer its trade offer before it withdraws it. */
export const OFFER_TIMEOUT_MS = 30_000;

/**
 * What the computers need to know about trade offers, read from this turn's log: which computers already offered
 * a person something (one offer per turn), and which open offers waited longer than OFFER_TIMEOUT_MS.
 */
export function offerBook(r: Loaded, humanSeats: number[], now: number): { offered: Set<number>; expired: Set<number> } {
  const offered = new Set<number>();
  const expired = new Set<number>();
  const open = new Set((r.state?.offers ?? []).map((o) => o.id));
  for (let i = r.events.length - 1; i >= 0; i--) {
    const row = r.events[i];
    if (row.reverted) continue;
    if (row.json.startsWith('{"type":"turnEnded"')) break;
    if (!row.json.startsWith('{"type":"tradeOffered"')) continue;
    const offer = (JSON.parse(row.json) as { offer: { id: number; from: number; to: number[] } }).offer;
    if (row.actor.startsWith('bot:') && offer.to.some((s) => humanSeats.includes(s))) offered.add(offer.from);
    if (open.has(offer.id) && now - row.ts > OFFER_TIMEOUT_MS) expired.add(offer.id);
  }
  return { offered, expired };
}

const isMeta = (row: EventRow) => row.json.startsWith('{"type":"meta.');
const isCreate = (row: EventRow) => row.json.startsWith('{"type":"gameCreated"');
function roomRules(input: unknown): Partial<HouseRules> {
  try {
    return sanitizeRoomRules(input);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
}

export class Rooms {
  store: Store;
  cache = new Map<string, Loaded>();

  results?: ResultsSink;

  constructor(store: Store, results?: ResultsSink) {
    this.store = store;
    this.results = results;
  }

  // ---- loading ----

  /** Cached room, re-validated against the stored version (one cheap query). */
  async load(code: string): Promise<Loaded> {
    code = code.toUpperCase();
    const version = await this.store.version(code);
    if (version === undefined) throw new HttpError(404, 'Room not found');
    const cached = this.cache.get(code);
    if (cached && cached.version === version) return cached;
    return this.reload(code);
  }

  private async reload(code: string): Promise<Loaded> {
    const [row, seats, events] = await Promise.all([this.store.getRoom(code), this.store.seats(code), this.store.events(code)]);
    if (!row) throw new HttpError(404, 'Room not found');
    const loaded: Loaded = { code, name: row.name, version: row.version, rules: JSON.parse(row.rules), seats, events, state: null, log: [] };
    rebuild(loaded);
    this.cache.set(code, loaded);
    return loaded;
  }

  /** Run a write against fresh state; retry if another instance wrote first. */
  private async withRetry<T>(code: string, fn: (room: Loaded) => Promise<T | typeof CONFLICT>): Promise<T> {
    for (let i = 0; i < RETRIES; i++) {
      const room = await this.load(code);
      const out = await fn(room);
      if (out !== CONFLICT) {
        this.cache.delete(room.code); // next read reloads the committed state
        return out;
      }
      this.cache.delete(room.code);
    }
    throw new HttpError(409, 'Too much contention; try again');
  }

  // ---- views ----

  /** The room with nothing hidden. Server-side and tests only; people get viewFor. */
  async view(code: string): Promise<RoomView> {
    return toView(await this.load(code));
  }

  /**
   * The room as the player holding `tok` may see it (other hands, bought development cards, hidden victory
   * points and stolen cards blanked). No token, or one that matches no seat, is a spectator.
   */
  async viewFor(code: string, tok: string | null | undefined): Promise<RoomView> {
    const r = await this.load(code);
    const seat = tok ? r.seats.find((s) => s.token === tok)?.seat ?? null : null;
    return toView(r, { seat });
  }

  async chat(code: string, afterId = 0): Promise<ChatRow[]> {
    const r = await this.load(code);
    return this.store.chatSince(r.code, afterId);
  }

  // ---- seats ----

  async auth(code: string, tok: string | null | undefined): Promise<SeatRow> {
    const r = await this.load(code);
    const seat = tok ? r.seats.find((s) => s.token === tok) : undefined;
    if (!seat) throw new HttpError(401, 'Not seated in this room');
    return seat;
  }

  private newCode(): string {
    return [...randomBytes(5)].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  }

  /** `family` (a signed-in collinsgames.com account) overrides the typed name. */
  async create(name: string, playerName: string, rules: Partial<HouseRules> = {}, family: FamilyMember | null = null) {
    const tok = token();
    rules = roomRules(rules);
    if (family) playerName = family.name;
    for (let i = 0; i < RETRIES; i++) {
      const code = this.newCode();
      const ok = await this.store.createRoom(
        { code, name: clean(name, 40) || 'Game night', created: Date.now(), rules: JSON.stringify({ boardSeeds: [randomSeed(), randomSeed(), randomSeed()], ...rules }) },
        { seat: 0, name: clean(playerName, 24) || 'Host', color: SEAT_COLORS[0], token: tok, admin: 1, person: family?.id ?? null },
      );
      if (ok) return { code, token: tok, seat: 0 };
    }
    throw new HttpError(500, 'Could not allocate a room code');
  }

  async join(code: string, playerName: string, seat?: number, family: FamilyMember | null = null): Promise<{ token: string; seat: number }> {
    const name = clean(family ? family.name : playerName, 24);
    if (!name) throw new HttpError(400, 'Name required');
    const tok = token();
    return this.withRetry(code, async (r) => {
      // A family member already seated here (say, on another device) gets their seat back.
      if (r.seats.some((s) => s.seat === seat && s.bot)) throw new HttpError(409, 'Seat is not available');
      const mine = family ? r.seats.find((s) => s.person === family.id && s.token) : undefined;
      if (mine) return { token: mine.token!, seat: mine.seat };
      if (seat !== undefined) {
        // Claim an existing unclaimed seat (imported games, re-issued seats).
        if (!(await this.store.claimSeat(r.code, seat, tok, name, family?.id ?? null))) throw new HttpError(409, 'Seat is not available');
        return { token: tok, seat };
      }
      if (r.state) throw new HttpError(409, 'Game already started; ask the admin for a seat');
      if (r.seats.length >= MAX_SEATS) throw new HttpError(409, 'Room is full');
      if (r.seats.some((s) => s.name.toLowerCase() === name.toLowerCase())) throw new HttpError(409, 'Name already taken');
      const next = r.seats.length;
      const ok = await this.store.addSeat(r.code, { seat: next, name, color: freeColor(r.seats), token: tok, admin: 0, person: family?.id ?? null });
      return ok ? { token: tok, seat: next } : CONFLICT;
    });
  }

  async setAdmin(code: string, tok: string, seat: number, admin: boolean): Promise<void> {
    const me = await this.auth(code, tok);
    if (!me.admin) throw new HttpError(403, 'Admin only');
    const r = await this.load(code);
    if (!r.seats.some((s) => s.seat === seat)) throw new HttpError(404, 'No such seat');
    await this.store.setAdmin(r.code, seat, admin);
    this.cache.delete(r.code);
  }

  /** Admin replaces the lobby settings (rule sets, their options, board, house rules) before the game starts. */
  async setRules(code: string, tok: string, input: unknown): Promise<Partial<HouseRules>> {
    const me = await this.auth(code, tok);
    if (!me.admin) throw new HttpError(403, 'Admin only');
    const rules = roomRules(input);
    return this.withRetry(code, async (r) => {
      if (r.state) throw new HttpError(409, 'The game has started; the host can change house rules from the Admin tab');
      await this.store.setRules(r.code, JSON.stringify(rules));
      return rules;
    });
  }

  // ---- computer players ----

  /** Admin adds a computer player to the next open seat, before the game starts. */
  async addBot(code: string, tok: string, level: string): Promise<{ seat: number; name: string }> {
    const me = await this.auth(code, tok);
    if (!me.admin) throw new HttpError(403, 'Admin only');
    if (!(BOT_LEVELS as readonly string[]).includes(level)) throw new HttpError(400, 'Level must be easy, medium or hard');
    return this.withRetry(code, async (r) => {
      if (r.state) throw new HttpError(409, 'Game already started');
      if (r.seats.length >= MAX_SEATS) throw new HttpError(409, 'Room is full');
      const label = level[0].toUpperCase() + level.slice(1);
      let name = `Computer (${label})`;
      for (let n = 2; r.seats.some((s) => s.name === name); n++) name = `Computer ${n} (${label})`;
      const next = r.seats.length;
      const ok = await this.store.addSeat(r.code, { seat: next, name, color: freeColor(r.seats), token: token(), admin: 0, person: null, bot: level });
      return ok ? { seat: next, name } : CONFLICT;
    });
  }

  /** Admin removes the computer in the LAST seat before the game starts (no renumbering, so seat numbers never shift). */
  async removeBot(code: string, tok: string, seat: number): Promise<void> {
    const me = await this.auth(code, tok);
    if (!me.admin) throw new HttpError(403, 'Admin only');
    await this.withRetry(code, async (r) => {
      if (r.state) throw new HttpError(409, 'Game already started');
      if (!r.seats.some((s) => s.seat === seat && s.bot)) throw new HttpError(404, 'No computer player in that seat');
      if (seat !== Math.max(...r.seats.map((s) => s.seat))) throw new HttpError(409, 'Only the last seat can be removed');
      return (await this.store.removeBotSeat(r.code, seat)) ? true : CONFLICT;
    });
  }

  /**
   * Let the computer players move until a person has to act. Serverless-safe: no timers,
   * the loop lives inside the request that changed the game. Each move is appended as its
   * own batch (one admin undo step per computer move). Stops at the game's end, when
   * nobody computer-controlled can act, or after MAX_BOT_ACTIONS moves.
   */
  async runBots(code: string): Promise<number> {
    let r = await this.load(code);
    if (!r.seats.some((s) => s.bot) || !r.seats.some((s) => !s.bot)) return 0; // no computers, or no person to hand the turn to
    const rng = secureRng(); // computer players roll dice and draw cards too
    let moves = 0;
    let conflicts = 0;
    // `r` is the shared cached room object and this loop mutates it (events, state, log, version) across
    // awaits, so a concurrent request on this instance can see it mid-update. That is safe because appends
    // are optimistic: a stale writer gets a conflict, drops the cache and reloads from the store.
    try {
    while (moves < MAX_BOT_ACTIONS) {
      const bots = new Map<number, BotLevel>(r.seats.filter((s) => s.bot).map((s) => [s.seat, s.bot as BotLevel]));
      if (!r.state || r.state.phase === 'over') break;
      const humanSeats = r.seats.filter((s) => !s.bot).map((s) => s.seat);
      const mv = nextBotMove(r.state, bots, rng, { humanSeats, offerHumans: r.state.rules.botOffers !== false, ...offerBook(r, humanSeats, Date.now()) });
      if (!mv) break;
      const res = decide(r.state, { kind: 'seat', seat: mv.seat }, mv.command, rng);
      if (!res.ok) break; // bots only propose legal moves; if state moved under us, stop rather than spin
      const rows = await this.append(r, `bot:${mv.seat}`, res.events);
      if (rows === CONFLICT) {
        if (++conflicts > RETRIES) break;
        this.cache.delete(r.code);
        r = await this.load(r.code);
        continue;
      }
      for (const row of rows) {
        r.events.push(row);
        fold(r, row);
      }
      r.version++;
      moves++;
    }
    } catch (e) {
      // The human's command is already saved; a computer-side failure must not turn it into an error response.
      console.error(`runBots ${code}:`, e);
    }
    this.cache.delete(r.code);
    return moves;
  }

  /** Any seated player can wake the computers (e.g. after an admin undo of a computer move). */
  async nudgeBots(code: string, tok: string): Promise<number> {
    await this.auth(code, tok);
    return this.runBots(code);
  }

  /** Re-randomize the pre-game board: the host, or anyone if the host allowed it. Only seeds change; the board is built at start. */
  async shuffleBoard(code: string, tok: string, what: Shuffle): Promise<Partial<HouseRules>> {
    const me = await this.auth(code, tok);
    if (!['tiles', 'numbers', 'ports', 'all'].includes(what)) throw new HttpError(400, 'Shuffle tiles, numbers, harbors or all');
    return this.withRetry(code, async (r) => {
      if (r.state) throw new HttpError(409, 'The game has started');
      if (!me.admin && !r.rules.anyoneShuffle) throw new HttpError(403, 'Only the host can shuffle the board');
      if (r.rules.scenario) throw new HttpError(409, 'This board is fixed');
      const seeds: [number, number, number] = [...(r.rules.boardSeeds ?? [randomSeed(), randomSeed(), randomSeed()])] as [number, number, number];
      const at = { tiles: 0, numbers: 1, ports: 2 } as const;
      for (const k of what === 'all' ? (['tiles', 'numbers', 'ports'] as const) : [what]) seeds[at[k]] = randomSeed();
      const rules = { ...r.rules, boardSeeds: seeds };
      await this.store.setRules(r.code, JSON.stringify(rules));
      return rules;
    });
  }

  // ---- game ----

  private async append(r: Loaded, actor: string, events: StoredEvent[], revert: number[] = []) {
    let seq = r.events.length;
    const rows = events.map((ev) => ({ seq: ++seq, ts: Date.now(), actor, json: JSON.stringify(ev), reverted: 0, batch: r.events.length + 1 }));
    return (await this.store.appendEvents(r.code, rows, revert)) ? rows : CONFLICT;
  }

  async start(code: string, tok: string, seed?: number): Promise<void> {
    const me = await this.auth(code, tok);
    if (!me.admin) throw new HttpError(403, 'Only the admin can start the game');
    await this.withRetry(code, async (r) => {
      if (r.state) throw new HttpError(409, 'Already started');
      if (r.seats.length < 2) throw new HttpError(409, 'Need at least 2 players');
      // New games roll for turn order unless the host switched that off (a fixed seed means a scripted test game, which keeps seat order).
      let ev;
      try {
        ev = createGameEvent({ players: r.seats.map((s) => ({ name: s.name, color: s.color })), rules: { ...(seed === undefined ? { turnOrderRoll: true } : {}), ...r.rules }, seed });
      } catch (e) {
        throw new HttpError(409, (e as Error).message); // e.g. a fixed board that is not made for this many players
      }
      return this.append(r, `admin:${me.seat}`, [ev]);
    });
    await this.runBots(code); // a computer may hold the first setup seat
  }

  /** `bots: false` skips the computer moves; the browser then wakes them with nudgeBots, so its own move comes back at once. */
  async command(code: string, tok: string, command: Command | AdminCommand, opts: { bots?: boolean } = {}): Promise<void> {
    const me = await this.auth(code, tok);
    const isAdmin = String(command?.type).startsWith('admin.');
    if (isAdmin && !me.admin) throw new HttpError(403, 'Admin only');
    if ((command as Command)?.type === 'rerollOrder' && !me.admin) throw new HttpError(403, 'Only the host can re-roll the turn order');
    const actor: Actor = isAdmin ? { kind: 'admin', seat: me.seat } : { kind: 'seat', seat: me.seat };
    await this.withRetry(code, async (r) => {
      if (!r.state) throw new HttpError(409, 'Game has not started');
      const res = decide(r.state, actor, command);
      if (!res.ok) throw new HttpError(422, res.error);
      return this.append(r, `${actor.kind}:${me.seat}`, res.events);
    });
    if (opts.bots !== false) await this.runBots(code);
    await this.report(code, false);
  }

  /** Revert the last `count` active commands (batches of events; never the gameCreated event). */
  async undo(code: string, tok: string, count = 1): Promise<void> {
    const me = await this.auth(code, tok);
    if (!me.admin) throw new HttpError(403, 'Admin only');
    await this.withRetry(code, async (r) => {
      const active = r.events.filter((e) => !e.reverted && !isMeta(e) && !isCreate(e));
      if (!active.length) throw new HttpError(409, 'Nothing to undo');
      const batchOf = (e: EventRow) => e.batch ?? e.seq;
      const batches = [...new Set(active.map(batchOf))].slice(-Math.max(1, Math.floor(count) || 1));
      const targets = active.filter((e) => batches.includes(batchOf(e))).map((t) => t.seq);
      return this.append(r, `admin:${me.seat}`, [{ type: 'meta.undo', seqs: targets }], targets);
    });
    await this.runBots(code); // undoing a computer move wakes the computer so it replays
    await this.report(code, true);
  }

  /**
   * Tell collinsgames.com about a win (family seats only). After an undo that
   * leaves no winner, take it back off the board. Awaited, because a serverless
   * function may be frozen as soon as the response is sent.
   */
  private async report(code: string, afterUndo: boolean): Promise<void> {
    if (!this.results) return;
    const r = await this.load(code);
    if (r.seats.some((s) => s.bot) || r.events.some((e) => e.actor.startsWith('bot:'))) return; // games with a computer player never count on the family board
    if (!r.seats.some((s) => typeof s.person === 'number')) return;
    const matchId = `hexhaven-${r.code}`;
    const players = resultFor(r.state, r.seats);
    if (players) await this.results.record(matchId, players, { room: r.code, turns: r.state?.turn ?? 0 });
    else if (afterUndo) await this.results.withdraw(matchId);
  }

  async postChat(code: string, tok: string, text: string): Promise<ChatRow> {
    const me = await this.auth(code, tok);
    const body = clean(text, 500);
    if (!body) throw new HttpError(400, 'Empty message');
    return this.store.addChat(code.toUpperCase(), Date.now(), me.seat, body);
  }

  // ---- export / import ----

  async export(code: string): Promise<ExportFile> {
    const r = await this.load(code);
    const chat = await this.store.chatSince(r.code, 0);
    return {
      format: 'hexhaven-game',
      version: 1,
      exportedAt: new Date().toISOString(),
      room: { code: r.code, name: r.name, rules: r.rules },
      seats: r.seats.map((s) => ({ seat: s.seat, name: s.name, color: s.color, admin: !!s.admin, bot: s.bot ?? null })),
      // Secrets still open (an unrevealed caravan vote) stay out of the file, same as in the per-seat views.
      events: r.events.map((e) => {
        const event = JSON.parse(e.json) as StoredEvent;
        return { seq: e.seq, ts: e.ts, actor: e.actor, reverted: !!e.reverted, batch: e.batch ?? null, event: r.state && !String(event.type).startsWith('meta.') ? publicEvent(event as GameEvent, r.state) : event };
      }),
      chat: chat.map(({ ts, seat, text }) => ({ ts, seat, text })),
    };
  }

  async import(file: ExportFile, claimSeat = 0): Promise<{ code: string; token: string; seat: number }> {
    if (file?.format !== 'hexhaven-game' || file.version !== 1) throw new HttpError(400, 'Not a Hexhaven v1 export');
    const claimed = file.seats.find((s) => s.seat === claimSeat);
    if (!claimed) throw new HttpError(400, 'No such seat to claim');
    if (claimed.bot) throw new HttpError(400, 'That seat is a computer player; claim a human seat');
    if (!file.seats.some((s) => !s.bot)) throw new HttpError(400, 'The game needs at least one human seat');
    // Validate by replaying before writing anything.
    let state: GameState | null = null;
    for (const e of file.events) {
      if (!e.reverted && !String(e.event?.type).startsWith('meta.')) state = apply(state, e.event as GameEvent);
    }
    const tok = token();
    for (let i = 0; i < RETRIES; i++) {
      const code = this.newCode();
      const ok = await this.store.importRoom({
        room: { code, name: clean(file.room.name, 40) || 'Imported game', created: Date.now(), rules: JSON.stringify(file.room.rules ?? {}) },
        seats: file.seats.map((s) => ({
          seat: s.seat, name: clean(s.name, 24), color: s.color,
          token: s.seat === claimSeat ? tok : s.bot ? token() : null,
          admin: s.seat === claimSeat ? 1 : 0,
          bot: s.bot && (BOT_LEVELS as readonly string[]).includes(s.bot) ? s.bot : null,
        })),
        events: file.events.map((e, n) => ({ seq: n + 1, ts: e.ts, actor: e.actor, json: JSON.stringify(e.event), reverted: e.reverted ? 1 : 0, batch: e.batch ?? null })),
        chat: file.chat.map((c) => ({ ts: c.ts, seat: c.seat, text: clean(c.text, 500) })),
      });
      if (ok) return { code, token: tok, seat: claimSeat };
    }
    throw new HttpError(500, 'Could not allocate a room code');
  }
}

const CONFLICT = Symbol('conflict');

/** First seat colour nobody has taken (seats can be removed, so index alone could collide). */
function freeColor(seats: SeatRow[]): string {
  return SEAT_COLORS.find((c) => !seats.some((s) => s.color === c)) ?? SEAT_COLORS[seats.length % SEAT_COLORS.length];
}

/** Fold one stored row into the room's state and log lines. */
function fold(room: Loaded, row: EventRow): void {
  const ev = JSON.parse(row.json) as StoredEvent;
  const who = /^(?:seat|admin|bot):(\d+)$/.exec(row.actor);
  const line = { seq: row.seq, ts: row.ts, actor: row.actor, seat: who ? Number(who[1]) : null, bot: row.actor.startsWith('bot:') };
  if (ev.type === 'meta.undo') {
    const undone = room.log.filter((l) => ev.seqs.includes(l.seq)).map((l) => l.text);
    room.log.push({ ...line, reverted: false, text: `Admin undid: ${undone.join(' / ')}` });
    return;
  }
  room.log.push({ ...line, reverted: !!row.reverted, text: describe(ev, room.state), ...(ev.type === 'gameCreated' ? {} : { ev }) });
  if (!row.reverted) room.state = apply(room.state, ev);
}

/** Replay all non-reverted events into state and log lines. */
function rebuild(room: Loaded): void {
  room.state = null;
  room.log = [];
  for (const row of room.events) fold(room, row);
}

/** `as` set = hide what that viewer (a seat, or null for a spectator) may not see. */
function toView(r: Loaded, as?: { seat: number | null }): RoomView {
  const seeEvent = (e: GameEvent) => (as ? viewEvent(e, r.state!, as.seat) : publicEvent(e, r.state!));
  return {
    code: r.code,
    name: r.name,
    version: r.version,
    ...(as ? { viewer: as.seat } : {}),
    started: r.state !== null,
    seats: r.seats.map((s) => ({ seat: s.seat, name: s.name, color: s.color, admin: !!s.admin, claimed: s.token !== null, bot: (s.bot as BotLevel | null) ?? null })),
    rules: r.rules,
    state: r.state && (as ? viewState(r.state, as.seat) : publicState(r.state)),
    log: r.log.map((l, i) => (i < r.log.length - RECENT_EVENTS && l.ev ? { ...l, ev: undefined } : l.ev && r.state ? { ...l, ev: seeEvent(l.ev) } : l)),
  };
}

export interface ExportFile {
  format: 'hexhaven-game';
  version: 1;
  exportedAt: string;
  room: { code: string; name: string; rules: Partial<HouseRules> };
  seats: { seat: number; name: string; color: string; admin: boolean; bot?: string | null }[];
  events: { seq: number; ts: number; actor: string; reverted: boolean; batch?: number | null; event: StoredEvent }[];
  chat: { ts: number; seat: number; text: string }[];
}

function clean(s: unknown, max: number): string {
  return String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
}
