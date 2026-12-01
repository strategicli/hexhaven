// Read-only rule queries shared by decide/apply, bots and the UI.

import {
  DEV_CARDS,
  PIECE_LIMITS,
  RESOURCES,
  type Hand,
  type GameState,
  type Resource,
} from './types.ts';

export function handTotal(hand: Hand): number {
  return Object.values(hand).reduce((a, b) => a + b, 0);
}

export function canAfford(hand: Hand, cost: Hand): boolean {
  return Object.entries(cost).every(([r, n]) => (hand[r] ?? 0) >= n);
}

export function pieceCount(state: GameState, seat: number): { road: number; settlement: number; city: number } {
  const out = { road: 0, settlement: 0, city: 0 };
  for (const o of Object.values(state.roads)) if (o === seat) out.road++;
  for (const b of Object.values(state.buildings)) if (b.owner === seat) out[b.kind]++;
  return out;
}

/** Vertex is free and no neighbouring vertex has a building. */
function vertexOpen(state: GameState, v: string): boolean {
  if (state.buildings[v]) return false;
  return state.board.vertices[v].neighbors.every((n) => !state.buildings[n]);
}

/** Does `seat` have a road or building that reaches `v` (not blocked by an opponent building)? */
function reaches(state: GameState, seat: number, v: string): boolean {
  const b = state.buildings[v];
  if (b) return b.owner === seat;
  return state.board.vertices[v].edges.some((e) => state.roads[e] === seat);
}

export function legalSettlementSpots(state: GameState, seat: number): string[] {
  if (pieceCount(state, seat).settlement >= PIECE_LIMITS.settlement && state.phase !== 'setup') return [];
  const setup = state.phase === 'setup';
  return Object.keys(state.board.vertices).filter(
    (v) => vertexOpen(state, v) && (setup || state.board.vertices[v].edges.some((e) => state.roads[e] === seat)),
  );
}

export function legalCitySpots(state: GameState, seat: number): string[] {
  if (pieceCount(state, seat).city >= PIECE_LIMITS.city) return [];
  return Object.entries(state.buildings)
    .filter(([, b]) => b.owner === seat && b.kind === 'settlement')
    .map(([v]) => v);
}

/** Free edges where `seat` could put a road (setup: only next to the new settlement). */
export function legalRoadSpots(state: GameState, seat: number): string[] {
  if (state.phase === 'setup') {
    const v = state.setup?.vertex;
    return v ? state.board.vertices[v].edges.filter((e) => state.roads[e] === undefined) : [];
  }
  if (pieceCount(state, seat).road >= PIECE_LIMITS.road) return [];
  return Object.entries(state.board.edges)
    .filter(([e, info]) => state.roads[e] === undefined && info.vertices.some((v) => reaches(state, seat, v)))
    .map(([e]) => e);
}

/** Best exchange rate for giving `res` to the bank (bank ratio, 3:1 port, 2:1 port). */
export function tradeRatio(state: GameState, seat: number, res: Resource): number {
  let best = state.rules.bankRatio;
  for (const port of state.board.ports) {
    if (port.kind !== 'any' && port.kind !== res) continue;
    if (state.board.edges[port.edge].vertices.some((v) => state.buildings[v]?.owner === seat)) best = Math.min(best, port.ratio);
  }
  return best;
}

/** Longest trail through `seat`'s roads; opponent buildings end a path at that vertex. */
export function longestRoadLength(state: GameState, seat: number): number {
  const at = new Map<string, string[]>();
  for (const [e, o] of Object.entries(state.roads)) {
    if (o !== seat) continue;
    for (const v of state.board.edges[e].vertices) {
      if (!at.has(v)) at.set(v, []);
      at.get(v)!.push(e);
    }
  }
  const used = new Set<string>();
  const walk = (v: string, len: number): number => {
    let best = len;
    for (const e of at.get(v) ?? []) {
      if (used.has(e)) continue;
      const [a, b] = state.board.edges[e].vertices;
      const next = a === v ? b : a;
      used.add(e);
      const blocked = state.buildings[next] !== undefined && state.buildings[next].owner !== seat;
      best = Math.max(best, blocked ? len + 1 : walk(next, len + 1));
      used.delete(e);
    }
    return best;
  };
  let best = 0;
  for (const v of at.keys()) best = Math.max(best, walk(v, 0));
  return best;
}

export function victoryPoints(state: GameState, seat: number, opts: { includeHidden?: boolean } = {}): number {
  let vp = 0;
  for (const b of Object.values(state.buildings)) if (b.owner === seat) vp += b.kind === 'city' ? 2 : 1;
  if (state.longestRoad === seat) vp += 2;
  if (state.largestArmy === seat) vp += 2;
  if (opts.includeHidden) vp += state.players[seat].dev.vp;
  return vp;
}

/** Opponents the robber on `hex` could rob: a building there, cards in hand, friendly-robber rule. */
export function robberVictims(state: GameState, hex: string, seat: number): number[] {
  const out = new Set<number>();
  for (const [v, info] of Object.entries(state.board.vertices)) {
    const b = state.buildings[v];
    if (!b || b.owner === seat || !info.hexes.includes(hex)) continue;
    if (handTotal(state.players[b.owner].hand) === 0) continue;
    if (state.rules.friendlyRobber && victoryPoints(state, b.owner) <= 2) continue;
    out.add(b.owner);
  }
  return [...out].sort((a, b) => a - b);
}

export function devPlayable(state: GameState, seat: number, card: (typeof DEV_CARDS)[number]): number {
  const p = state.players[seat];
  return p.dev[card] - p.devNew[card];
}

export function setupSeat(players: number, step: number): number {
  return step < players ? step : 2 * players - 1 - step;
}

