// Computer players. Pure: state in, one command out, no I/O and no hidden memory
// (a serverless request may be the only thing that ever sees a bot's turn).
//
//   chooseBotCommand(state, seat, level, rng) -> Command | null
//
// null means "nothing for this seat to do right now" (not its turn, waiting on
// someone else's prompt, or waiting for trade answers). Anything returned has
// passed decide(), so a bot can never submit an illegal move.
//
//   easy    random legal moves, but it builds when it can so games end
//   medium  greedy: best-pip spots, city > settlement > road > dev card, sane robber
//   hard    plans the cheapest route to a victory point (spots, ports, longest road,
//           largest army), trades with the bank at its best ratios and with other
//           bots, and aims the robber at the leader

import { edgeKey } from './board.ts';
import { decide, legalCommands } from './game.ts';
import { makeRng, type Rng } from './rng.ts';
import {
  canAfford,
  devPlayable,
  handTotal,
  legalCitySpots,
  legalRoadSpots,
  legalSettlementSpots,
  longestRoadLength,
  pieceCount,
  tradeRatio,
  victoryPoints,
} from './rules.ts';
import {
  COSTS,
  DEV_CARDS,
  PIECE_LIMITS,
  RESOURCES,
  TERRAIN_RESOURCE,
  type Board,
  type Command,
  type GameState,
  type Hand,
  type Hex,
  type Port,
  type Resource,
} from './types.ts';

export type BotLevel = 'easy' | 'medium' | 'hard';
export const BOT_LEVELS: readonly BotLevel[] = ['easy', 'medium', 'hard'];

export interface BotOptions {
  /** Seats that are computers. Hard only offers player trades to these (a human may never answer). Default: everyone. */
  botSeats?: readonly number[];
}

// ---- board knowledge (cached per board) ---------------------------------------

type Prod = Record<Resource, number>;
interface Geo {
  hex: Map<string, Hex>;
  prod: Map<string, Prod>;
  ports: Map<string, Port[]>;
}
const geoCache = new WeakMap<object, Geo>();

const pipsOf = (n: number | null) => (n ? 6 - Math.abs(7 - n) : 0);
const zero = (): Prod => ({ brick: 0, lumber: 0, wool: 0, grain: 0, ore: 0 });

function geo(board: Board): Geo {
  let g = geoCache.get(board.hexes);
  if (g) return g;
  g = { hex: new Map(board.hexes.map((h) => [h.id, h])), prod: new Map(), ports: new Map() };
  for (const [v, info] of Object.entries(board.vertices)) {
    const p = zero();
    for (const hid of info.hexes) {
      const h = g.hex.get(hid)!;
      const r = TERRAIN_RESOURCE[h.terrain];
      if (r) p[r] += pipsOf(h.number);
    }
    g.prod.set(v, p);
  }
  for (const port of board.ports) {
    for (const v of board.edges[port.edge].vertices) g.ports.set(v, [...(g.ports.get(v) ?? []), port]);
  }
  geoCache.set(board.hexes, g);
  return g;
}

const sum = (p: Record<string, number>) => Object.values(p).reduce((a, b) => a + b, 0);

/** Pips per resource across a seat's buildings (cities count double). */
function production(state: GameState, seat: number): Prod {
  const g = geo(state.board);
  const out = zero();
  for (const [v, b] of Object.entries(state.buildings)) {
    if (b.owner !== seat) continue;
    const p = g.prod.get(v)!;
    for (const r of RESOURCES) out[r] += p[r] * (b.kind === 'city' ? 2 : 1);
  }
  return out;
}

function vertexOpen(state: GameState, v: string): boolean {
  if (state.buildings[v]) return false;
  return state.board.vertices[v].neighbors.every((n) => !state.buildings[n]);
}

// ---- site value ---------------------------------------------------------------

const WEIGHT: Prod = { brick: 1.0, lumber: 1.0, wool: 0.7, grain: 1.25, ore: 1.2 };

