// Keeps & Raiders computer player (ModuleBot, see api.ts). Easy stays random-legal; medium and hard
// defend against raiders, spend commodities on the best track, use progress cards, and answer every
// knights prompt. Everything it proposes is checked with decide() first and dropped if refused.

import type { Command, GameState, ModPending, Pending } from '../../types.ts';
import { RESOURCES, TERRAIN_RESOURCE } from '../../types.ts';
import type { Rng } from '../../rng.ts';
import { canAfford, costOf, discardLimit, handTotal, tradeRatio, victoryPoints } from '../../rules.ts';
import { mostWanted, shortOfGoal } from '../botkit.ts';
import { decide, legalCommands } from '../../game.ts';
import type { ModuleBot } from '../api.ts';
import { cardOptions, inspectable, inventorHexes } from './cards.ts';
import { knightReach } from './pieces.ts';
import { CARDS } from './progress.ts';
import {
  activateCost, COMMODITIES, TERRAIN_COMMODITY, TRACKS, TRACK_COMMODITY, wallCost,
  activeStrength, citiesOf, hexById, homesOf, isLandHex, ks, wallSpots, type Track,
} from './state.ts';

type Level = 'easy' | 'medium' | 'hard';
const PROBE = () => 0.5;
const pips = (n: number | null | undefined) => (n ? 6 - Math.abs(7 - n) : 0);
const RES_WEIGHT: Record<string, number> = { brick: 1, lumber: 1, wool: 0.7, grain: 1.25, ore: 1.2 };

/** How good a corner is: pips of the land tiles around it. */
function vertexPips(state: GameState, v: string): number {
  let n = 0;
  for (const id of state.board.vertices[v].hexes) {
    const h = hexById(state, id);
    if (isLandHex(h) && h!.id !== state.board.robber) n += pips(h!.number);
  }
  return n;
}

/** The track whose commodity this seat's cities make most (levels and held goods break ties). */
function focusTrack(state: GameState, seat: number): Track {
  const k = ks(state);
  const score: Record<Track, number> = { trade: 0, politics: 0, science: 0 };
  for (const v of citiesOf(state, seat)) {
    for (const id of state.board.vertices[v].hexes) {
      const h = hexById(state, id);
      const c = h && TERRAIN_COMMODITY[h.terrain];
      if (c) for (const t of TRACKS) if (TRACK_COMMODITY[t] === c) score[t] += pips(h!.number);
    }
  }
  for (const t of TRACKS) score[t] += 1.5 * k.levels[seat][t] + 0.5 * state.players[seat].hand[TRACK_COMMODITY[t]];
  return TRACKS.reduce((a, b) => (score[b] > score[a] ? b : a));
}

/** Active knight strength this seat should hold right now (raiders hit the weakest defender). */
function defenseWanted(state: GameState, seat: number): number {
  const r = ks(state).raider;
  const cities = Object.values(state.buildings).filter((b) => b.kind === 'city').length;
  const urgency = r >= 5 ? 1 : r >= 4 ? 0.8 : r >= 3 ? 0.55 : r >= 2 ? 0.35 : 0.2;
  const team = Math.ceil(cities * urgency);
  return citiesOf(state, seat).length ? Math.max(1, Math.ceil(team / state.players.length) + (r >= 4 ? 1 : 0)) : 0;
}

const ok = (state: GameState, seat: number, c: Command) => decide(state, { kind: 'seat', seat }, c, PROBE).ok;

/** First command of the list that the rules accept. */
function firstOk(state: GameState, seat: number, list: Command[]): Command | null {
  for (const c of list) if (ok(state, seat, c)) return c;
  return null;
}

const best = <T>(xs: T[], score: (x: T) => number): T | undefined => xs.reduce<T | undefined>((a, x) => (a === undefined || score(x) > score(a) ? x : a), undefined);

