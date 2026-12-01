// Gold River (river). Owner: workstream D. Rules: docs/EXPANSIONS.md "Gold River" (RIV-*).
// Coins live in engine/modules/coins.ts only. Bridges are `river.buildBridge`: it pays the
// bridge price (event river.bridgeCost) and then places a normal free road, so the core still
// handles piece counts and the Longest Road refresh. A guard refuses plain `placeRoad` on a
// river side during the main game (free Road Building roads stay allowed, RIV edge case).

import type { RulesModule } from '../api.ts';
import { riverBot } from './bot.ts';
import { fail, myPending, needFree, ok, opt } from '../api.ts';
import { addCoins, coins } from '../coins.ts';
import { hexNeighbors, hexId } from '../../board.ts';
import { legalRoadSpots, canAfford, pieceCount, limits, tradeRatio } from '../../rules.ts';
import { RESOURCES, type Board, type Command, type GameEvent, type GameState, type Hand } from '../../types.ts';
import { shuffle, type Rng } from '../../rng.ts';

export const BRIDGE_COST: Hand = { brick: 2, lumber: 1 };
/** The numbers in this game (advanced rules; the constants are the standard values). */
export const bridgeCost = (s: GameState): Hand => Object.fromEntries(([["brick", "bridge.brick"], ["lumber", "bridge.lumber"]] as const).map(([r, k]) => [r, opt<number>(s, "river", k)]).filter(([, n]) => (n as number) > 0));
export const buyCost = (s: GameState): number => opt<number>(s, "river", "buyCost");
export const maxBuys = (s: GameState): number => opt<number>(s, "river", "maxBuys");
const MAX_BUYS = 2;
const NOT_LAND = new Set(['sea', 'fog', 'lake']);

export const riverEdges = (state: { board: Board }): string[] => (state.board.ext?.river?.edges as string[] | undefined) ?? [];

/** Corners at either end of a river side (RIV-2). */
export function riverCorners(state: { board: Board }): Set<string> {
  const out = new Set<string>();
  for (const e of riverEdges(state)) for (const v of state.board.edges[e].vertices) out.add(v);
  return out;
}

// ---- river generation (RIV-1) -----------------------------------------------

/** Largest connected island of land tiles (ties: the one holding the lowest hex id). */
function homeIsland(board: Board): Set<string> {
  const land = new Map(board.hexes.filter((h) => !NOT_LAND.has(h.terrain)).map((h) => [h.id, h]));
  const seen = new Set<string>();
  let best = new Set<string>();
  for (const id of [...land.keys()].sort()) {
    if (seen.has(id)) continue;
    const comp = new Set<string>([id]);
    for (const cur of comp) {
      const h = land.get(cur)!;
      for (const [q, r] of hexNeighbors(h.q, h.r)) if (land.has(hexId(q, r))) comp.add(hexId(q, r));
    }
    for (const c of comp) seen.add(c);
    if (comp.size > best.size) best = comp;
  }
  return best;
}

/** A path of sides from a coastal corner, through inland corners, to another coastal corner. */
export function makeRiver(board: Board, rng: Rng): string[] {
  const isle = homeIsland(board);
  const touches = (v: string) => board.vertices[v].hexes.some((h) => isle.has(h));
  const coastal = (v: string) => touches(v) && (board.vertices[v].hexes.length < 3 || board.vertices[v].hexes.some((h) => !isle.has(h)));
  const edgeOk = (e: string) => {
    const [a, b] = board.edges[e].vertices;
    const shared = board.vertices[a].hexes.filter((h) => board.vertices[b].hexes.includes(h));
    return shared.some((h) => isle.has(h));
  };
  const starts = Object.keys(board.vertices).filter(coastal);
  // Longest first: try a 7+ side river, then settle for shorter ones down to 3 (RIV-1).
  for (const min of [7, 6, 5, 4, 3]) {
    let budget = 20000;
    const seen = new Set<string>();
    const walk = (v: string, path: string[]): string[] | null => {
      if (path.length > 0 && coastal(v)) return path.length >= min ? path : null;
      if (path.length >= 10 || budget-- <= 0) return null;
      for (const e of shuffle(rng, board.vertices[v].edges)) {
        const w = board.edges[e].vertices[0] === v ? board.edges[e].vertices[1] : board.edges[e].vertices[0];
        if (seen.has(w) || !edgeOk(e)) continue;
        seen.add(w);
        const got = walk(w, [...path, e]);
        seen.delete(w);
        if (got) return got;
      }
      return null;
    };
    for (const start of shuffle(rng, starts)) {
      seen.clear();
      seen.add(start);
      const got = walk(start, []);
      if (got) return got;
    }
  }
  return [];
}

