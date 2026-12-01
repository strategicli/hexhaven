// Test helpers for the catch-up and event-deck rule sets (not a test file itself).

import { LEGACY_DEFAULTS, apply, createGameEvent, decide, legalCommands, makeRng, production, type Command, type GameEvent, type GameState, type ModuleId } from '../../index.ts';

export const rng = () => makeRng(7);

/** A main-phase game: setup played by always taking the first legal move. */
export function startGame(modules: ModuleId[], players = 3, seed = 3): GameState {
  const names = Array.from({ length: players }, (_, i) => ({ name: `P${i}` }));
  let s = apply(null, createGameEvent({ players: names, seed, rules: { modules, options: { ...LEGACY_DEFAULTS } } }));
  while (s.phase === 'setup') s = run(s, s.current, legalCommands(s, s.current)[0]);
  return s;
}

export function tryRun(s: GameState, seat: number, cmd: Command) {
  return decide(s, { kind: 'seat', seat }, cmd, rng());
}

/** Decide and apply every resulting event; throws if the move is refused. */
export function run(s: GameState, seat: number, cmd: Command): GameState {
  const r = tryRun(s, seat, cmd);
  if (!r.ok) throw new Error(`${cmd.type}: ${r.error}`);
  return r.events.reduce<GameState>((st, e) => apply(st, e), s);
}

export function events(s: GameState, seat: number, cmd: Command): GameEvent[] {
  const r = tryRun(s, seat, cmd);
  if (!r.ok) throw new Error(`${cmd.type}: ${r.error}`);
  return r.events;
}

export const refused = (s: GameState, seat: number, cmd: Command): boolean => !tryRun(s, seat, cmd).ok;

/** Make the next roll add up to `total` (admin forced dice). */
export function forceTotal(s: GameState, total: number): GameState {
  const a = Math.min(6, total - 1);
  return { ...s, forcedDice: [a, total - a] };
}

/** A non-7 total on which `pred(seatsThatGetCards)` holds. */
export function totalWhere(s: GameState, pred: (got: number[]) => boolean): number {
  for (let t = 2; t <= 12; t++) {
    if (t === 7) continue;
    const owed = production(s, t);
    if (pred(s.players.map((p) => p.seat).filter((seat) => Object.values(owed[seat] ?? {}).some((n) => n > 0)))) return t;
  }
  throw new Error('no such roll on this board');
}

/** Add `n` fake city-worth of public VP to `seat` (two per fake city). Test-only. */
export function addVp(s: GameState, seat: number, n: number): void {
  for (let i = 0; i < n; i++) s.buildings[`fake${seat}-${Object.keys(s.buildings).length}`] = { kind: 'settlement', owner: seat };
}

/** The state ready for a main-phase action: my turn, rolled, nothing pending. */
export function ready(s: GameState, seat = 0): GameState {
  return { ...s, current: seat, hasRolled: true, pending: [] };
}