// Worth of each progress card when kept or discarded.
const CARD_VALUE: Record<string, number> = {
  marketStall: 9, harvestOrder: 5, irrigation: 5, deepMining: 5, recruitPair: 5, apothecary: 4, crane: 4, silverTongue: 4,
  muster: 4, drillGround: 4, quietSpy: 3, turncoat: 3, resourceSweep: 3, goodsSweep: 3, commodityOrder: 3, roadCrew: 3,
  engineer: 3, alchemy: 3, inventor: 2, roadInspector: 1,
};

/** Number swap that helps this seat's production most: [from, hex, gain]. */
function bestSwap(state: GameState, seat: number): { from: string; hex: string; gain: number } | null {
  const hs = inventorHexes(state);
  const homes = homesOf(state, seat);
  const weight = (id: string) => homes.reduce((a, v) => (state.board.vertices[v].hexes.includes(id) ? a + (state.buildings[v].kind === 'city' ? 2 : 1) : a), 0);
  let out: { from: string; hex: string; gain: number } | null = null;
  for (const a of hs) for (const b of hs) {
    if (a >= b) continue;
    const na = hexById(state, a)!.number;
    const nb = hexById(state, b)!.number;
    const gain = (weight(a) - weight(b)) * (pips(nb) - pips(na));
    if (gain > (out?.gain ?? 0)) out = { from: a, hex: b, gain };
  }
  return out;
}

/** Which parameter set to use for `card`, with a score; null = do not play. */
function judge(state: GameState, seat: number, card: string): { opt: Record<string, unknown>; score: number } | null {
  const k = ks(state);
  const hand = state.players[seat].hand;
  const opts = cardOptions(state, seat, card);
  if (!opts.length) return null;
  const others = state.players.filter((p) => p.seat !== seat);
  const focus = TRACK_COMMODITY[focusTrack(state, seat)];
  const knightsMine = Object.values(k.knights).filter((x) => x.owner === seat);
  const raider = k.raider;
  const pick = (score: (o: Record<string, unknown>) => number, min: number) => {
    const o = best(opts, score);
    return o && score(o) >= min ? { opt: o, score: CARD_VALUE[card] ?? 3 } : null;
  };
  switch (card) {
    case 'marketStall': return k.merchant?.seat === seat ? null : { opt: opts[0], score: 9 };
    case 'resourceSweep':
    case 'goodsSweep': return pick((o) => others.filter((p) => p.hand[o.resource as string] > 0).length, 2);
    case 'silverTongue': return pick((o) => state.players[o.target as number].hand ? Object.values(state.players[o.target as number].hand).reduce((a, b) => a + b, 0) : 0, 2);
    case 'harvestOrder': return pick((o) => (o.resources as string[]).reduce((a, r) => a + (RES_WEIGHT[r] ?? 1) / (1 + hand[r]), 0), 0);
    case 'commodityOrder': return pick((o) => (o.resources as string[]).reduce((a, r) => a + (r === focus ? 2 : 1) / (1 + hand[r]), 0), 0);
    case 'roadCrew': return { opt: opts[0], score: 3 };
    case 'recruitPair': return { opt: opts[0], score: 5 };
    case 'drillGround': return knightsMine.some((x) => x.level < 3) ? { opt: opts[0], score: 4 } : null;
    case 'muster': {
      const idle = knightsMine.filter((x) => !x.active).length;
      return idle >= 2 && raider >= 3 || idle >= 1 && raider >= 4 ? { opt: opts[0], score: 5 } : null;
    }
    case 'turncoat': return { opt: opts[0], score: 3 };
    case 'quietSpy': return pick((o) => k.hands[o.target as number].length, 1);
    case 'irrigation':
    case 'deepMining': return { opt: opts[0], score: 5 };
    case 'inventor': return (bestSwap(state, seat)?.gain ?? 0) >= 3 ? { opt: opts[0], score: 2 } : null;
    case 'apothecary': {
      const cheap = { ore: 2, grain: 1 };
      return canAfford(hand, cheap) && !canAfford(hand, costOf(state, seat, 'city')) ? { opt: opts[0], score: 6 } : null;
    }
    case 'crane': {
      const near = TRACKS.some((t) => {
        const cost = k.levels[seat][t] + 1;
        return k.levels[seat][t] < 5 && hand[TRACK_COMMODITY[t]] >= cost - 1 && cost >= 2;
      });
      return near ? { opt: opts[0], score: 5 } : null;
    }
    case 'engineer': return { opt: opts[0], score: 3 };
  }
  return null; // roadInspector, alchemy (handled before the roll)
}

