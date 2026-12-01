// Keeps & Raiders knights: where they may stand, move and be promoted (KNT-30..KNT-39).

import type { GameState } from '../../types.ts';
import { opt } from '../api.ts';
import { KNIGHTS_PER_LEVEL, knightCount, ks, landCorner, ownRouteEdges } from './state.ts';

/** KNT-34 (official, option seaKnights): knights walk and stand along ships as well as roads. */
export const seaKnights = (state: GameState): boolean => opt<boolean>(state, 'knights', 'seaKnights');

/** The sides a knight of `seat` may walk: its roads, plus its ships when knights may go to sea. */
function walkEdges(state: GameState, seat: number): Set<string> {
  return seaKnights(state) ? ownRouteEdges(state, seat) : new Set(Object.entries(state.roads).filter(([, o]) => o === seat).map(([e]) => e));
}

/** Corners joined to one of `seat`'s homes by its roads and ships (not through an opponent's home); `without` is a side treated as removed. */
export function linkedCorners(state: GameState, seat: number, without?: string): Set<string> {
  const edges = ownRouteEdges(state, seat);
  if (without) edges.delete(without);
  const seen = new Set(Object.entries(state.buildings).filter(([, b]) => b.owner === seat).map(([v]) => v));
  const queue = [...seen];
  while (queue.length) {
    const v = queue.shift()!;
    for (const e of state.board.vertices[v].edges) {
      if (!edges.has(e)) continue;
      for (const n of state.board.edges[e].vertices) {
        if (seen.has(n)) continue;
        seen.add(n);
        const home = state.buildings[n];
        if (!home || home.owner === seat) queue.push(n);
      }
    }
  }
  return seen;
}

/** KNT-30/KNT-34: empty land corners touching one of `seat`'s roads or ships. */
export function knightSpots(state: GameState, seat: number): string[] {
  const k = ks(state);
  const own = ownRouteEdges(state, seat);
  return Object.keys(state.board.vertices).filter(
    (v) => !state.buildings[v] && !k.knights[v] && landCorner(state, v) && state.board.vertices[v].edges.some((e) => own.has(e)),
  );
}

/** KNT-31: can this knight be promoted now? (level caps, fortress for mighty) */
export function canPromote(state: GameState, seat: number, v: string): boolean {
  const kn = ks(state).knights[v];
  if (!kn || kn.owner !== seat || kn.level >= 3) return false;
  if (kn.level === 2 && ks(state).levels[seat].politics < 3) return false; // KNT-20
  return knightCount(state, seat, kn.level + 1) < KNIGHTS_PER_LEVEL;
}

export const promotable = (state: GameState, seat: number) => Object.keys(ks(state).knights).filter((v) => canPromote(state, seat, v));

/** KNT-35: knights of `seat` that may take an action now. */
export function readyKnights(state: GameState, seat: number): string[] {
  return Object.entries(ks(state).knights).filter(([, k]) => k.owner === seat && k.active && !k.fresh).map(([v]) => v);
}

/**
 * KNT-36/KNT-37: corners the knight on `from` can reach along its owner's roads (not ships).
 * Paths stop at opponent homes and at any knight. `moves` are empty corners; `displaces` hold a
 * weaker opponent knight.
 */
export function knightReach(state: GameState, from: string): { moves: string[]; displaces: string[] } {
  const k = ks(state);
  const me = k.knights[from];
  const moves: string[] = [];
  const displaces: string[] = [];
  if (!me) return { moves, displaces };
  const walk = walkEdges(state, me.owner);
  const seen = new Set([from]);
  const queue = [from];
  while (queue.length) {
    const v = queue.shift()!;
    for (const e of state.board.vertices[v].edges) {
      if (!walk.has(e)) continue;
      const [a, b] = state.board.edges[e].vertices;
      const n = a === v ? b : a;
      if (seen.has(n)) continue;
      seen.add(n);
      const other = k.knights[n];
      if (other) {
        if (other.owner !== me.owner && other.level < me.level) displaces.push(n);
        continue;
      }
      const home = state.buildings[n];
      if (home && home.owner !== me.owner) continue;
      if (!home) moves.push(n);
      queue.push(n);
    }
  }
  return { moves, displaces };
}

/** KNT-37: where a knight pushed off `v` may go: empty land corners next to it along its owner's road. */
export function retreatSpots(state: GameState, v: string, owner: number, vacated: string): string[] {
  const k = ks(state);
  const out: string[] = [];
  for (const e of state.board.vertices[v].edges) {
    if (state.roads[e] !== owner) continue;
    const [a, b] = state.board.edges[e].vertices;
    const n = a === v ? b : a;
    if (state.buildings[n] || (k.knights[n] && n !== vacated) || !landCorner(state, n)) continue;
    out.push(n);
  }
  return out;
}

/** The automatic retreat (option knights.autoRetreat, on by default): the first such corner, or null. */
export const retreatSpot = (state: GameState, v: string, owner: number, vacated: string): string | null => retreatSpots(state, v, owner, vacated)[0] ?? null;

/**
 * KNT-37 (official): where a knight pushed off `v` may go: any empty land corner joined to `v` by its owner's roads
 * (the path stops at opponent homes). `vacated` is the corner the pushing knight just left.
 */
export function connectedRetreatSpots(state: GameState, v: string, owner: number, vacated: string): string[] {
  const k = ks(state);
  const walk = walkEdges(state, owner);
  const sea = seaKnights(state);
  const seen = new Set([v]);
  const queue = [v];
  const out: string[] = [];
  while (queue.length) {
    const at = queue.shift()!;
    for (const e of state.board.vertices[at].edges) {
      if (!walk.has(e)) continue;
      const [a, b] = state.board.edges[e].vertices;
      const n = a === at ? b : a;
      if (seen.has(n)) continue;
      seen.add(n);
      const home = state.buildings[n];
      if (home && home.owner !== owner) continue;
      queue.push(n);
      if (!home && (!k.knights[n] || n === vacated) && (sea || landCorner(state, n))) out.push(n);
    }
  }
  return out;
}