function siteValue(state: GameState, seat: number, v: string, level: BotLevel): number {
  const g = geo(state.board);
  const p = g.prod.get(v)!;
  const mine = production(state, seat);
  const fresh = RESOURCES.filter((r) => p[r] > 0 && mine[r] === 0).length;
  if (level !== 'hard') return sum(p) + 2 * fresh + 0.5 * RESOURCES.filter((r) => p[r] > 0).length;

  let val = 0;
  for (const r of RESOURCES) val += p[r] * WEIGHT[r] * (mine[r] === 0 ? 1.25 : 1);
  val += 2.5 * fresh;
  for (const port of g.ports.get(v) ?? []) {
    if (port.kind === 'any') val += 0.8 + 0.08 * (sum(mine) + sum(p));
    else {
      const have = mine[port.kind] + p[port.kind];
      if (have >= 3) val += 0.3 * have + 0.5;
    }
  }
  // Room to grow: open vertices two steps away.
  const info = state.board.vertices[v];
  const seen = new Set<string>();
  for (const n of info.neighbors) for (const m of state.board.vertices[n].neighbors) if (m !== v && !info.neighbors.includes(m) && vertexOpen(state, m)) seen.add(m);
  return val + 0.1 * seen.size;
}

// ---- expansion: where can roads lead? -----------------------------------------

interface Target {
  vertex: string;
  dist: number;
  /** First free edge to build along the way (null when already reachable). */
  first: string | null;
}

/** Open settlement spots within `maxDist` new roads of `seat`'s network (or of `from`). */
function expansion(state: GameState, seat: number, from?: string[], maxDist = 3): Target[] {
  const board = state.board;
  const dist = new Map<string, number>();
  const first = new Map<string, string | null>();
  const sources = new Set(from ?? []);
  if (!from) {
    for (const [v, b] of Object.entries(state.buildings)) if (b.owner === seat) sources.add(v);
    for (const [e, o] of Object.entries(state.roads)) if (o === seat) for (const v of board.edges[e].vertices) sources.add(v);
  }
  const buckets: string[][] = Array.from({ length: maxDist + 1 }, () => []);
  for (const v of sources) {
    dist.set(v, 0);
    first.set(v, null);
    buckets[0].push(v);
  }
  for (let d = 0; d <= maxDist; d++) {
    for (let i = 0; i < buckets[d].length; i++) {
      const v = buckets[d][i];
      if (dist.get(v) !== d) continue;
      const b = state.buildings[v];
      if (b && b.owner !== seat) continue; // an opponent's building ends the road
      for (const n of board.vertices[v].neighbors) {
        const e = edgeKey(v, n);
        const owner = state.roads[e];
        if (owner !== undefined && owner !== seat) continue;
        const w = owner === seat ? 0 : 1;
        const nd = d + w;
        if (nd > maxDist || (dist.get(n) ?? 99) <= nd) continue;
        dist.set(n, nd);
        first.set(n, w === 1 && first.get(v) == null ? e : first.get(v)!);
        buckets[nd].push(n);
      }
    }
  }
  const out: Target[] = [];
  for (const [v, d] of dist) if (vertexOpen(state, v)) out.push({ vertex: v, dist: d, first: first.get(v) ?? null });
  return out;
}

function bestTarget(state: GameState, seat: number, level: BotLevel, from?: string[], minDist = 1): (Target & { value: number }) | null {
  const roadsLeft = PIECE_LIMITS.road - pieceCount(state, seat).road;
  let best: (Target & { value: number }) | null = null;
  for (const t of expansion(state, seat, from)) {
    if (t.dist < minDist || t.dist > roadsLeft) continue;
    const value = siteValue(state, seat, t.vertex, level) - 2.6 * t.dist;
    if (!best || value > best.value) best = { ...t, value };
  }
  return best;
}

// ---- small hand helpers ----------------------------------------------------------

const add = (a: Hand, b: Hand): Hand => {
  const out = { ...a };
  for (const [r, n] of Object.entries(b)) out[r] = (out[r] ?? 0) + n;
  return out;
};
const times = (a: Hand, k: number): Hand => Object.fromEntries(Object.entries(a).map(([r, n]) => [r, n * k]));

