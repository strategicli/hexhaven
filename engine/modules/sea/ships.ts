// Open Seas: where ships may stand and move (SEA-10..21). Pure queries on game state.

import type { GameState } from '../../types.ts';
import { activeModules } from '../index.ts';
import { opt } from '../api.ts';
import { edgeHexes, homeLand, knownLand, seaOf, terrainAt } from './geometry.ts';

export const MAX_SHIPS = 15;
/** Ships each player may have, and what one costs (advanced rules; the constants above and below are the standard values). */
export const shipLimit = (state: GameState): number => opt<number>(state, "sea", "maxShips");
export const shipCost = (state: GameState): Record<string, number> => {
  const c: Record<string, number> = { lumber: opt<number>(state, "sea", "shipLumber"), wool: opt<number>(state, "sea", "shipWool") };
  return Object.fromEntries(Object.entries(c).filter(([, n]) => n > 0));
};
/** SEA-10: 1 lumber + 1 wool. */
export const SHIP_COST = { lumber: 1, wool: 1 };

export function shipCount(state: GameState, seat: number): number {
  return Object.values(seaOf(state).ships).filter((o) => o === seat).length;
}

/** SEA-11, 12, 16: a free side that touches sea and is not next to the pirate's tile. `ignore` = a ship treated as removed. */
export function shipSide(state: GameState, e: string, ignore?: string): boolean {
  const sea = seaOf(state);
  if (state.roads[e] !== undefined || (sea.ships[e] !== undefined && e !== ignore)) return false;
  const hs = edgeHexes(state.board, e);
  return hs.some((h) => terrainAt(state.board, h) === 'sea') && !hs.includes(sea.pirate);
}

// Knights (option knights.blockShips, on by default) and any other blocker stop a ship joining at a corner.
const blockers = (state: GameState) => activeModules(state.rules).filter((m) => m.id !== 'sea' && m.blocksVertex && !(m.id === 'knights' && !opt(state, 'knights', 'blockShips')));

/** Sides next to an own home or ship end: the only places a new or moved ship can connect. */
function nearNetwork(state: GameState, seat: number, ignore?: string): string[] {
  const vs = new Set<string>();
  for (const [v, b] of Object.entries(state.buildings)) if (b.owner === seat) vs.add(v);
  for (const [e, o] of Object.entries(seaOf(state).ships)) if (o === seat && e !== ignore) for (const v of state.board.edges[e].vertices) vs.add(v);
  return [...new Set([...vs].flatMap((v) => state.board.vertices[v].edges))];
}

/** SEA-13..15: a new ship on `e` joins an own home or an own ship; opponents' homes and knights block the corner. */
export function shipConnects(state: GameState, seat: number, e: string, ignore?: string, others = blockers(state)): boolean {
  const sea = seaOf(state);
  for (const v of state.board.edges[e].vertices) {
    const b = state.buildings[v];
    if (b) {
      if (b.owner === seat) return true;
      continue;
    }
    if (others.some((m) => m.blocksVertex!(state, seat, v, e))) continue;
    if (state.board.vertices[v].edges.some((x) => x !== e && x !== ignore && sea.ships[x] === seat)) return true;
  }
  return false;
}

/** Sides where `seat` could build a ship now (not counting cost or stock). */
export function shipSpots(state: GameState, seat: number): string[] {
  const others = blockers(state);
  return nearNetwork(state, seat).filter((e) => shipSide(state, e) && shipConnects(state, seat, e, undefined, others));
}

/** Setup (round 2): ship sides touching the new settlement. */
export function setupShipSpots(state: GameState, vertex: string): string[] {
  return state.board.vertices[vertex].edges.filter((e) => shipSide(state, e));
}

/** Setup road sides at `vertex`: free of roads and ships, and touching land that is known. */
export function setupRoadSpots(state: GameState, vertex: string): string[] {
  const sea = seaOf(state);
  return state.board.vertices[vertex].edges.filter((e) => state.roads[e] === undefined && sea.ships[e] === undefined && knownLand(state.board, edgeHexes(state.board, e)));
}

const ownAt = (state: GameState, seat: number, v: string, except: string): boolean =>
  state.buildings[v]?.owner === seat ||
  state.board.vertices[v].edges.some((x) => x !== except && (state.roads[x] === seat || seaOf(state).ships[x] === seat));
const linkedAt = (state: GameState, seat: number, v: string, except: string): boolean =>
  state.buildings[v]?.owner === seat || state.board.vertices[v].edges.some((x) => x !== except && seaOf(state).ships[x] === seat);

/** SEA-21 (a)-(d): the ship on `from` is the tip of an open route and may leave. */
export function movable(state: GameState, seat: number, from: string): boolean {
  const sea = seaOf(state);
  if (sea.ships[from] !== seat || sea.built.includes(from) || sea.moved) return false;
  if (edgeHexes(state.board, from).includes(sea.pirate)) return false;
  const [a, b] = state.board.edges[from].vertices;
  return (!ownAt(state, seat, a, from) && linkedAt(state, seat, b, from)) || (!ownAt(state, seat, b, from) && linkedAt(state, seat, a, from));
}

/** SEA-21 (e), (f): new sides for the ship on `from`, treating it as removed. */
export function moveTargets(state: GameState, seat: number, from: string): string[] {
  const others = blockers(state);
  return nearNetwork(state, seat, from).filter((e) => e !== from && shipSide(state, e, from) && shipConnects(state, seat, e, from, others));
}

/** SEA-4: setup homes only on corners that touch a home-island tile. */
export function onHomeIsland(state: GameState, v: string): boolean {
  const home = homeLand(state.board);
  return state.board.vertices[v].hexes.some((h) => home.has(h));
}
