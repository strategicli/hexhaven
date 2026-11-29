// Event-sourced game core.
//
//   decide(state, actor, command) -> events   (validation; may use randomness)
//   apply(state, event)           -> state    (pure fold; never random)
//   replay(events)                -> state
//
// Random outcomes are generated in decide() and stored in the event, so a saved
// or exported log replays identically forever.

import { generateBaseBoard } from './board.ts';
import { makeRng, randInt, randomSeed, type Rng } from './rng.ts';
import {
  DEFAULT_RULES,
  RESOURCES,
  TERRAIN_RESOURCE,
  type Actor,
  type AdminCommand,
  type Command,
  type DecideResult,
  type GameEvent,
  type GameState,
  type Hand,
  type HouseRules,
} from './types.ts';

export const SEAT_COLORS = ['#d64545', '#3b6fd6', '#e8902e', '#f2f2f2', '#3f9c52', '#8a5a2b'];
export const BANK_PER_RESOURCE = 19;

export function emptyHand(): Hand {
  return Object.fromEntries(RESOURCES.map((r) => [r, 0]));
}

export function handTotal(hand: Hand): number {
  return Object.values(hand).reduce((a, b) => a + b, 0);
}

export interface NewGameOptions {
  players: { name: string; color?: string }[];
  rules?: Partial<HouseRules>;
  seed?: number;
}

/** Build the opening event. The whole board is stored in it. */
export function createGameEvent(opts: NewGameOptions): GameEvent {
  if (opts.players.length < 2 || opts.players.length > 4) {
    throw new Error('Base game supports 2-4 players');
  }
  const rules = { ...DEFAULT_RULES, ...opts.rules };
  const board = generateBaseBoard(opts.seed ?? randomSeed(), { balancedSixEight: rules.balancedSixEight });
  return {
    type: 'gameCreated',
    board,
    rules,
    players: opts.players.map((p, seat) => ({ seat, name: p.name, color: p.color ?? SEAT_COLORS[seat] })),
  };
}

// ---- decide -----------------------------------------------------------------

export function decide(
  state: GameState,
  actor: Actor,
  command: Command | AdminCommand,
  rng: Rng = makeRng(randomSeed()),
): DecideResult {
  const fail = (error: string): DecideResult => ({ ok: false, error });

  if (command.type.startsWith('admin.')) {
    if (actor.kind !== 'admin') return fail('Only the room admin can do that');
    return decideAdmin(state, command as AdminCommand);
  }
  if (state.phase === 'over') return fail('The game is over');
  if (actor.seat !== state.current) return fail('Not your turn');

  switch (command.type) {
    case 'roll': {
      if (state.hasRolled) return fail('Already rolled this turn');
      const white: [number, number] = state.forcedDice ?? [randInt(rng, 1, 6), randInt(rng, 1, 6)];
      const total = white[0] + white[1];
      return { ok: true, events: [{ type: 'rolled', seat: actor.seat, dice: { white, total }, gains: production(state, total) }] };
    }
    case 'endTurn': {
      if (!state.hasRolled) return fail('Roll first');
      return { ok: true, events: [{ type: 'turnEnded', seat: actor.seat, next: (state.current + 1) % state.players.length }] };
    }
    default:
      return fail(`Unknown command ${(command as { type: string }).type}`);
  }
}

function decideAdmin(state: GameState, command: AdminCommand): DecideResult {
  switch (command.type) {
    case 'admin.forceDice':
      return { ok: true, events: [{ type: 'admin.diceForced', dice: command.dice }] };
    case 'admin.setHand': {
      if (!state.players[command.seat]) return { ok: false, error: 'No such seat' };
      for (const r of RESOURCES) {
        const want = command.hand[r] ?? state.players[command.seat].hand[r];
        const delta = want - state.players[command.seat].hand[r];
        if (want < 0 || delta > state.bank[r]) return { ok: false, error: `Bank can't cover ${r}` };
      }
      return { ok: true, events: [{ type: 'admin.handSet', seat: command.seat, hand: command.hand }] };
    }
    case 'admin.setRules':
      return { ok: true, events: [{ type: 'admin.rulesSet', rules: command.rules }] };
    case 'admin.setCurrent':
      if (!state.players[command.seat]) return { ok: false, error: 'No such seat' };
      return { ok: true, events: [{ type: 'admin.currentSet', seat: command.seat }] };
  }
}

/**
 * Resources each seat receives for a roll. Bank-shortage rule: if the bank
 * can't pay everyone owed a resource, nobody gets it unless only one seat is owed.
 */