/** Alchemy before the roll: the dice that pay this seat best (never a 7). */
function alchemyPlay(state: GameState, seat: number): Command | null {
  if (!ks(state).hands[seat].includes('alchemy')) return null;
  const k = ks(state);
  const gain = (n: number) => {
    let mine = 0;
    let theirs = 0;
    for (const [v, b] of Object.entries(state.buildings)) {
      for (const id of state.board.vertices[v].hexes) {
        const h = hexById(state, id);
        if (h?.number !== n || h.id === state.board.robber || !TERRAIN_RESOURCE[h.terrain]) continue;
        const w = b.kind === 'city' ? 2 : 1;
        if (b.owner === seat) mine += w;
        else theirs += w;
      }
    }
    return mine - 0.3 * theirs;
  };
  const sums = [2, 3, 4, 5, 6, 8, 9, 10, 11, 12].map((n) => [n, gain(n)] as const);
  const [n, g] = sums.reduce((a, b) => (b[1] > a[1] ? b : a));
  if (g < 2 || k.alchemy) return null;
  const a = Math.max(1, n - 6);
  return { type: 'knights.playProgress', card: 'alchemy', dice: [a, n - a] };
}

/** One step of this seat's own turn, or null to let the core bot plan. */
function turn(state: GameState, seat: number, level: Level, _rng: Rng): Command | null {
  if (level === 'easy' || state.phase !== 'main' || state.current !== seat || state.pending.length) return null;
  const k = ks(state);
  const me = state.players[seat];
  const hand = me.hand;
  if (!state.hasRolled) return (() => { const c = alchemyPlay(state, seat); return c && ok(state, seat, c) ? c : null; })();
  const legal = legalCommands(state, seat).filter((c) => c.type.startsWith('knights.'));
  const of = (t: string) => legal.filter((c) => c.type === `knights.${t}`) as (Command & Record<string, string>)[];
  const raider = k.raider;
  const want = defenseWanted(state, seat);
  const cityCost = costOf(state, seat, 'city');
  const saving = canAfford(hand, cityCost) && raider < 5;

  // 1. Chase the robber off our own tiles (KNT-38).
  const rob = state.board.robber;
  if (k.robberActive && rob) {
    const mineOn = homesOf(state, seat).some((v) => state.board.vertices[v].hexes.includes(rob));
    const chase = of('chaseRobber')[0];
    if (mineOn && chase) return chase;
    if (mineOn && pips(hexById(state, rob)?.number) >= 4) {
      const onHex = (v: string) => state.board.vertices[v].hexes.includes(rob);
      const sleeper = Object.entries(k.knights).find(([v, kn]) => kn.owner === seat && !kn.active && onHex(v));
      if (sleeper && canAfford(hand, activateCost(state))) return { type: 'knights.activate', vertex: sleeper[0] };
      if (!Object.entries(k.knights).some(([v, kn]) => kn.owner === seat && onHex(v))) {
        for (const m of of('moveKnight')) if (onHex(m.vertex)) return m;
        const ready = Object.entries(k.knights).filter(([, kn]) => kn.owner === seat && kn.active && !kn.fresh).map(([v]) => v);
        for (const from of ready) {
          const to = knightReach(state, from).moves.find(onHex);
          if (to) return { type: 'knights.moveKnight', from, vertex: to };
        }
      }
    }
  }

  // 2. Progress cards.
  const plays = k.hands[seat].filter((c, i, a) => a.indexOf(c) === i && !CARDS[c].beforeRoll)
    .map((card) => ({ card, j: judge(state, seat, card) })).filter((x) => x.j);
  const play = best(plays, (x) => x.j!.score);
  if (play) {
    const c: Command = { type: 'knights.playProgress', card: play.card, ...play.j!.opt };
    if (ok(state, seat, c)) return c;
  }

  // 3. Defense: knights, wakes, promotions.
  const total = Object.values(k.knights).filter((x) => x.owner === seat).reduce((a, x) => a + x.level, 0);
  const active = activeStrength(state, seat);
  const idle = Object.entries(k.knights).filter(([, x]) => x.owner === seat && !x.active).sort((a, b) => b[1].level - a[1].level);
  if (want > 0) {
    if (raider >= 3 && active < want && idle.length && canAfford(hand, activateCost(state))) return { type: 'knights.activate', vertex: idle[0][0] };
    const builds = of('buildKnight');
    if (builds.length && total < want + 1 && (!saving || raider >= 4)) {
      const spot = best(builds, (c) => vertexPips(state, c.vertex));
      if (spot) return spot;
    }
    const promos = of('promote');
    if (promos.length && total < want + 1 && raider >= 3 && !saving) return promos[0];
  }

  // 4. City improvements: the track our cities feed, chasing metropolises (KNT-23/24).
  const imps = of('improve');
  if (imps.length) {
    const focus = focusTrack(state, seat);
    const score = (c: Command & Record<string, string>) => {
      const t = c.track as Track;
      const lvl = k.levels[seat][t];
      const holder = k.metro[t];
      let s = (t === focus ? 3 : 0) + (TRACK_COMMODITY[t] && hand[TRACK_COMMODITY[t]] >= 3 ? 1 : 0) - 0.3 * (lvl + 1);
      if (lvl + 1 === 3) s += 2;
      if (lvl + 1 === 4) s += !holder || (k.levels[holder.seat][t] < 4) ? 4 : -2;
      if (lvl + 1 === 5) s += holder && holder.seat !== seat && k.levels[holder.seat][t] < 5 ? 4 : -1;
      return s;
    };
    const imp = best(imps, score);
    if (imp && (score(imp) > -1 || handTotal(hand) > discardLimit(state, seat) - 2)) return imp;
  }

  // 5. Walls when a big hand is a target for the 7.
  const walls = of('buildWall');
  if (walls.length && handTotal(hand) >= discardLimit(state, seat) - 1 && canAfford(hand, wallCost(state)) && wallSpots(state, seat).length) {
    return best(walls, (c) => vertexPips(state, c.vertex)) ?? null;
  }

  // 6. Trade surplus off-track commodities (at this seat's ratio: 4:1, 3:1 at an any-card harbor with the official rule,
  // 2:1 with a trading house): for the one card that finishes what we are saving for, else toward the focus track.
  const focus = TRACK_COMMODITY[focusTrack(state, seat)];
  const need = shortOfGoal(state, seat, level) === 1 ? mostWanted(state, seat, level) : null;
  for (const give of COMMODITIES) {
    if (give === focus || hand[give] < tradeRatio(state, seat, give)) continue;
    for (const get of need ? [need, focus] : [focus]) {
      const c: Command = { type: 'bankTrade', give, get };
      if (ok(state, seat, c)) return c;
    }
  }

  // 7. Push a weaker knight off a corner that blocks our road (KNT-37).
  const own = new Set(Object.entries(state.roads).filter(([, o]) => o === seat).map(([e]) => e));
  const blocking = (v: string) => {
    const es = state.board.vertices[v].edges;
    return es.some((e) => own.has(e)) && es.some((e) => state.roads[e] === undefined);
  };
  const push = best(of('displace').filter((c) => blocking(c.vertex)), (c) => k.knights[c.vertex].level);
  if (push && active > want) return push;
  return null;
}

