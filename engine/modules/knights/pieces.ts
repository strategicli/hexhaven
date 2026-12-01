// Keeps & Raiders knights: where they may stand, move and be promoted (KNT-30..KNT-39).

import type { GameState } from '../../types.ts';
import { KNIGHTS_PER_LEVEL, knightCount, ks, landCorner, ownRouteEdges } from './state.ts';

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
  const seen = new Set([from]);
  const queue = [from];
  while (queue.length) {
    const v = queue.shift()!;
    for (const e of state.board.vertices[v].edges) {
      if (state.roads[e] !== me.owner) continue;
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