/** Cards still missing for `cost`. */
function short(hand: Hand, cost: Hand): number {
  let s = 0;
  for (const [r, n] of Object.entries(cost)) s += Math.max(0, n - (hand[r] ?? 0));
  return s;
}

/** Cards missing for `cost` if the bank can convert spare cards (at this seat's ratios). */
function shortAfterTrades(state: GameState, seat: number, cost: Hand): { base: number; cover: number } {
  const hand = state.players[seat].hand;
  let cover = 0;
  for (const r of RESOURCES) cover += Math.floor(Math.max(0, hand[r] - (cost[r] ?? 0)) / tradeRatio(state, seat, r));
  return { base: short(hand, cost), cover };
}

/** One bank trade that moves `seat` toward `cost`, only if the whole cost can be reached by trading. */
function bankTradeToward(state: GameState, seat: number, cost: Hand, partialAt = 0): Command | null {
  const hand = state.players[seat].hand;
  const { base, cover } = shortAfterTrades(state, seat, cost);
  if (base === 0) return null;
  let give: Resource | null = null;
  let giveScore = -1;
  for (const r of RESOURCES) {
    const ratio = tradeRatio(state, seat, r);
    if (cover < base && ratio > partialAt) continue;
    const spare = hand[r] - (cost[r] ?? 0);
    if (spare < ratio) continue;
    const score = Math.floor(spare / ratio) * 10 - ratio;
    if (score > giveScore) (give = r), (giveScore = score);
  }
  if (!give) return null;
  const wanted = RESOURCES.filter((r) => hand[r] < (cost[r] ?? 0) && state.bank[r] > 0).sort((a, b) => (cost[b] ?? 0) - hand[b] - ((cost[a] ?? 0) - hand[a]));
  return wanted.length ? { type: 'bankTrade', give, get: wanted[0] } : null;
}

const canBuy = (state: GameState, seat: number) => DEV_CARDS.some((c) => state.devDeck[c] > 0);
const hasPlayable = (state: GameState, seat: number, c: (typeof DEV_CARDS)[number]) => devPlayable(state, seat, c) > 0 && !state.devPlayedThisTurn;
const vp = (state: GameState, s: number) => victoryPoints(state, s);
const leaderVp = (state: GameState, seat: number) => Math.max(...state.players.filter((p) => p.seat !== seat).map((p) => vp(state, p.seat)));

// ---- goals -----------------------------------------------------------------------

interface Goal {
  kind: 'city' | 'settlement' | 'dev' | 'longRoad';
  /** The next thing to build for this goal and what it costs right now. */
  step: Command;
  stepCost: Hand;
  /** Total cost to finish the goal (for ranking). */
  total: Hand;
  score: number;
}

function longRoadPlan(state: GameState, seat: number): { edge: string; need: number } | null {
  if (state.longestRoad === seat) return null;
  const pieces = pieceCount(state, seat);
  if (pieces.road < 3) return null;
  const len = longestRoadLength(state, seat);
  const other = Math.max(...state.players.filter((p) => p.seat !== seat).map((p) => longestRoadLength(state, p.seat)));
  const need = Math.max(5, other + 1) - len;
  if (need > 2 || need > PIECE_LIMITS.road - pieces.road) return null;
  let best: string | null = null;
  let bestLen = len;
  for (const e of legalRoadSpots(state, seat)) {
    const l = longestRoadLength({ ...state, roads: { ...state.roads, [e]: seat } }, seat);
    if (l > bestLen) (best = e), (bestLen = l);
  }
  return best ? { edge: best, need } : null;
}