export function production(state: GameState, total: number): Record<number, Hand> {
  const owed: Record<number, Hand> = {};
  if (total === 7) return owed;
  for (const hex of state.board.hexes) {
    if (hex.number !== total || hex.id === state.board.robber) continue;
    const res = TERRAIN_RESOURCE[hex.terrain];
    if (!res) continue;
    for (const [vid, v] of Object.entries(state.board.vertices)) {
      if (!v.hexes.includes(hex.id)) continue;
      const b = state.buildings[vid];
      if (!b) continue;
      const hand = (owed[b.owner] ??= {});
      hand[res] = (hand[res] ?? 0) + (b.kind === 'city' ? 2 : 1);
    }
  }
  for (const res of RESOURCES) {
    const seats = Object.keys(owed).filter((s) => owed[+s][res]);
    const need = seats.reduce((a, s) => a + owed[+s][res], 0);
    if (need <= state.bank[res]) continue;
    for (const s of seats) {
      owed[+s][res] = seats.length === 1 ? state.bank[res] : 0;
    }
  }
  return owed;
}

// ---- apply ------------------------------------------------------------------

export function apply(state: GameState | null, event: GameEvent): GameState {
  if (event.type === 'gameCreated') {
    return {
      phase: 'main', // M1 adds the setup phase; M0 starts in main play.
      rules: { ...event.rules },
      board: structuredClone(event.board),
      players: event.players.map((p) => ({ ...p, hand: emptyHand() })),
      bank: Object.fromEntries(RESOURCES.map((r) => [r, BANK_PER_RESOURCE])),
      current: 0,
      turn: 1,
      dice: null,
      hasRolled: false,
      forcedDice: null,
      buildings: {},
      roads: {},
      seq: 1,
    };
  }
  if (!state) throw new Error(`Event ${event.type} before gameCreated`);
  // Copy-on-write: the board's static geometry is shared between states; a
  // reducer that changes the board (robber, M1) must replace `s.board` itself.
  const s: GameState = {
    ...state,
    rules: { ...state.rules },
    players: state.players.map((p) => ({ ...p, hand: { ...p.hand } })),
    bank: { ...state.bank },
    buildings: { ...state.buildings },
    roads: { ...state.roads },
    seq: state.seq + 1,
  };

  switch (event.type) {
    case 'rolled':
      s.dice = event.dice;
      s.hasRolled = true;
      s.forcedDice = null;
      for (const [seat, gains] of Object.entries(event.gains)) {
        for (const [res, n] of Object.entries(gains)) {
          s.players[+seat].hand[res] += n;
          s.bank[res] -= n;
        }
      }
      break;
    case 'turnEnded':
      s.current = event.next;
      s.turn++;
      s.hasRolled = false;
      s.dice = null;
      break;
    case 'admin.diceForced':
      s.forcedDice = event.dice;
      break;
    case 'admin.handSet': {
      const hand = s.players[event.seat].hand;
      for (const [res, n] of Object.entries(event.hand)) {
        s.bank[res] -= n - hand[res];
        hand[res] = n;
      }
      break;
    }
    case 'admin.rulesSet':
      s.rules = { ...s.rules, ...event.rules };
      break;
    case 'admin.currentSet':
      s.current = event.seat;
      s.hasRolled = false;
      s.dice = null;
      break;
  }
  return s;
}

export function replay(events: GameEvent[]): GameState | null {
  let state: GameState | null = null;
  for (const e of events) state = apply(state, e);
  return state;
}

// ---- describe (log lines) ---------------------------------------------------

function handText(hand: Hand): string {
  return Object.entries(hand)
    .filter(([, n]) => n)
    .map(([r, n]) => `${n} ${r}`)
    .join(', ');
}

/** One plain-English log line. `before` is the state the event was applied to. */
export function describe(event: GameEvent, before: GameState | null): string {
  const name = (seat: number) => before?.players[seat]?.name ?? `Seat ${seat + 1}`;
  switch (event.type) {
    case 'gameCreated':
      return `Game started with ${event.players.map((p) => p.name).join(', ')}`;
    case 'rolled': {
      const gains = Object.entries(event.gains)
        .map(([s, h]) => [s, handText(h)] as const)
        .filter(([, t]) => t)
        .map(([s, t]) => `${name(+s)} +${t}`);
      const tail = event.dice.total === 7 ? ' — robber!' : gains.length ? ` — ${gains.join('; ')}` : ' — no production';
      return `${name(event.seat)} rolled ${event.dice.total}${tail}`;
    }
    case 'turnEnded':
      return `${name(event.seat)} ended their turn`;
    case 'admin.diceForced':
      return event.dice ? `Admin set the next roll to ${event.dice[0] + event.dice[1]}` : 'Admin cleared the forced roll';
    case 'admin.handSet':
      return `Admin set ${name(event.seat)}'s hand to ${handText(event.hand) || 'nothing'}`;
    case 'admin.rulesSet':
      return `Admin changed house rules: ${Object.entries(event.rules).map(([k, v]) => `${k}=${v}`).join(', ')}`;
    case 'admin.currentSet':
      return `Admin made it ${name(event.seat)}'s turn`;
  }
}
