// Oil Wells (oil). Rules: docs/EXPANSIONS.md "Oil Wells" (OIL-1 .. OIL-16).
// Wells are static (board.ext.oil.wells). Oil is a card kind declared below, so it joins the
// bank, hands, trades, steals and the 7-card limit for free. Pollution, this turn's refine
// count and each player's reserve tokens live in state.ext.oil.

import type { RulesModule } from '../api.ts';
import { oilBot } from './bot.ts';
import { fail, needFree, ok, opt, optionValue } from "../api.ts";
import { hexNeighbors, hexId } from '../../board.ts';
import { shuffle } from '../../rng.ts';
import { pieceCount, limits, refreshLongestRoad, victoryPoints } from '../../rules.ts';
import { apply as applyEvent } from '../../game.ts';
import { RESOURCES, TERRAIN_RESOURCE } from '../../types.ts';
import type { Command, DecideResult, GameEvent, GameState, HouseRules, ModCommand } from '../../types.ts';

export interface OilState {
  pollution: number;
  /** Refines done this turn (max 2). */
  refined: number;
  /** Reserve tokens by seat (max 3, 1 VP each). Official rules (option officialOil): oil sequestered so far, 3 per point. */
  reserve: number[];
  /** Official rules: the "Champion of the Environment" (1 point), or null. */
  champion?: number | null;
  /** Official rules: has this turn's player sequestered oil already? */
  locked?: boolean;
  /** Official rules: hexes whose number token the disaster track removed, in order. */
  destroyed?: string[];
  /** Official rules: oil metropolises, vertex -> owner (a city upgraded with 1 brick, grain, ore and 2 oil). */
  metros?: Record<string, number>;
  /** Official rules: oil lost for good when a disaster struck a well. */
  gone?: number;
  /** Official rules: a disaster has struck this turn, so no more oil can be used until the next turn. */
  stop?: boolean;
  /** Official rules: oil was spent on a metropolis this turn (so none can be sequestered). */
  used?: boolean;
}

/** OIL-20 (official, option officialOil): follow the Oil Springs scenario where this game can. */
export const officialOil = (s: { rules: HouseRules }): boolean => opt<boolean>(s, 'oil', 'officialOil');
/** OIL-21 (official): most oil a player may hold: 4, or 6 with 5-6 players. */
export const oilCap = (s: { players: unknown[] }): number => (s.players.length >= 5 ? 6 : 4);
/** OIL-21: would `seat` hold more than the cap after gaining `gain` oil? */
const overCap = (s: GameState, seat: number, gain: number): boolean => officialOil(s) && gain > 0 && s.players[seat].hand.oil + gain > oilCap(s);

export const MAX_REFINES = 2;
export const MAX_RESERVE = 3;
export const DISASTER_AT = 6;
// Advanced rules: the numbers in this game (the constants above are the standard values).
export const disasterAt = (s: GameState): number => opt<number>(s, "oil", "disasterAt");
export const maxRefines = (s: GameState): number => opt<number>(s, "oil", "maxRefines");
export const maxReserve = (s: GameState): number => opt<number>(s, "oil", "maxReserve");

export const oilState = (s: { ext: Record<string, any> }): OilState => s.ext.oil;
export const wellsOf = (s: { board: { ext?: Record<string, any> } }): string[] => s.board.ext?.oil?.wells ?? [];

const NOT_WELL = new Set(['desert', 'gold', 'fog', 'lake', 'sea']);

/** Does Keeps & Raiders protect the city on `v`? Reads its metropolis list without depending on it. */
export const immune = (state: GameState, v: string): boolean =>
  state.ext.oil?.metros?.[v] !== undefined ||
  Object.values((state.ext.knights?.metro ?? {}) as Record<string, { vertex?: string } | null>).some((m) => m?.vertex === v);

/** OIL-25: does this corner touch the sea? */
export const coastal = (state: GameState, v: string): boolean => {
  const hs = state.board.vertices[v].hexes;
  return hs.length < 3 || hs.some((h) => state.board.hexes.find((x) => x.id === h)?.terrain === 'sea');
};