function hardGoals(state: GameState, seat: number): Goal[] {
  const me = state.players[seat];
  const pieces = pieceCount(state, seat);
  const goals: Goal[] = [];
  const rate = (value: number, total: Hand, stepCost: Hand) => {
    const { base, cover } = shortAfterTrades(state, seat, stepCost);
    const eff = Math.max(0, base - cover) + 0.4 * Math.min(base, cover) + 0.5 * sum(total);
    return value / Math.max(eff, 0.5);
  };
  const myVp = vp(state, seat);

  const cities = legalCitySpots(state, seat);
  if (cities.length) {
    const g = geo(state.board);
    let site = cities[0];
    let sitePips = -1;
    for (const v of cities) {
      const p = sum(g.prod.get(v)!);
      if (p > sitePips) (site = v), (sitePips = p);
    }
    goals.push({ kind: 'city', step: { type: 'placeCity', vertex: site }, stepCost: COSTS.city, total: COSTS.city, score: rate(1 + 0.08 * sitePips, COSTS.city, COSTS.city) });
  }

  if (pieces.settlement < PIECE_LIMITS.settlement) {
    const spots = legalSettlementSpots(state, seat);
    if (spots.length) {
      let v = spots[0];
      let val = -1e9;
      for (const s of spots) {
        const x = siteValue(state, seat, s, 'hard');
        if (x > val) (v = s), (val = x);
      }
      goals.push({ kind: 'settlement', step: { type: 'placeSettlement', vertex: v }, stepCost: COSTS.settlement, total: COSTS.settlement, score: rate(1 + 0.05 * val, COSTS.settlement, COSTS.settlement) });
    } else {
      const t = bestTarget(state, seat, 'hard');
      if (t?.first) {
        const total = add(COSTS.settlement, times(COSTS.road, t.dist));
        goals.push({ kind: 'settlement', step: { type: 'placeRoad', edge: t.first }, stepCost: COSTS.road, total, score: rate((1 + 0.05 * (t.value + 2.6 * t.dist)) * 0.9 ** t.dist, total, COSTS.road) });
      }
    }
  }

  if (canBuy(state, seat)) {
    const knights = me.played.knight + me.dev.knight;
    const race = state.largestArmy !== seat && knights >= 1 ? 0.2 : 0;
    const value = 0.42 + race + (myVp >= 8 ? 0.4 : 0);
    goals.push({ kind: 'dev', step: { type: 'buyDevCard' }, stepCost: COSTS.devCard, total: COSTS.devCard, score: rate(value, COSTS.devCard, COSTS.devCard) });
  }

  const lr = longRoadPlan(state, seat);
  if (lr) {
    const total = times(COSTS.road, lr.need);
    goals.push({ kind: 'longRoad', step: { type: 'placeRoad', edge: lr.edge }, stepCost: COSTS.road, total, score: rate(2 * (lr.need === 1 ? 1 : 0.7), total, COSTS.road) });
  }
  return goals.sort((a, b) => b.score - a.score);
}

/** What a medium bot is saving for. */
function mediumGoal(state: GameState, seat: number): { cost: Hand; step: Command | null } {
  const pieces = pieceCount(state, seat);
  if (legalCitySpots(state, seat).length) {
    const g = geo(state.board);
    const site = [...legalCitySpots(state, seat)].sort((a, b) => sum(g.prod.get(b)!) - sum(g.prod.get(a)!))[0];
    return { cost: COSTS.city, step: { type: 'placeCity', vertex: site } };
  }
  if (pieces.settlement < PIECE_LIMITS.settlement) {
    const spots = legalSettlementSpots(state, seat);
    if (spots.length) {
      const v = [...spots].sort((a, b) => siteValue(state, seat, b, 'medium') - siteValue(state, seat, a, 'medium'))[0];
      return { cost: COSTS.settlement, step: { type: 'placeSettlement', vertex: v } };
    }
    const t = bestTarget(state, seat, 'medium');
    if (t?.first) return { cost: COSTS.road, step: { type: 'placeRoad', edge: t.first } };
  }
  return { cost: COSTS.devCard, step: { type: 'buyDevCard' } };
}

