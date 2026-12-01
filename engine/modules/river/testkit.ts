// Small helpers shared by the river, caravan and harbor tests (not a test file itself).

import { LEGACY_DEFAULTS, apply, createGameEvent, decide, legalCommands, makeRng } from '../../index.ts';
import type { Command, GameEvent, GameState, ModuleId } from '../../index.ts';

export const players = [{ name: 'A' }, { name: 'B' }, { name: 'C' }];

/** A game with these rule sets, played through setup, ready for the main phase (nobody has rolled). */
export function started(modules: ModuleId[], seed = 7): GameState {
  let s = apply(null, createGameEvent({ players, seed, rules: { modules, options: { ...LEGACY_DEFAULTS } } }));
  while (s.phase === 'setup') s = step(s, s.current, legalCommands(s, s.current)[0]).state;
  return s;
}

/** Run one command; throws if it is refused. Returns the new state and the events it made. */
export function step(s: GameState, seat: number, cmd: Command): { state: GameState; events: GameEvent[] } {
  const r = decide(s, { kind: 'seat', seat }, cmd, makeRng(1));
  if (!r.ok) throw new Error(`${JSON.stringify(cmd)} refused: ${r.error}`);
  return { state: r.events.reduce<GameState>((st, e) => apply(st, e), s), events: r.events };
}

/** Why a command is refused, or null when it works. */
export function refusal(s: GameState, seat: number, cmd: Command): string | null {
  const r = decide(s, { kind: 'seat', seat }, cmd, makeRng(1));
  return r.ok ? null : r.error;
}

/** Copy of `s` where it is `seat`'s turn, rolled, nothing pending, with the given hand. */
export function mainTurn(s: GameState, seat = 0, hand: Record<string, number> = {}): GameState {
  const c = structuredClone(s);
  c.current = seat;
  c.hasRolled = true;
  c.pending = [];
  c.players[seat].hand = { brick: 0, lumber: 0, wool: 0, grain: 0, ore: 0, ...hand };
  return c;
}