// ---- scoring (RIV-14, RIV-15) -----------------------------------------------

/** Public points without any module bonus (ponytail: ignores other rule sets' points; the floor only matters at 0). */
function baseVp(s: GameState, seat: number): number {
  let vp = 0;
  for (const b of Object.values(s.buildings)) if (b.owner === seat) vp += b.kind === 'city' ? 2 : 1;
  return vp + (s.longestRoad === seat ? 2 : 0) + (s.largestArmy === seat ? 2 : 0);
}

/** The one player with strictly the most coins (at least 1), or null. */
export function richest(s: GameState): number | null {
  const purse = s.players.map((p) => coins(s, p.seat));
  const max = Math.max(...purse);
  return max >= 1 && purse.filter((c) => c === max).length === 1 ? purse.indexOf(max) : null;
}

/** RIV-18 (official): coins cost 4 identical resources (3 at a 3:1 harbor; single-card harbors never help). */
export const coinRatio = (s: GameState, seat: number): number => tradeRatio(s, seat, 'any');

/** Fewest coins, not everyone equal, and (option penaltyLater, our old rule) only after the first full round of main turns. */
export function isPoorest(s: GameState, seat: number): boolean {
  const purse = s.players.map((p) => coins(s, p.seat));
  const [min, max] = [Math.min(...purse), Math.max(...purse)];
  return min !== max && purse[seat] === min && s.phase === 'main' && (s.turn > s.players.length || !opt(s, 'river', 'penaltyLater'));
}

/** Official: at most 3 bridges per player (option river.maxBridges; 0 = no limit). */
const bridgeLimitHit = (s: GameState, seat: number): boolean => {
  const max = opt<number>(s, 'river', 'maxBridges');
  if (!max) return false;
  const edges = new Set(riverEdges(s));
  return Object.entries(s.roads).filter(([e, o]) => o === seat && edges.has(e)).length >= max;
};