/** What a bot is currently saving for (cost of its next step). */
function wantedCost(state: GameState, seat: number, level: BotLevel): Hand {
  if (level === 'hard') return hardGoals(state, seat)[0]?.stepCost ?? COSTS.devCard;
  return mediumGoal(state, seat).cost;
}

// ---- robber -----------------------------------------------------------------------

function robberHex(state: GameState, seat: number, level: BotLevel): string {
  const g = geo(state.board);
  const maxVp = leaderVp(state, seat);
  let best = '';
  let bestVal = -1e9;
  for (const h of state.board.hexes) {
    if (h.id === state.board.robber) continue;
    let val = 0;
    const pips = pipsOf(h.number);
    for (const [v, info] of Object.entries(state.board.vertices)) {
      const b = state.buildings[v];
      if (!b || !info.hexes.includes(h.id)) continue;
      const mult = b.kind === 'city' ? 2 : 1;
      if (b.owner === seat) {
        val -= 100 + pips * mult * 3;
        continue;
      }
      const ov = vp(state, b.owner);
      const w = level === 'hard' ? 1 + 0.8 * ov + (ov === maxVp && ov >= 5 ? 4 : 0) : 1 + 0.15 * ov;
      val += pips * mult * w + (handTotal(state.players[b.owner].hand) > 0 ? 0.5 : 0);
    }
    if (g.hex.get(h.id)!.terrain === 'desert') val -= 0.1;
    if (val > bestVal) (best = h.id), (bestVal = val);
  }
  return best;
}

function stealVictim(state: GameState, victims: number[]): number {
  return [...victims].sort((a, b) => vp(state, b) - vp(state, a) || handTotal(state.players[b].hand) - handTotal(state.players[a].hand))[0];
}

// ---- discard -----------------------------------------------------------------------

function discardCards(state: GameState, seat: number, count: number, level: BotLevel): Hand {
  const hand = { ...state.players[seat].hand };
  const need = wantedCost(state, seat, level);
  const mine = production(state, seat);
  const cards: Hand = {};
  for (let i = 0; i < count; i++) {
    let pick: Resource | null = null;
    let pickScore = -1e9;
    for (const r of RESOURCES) {
      if (hand[r] <= 0) continue;
      const score = (hand[r] - (need[r] ?? 0)) * 10 + mine[r] * 0.1; // spare cards first; among equals, drop what we already produce
      if (score > pickScore) (pick = r), (pickScore = score);
    }
    hand[pick!]--;
    cards[pick!] = (cards[pick!] ?? 0) + 1;
  }
  return cards;
}

// ---- incoming trade -----------------------------------------------------------------

function respond(state: GameState, seat: number, level: BotLevel, rng: Rng): Command | null {
  const offer = state.offers.find((o) => o.to.includes(seat) && o.responses[seat] === undefined);
  if (!offer) return null;
  const me = state.players[seat];
  const reply = (accept: boolean): Command => ({ type: 'respondTrade', offerId: offer.id, response: accept ? 'accept' : 'decline' });
  if (!canAfford(me.hand, offer.want)) return reply(false);
  if (level === 'easy') return reply(rng() < 0.5);
  const win = state.rules.victoryPoints;
  const theirs = vp(state, offer.from);
  if (theirs >= win - 2 && theirs >= vp(state, seat)) return reply(false); // don't feed someone near winning
  const cost = wantedCost(state, seat, level);
  const after = add(Object.fromEntries(RESOURCES.map((r) => [r, me.hand[r] - (offer.want[r] ?? 0)])), offer.give);
  const s0 = short(me.hand, cost);
  const s1 = short(after, cost);
  if (s1 < s0) return reply(true);
  // Even trades that don't hurt: take them only when we gain cards and they aren't ahead of us.
  if (level === 'hard' && s1 === s0 && handTotal(offer.give) > handTotal(offer.want) && theirs <= vp(state, seat)) return reply(true);
  return reply(false);
}

// ---- proposals ------------------------------------------------------------------------

const pickOne = <T>(rng: Rng, xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)];