/** OIL-25 (official): the dice-rolled coastal flood. Settlements on the coast go, cities fall back to settlements (unless protected, or the owner has no free house piece). `keep` is a corner that is protected right now. */
function coastFlood(state: GameState, keep?: string): { removed: string[]; reduced: string[] } {
  const spare: Record<number, number> = {};
  const hit = Object.entries(state.buildings).filter(([v]) => coastal(state, v) && v !== keep && !immune(state, v));
  for (const [, b] of hit) spare[b.owner] ??= limits(state).settlement - pieceCount(state, b.owner).settlement;
  const removed = hit.filter(([, b]) => b.kind === 'settlement').map(([v, b]) => (spare[b.owner]++, v));
  const reduced = hit.filter(([, b]) => b.kind === 'city' && spare[b.owner] > 0).map(([v, b]) => (spare[b.owner]--, v));
  return { removed, reduced };
}

export interface Disaster { hex: string | null; reduced: string[]; dice?: [number, number]; removed?: string[]; spring?: boolean; lost?: number; destroyed?: string }
/** Hexes whose token must go for the game to end: 5, or 8 with 5-6 players. */
export const trackLength = (s: { players: unknown[] }): number => (s.players.length >= 5 ? 8 : 5);
export const destroyedOf = (s: { ext: Record<string, any> }): string[] => s.ext.oil?.destroyed ?? [];

/** OIL-25 (official): roll for the disaster. 7 floods the coast; any other number hits a hex with that number (a well loses 3 oil, other tiles lose their number token). Randomness lives here, the result goes in the event. */
function rollDisaster(state: GameState, rng: () => number, keep?: string): Disaster {
  const dice: [number, number] = [1 + Math.floor(rng() * 6), 1 + Math.floor(rng() * 6)];
  const total = dice[0] + dice[1];
  if (total === 7) return { dice, hex: null, ...coastFlood(state, keep) };
  const hexes = state.board.hexes.filter((h) => h.number === total);
  if (!hexes.length) return { dice, hex: null, reduced: [], removed: [] };
  const hex = hexes[Math.floor(rng() * hexes.length)].id;
  if (wellsOf(state).includes(hex)) return { dice, hex, reduced: [], removed: [], spring: true, lost: Math.min(3, state.bank.oil) };
  return { dice, hex, reduced: [], removed: [], destroyed: hex };
}

/** Reduce a disaster into `s`. */
function applyDisaster(s: GameState, d: Disaster): void {
  const x = oilState(s);
  for (const v of d.removed ?? []) delete s.buildings[v];
  for (const v of d.reduced) s.buildings[v] = { kind: 'settlement', owner: s.buildings[v].owner };
  if (d.removed?.length) refreshLongestRoad(s);
  if (d.lost) {
    s.bank.oil -= d.lost;
    x.gone = (x.gone ?? 0) + d.lost;
  }
  if (d.destroyed) {
    (x.destroyed ??= []).push(d.destroyed);
    s.board = { ...s.board, hexes: s.board.hexes.map((h) => (h.id === d.destroyed ? { ...h, number: null } : h)) };
  }
  if (officialOil(s)) x.stop = true;
}

/** The oil event plus, when the disaster track just filled, the end of the game: the Champion wins (or, with no Champion, the leader on points). */
function withEnd(state: GameState, events: GameEvent[]): DecideResult {
  const after = events.reduce((st, e) => applyEvent(st, e), state);
  if (officialOil(after) && after.phase === 'main' && destroyedOf(after).length >= trackLength(after)) {
    const lead = after.players.map((p) => p.seat).sort((a, b) => victoryPoints(after, b, { includeHidden: true }) - victoryPoints(after, a, { includeHidden: true }))[0];
    events.push({ type: 'won', seat: oilState(after).champion ?? lead });
  }
  return ok(...events);
}

/** Cities a flood on `hex` would reduce, in vertex order. A city is spared if it is protected, or if its owner has no free house piece to take its place (see HANDOFF). */
function floodable(state: GameState, hex: string): string[] {
  const spare: Record<number, number> = {};
  const out: string[] = [];
  for (const [v, info] of Object.entries(state.board.vertices)) {
    const b = state.buildings[v];
    if (!b || b.kind !== 'city' || !info.hexes.includes(hex) || immune(state, v)) continue;
    spare[b.owner] ??= limits(state).settlement - pieceCount(state, b.owner).settlement;
    if (spare[b.owner] <= 0) continue;
    spare[b.owner]--;
    out.push(v);
  }
  return out;
}

