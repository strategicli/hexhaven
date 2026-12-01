// Read-only rule queries shared by decide/apply, bots and the UI.

import {
  COSTS,
  DEV_CARDS,
  RESOURCES,
  type Hand,
  type GameState,
  type HouseRules,
} from './types.ts';
import { activeModules, moduleById } from './modules/index.ts';
import { baseDefault } from './modules/baseOptions.ts';
import { isOn, opt, optionValue } from './modules/api.ts';
import { coins } from './modules/coins.ts';

const mods = (state: GameState) => activeModules(state.rules);

/** An advanced base-game number ("base.<key>"): the room's value, else the standard one for this many players. */
export function baseOpt(state: { rules: HouseRules; players: unknown[] }, key: string): number {
  return state.rules.options?.[`base.${key}`] as number ?? baseDefault(key, state.players.length);
}

/** Pieces each player may have (advanced rules; standard 15 roads, 5 settlements, 4 cities). */
export function limits(state: { rules: HouseRules; players: unknown[] }): { road: number; settlement: number; city: number } {
  return { road: baseOpt(state, 'limitRoad'), settlement: baseOpt(state, 'limitSettlement'), city: baseOpt(state, 'limitCity') };
}

/** What a core build costs in this game (advanced rules; standard costs by default). */
export function baseCost(state: { rules: HouseRules; players: unknown[] }, kind: string): Hand {
  const std = (COSTS as Record<string, Hand>)[kind];
  if (!state.rules.options) return std;
  const out: Hand = {};
  for (const r of RESOURCES) {
    const n = baseOpt(state, `cost.${kind}.${r}`);
    if (n) out[r] = n;
  }
  return out;
}

export function handTotal(hand: Hand): number {
  return Object.values(hand).reduce((a, b) => a + b, 0);
}

/** RIV-18 (official, option river.coinTrading): Gold River coins ("gold") can be given in player trades. */
export function goldTrade(state: { rules: HouseRules }): boolean {
  return isOn(state, 'river') && opt<boolean>(state, 'river', 'coinTrading');
}

/** Card kinds that can appear in a player trade: every card, plus "gold" when coins are tradeable. */
export function tradeKinds(state: GameState): string[] {
  return goldTrade(state) ? [...cardKinds(state), 'gold'] : cardKinds(state);
}

/** How many of `kind` (a card, or "gold") `seat` holds. */
export function held(state: GameState, seat: number, kind: string): number {
  return kind === 'gold' ? coins(state, seat) : state.players[seat].hand[kind] ?? 0;
}