/** Candidate commands in order of preference, or null when the seat should simply wait. */
function propose(state: GameState, seat: number, level: BotLevel, rng: Rng, opts: BotOptions): Command[] | null {
  const me = state.players[seat];
  const myDiscard = state.pending.find((p) => p.kind === 'discard' && p.seat === seat);
  if (myDiscard?.kind === 'discard') {
    if (level === 'easy') return legalCommands(state, seat).filter((c) => c.type === 'discard').sort(() => rng() - 0.5);
    return [{ type: 'discard', cards: discardCards(state, seat, myDiscard.count, level) }];
  }
  if (state.pending.some((p) => p.kind === 'discard')) return null;

  // ---- setup ----
  if (state.phase === 'setup') {
    if (seat !== state.current) return null;
    if (state.orderRoll && !state.orderRoll.fin) return [{ type: 'rollOrder' }];
    const legal = legalCommands(state, seat);
    if (level === 'easy') return legal.sort(() => rng() - 0.5);
    if (!state.setup!.vertex) {
      return legalSettlementSpots(state, seat)
        .map((v) => [v, siteValue(state, seat, v, level)] as const)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([vertex]) => ({ type: 'placeSettlement', vertex }));
    }
    const at = state.setup!.vertex;
    const t = bestTarget(state, seat, level, [at], 1);
    const edges = legalRoadSpots(state, seat);
    const lead = edges.filter((e) => e === t?.first);
    return [...lead, ...edges.filter((e) => e !== t?.first)].map((edge) => ({ type: 'placeRoad', edge }));
  }

  // ---- prompts for this seat ----
  const mine = state.pending.find((p) => p.seat === seat);
  if (mine?.kind === 'moveRobber') {
    if (level === 'easy') return legalCommands(state, seat).sort(() => rng() - 0.5);
    return [{ type: 'moveRobber', hex: robberHex(state, seat, level) }];
  }
  if (mine?.kind === 'steal') {
    if (level === 'easy') return [{ type: 'steal', victim: pickOne(rng, mine.victims) }];
    return [{ type: 'steal', victim: stealVictim(state, mine.victims) }];
  }
  if (mine?.kind === 'roadBuilding') {
    const edges = legalRoadSpots(state, seat);
    if (level === 'easy') return edges.sort(() => rng() - 0.5).map((edge) => ({ type: 'placeRoad', edge }));
    const lead: string[] = [];
    const lr = longRoadPlan(state, seat);
    const t = bestTarget(state, seat, level);
    if (level === 'hard' && lr) lead.push(lr.edge);
    if (t?.first) lead.push(t.first);
    return [...lead, ...edges].map((edge) => ({ type: 'placeRoad', edge }));
  }
  if (state.pending.length) return null;

  // ---- answer trade offers aimed at us ----
  if (state.hasRolled) {
    const r = respond(state, seat, level, rng);
    if (r) return [r];
  }
  if (seat !== state.current) return null;

  // ---- own turn ----
  if (!state.hasRolled) {
    const out: Command[] = [];
    const robberHere = Object.entries(state.buildings).some(([v, b]) => b.owner === seat && state.board.vertices[v].hexes.includes(state.board.robber) && pipsOf(geo(state.board).hex.get(state.board.robber)!.number) >= 3);
    if (level !== 'easy' && hasPlayable(state, seat, 'knight') && robberHere) out.push({ type: 'playKnight' });
    out.push({ type: 'roll' });
    return out;
  }
  if (level === 'easy') return easyTurn(state, seat, rng);
  return level === 'medium' ? mediumTurn(state, seat) : hardTurn(state, seat, opts);
}

// ---- easy ------------------------------------------------------------------------------

