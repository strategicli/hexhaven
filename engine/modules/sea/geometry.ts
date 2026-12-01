// Open Seas: board geometry helpers (islands, home islands, edge/vertex tiles).
// Pure functions of a board's hex list; island results are cached per hex array, and
// the fog reveal always makes a new hex array, so a cache entry never goes stale.

import { hexNeighbors } from '../../board.ts';
import type { Board, GameState, Hex } from '../../types.ts';

/** Tiles that are open water or not yet known are not land. */
export const isLandTerrain = (t: string): boolean => t !== 'sea' && t !== 'fog' && t !== 'lake';

export interface SeaCfg {
  homeHexes: string[];
  islandBonus: number;
  pirate: string;
  fog?: { hexes: string[]; stack: { terrain: string; number: number | null }[] };
}

/** Everything the sea module keeps in state.ext.sea. */
export interface SeaState {
  /** Ships: edge -> owner seat. */
  ships: Record<string, number>;
  /** Ships built this turn (they may not move yet). */
  built: string[];
  /** A ship was already moved this turn. */
  moved: boolean;
  /** Setup round 2: the player chose a ship (not a road) for the second piece. */
  shipNext: boolean;
  pirate: string;
  /** How many fog-stack tiles have been turned over. */
  fogUsed: number;
  /** Island tile id -> seat that claimed that island. */
  claimed: Record<string, number>;
  /** Island bonus points per seat. */
  bonus: number[];
}

export const seaOf = (state: GameState): SeaState => state.ext.sea as SeaState;
export const cfgOf = (board: Board): SeaCfg => (board.ext?.sea ?? { homeHexes: [], islandBonus: 1, pirate: '' }) as SeaCfg;

export const hexAt = (board: Board, id: string): Hex | undefined => byId(board.hexes).get(id);
export const terrainAt = (board: Board, id: string): string => hexAt(board, id)?.terrain ?? '';

const idCache = new WeakMap<Hex[], Map<string, Hex>>();
function byId(hexes: Hex[]): Map<string, Hex> {
  let m = idCache.get(hexes);
  if (!m) idCache.set(hexes, (m = new Map(hexes.map((h) => [h.id, h]))));
  return m;
}

export interface Islands {
  /** Land tile ids of each island. */
  list: string[][];
  /** Tile id -> index in `list`. */
  of: Map<string, number>;
}

const islandCache = new WeakMap<Hex[], Islands>();

/** SEA-3: groups of land tiles joined edge to edge. Fog, sea and lake are not land. */
export function islandsOf(hexes: Hex[]): Islands {
  const hit = islandCache.get(hexes);
  if (hit) return hit;
  const ids = byId(hexes);
  const land = (id: string) => isLandTerrain(ids.get(id)?.terrain ?? 'sea') && ids.has(id);
  const of = new Map<string, number>();
  const list: string[][] = [];
  for (const h of hexes) {
    if (!land(h.id) || of.has(h.id)) continue;
    const group: string[] = [];
    const stack = [h.id];
    of.set(h.id, list.length);
    while (stack.length) {
      const id = stack.pop()!;
      group.push(id);
      const t = ids.get(id)!;
      for (const [q, r] of hexNeighbors(t.q, t.r)) {
        const n = `${q},${r}`;
        if (land(n) && !of.has(n)) {
          of.set(n, list.length);
          stack.push(n);
        }
      }
    }
    list.push(group.sort());
  }
  const out = { list, of };
  islandCache.set(hexes, out);
  return out;
}

/** SEA-4: indexes of the islands that hold a home tile. */
export function homeIslandIndexes(board: Board): Set<number> {
  const { of } = islandsOf(board.hexes);
  const out = new Set<number>();
  for (const id of cfgOf(board).homeHexes) {
    const i = of.get(id);
    if (i !== undefined) out.add(i);
  }
  return out;
}

const homeCache = new WeakMap<Hex[], Set<string>>();

/** Tile ids of all home islands (current board). Cached per hex array (a game's home list never changes). */
export function homeLand(board: Board): Set<string> {
  let out = homeCache.get(board.hexes);
  if (out) return out;
  const { list } = islandsOf(board.hexes);
  out = new Set<string>();
  for (const i of homeIslandIndexes(board)) for (const id of list[i]) out.add(id);
  homeCache.set(board.hexes, out);
  return out;
}

const edgeCache = new WeakMap<Board['edges'], Map<string, string[]>>();

/** The (up to two) tiles that share side `e`. Cached: a board's sides never change. */
export function edgeHexes(board: Board, e: string): string[] {
  let m = edgeCache.get(board.edges);
  if (!m) edgeCache.set(board.edges, (m = new Map()));
  let out = m.get(e);
  if (!out) {
    const [a, b] = board.edges[e].vertices;
    const hb = board.vertices[b].hexes;
    m.set(e, (out = board.vertices[a].hexes.filter((h) => hb.includes(h))));
  }
  return out;
}

export const touchesTerrain = (board: Board, hexes: string[], terrain: string): boolean => hexes.some((h) => terrainAt(board, h) === terrain);

/** A corner or side that touches at least one tile known to be land. */
export const knownLand = (board: Board, hexes: string[]): boolean => hexes.some((h) => {
  const t = terrainAt(board, h);
  return t !== 'sea' && t !== 'fog' && t !== '';
});