export const river: RulesModule = {
  id: 'river',
  name: 'Gold River',
  blurb: 'Build along the river for gold coins. Richest player gains a point, poorest loses one.',
  group: 'addon',
  options: {
    penaltyLater: { label: 'The poorest player only loses points after everyone has had a turn (off, the official rule: right away)', default: false, legacy: true },
    coinTrading: { label: 'Coins can be traded with players and bought from the bank with 4 matching cards, or 3 at a 3-for-1 harbor (off: coins are never traded)', default: true, legacy: false },
    "bridge.brick": { label: "Bridge: brick", default: 2, min: 0, max: 9, adv: true, group: "Gold River" },
    "bridge.lumber": { label: "Bridge: lumber", default: 1, min: 0, max: 9, adv: true, group: "Gold River" },
    coinsPerBuild: { label: "Coins earned per settlement or city on the river", default: 1, min: 0, max: 9, adv: true, group: "Gold River" },
    bridgeCoins: { label: "Coins earned per bridge (official 3; the old rule paid the same as a settlement)", default: 3, legacy: 1, min: 0, max: 9, adv: true, group: "Gold River" },
    maxBridges: { label: "Bridges a player may have (official 3; 0 means no limit like the old rule)", default: 3, legacy: 0, min: 0, max: 15, adv: true, group: "Gold River" },
    buyCost: { label: "Coins to buy a resource", default: 2, min: 1, max: 9, adv: true, group: "Gold River" },
    maxBuys: { label: "Coin purchases per turn", default: 2, min: 1, max: 9, adv: true, lock: true, group: "Gold River" },
    richestVp: { label: "Points for the richest player", default: 1, min: 0, max: 9, adv: true, group: "Gold River" },
    poorestPenalty: { label: "Points lost by the poorest player (official 2; the old rule took 1)", default: 2, legacy: 1, min: 0, max: 9, adv: true, group: "Gold River" },
  },
  bot: riverBot,

  board(board, { rng }) {
    if (board.ext?.river?.edges) return board; // a scenario drew its own river
    return { ...board, ext: { ...board.ext, river: { edges: makeRiver(board, rng) } } };
  },

  init(s) {
    addCoins(s, 0, 0); // create the purse
    s.ext.river = { bought: 0 };
  },

  // RIV-10: a plain road on a river side is not allowed in the main game; use the bridge command.
  guard(state, seat, cmd) {
    if (cmd.type !== 'placeRoad' || state.phase !== 'main') return null;
    if (!riverEdges(state).includes(cmd.edge as string)) return null;
    if (bridgeLimitHit(state, seat)) return 'You already have the most bridges allowed';
    return myPending(state, seat, 'roadBuilding') ? null : 'Roads on the river are bridges: use Build bridge';
  },

  decide(state, seat, cmd: Command) {
    const p = state.players[seat];
    if (cmd.type === 'river.buildBridge') {
      const bad = needFree(state, seat);
      if (bad) return fail(bad);
      if (!riverEdges(state).includes(cmd.edge as string)) return fail('Bridges go on river sides');
      if (bridgeLimitHit(state, seat)) return fail('You already have the most bridges allowed');
      if (!canAfford(p.hand, bridgeCost(state))) return fail("You can't afford a bridge");
      if (pieceCount(state, seat).road >= limits(state).road) return fail('No roads left');
      if (!legalRoadSpots(state, seat).includes(cmd.edge as string)) return fail("You can't build a bridge there");
      return ok({ type: 'river.bridgeCost', seat }, { type: 'roadBuilt', seat, edge: cmd.edge as string, free: true });
    }
    if (cmd.type === 'river.buy') {
      const bad = needFree(state, seat);
      if (bad) return fail(bad);
      if (!(RESOURCES as readonly unknown[]).includes(cmd.resource)) return fail('Pick a resource');
      if (coins(state, seat) < buyCost(state)) return fail(`You need ${buyCost(state)} coins`);
      if ((state.ext.river?.bought ?? 0) >= maxBuys(state)) return fail(`You can buy ${maxBuys(state) === 2 ? "twice" : maxBuys(state) + " times"} per turn`);
      if (state.bank[cmd.resource as string] < 1) return fail('The bank is out of that resource');
      return ok({ type: 'river.bought', seat, resource: cmd.resource as string });
    }
    if (cmd.type === 'river.buyCoin') {
      const bad = needFree(state, seat);
      if (bad) return fail(bad);
      if (!opt<boolean>(state, 'river', 'coinTrading')) return fail('Coins can only be earned in this game');
      if (!(RESOURCES as readonly unknown[]).includes(cmd.give)) return fail('Pick a resource to give');
      const ratio = coinRatio(state, seat);
      if (p.hand[cmd.give as string] < ratio) return fail(`You need ${ratio} ${cmd.give} for a coin`);
      return ok({ type: 'river.coinBought', seat, give: cmd.give as string, ratio });
    }
    return fail('Unknown Gold River command');
  },

  apply(s, e) {
    const seat = (e as { seat: number }).seat;
    if (e.type === 'river.bridgeCost') {
      for (const [r, n] of Object.entries(bridgeCost(s))) {
        s.players[seat].hand[r] -= n;
        s.bank[r] += n;
      }
    } else if (e.type === 'river.coinsGained') {
      addCoins(s, seat, e.amount as number);
    } else if (e.type === 'river.coinBought') {
      s.players[seat].hand[e.give as string] -= e.ratio as number;
      s.bank[e.give as string] += e.ratio as number;
      addCoins(s, seat, 1);
    } else if (e.type === 'river.bought') {
      addCoins(s, seat, -buyCost(s));
      s.players[seat].hand[e.resource as string]++;
      s.bank[e.resource as string]--;
      s.ext.river.bought++;
    }
  },

  // Fresh turn: reset the buy counter.
  after(s, e) {
    if (e.type === 'turnEnded' || e.type === 'admin.currentSet') s.ext.river.bought = 0;
  },

  // RIV-10, RIV-11, RIV-16 (bonuses are derived in `vp`, so they follow every coin change).
  afterCommand(state, events) {
    const corners = riverCorners(state);
    const edges = new Set(riverEdges(state));
    const out: GameEvent[] = [];
    for (const e of events) {
      const reason =
        e.type === 'roadBuilt' && edges.has(e.edge as string) ? 'bridge'
        : e.type === 'settlementBuilt' && corners.has(e.vertex as string) ? 'settlement'
        : e.type === 'cityBuilt' && corners.has(e.vertex as string) ? 'city'
        : null;
      // Official (rules version 1+): upgrading a settlement to a city pays no coin.
      if (reason === 'city' && state.rules.rv) continue;
      if (reason) out.push({ type: 'river.coinsGained', seat: (e as { seat: number }).seat, amount: opt<number>(state, "river", reason === 'bridge' ? "bridgeCoins" : "coinsPerBuild"), reason });
    }
    return out;
  },

  legal(state, seat) {
    if (needFree(state, seat)) return [];
    const out: Command[] = [];
    if (canAfford(state.players[seat].hand, bridgeCost(state)) && !bridgeLimitHit(state, seat) && pieceCount(state, seat).road < limits(state).road) {
      const spots = new Set(legalRoadSpots(state, seat));
      for (const edge of riverEdges(state)) if (spots.has(edge)) out.push({ type: 'river.buildBridge', edge });
    }
    if (opt<boolean>(state, 'river', 'coinTrading')) {
      const ratio = coinRatio(state, seat);
      for (const give of RESOURCES) if (state.players[seat].hand[give] >= ratio) out.push({ type: 'river.buyCoin', give });
    }
    if (coins(state, seat) >= buyCost(state) && (state.ext.river?.bought ?? 0) < maxBuys(state)) {
      for (const resource of RESOURCES) if (state.bank[resource] > 0) out.push({ type: 'river.buy', resource });
    }
    return out;
  },

  describe(e, before) {
    const name = before?.players[(e as { seat: number }).seat]?.name ?? 'A player';
    if (e.type === 'river.bridgeCost') return `${name} paid for a bridge`;
    if (e.type === 'river.coinsGained') return `${name} earned ${e.amount} gold coin${e.amount === 1 ? '' : 's'} (${e.reason})`;
    if (e.type === 'river.coinBought') return `${name} traded ${e.ratio} ${e.give} for 1 gold coin`;
    if (e.type === 'river.bought') return `${name} bought 1 ${e.resource} for coins`;
    return e.type;
  },

  vp(state, seat) {
    let extra = richest(state) === seat ? opt<number>(state, "river", "richestVp") : 0;
    if (isPoorest(state, seat)) extra -= Math.min(opt<number>(state, "river", "poorestPenalty"), baseVp(state, seat) + extra); // never below 0
    return extra;
  },

  check(state) {
    const bought = state.ext.river?.bought;
    if (!(bought >= 0 && bought <= maxBuys(state))) return `bad buy counter ${bought}`;
    for (const p of state.players) if (!(coins(state, p.seat) >= 0)) return `negative coins for seat ${p.seat}`;
    const edges = riverEdges(state);
    if (new Set(edges).size !== edges.length || edges.some((e) => !state.board.edges[e])) return 'bad river';
    return null;
  },
};