function easyTurn(state: GameState, seat: number, rng: Rng): Command[] {
  const legal = legalCommands(state, seat).filter((c) => c.type !== 'endTurn');
  const groups = new Map<string, Command[]>();
  for (const c of legal) groups.set(c.type, [...(groups.get(c.type) ?? []), c]);
  groups.delete('bankTrade');
  const builds = [...groups.values()];
  // A third of the time, or when nothing is buildable, just end the turn.
  if (!builds.length || rng() < 0.3) {
    const trades = legal.filter((c) => c.type === 'bankTrade');
    if (trades.length && rng() < 0.15) return [pickOne(rng, trades), { type: 'endTurn' }];
    return [{ type: 'endTurn' }];
  }
  return [pickOne(rng, pickOne(rng, builds)), { type: 'endTurn' }];
}

// ---- medium ----------------------------------------------------------------------------

/** Dev-card plays shared by medium and hard. `want` is what we're saving for. */
function devPlays(state: GameState, seat: number, want: Hand, level: BotLevel): Command[] {
  const out: Command[] = [];
  const hand = state.players[seat].hand;
  if (hasPlayable(state, seat, 'knight')) out.push({ type: 'playKnight' });
  if (hasPlayable(state, seat, 'yearOfPlenty')) {
    const miss = RESOURCES.filter((r) => hand[r] < (want[r] ?? 0));
    const k = Math.min(2, sum(state.bank));
    const missCount = short(hand, want);
    if (missCount > 0 && missCount <= 2) {
      const picks: Resource[] = [];
      for (const r of miss) for (let i = hand[r]; i < (want[r] ?? 0); i++) picks.push(r);
      while (picks.length < k) picks.push('ore');
      out.push({ type: 'playYearOfPlenty', resources: picks.slice(0, k) });
      out.push({ type: 'playYearOfPlenty', resources: [...picks.slice(0, k - 1), 'grain'] });
    }
  }
  if (hasPlayable(state, seat, 'monopoly')) {
    const rivals = state.players.filter((p) => p.seat !== seat);
    let best: Resource = 'grain';
    let bestEst = -1;
    for (const r of RESOURCES) {
      const est = rivals.reduce((a, p) => a + production(state, p.seat)[r], 0);
      if (est > bestEst) (best = r), (bestEst = est);
    }
    if (bestEst >= (level === 'hard' ? 10 : 8)) out.push({ type: 'playMonopoly', resource: best });
  }
  if (hasPlayable(state, seat, 'roadBuilding')) {
    const t = bestTarget(state, seat, level);
    if (t && t.dist >= 1 && t.dist <= 2) out.push({ type: 'playRoadBuilding' });
    else if (level === 'hard' && longRoadPlan(state, seat)) out.push({ type: 'playRoadBuilding' });
  }
  return out;
}

function mediumTurn(state: GameState, seat: number): Command[] {
  const goal = mediumGoal(state, seat);
  const out: Command[] = devPlays(state, seat, goal.cost, 'medium');
  const me = state.players[seat];
  const pieces = pieceCount(state, seat);
  const cities = legalCitySpots(state, seat);
  const g = geo(state.board);
  for (const vertex of [...cities].sort((a, b) => sum(g.prod.get(b)!) - sum(g.prod.get(a)!)).slice(0, 2)) out.push({ type: 'placeCity', vertex });
  if (pieces.settlement < PIECE_LIMITS.settlement) {
    for (const vertex of [...legalSettlementSpots(state, seat)].sort((a, b) => siteValue(state, seat, b, 'medium') - siteValue(state, seat, a, 'medium')).slice(0, 2)) out.push({ type: 'placeSettlement', vertex });
  }
  // Road toward a good open spot, but only when no spot is open right now.
  if (!legalSettlementSpots(state, seat).length || pieces.settlement >= PIECE_LIMITS.settlement) {
    const t = pieces.settlement < PIECE_LIMITS.settlement ? bestTarget(state, seat, 'medium') : null;
    if (t?.first) out.push({ type: 'placeRoad', edge: t.first });
  }
  if (canBuy(state, seat)) out.push({ type: 'buyDevCard' });
  const trade = bankTradeToward(state, seat, goal.cost);
  if (trade) out.push(trade);
  // Cards piling up: convert any spare to something useful rather than risk a 7.
  if (handTotal(me.hand) > 7 && !trade) {
    const t = bankTradeToward(state, seat, { ...COSTS.settlement });
    if (t) out.push(t);
  }
  out.push({ type: 'endTurn' });
  return out;
}