export const oil: RulesModule = {
  id: 'oil',
  name: 'Oil Wells',
  blurb: 'Oil to refine or lock away for points, but too much refining brings disasters.',
  group: 'addon',
  bot: oilBot,
  cards: { oil: 15 },
  options: {
    officialOil: { label: 'Official oil rules: 3 wells (4 with 5-6 players), a hand holds at most 4 oil (6 with 5-6), a refine gives 2 of the same card, a flood every 5 refines, and sequestering 1 oil a turn (3 for a point, plus a Champion point) replaces locking away 2 (off: our old oil rules)', default: true, legacy: false },
    "bank.oil": { label: "Oil in the bank", default: 15, bigDefault: 21, min: 3, max: 99, adv: true, lock: true, group: "Oil" },
    disasterAt: { label: "Pollution that floods a well (official 5; the old rule used 6)", default: 5, legacy: 6, min: 2, max: 20, adv: true, lock: true, group: "Oil" },
    maxRefines: { label: "Refines per turn (official: as many as the flood counter allows; the old rule used 2)", default: 5, legacy: 2, min: 1, max: 9, adv: true, group: "Oil" },
    maxReserve: { label: "Reserve points a player may lock away", default: 3, min: 0, max: 20, adv: true, lock: true, group: "Oil" },
  },

  // ---- setup (OIL-1) ----
  board(board, { rng, players, rules }) {
    const want = optionValue(rules, 'oil.officialOil') ? (players >= 5 ? 4 : 3) : players >= 5 ? 6 : 4; // official: 3 oil springs, 4 with 5-6 players
    const home = new Set<string>(board.ext?.sea?.homeHexes ?? []);
    const cands = board.hexes.filter((h) => h.number !== null && h.number !== 6 && h.number !== 8 && !NOT_WELL.has(h.terrain));
    const terrains = new Set(cands.map((h) => h.terrain)).size;
    const pick = (distinct: boolean) => {
      const wells: typeof cands = [];
      // Home island first when there is one; then the rest.
      for (const h of [...shuffle(rng, cands.filter((c) => home.has(c.id))), ...shuffle(rng, cands.filter((c) => !home.has(c.id)))]) {
        if (wells.length === want) break;
        const adj = hexNeighbors(h.q, h.r).map(([q, r]) => hexId(q, r));
        if (wells.some((w) => adj.includes(w.id) || (distinct && wells.length < 4 && w.terrain === h.terrain))) continue;
        wells.push(h);
      }
      return wells;
    };
    let best = pick(terrains >= 4);
    for (let t = 0; t < 30 && best.length < want && terrains >= 4; t++) best = pick(true);
    if (best.length < want) best = pick(false);
    if (best.length < 2) throw new Error('Oil Wells needs at least 2 land tiles with numbers other than 6 and 8');
    return { ...board, ext: { ...board.ext, oil: { wells: best.map((h) => h.id) } } };
  },

  init(s) {
    s.ext.oil = { pollution: 0, refined: 0, reserve: s.players.map(() => 0), champion: null, locked: false, destroyed: [], metros: {}, gone: 0, stop: false, used: false } satisfies OilState;
  },

  // ---- production (OIL-10): settlement 1 oil, city 2; the core's bank-shortage rule applies ----
  production(state, total, owed) {
    if (total === 7) return;
    for (const id of wellsOf(state)) {
      if (id === state.board.robber || state.board.hexes.find((h) => h.id === id)!.number !== total) continue;
      for (const [vid, v] of Object.entries(state.board.vertices)) {
        const b = state.buildings[vid];
        if (!b || !v.hexes.includes(id)) continue;
        const hand = (owed[b.owner] ??= {});
        hand.oil = (hand.oil ?? 0) + (b.kind === 'city' ? 2 : 1);
      }
    }
    // OIL-24 (official): a metropolis pays 3 of each card instead of 2.
    if (officialOil(state)) {
      for (const [vid, seat] of Object.entries(oilState(state).metros ?? {})) {
        if (state.buildings[vid]?.kind !== 'city') continue;
        for (const id of state.board.vertices[vid].hexes) {
          const h = state.board.hexes.find((x) => x.id === id)!;
          if (h.number !== total || id === state.board.robber) continue;
          const hand = (owed[seat] ??= {});
          const res = TERRAIN_RESOURCE[h.terrain];
          if (res) hand[res] = (hand[res] ?? 0) + 1;
          if (wellsOf(state).includes(id)) hand.oil = (hand.oil ?? 0) + 1;
        }
      }
    }
    // OIL-21 (official): oil beyond the cap is not taken.
    if (officialOil(state)) for (const [seat, h] of Object.entries(owed)) if (h.oil) h.oil = Math.min(h.oil, Math.max(0, oilCap(state) - state.players[+seat].hand.oil));
  },

  // OIL-15: oil never goes to or comes from the bank.
  guard(state, seat, c) {
    if (c.type === 'bankTrade' && (c.give === 'oil' || c.get === 'oil')) return 'Oil can only be traded between players';
    if (!officialOil(state)) return null;
    if (c.type === 'moveRobber' && destroyedOf(state).includes((c as { hex: string }).hex)) return 'You may not place the robber on a destroyed hex';
    // OIL-21: no trade may leave a hand holding more than the cap.
    const msg = `You can hold at most ${oilCap(state)} oil`;
    const cmd = c as { type: string; give?: Record<string, number>; want?: Record<string, number>; offerId?: number; response?: string; with?: number };
    if (c.type === 'offerTrade') return overCap(state, seat, (cmd.want?.oil ?? 0) - (cmd.give?.oil ?? 0)) ? msg : null;
    const offer = state.offers.find((o) => o.id === cmd.offerId);
    if (c.type === 'respondTrade' && cmd.response === 'accept' && offer) return overCap(state, seat, (offer.give.oil ?? 0) - (offer.want.oil ?? 0)) ? msg : null;
    if (c.type === 'confirmTrade' && offer && cmd.with !== undefined) {
      return overCap(state, seat, (offer.want.oil ?? 0) - (offer.give.oil ?? 0)) || overCap(state, cmd.with, (offer.give.oil ?? 0) - (offer.want.oil ?? 0)) ? msg : null;
    }
    return null;
  },

  // OIL-26: robber steals and Monopoly never push a hand past the oil cap.
  holdCap: (state, _seat, card) => (card === 'oil' && officialOil(state) ? oilCap(state) : null),

  // OIL-12: reserve tokens (old rules), or 1 point per 3 sequestered oil and the Champion point (official).
  vp: (state, seat) =>
    officialOil(state)
      ? Math.floor(oilState(state).reserve[seat] / 3) + (oilState(state).champion === seat ? 1 : 0) + Object.values(oilState(state).metros ?? {}).filter((o) => o === seat).length // a metropolis is worth 3: its city's 2 plus 1 here
      : oilState(state).reserve[seat],

  // ---- commands (OIL-11, OIL-12, OIL-13) ----
  decide(state, seat, cmd, rng) {
    const bad = problem(state, seat, cmd);
    if (bad) return fail(bad);
    const x = oilState(state);
    if (cmd.type === 'oil.lock') return ok({ type: 'oil.locked', seat, tokens: x.reserve[seat] + 1 });
    if (cmd.type === 'oil.metropolis') {
      const vertex = (cmd as ModCommand).vertex as string;
      const pollution = x.pollution + 2;
      const disaster = pollution >= disasterAt(state) ? rollDisaster(state, rng, vertex) : undefined;
      return withEnd(state, [{ type: 'oil.metropolis', seat, vertex, pollution: disaster ? 0 : pollution, ...(disaster ? { disaster } : {}) }]);
    }
    // OIL-13: the flood rides in the same event, so no saved or undone log can stop between the two.
    const pollution = x.pollution + 1;
    let disaster: Disaster | undefined;
    if (pollution >= disasterAt(state) && officialOil(state)) disaster = rollDisaster(state, rng);
    else if (pollution >= disasterAt(state)) {
      const hits = wellsOf(state).filter((w) => floodable(state, w).length);
      const hex = hits.length ? hits[Math.floor(rng() * hits.length)] : null;
      disaster = { hex, reduced: hex ? floodable(state, hex) : [] };
    }
    return withEnd(state, [{ type: 'oil.refined', seat, resources: (cmd as ModCommand).resources, pollution: disaster ? 0 : pollution, ...(disaster ? { disaster } : {}) }]);
  },

  apply(s, e) {
    const x = oilState(s);
    switch (e.type) {
      case 'oil.refined': {
        const p = s.players[e.seat as number];
        p.hand.oil--;
        s.bank.oil++;
        for (const r of e.resources as string[]) {
          p.hand[r]++;
          s.bank[r]--;
        }
        x.pollution = e.pollution as number;
        x.refined++;
        if (e.disaster) applyDisaster(s, e.disaster as Disaster);
        break;
      }
      case 'oil.metropolis': {
        const p = s.players[e.seat as number];
        for (const r of ['brick', 'grain', 'ore']) {
          p.hand[r]--;
          s.bank[r]++;
        }
        p.hand.oil -= 2;
        s.bank.oil += 2;
        (x.metros ??= {})[e.vertex as string] = e.seat as number;
        x.pollution = e.pollution as number;
        x.used = true;
        if (e.disaster) applyDisaster(s, e.disaster as Disaster);
        break;
      }
      case 'oil.locked': {
        const seat = e.seat as number;
        if (officialOil(s)) {
          // OIL-12 (official): sequester 1 oil (ponytail: it returns to the supply here, the real game removes it).
          s.players[seat].hand.oil -= 1;
          s.bank.oil += 1;
          x.reserve[seat] = e.tokens as number;
          x.locked = true;
          const champ = x.champion ?? null;
          if (x.reserve[seat] >= 3 && (champ === null || x.reserve[seat] > x.reserve[champ])) x.champion = seat;
        } else {
          s.players[seat].hand.oil -= 2;
          s.bank.oil += 2;
          x.reserve[seat] = e.tokens as number;
        }
        break;
      }
    }
  },

  after(s, e) {
    if (e.type === 'turnEnded' || e.type === 'admin.currentSet') {
      oilState(s).refined = 0;
      oilState(s).locked = false;
      oilState(s).stop = false;
      oilState(s).used = false;
    }
  },

  legal(state, seat) {
    if (needFree(state, seat)) return [];
    const cands: Command[] = [{ type: 'oil.lock' }];
    for (const [v, b] of Object.entries(state.buildings)) if (b.owner === seat && b.kind === 'city') cands.push({ type: 'oil.metropolis', vertex: v } as Command);
    for (let i = 0; i < RESOURCES.length; i++) for (let j = i; j < RESOURCES.length; j++) cands.push({ type: 'oil.refine', resources: [RESOURCES[i], RESOURCES[j]] });
    return cands.filter((c) => !problem(state, seat, c));
  },

  describe(e, before) {
    const name = (seat: unknown) => before?.players[seat as number]?.name ?? `Seat ${(seat as number) + 1}`;
    switch (e.type) {
      case 'oil.refined': {
        const text = `${name(e.seat)} refined 1 oil into ${(e.resources as string[]).join(' + ')}`;
        const d = e.disaster as Disaster | undefined;
        if (!d) return `${text} (pollution ${e.pollution} of ${(before ? disasterAt(before) : DISASTER_AT)})`;
        if (d.dice) return `${text}. ${disasterText(d)}`;
        const n = d.reduced.length;
        return d.hex === null
          ? `${text}. Pollution hit its limit, but no well had a city to flood`
          : `${text}. Pollution hit its limit: a well flooded and ${n} ${n === 1 ? 'city fell back to a settlement' : 'cities fell back to settlements'}`;
      }
      case 'oil.metropolis': {
        const d = e.disaster as Disaster | undefined;
        return `${name(e.seat)} upgraded a city to an oil metropolis (worth 3 points, safe from floods)${d ? `. ${disasterText(d)}` : ` (pollution ${e.pollution} of ${before ? disasterAt(before) : DISASTER_AT})`}`;
      }
      case 'oil.locked':
        return before && officialOil(before) ? `${name(e.seat)} sequestered 1 oil (${e.tokens} so far, 3 make a point)` : `${name(e.seat)} locked away 2 oil for a point (${e.tokens} of ${(before ? maxReserve(before) : MAX_RESERVE)})`;
      default:
        return e.type;
    }
  },

  check(state) {
    const x = oilState(state);
    if (x.pollution < 0 || x.pollution >= disasterAt(state)) return `pollution ${x.pollution}`;
    if (x.refined < 0 || x.refined > maxRefines(state)) return `refined ${x.refined} times in a turn`;
    if (x.reserve.some((r) => r < 0 || (!officialOil(state) && r > maxReserve(state)))) return 'bad reserve count';
    return null;
  },
};