/** Answer a knights prompt owned by `seat`. Always returns a legal command when one exists. */
function prompt(state: GameState, seat: number, pending: Pending, level: Level, rng: Rng): Command | null {
  const p = pending as ModPending;
  const k = ks(state);
  const legal = legalCommands(state, seat).filter((c) => c.type.startsWith('knights.'));
  if (!legal.length) return null;
  const of = (t: string) => legal.filter((c) => c.type === `knights.${t}`) as (Command & Record<string, any>)[];
  const hand = state.players[seat].hand;
  const fallback = () => (level === 'easy' ? legal[Math.floor(rng() * legal.length)] : legal.find((c) => c.type !== 'knights.finish') ?? legal[0]);
  let pref: Command | undefined;
  if (level !== 'easy') {
    const focus = focusTrack(state, seat);
    const city = (cs: (Command & Record<string, any>)[]) => best(cs, (c) => vertexPips(state, c.vertex));
    switch (p.kind) {
      case 'knights.metroPlace': pref = city(of('metroPlace')); break;
      case 'knights.engineer': pref = city(of('buildWall')); break;
      case 'knights.retreat': { // KNT-37 official: any free corner joined by our roads. Pick a productive land corner that guards our homes or blocks a rival's road.
        const guard = (v: string) => {
          const near = state.board.vertices[v].neighbors;
          const blocks = state.board.vertices[v].edges.some((e) => state.roads[e] !== undefined && state.roads[e] !== seat);
          const home = near.some((n) => state.buildings[n]?.owner === seat) || state.buildings[v]?.owner === seat;
          const rob = state.board.robber && state.board.vertices[v].hexes.includes(state.board.robber) ? 1.5 : 0;
          return vertexPips(state, v) + (blocks ? 3 : 0) + (home ? 1 : 0) + rob;
        };
        pref = best(of('retreat'), (c) => guard(c.vertex)); break;
      }
      case 'knights.freeKnight': pref = best(of('buildKnight'), (c) => vertexPips(state, c.vertex)) ?? of('finish')[0]; break;
      case 'knights.freePromote': pref = of('promote')[0] ?? of('finish')[0]; break;
      case 'knights.loseCity': // give up the plainest city: few pips, no wall
        pref = best(of('loseCity'), (c) => -(vertexPips(state, c.vertex) + (k.walls[c.vertex] !== undefined ? 3 : 0))); break;
      case 'knights.defenderPick': pref = of('defenderPick').find((c) => c.track === focus) ?? of('defenderPick')[0]; break;
      case 'knights.aqueductPick':
        pref = best(of('aqueductPick').filter((c) => c.resource), (c) => (RES_WEIGHT[c.resource] ?? 1) / (1 + hand[c.resource])); break;
      case 'knights.progressDiscard': pref = best(of('progressDiscard'), (c) => -(CARD_VALUE[c.card] ?? 3)); break;
      case 'knights.merchant': pref = best(of('placeMerchant'), (c) => pips(hexById(state, c.hex)?.number)); break;
      case 'knights.inspector': {
        const lead = (o: number) => (o === seat ? -99 : victoryPoints(state, o));
        pref = best(of('removeRoad').filter((c) => inspectable(state).includes(c.edge)), (c) => lead(state.roads[c.edge])); break;
      }
      case 'knights.inventor': {
        const sw = bestSwap(state, seat);
        pref = of('swapNumbers').find((c) => sw && c.from === sw.from && c.hex === sw.hex) ?? of('swapNumbers')[0]; break;
      }
      case 'knights.removeKnight':
        pref = best(of('removeKnight'), (c) => -(k.knights[c.vertex].level * 2 + (k.knights[c.vertex].active ? 1 : 0))); break;
    }
  }
  if (pref && ok(state, seat, pref)) return pref;
  const alt = fallback();
  return alt && ok(state, seat, alt) ? alt : legal.find((c) => ok(state, seat, c)) ?? null;
}

export const knightsBot: ModuleBot = {
  turn,
  prompt,
  cardValue(state, seat, card) {
    if (!(COMMODITIES as readonly string[]).includes(card)) return undefined;
    const t = TRACKS.find((x) => TRACK_COMMODITY[x] === card)!;
    return focusTrack(state, seat) === t ? 1.4 : 0.7;
  },
};