// ---- hard ------------------------------------------------------------------------------

function hardTurn(state: GameState, seat: number, opts: BotOptions): Command[] | null {
  const me = state.players[seat];
  const goals = hardGoals(state, seat);
  const top = goals[0];
  const want = top?.stepCost ?? COSTS.devCard;
  const out: Command[] = devPlays(state, seat, want, 'hard');

  // Own open offers: take an accepted one; wait if answers are still coming.
  const mine = state.offers.filter((o) => o.from === seat);
  for (const o of mine) {
    const yes = Object.entries(o.responses).filter(([, r]) => r === 'accept').map(([s]) => +s);
    if (yes.length) {
      yes.sort((a, b) => vp(state, a) - vp(state, b));
      out.unshift({ type: 'confirmTrade', offerId: o.id, with: yes[0] });
    } else if (o.to.some((t) => o.responses[t] === undefined)) {
      return null;
    }
  }

  const hand = me.hand;
  for (const goal of goals) if (canAfford(hand, goal.stepCost)) out.push(goal.step);

  // Not affordable: trade toward the best goal that trading can reach.
  const trade = top ? goals.map((x) => bankTradeToward(state, seat, x.stepCost)).find((x) => x) : null;
  if (trade) out.push(trade);

  // One card short (or two): ask the other computers for it, give a spare.
  if (top && !mine.length && !trade && !canAfford(hand, top.stepCost)) {
    const missing = RESOURCES.filter((r) => hand[r] < (top.stepCost[r] ?? 0));
    const spare = RESOURCES.filter((r) => hand[r] - (top.stepCost[r] ?? 0) >= 1);
    const leaderNear = state.rules.victoryPoints - 2;
    const to = state.players.map((p) => p.seat).filter((s) => s !== seat && (opts.botSeats?.includes(s) ?? true) && vp(state, s) < leaderNear);
    if (short(hand, top.stepCost) <= 3 && missing.length && spare.length && to.length) {
      const give = spare.sort((a, b) => hand[b] - (top.stepCost[b] ?? 0) - (hand[a] - (top.stepCost[a] ?? 0)))[0];
      out.push({ type: 'offerTrade', give: { [give]: 1 }, want: { [missing[0]]: 1 }, to });
    }
  }

  if (handTotal(hand) > 7) {
    const t = bankTradeToward(state, seat, COSTS.settlement) ?? bankTradeToward(state, seat, COSTS.city);
    if (t) out.push(t);
  }
  out.push({ type: 'endTurn' });
  return out;
}

// ---- entry point ---------------------------------------------------------------------------

const PROBE = () => 0.5;

export function chooseBotCommand(state: GameState, seat: number, level: BotLevel, rng: Rng = makeRng(1), opts: BotOptions = {}): Command | null {
  if (state.phase === 'over' || !state.players[seat]) return null;
  const list = propose(state, seat, level, rng, opts);
  if (!list) return null;
  const actor = { kind: 'seat', seat } as const;
  for (const c of list) if (decide(state, actor, c, PROBE).ok) return c;
  // Nothing proposed was legal: fall back to anything legal, ending the turn if we can.
  const legal = legalCommands(state, seat);
  return legal.find((c) => c.type === 'endTurn') ?? legal[0] ?? null;
}

/** First seat in `bots` (seat -> level) that has something to do, with its command. */
export function nextBotMove(state: GameState, bots: ReadonlyMap<number, BotLevel>, rng: Rng): { seat: number; command: Command } | null {
  const botSeats = [...bots.keys()];
  // Discards and answers first, then the seat whose turn it is.
  const order = [...botSeats].sort((a, b) => Number(a === state.current) - Number(b === state.current));
  for (const seat of order) {
    const command = chooseBotCommand(state, seat, bots.get(seat)!, rng, { botSeats });
    if (command) return { seat, command };
  }
  return null;
}