/** Can `seat` hand over this much (cards and gold)? */
export function canPay(state: GameState, seat: number, h: Hand): boolean {
  return Object.entries(h).every(([k, n]) => held(state, seat, k) >= n);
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

/** Terrain id of open water. Homes and roads need land; only sea-module pieces go on sea. */
export const SEA = 'sea';
const isSeaHex = (state: GameState, id: string) => state.board.hexes.find((h) => h.id === id)?.terrain === SEA;

/** Does corner `v` touch at least one tile that is not sea? (Always true on the base board.) */
export function landVertex(state: GameState, v: string): boolean {
  return state.board.vertices[v].hexes.some((h) => !isSeaHex(state, h));
}

/** Side can take a road: no road on it, on land, and no module piece or rule holds it (a ship, fog). */
function roadFree(state: GameState, e: string): boolean {
  return state.roads[e] === undefined && landEdge(state, e) && !mods(state).some((m) => m.blocksEdge?.(state, e));
}

/** Does side `e` border at least one tile that is not sea? */
export function landEdge(state: GameState, e: string): boolean {
  const [a, b] = state.board.edges[e].vertices;
  const hb = state.board.vertices[b].hexes;
  return state.board.vertices[a].hexes.some((h) => hb.includes(h) && !isSeaHex(state, h));
}

/** Vertex is on land, free, and no neighbouring vertex has a building. */
function vertexOpen(state: GameState, v: string): boolean {
  if (state.buildings[v] || !landVertex(state, v)) return false;
  return state.board.vertices[v].neighbors.every((n) => !state.buildings[n]);
}

/** Does `seat` have a road or building that reaches `v` (not blocked by an opponent building or a module), for building `edge`? */
function reaches(state: GameState, seat: number, v: string, edge: string): boolean {
  const b = state.buildings[v];
  if (b) return b.owner === seat;
  if (mods(state).some((m) => m.blocksVertex?.(state, seat, v, edge))) return false;
  return state.board.vertices[v].edges.some((e) => state.roads[e] === seat);
}

export function legalSettlementSpots(state: GameState, seat: number): string[] {
  if (pieceCount(state, seat).settlement >= limits(state).settlement && state.phase !== 'setup') return [];
  const setup = state.phase === 'setup';
  return Object.keys(state.board.vertices).filter(
    (v) => vertexOpen(state, v) && (setup || state.board.vertices[v].edges.some((e) => state.roads[e] === seat) || mods(state).some((m) => m.connects?.(state, seat, v))),
  );
}

export function legalCitySpots(state: GameState, seat: number): string[] {
  if (pieceCount(state, seat).city >= limits(state).city) return [];
  return Object.entries(state.buildings)
    .filter(([, b]) => b.owner === seat && b.kind === 'settlement')
    .map(([v]) => v);
}

/** Free edges where `seat` could put a road (setup: only next to the new settlement). */
export function legalRoadSpots(state: GameState, seat: number): string[] {
  if (state.phase === 'setup') {
    const v = state.setup?.vertex;
    return v ? state.board.vertices[v].edges.filter((e) => roadFree(state, e)) : [];
  }
  if (pieceCount(state, seat).road >= limits(state).road) return [];
  return Object.entries(state.board.edges)
    .filter(([e, info]) => roadFree(state, e) && info.vertices.some((v) => reaches(state, seat, v, e)))
    .map(([e]) => e);
}

/** Best exchange rate for giving `res` to the bank (bank ratio, 3:1 port, 2:1 port). */
export function tradeRatio(state: GameState, seat: number, res: string): number {
  let best = state.rules.bankRatio;
  for (const port of state.board.ports) {
    if (port.kind !== 'any' && port.kind !== res) continue;
    if (state.board.edges[port.edge].vertices.some((v) => state.buildings[v]?.owner === seat)) best = Math.min(best, (state.rules.options?.[port.kind === 'any' ? 'base.harborAny' : 'base.harborSpecial'] as number | undefined) ?? port.ratio);
  }
  for (const m of mods(state)) if (m.tradeRatio) best = m.tradeRatio(state, seat, res, best);
  return best;
}

/**
 * Longest trail through `seat`'s roads (plus module route edges such as ships, with
 * module edge weights); opponent buildings, and module blockers, end a path at that vertex.
 */
export function longestRoadLength(state: GameState, seat: number): number {
  const ms = mods(state);
  const mine = Object.entries(state.roads).filter(([, o]) => o === seat).map(([e]) => e);
  for (const m of ms) if (m.routeEdges) mine.push(...m.routeEdges(state, seat));
  const weigher = ms.filter((m) => m.edgeWeight);
  const weight = (e: string) => (weigher.length ? Math.max(1, ...weigher.map((m) => m.edgeWeight!(state, e))) : 1);
  const blocker = ms.filter((m) => m.blocksVertex);
  const at = new Map<string, string[]>();
  for (const e of mine) {
    for (const v of state.board.edges[e].vertices) {
      if (!at.has(v)) at.set(v, []);
      at.get(v)!.push(e);
    }
  }
  const used = new Set<string>();
  const walk = (v: string, len: number, from: string | null): number => {
    let best = len;
    if (from !== null && state.buildings[v] !== undefined && state.buildings[v].owner !== seat) return best;
    for (const e of at.get(v) ?? []) {
      if (used.has(e)) continue;
      if (from !== null && blocker.some((m) => m.blocksVertex!(state, seat, v, from, e))) continue;
      const [a, b] = state.board.edges[e].vertices;
      used.add(e);
      best = Math.max(best, walk(a === v ? b : a, len + weight(e), e));
      used.delete(e);
    }
    return best;
  };
  let best = 0;
  for (const v of at.keys()) best = Math.max(best, walk(v, 0, null));
  return best;
}

export function victoryPoints(state: GameState, seat: number, opts: { includeHidden?: boolean } = {}): number {
  let vp = 0;
  for (const b of Object.values(state.buildings)) if (b.owner === seat) vp += b.kind === 'city' ? 2 : 1;
  if (state.longestRoad === seat) vp += 2;
  if (state.largestArmy === seat) vp += 2;
  if (opts.includeHidden) vp += state.players[seat].dev.vp;
  for (const m of mods(state)) if (m.vp) vp += m.vp(state, seat, opts);
  return vp;
}

/** Points `seat` needs to win (house rule, adjusted by modules such as the old boot). */
export function victoryTarget(state: GameState, seat: number): number {
  let t = state.rules.victoryPoints;
  for (const m of mods(state)) if (m.victoryTarget) t = m.victoryTarget(state, seat, t);
  return t;
}

/** Most of module card `card` `seat` may hold, or null when uncapped (oil: 4, or 6 with 5-6 players). */
export function holdCap(state: GameState, seat: number, card: string): number | null {
  let cap: number | null = null;
  for (const m of mods(state)) if (m.holdCap) cap = m.holdCap(state, seat, card) ?? cap;
  return cap;
}

/** Cards `seat` may keep when a 7 is rolled. */
export function discardLimit(state: GameState, seat: number): number {
  let n = state.rules.discardLimit;
  for (const m of mods(state)) if (m.discardLimit) n = m.discardLimit(state, seat, n);
  return n;
}

/** Every card kind in this game: the five resources, then module cards (commodities, oil). */
export function cardKinds(state: GameState): string[] {
  return Object.keys(state.bank);
}

/** How many of each card kind exist in a game with these rules (bank + all hands). */
export function cardTotals(rules: HouseRules, players = 4): Record<string, number> {
  const big = isBig(players);
  const out: Record<string, number> = Object.fromEntries(RESOURCES.map((r) => [r, (rules.options?.['base.bank'] as number | undefined) ?? (big ? BANK_PER_RESOURCE_BIG : BANK_PER_RESOURCE)]));
  // 5-6 players: a rule set's own cards grow by half (12 -> 18, 15 -> 23).
  for (const m of activeModules(rules)) for (const [k, n] of Object.entries(m.cards ?? {})) {
    const set = rules.options?.[`${m.id}.bank.${k}`];
    // Oil Springs (official, new games only): 21 oil with 5-6 players, not half as many again.
    const official = big && m.id === 'oil' && !!rules.rv && optionValue(rules, 'oil.officialOil') === true;
    out[k] = typeof set === "number" ? set : official ? 21 : big ? Math.ceil(n * 1.5) : n;
  }
  return out;
}

export const BANK_PER_RESOURCE = 19;
export const BANK_PER_RESOURCE_BIG = 24;
/** Five or six players: the larger board, bigger bank and deck, and the Special Building Phase. */
export const isBig = (players: number) => players >= 5;

/** Is the Special Building Phase in play (5-6 players, room setting on)? */
export function sbpOn(state: { rules: HouseRules; players: unknown[] }): boolean {
  return isBig(state.players.length) && state.rules.specialBuild === true;
}

/** Player-facing name of a module id (falls back to the id). */
export function moduleName(id: string): string {
  return moduleById(id)?.name ?? id;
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

/** Seat that plays `index`th in turn order (the roll for turn order sets `state.order`). */
export function seatAtTurn(state: { order?: number[] }, index: number): number {
  return state.order ? state.order[index] : index;
}

/** The seat after `state.current` in turn order. */
export function nextSeat(state: { order?: number[]; current: number; players: unknown[] }): number {
  const i = state.order ? state.order.indexOf(state.current) : state.current;
  return seatAtTurn(state, (i + 1) % state.players.length);
}

export function setupSeat(players: number, step: number): number {
  return step < players ? step : 2 * players - 1 - step;
}

/**
 * What `seat` pays for `kind` now: a core build ('road', 'settlement', 'city', 'devCard') or a
 * module piece ('sea.ship', 'knights.knight', 'knights.promote') with its `base` cost, after
 * every module's `cost` hook (Pip the Planner, Apothecary). Used at decide and apply time.
 */
export function costOf(state: GameState, seat: number, kind: string, base?: Hand): Hand {
  let cost: Hand = kind in COSTS ? baseCost(state, kind) : base!;
  for (const m of mods(state)) if (m.cost) cost = m.cost(state, seat, kind, cost);
  return cost;
}

/** Longest Road: 5 or more, the holder keeps it on a tie, a tie among others leaves it unheld. Call after anything that changes routes. */
export function refreshLongestRoad(s: GameState): void {
  const lens = s.players.map((p) => longestRoadLength(s, p.seat));
  const max = Math.max(...lens);
  const minRoad = baseOpt(s, 'longestRoad');
  const holder = s.longestRoad;
  if (holder !== null && max >= minRoad && lens[holder] >= max) return;
  const best = lens.flatMap((l, seat) => (l === max && max >= minRoad ? [seat] : []));
  s.longestRoad = best.length === 1 ? best[0] : null;
}

/** Reducer step after a setup road (or ship): next placer, or the main game starts. */
export function advanceSetup(s: GameState): void {
  const setup = s.setup!;
  const n = s.players.length;
  setup.step++;
  setup.vertex = null;
  if (setup.step >= 2 * n) {
    s.setup = null;
    s.phase = 'main';
    s.current = seatAtTurn(s, 0);
    s.turn = 1;
  } else {
    s.current = seatAtTurn(s, setupSeat(n, setup.step));
  }
}

/** Reducer step after a free road (or ship) from a Road Building prompt: one fewer left. */
export function useFreeRoad(s: GameState, seat: number): void {
  const i = s.pending.findIndex((x) => x.kind === 'roadBuilding' && x.seat === seat);
  const pr = s.pending[i];
  if (pr?.kind === 'roadBuilding' && --pr.left <= 0) s.pending.splice(i, 1);
}