/** Plain-English line for an official disaster. */
function disasterText(d: Disaster): string {
  const total = d.dice![0] + d.dice![1];
  const roll = `Pollution hit its limit and the dice came up ${total}: `;
  if (total === 7) {
    const r = d.removed?.length ?? 0, c = d.reduced.length;
    return `${roll}a coastal flood. ${r} ${r === 1 ? 'settlement was' : 'settlements were'} washed away and ${c} ${c === 1 ? 'city fell' : 'cities fell'} back to settlements`;
  }
  if (!d.hex) return `${roll}no tile has that number, so nothing happened`;
  if (d.spring) return `${roll}an oil well was hit and ${d.lost} oil was lost for good`;
  return `${roll}the tile with that number lost its number token for good`;
}

/** Why `seat` cannot do this oil command now, or null. */
function problem(state: GameState, seat: number, c: Command): string | null {
  const bad = needFree(state, seat);
  if (bad) return bad;
  const x = oilState(state);
  const hand = state.players[seat].hand;
  if (c.type === 'oil.metropolis') {
    if (!officialOil(state)) return 'Oil metropolises need the official oil rules';
    const v = (c as ModCommand).vertex as string;
    if (typeof v !== 'string' || state.buildings[v]?.kind !== 'city' || state.buildings[v].owner !== seat) return 'A metropolis must be built on one of your cities';
    if (x.metros?.[v] !== undefined) return 'That city is already a metropolis';
    if (Object.keys(x.metros ?? {}).length >= (state.players.length >= 5 ? 6 : 4)) return 'All the metropolis pieces are in use';
    if (x.locked) return 'You sequestered oil this turn, so you cannot use it';
    if (x.stop) return 'A disaster ended oil use for this turn';
    if (hand.oil < 2 || hand.brick < 1 || hand.grain < 1 || hand.ore < 1) return 'A metropolis costs 1 brick, 1 grain, 1 ore and 2 oil';
    return x.pollution + 2 > disasterAt(state) ? 'That much oil would take pollution past the limit this turn' : null;
  }
  if (c.type === 'oil.lock') {
    if (officialOil(state)) {
      if (hand.oil < 1) return 'Sequestering needs 1 oil';
      if (x.locked) return 'You can sequester only 1 oil a turn';
      return x.refined > 0 || x.used ? 'You used oil this turn, so you cannot sequester it' : null;
    }
    if (hand.oil < 2) return 'Locking away needs 2 oil';
    return x.reserve[seat] >= maxReserve(state) ? `You already have ${maxReserve(state)} reserve tokens` : null;
  }
  if (c.type !== 'oil.refine') return 'Unknown oil command';
  if (officialOil(state) && x.locked) return 'You sequestered oil this turn, so you cannot use it';
  if (officialOil(state) && x.stop) return 'A disaster ended oil use for this turn';
  if (x.refined >= maxRefines(state)) return `You can refine only ${maxRefines(state) === 2 ? "twice" : maxRefines(state) + " times"} a turn`;
  if (hand.oil < 1) return 'Refining needs 1 oil';
  const pick = (c as ModCommand).resources as unknown;
  if (!Array.isArray(pick) || pick.length !== 2 || !pick.every((r) => (RESOURCES as readonly unknown[]).includes(r))) return 'Choose 2 resources';
  if (officialOil(state) && pick[0] !== pick[1]) return 'Refining gives 2 cards of the same kind';
  for (const r of new Set<string>(pick)) if (state.bank[r] < pick.filter((q) => q === r).length) return 'The bank does not have that';
  return null;
}
