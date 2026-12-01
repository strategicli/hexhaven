// Keeps & Raiders progress cards in play (KNT-50..KNT-55). Card list: progress.ts.
//
// knights.playProgress { card, ...params } plays a card. Cards that need board spots open a
// prompt that a board tap answers (merchant, inspector, inventor, engineer, free knights).

import type { Command, DecideResult, GameEvent, GameState, Hand, ModPending } from '../../types.ts';
import { PIECE_LIMITS, RESOURCES, TERRAIN_RESOURCE } from '../../types.ts';
import { canAfford, legalCitySpots, legalRoadSpots, pieceCount, victoryPoints } from '../../rules.ts';
import type { Rng } from '../../rng.ts';
import { fail, needFree, ok } from '../api.ts';
import { CARDS } from './progress.ts';
import { knightSpots, promotable } from './pieces.ts';
import { checkProgressLimit } from './raiders.ts';
import {
  COMMODITIES, KNIGHTS_PER_LEVEL, TRACKS, citiesOf, dropPrompt as drop, homesOf, isLandHex, knightCount, ks, mine, refreshLongestRoad, sample, wallSpots,
} from './state.ts';

const CHEAP_CITY = { ore: 2, grain: 1 };

/** KNT-55: tiles that produce a resource and touch one of `seat`'s homes. */
export function merchantSpots(state: GameState, seat: number): string[] {
  const homes = homesOf(state, seat);
  return state.board.hexes
    .filter((h) => isLandHex(h) && TERRAIN_RESOURCE[h.terrain] && homes.some((v) => state.board.vertices[v].hexes.includes(h.id)))
    .map((h) => h.id);
}

/** Road Inspector: roads with an open end (one end has no other piece of the owner and no knight). */
export function inspectable(state: GameState): string[] {
  const k = ks(state);
  return Object.entries(state.roads).filter(([e, o]) => state.board.edges[e].vertices.some((v) =>
    state.buildings[v]?.owner !== o && !k.knights[v] && !state.board.vertices[v].edges.some((x) => x !== e && state.roads[x] === o),
  )).map(([e]) => e);
}

/** Inventor: land tiles whose number may move (not 2, 6, 8, 12; not under the robber). */
export function inventorHexes(state: GameState): string[] {
  return state.board.hexes.filter((h) => isLandHex(h) && h.number && ![2, 6, 8, 12].includes(h.number) && h.id !== state.board.robber).map((h) => h.id);
}

/** Irrigation / Deep Mining: tiles of `terrain` touching at least one of `seat`'s homes. */
function tilesNear(state: GameState, seat: number, terrain: string): number {
  const homes = homesOf(state, seat);
  return state.board.hexes.filter((h) => h.terrain === terrain && homes.some((v) => state.board.vertices[v].hexes.includes(h.id))).length;
}

const publicVp = (state: GameState, seat: number) => victoryPoints(state, seat);
const pairs = (list: readonly string[], have: Hand) => {
  const out: string[][] = [];
  for (let i = 0; i < list.length; i++) for (let j = i; j < list.length; j++) {
    const a = list[i];
    const b = list[j];
    if (have[a] >= (a === b ? 2 : 1) && have[b] >= 1) out.push([a, b].sort());
  }
  return out;
};

/** Every valid parameter set for playing `card` now (empty = not playable). */
export function cardOptions(state: GameState, seat: number, card: string): Record<string, unknown>[] {
  const k = ks(state);
  const others = state.players.filter((p) => p.seat !== seat).map((p) => p.seat);
  const richer = others.filter((o) => publicVp(state, o) > publicVp(state, seat));
  const one = (cond: boolean) => (cond ? [{}] : []);
  switch (card) {
    case 'marketStall': return one(merchantSpots(state, seat).length > 0);
    case 'resourceSweep': return RESOURCES.map((resource) => ({ resource }));
    case 'goodsSweep': return COMMODITIES.map((resource) => ({ resource }));
    case 'silverTongue': return richer.map((target) => ({ target }));
    case 'harvestOrder': return pairs(RESOURCES, state.bank).map((resources) => ({ resources }));
    case 'commodityOrder': return pairs(COMMODITIES, state.bank).map((resources) => ({ resources }));
    case 'roadCrew': return one(pieceCount(state, seat).road < PIECE_LIMITS.road && legalRoadSpots(state, seat).length > 0);
    case 'recruitPair': return one(knightCount(state, seat, 1) < KNIGHTS_PER_LEVEL && knightSpots(state, seat).length > 0);
    case 'drillGround': return one(promotable(state, seat).length > 0);
    case 'muster': return one(Object.values(k.knights).some((x) => x.owner === seat && !x.active));
    case 'roadInspector': return one(inspectable(state).length > 0);
    case 'turncoat': return richer.filter((o) => Object.values(k.knights).some((x) => x.owner === o)).map((target) => ({ target }));
    case 'quietSpy': return others.filter((o) => k.hands[o].length > 0).map((target) => ({ target }));
    case 'irrigation': return one(tilesNear(state, seat, 'fields') > 0);
    case 'deepMining': return one(tilesNear(state, seat, 'mountains') > 0);
    case 'alchemy': {
      const out: Record<string, unknown>[] = [];
      for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) out.push({ dice: [a, b] });
      return out;
    }
    case 'inventor': return one(inventorHexes(state).length >= 2);
    case 'apothecary': return one(pieceCount(state, seat).city < PIECE_LIMITS.city && legalCitySpots(state, seat).length > 0);
    case 'crane': return one(citiesOf(state, seat).length > 0 && TRACKS.some((t) => k.levels[seat][t] < 5));
    case 'engineer': return one(wallSpots(state, seat).length > 0);
  }
  return [];
}

/** The parameters of a playProgress command, in the same shape cardOptions lists. */
function paramsOf(c: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (c.resource !== undefined) out.resource = c.resource;
  if (c.target !== undefined) out.target = c.target;
  if (Array.isArray(c.resources)) out.resources = [...c.resources].sort();
  if (Array.isArray(c.dice)) out.dice = c.dice;
  return out;
}

/** Draw `n` cards at random from a hand, without replacement. Decide time. */
function randomCards(rng: Rng, hand: Hand, n: number): Hand {
  const left = { ...hand };
  const out: Hand = {};
  for (let i = 0; i < n; i++) {
    const total = Object.values(left).reduce((a, b) => a + b, 0);
    if (!total) break;
    let x = Math.floor(rng() * total);
    for (const [r, m] of Object.entries(left)) {
      if (x < m) {
        left[r]--;
        out[r] = (out[r] ?? 0) + 1;
        break;
      }
      x -= m;
    }
  }
  return out;
}

const canPlayBeforeRoll = (state: GameState, seat: number) => state.phase === 'main' && seat === state.current && !state.hasRolled && !state.pending.length;

export function playDecide(state: GameState, seat: number, c: Record<string, any>, rng: Rng): DecideResult {
  const k = ks(state);
  const def = CARDS[c.card];
  if (!def || !k.hands[seat].includes(c.card)) return fail("You don't have that card");
  if (def.beforeRoll) {
    if (!canPlayBeforeRoll(state, seat)) return fail('Play this before you roll');
  } else {
    const bad = needFree(state, seat);
    if (bad) return fail(bad);
  }
  const params = paramsOf(c);
  const key = JSON.stringify(params);
  if (!cardOptions(state, seat, c.card).some((o) => JSON.stringify(o) === key)) return fail("That card can't be played like that now");
  const ev: Record<string, unknown> = { type: 'knights.progressPlayed', seat, card: c.card, ...params };
  switch (c.card) {
    case 'resourceSweep':
    case 'goodsSweep':
      ev.taken = Object.fromEntries(state.players.filter((p) => p.seat !== seat && p.hand[c.resource] > 0).map((p) => [p.seat, 1]));
      break;
    case 'silverTongue':
      ev.cards = randomCards(rng, state.players[c.target].hand, 2);
      break;
    case 'quietSpy':
      ev.stolen = k.hands[c.target][Math.floor(rng() * k.hands[c.target].length)];
      break;
    case 'irrigation':
      ev.amount = Math.min(2 * tilesNear(state, seat, 'fields'), state.bank.grain);
      break;
    case 'deepMining':
      ev.amount = Math.min(2 * tilesNear(state, seat, 'mountains'), state.bank.ore);
      break;
    case 'roadCrew':
      ev.left = Math.min(2, PIECE_LIMITS.road - pieceCount(state, seat).road);
      break;
  }
  return ok(ev as GameEvent);
}

export function playApply(s: GameState, ev: Record<string, any>): void {
  const k = ks(s);
  const seat = ev.seat as number;
  const hand = s.players[seat].hand;
  const h = k.hands[seat];
  h.splice(h.indexOf(ev.card), 1);
  k.decks[CARDS[ev.card].track].push(ev.card); // KNT-50: back to the bottom of its deck
  const push = (p: Record<string, unknown>) => s.pending.push({ kind: p.kind, seat, ...p } as ModPending);
  switch (ev.card) {
    case 'marketStall': push({ kind: 'knights.merchant' }); break;
    case 'resourceSweep':
    case 'goodsSweep':
      for (const [o, n] of Object.entries(ev.taken as Record<string, number>)) {
        s.players[+o].hand[ev.resource] -= n;
        hand[ev.resource] += n;
      }
      break;
    case 'silverTongue':
      for (const [r, n] of Object.entries(ev.cards as Hand)) {
        s.players[ev.target].hand[r] -= n;
        hand[r] += n;
      }
      break;
    case 'harvestOrder':
    case 'commodityOrder':
      for (const r of ev.resources as string[]) {
        s.bank[r]--;
        hand[r]++;
      }
      break;
    case 'roadCrew': s.pending.push({ kind: 'roadBuilding', seat, left: ev.left }); break;
    case 'recruitPair': push({ kind: 'knights.freeKnight', left: 2, level: 1 }); break;
    case 'drillGround': push({ kind: 'knights.freePromote', left: 2 }); break;
    case 'muster':
      for (const kn of Object.values(k.knights)) if (kn.owner === seat && !kn.active) Object.assign(kn, { active: true, fresh: true });
      break;
    case 'roadInspector': push({ kind: 'knights.inspector' }); break;
    case 'turncoat': s.pending.push({ kind: 'knights.removeKnight', seat: ev.target, by: seat }); break;
    case 'quietSpy': {
      const th = k.hands[ev.target];
      th.splice(th.indexOf(ev.stolen), 1);
      h.push(ev.stolen);
      checkProgressLimit(s, seat);
      break;
    }
    case 'irrigation':
    case 'deepMining': {
      const r = ev.card === 'irrigation' ? 'grain' : 'ore';
      s.bank[r] -= ev.amount;
      hand[r] += ev.amount;
      break;
    }
    case 'alchemy': k.alchemy = ev.dice; break;
    case 'inventor': push({ kind: 'knights.inventor' }); break;
    case 'apothecary': k.turnFx.apothecary = true; break;
    case 'crane': k.turnFx.crane = true; break;
    case 'engineer': push({ kind: 'knights.engineer' }); break;
  }
}

/** Answers to the card prompts, plus the Apothecary city. */
export function answerDecide(state: GameState, seat: number, c: Record<string, any>): DecideResult | null {
  const k = ks(state);
  switch (c.type) {
    case 'knights.placeMerchant':
      if (!mine(state, seat, 'knights.merchant')) return fail('No merchant to place');
      if (!merchantSpots(state, seat).includes(c.hex)) return fail('Pick a tile next to one of your homes');
      return ok({ type: 'knights.merchantPlaced', seat, hex: c.hex });
    case 'knights.swapNumbers': {
      if (!mine(state, seat, 'knights.inventor')) return fail('Nothing to swap');
      const ok2 = inventorHexes(state);
      if (c.from === c.hex || !ok2.includes(c.from) || !ok2.includes(c.hex)) return fail('Pick two tiles without 2, 6, 8, 12 or the robber');
      return ok({ type: 'knights.numbersSwapped', seat, from: c.from, hex: c.hex });
    }
    case 'knights.removeRoad':
      if (!mine(state, seat, 'knights.inspector')) return fail('No road to remove');
      if (!inspectable(state).includes(c.edge)) return fail('Pick a road with an open end');
      return ok({ type: 'knights.roadRemoved', seat, edge: c.edge, owner: state.roads[c.edge] });
    case 'knights.removeKnight': {
      const p = mine(state, seat, 'knights.removeKnight');
      if (!p) return fail('Nothing to remove');
      const kn = k.knights[c.vertex];
      if (!kn || kn.owner !== seat) return fail('Pick one of your knights');
      return ok({ type: 'knights.knightRemoved', seat, vertex: c.vertex, level: kn.level, by: p.by });
    }
    case 'knights.cheapCity': {
      const bad = needFree(state, seat);
      if (bad) return fail(bad);
      if (!k.turnFx.apothecary) return fail('Play Apothecary first');
      if (!canAfford(state.players[seat].hand, CHEAP_CITY)) return fail('You need 2 ore + 1 grain');
      if (state.bank.ore < 1 || state.bank.grain < 1) return fail('The bank is too empty for that discount right now');
      if (pieceCount(state, seat).city >= PIECE_LIMITS.city) return fail('No cities left');
      if (!legalCitySpots(state, seat).includes(c.vertex)) return fail('Cities replace your own settlements');
      // ponytail: the core has no cost hook, so refund the difference then build at full price (core request in HANDOFF.md).
      return ok({ type: 'knights.apothecaryRebate', seat }, { type: 'cityBuilt', seat, vertex: c.vertex });
    }
  }
  return null;
}

export function answerApply(s: GameState, ev: Record<string, any>): boolean {
  const k = ks(s);
  switch (ev.type) {
    case 'knights.merchantPlaced':
      k.merchant = { hex: ev.hex, seat: ev.seat };
      drop(s, ev.seat, 'knights.merchant');
      return true;
    case 'knights.numbersSwapped': {
      const a = s.board.hexes.find((h) => h.id === ev.from)!.number;
      const b = s.board.hexes.find((h) => h.id === ev.hex)!.number;
      s.board = { ...s.board, hexes: s.board.hexes.map((h) => (h.id === ev.from ? { ...h, number: b } : h.id === ev.hex ? { ...h, number: a } : h)) };
      drop(s, ev.seat, 'knights.inventor');
      return true;
    }
    case 'knights.roadRemoved':
      delete s.roads[ev.edge];
      drop(s, ev.seat, 'knights.inspector');
      if (ev.owner === ev.seat) s.pending.push({ kind: 'roadBuilding', seat: ev.seat, left: 1 });
      refreshLongestRoad(s);
      return true;
    case 'knights.knightRemoved': {
      delete k.knights[ev.vertex];
      drop(s, ev.seat, 'knights.removeKnight');
      refreshLongestRoad(s);
      if (knightCount(s, ev.by, ev.level) < KNIGHTS_PER_LEVEL && knightSpots(s, ev.by).length) {
        s.pending.push({ kind: 'knights.freeKnight', seat: ev.by, left: 1, level: ev.level });
      }
      return true;
    }
    case 'knights.apothecaryRebate':
      for (const r of ['ore', 'grain']) {
        s.bank[r]--;
        s.players[ev.seat].hand[r]++;
      }
      k.turnFx.apothecary = false;
      return true;
  }
  return false;
}

/** Legal card plays and prompt answers for `seat`. */
export function cardsLegal(state: GameState, seat: number): Command[] {
  const k = ks(state);
  const out: Command[] = [];
  const p = state.pending.find((x) => x.seat === seat && x.kind.startsWith('knights.'));
  if (p?.kind === 'knights.merchant') for (const hex of merchantSpots(state, seat)) out.push({ type: 'knights.placeMerchant', hex });
  if (p?.kind === 'knights.inspector') for (const edge of inspectable(state)) out.push({ type: 'knights.removeRoad', edge });
  if (p?.kind === 'knights.inventor') {
    const hs = inventorHexes(state);
    const all: Command[] = [];
    for (const from of hs) for (const hex of hs) if (from !== hex) all.push({ type: 'knights.swapNumbers', from, hex });
    out.push(...sample(all, 20));
  }
  if (p?.kind === 'knights.removeKnight') for (const [vertex, kn] of Object.entries(k.knights)) if (kn.owner === seat) out.push({ type: 'knights.removeKnight', vertex });
  const cards = [...new Set(k.hands[seat])];
  if (canPlayBeforeRoll(state, seat) && cards.includes('alchemy')) out.push(...sample(cardOptions(state, seat, 'alchemy'), 6).map((o) => ({ type: 'knights.playProgress', card: 'alchemy', ...o }) as Command));
  if (needFree(state, seat)) return out;
  const extra: Command[] = [];
  for (const card of cards) {
    if (CARDS[card].beforeRoll) continue;
    const opts = cardOptions(state, seat, card).map((o) => ({ type: 'knights.playProgress', card, ...o }) as Command);
    if (opts.length) out.push(opts[0]);
    extra.push(...opts.slice(1));
  }
  out.push(...sample(extra, 12));
  if (k.turnFx.apothecary && canAfford(state.players[seat].hand, CHEAP_CITY) && state.bank.ore > 0 && state.bank.grain > 0 && pieceCount(state, seat).city < PIECE_LIMITS.city) {
    for (const vertex of legalCitySpots(state, seat)) out.push({ type: 'knights.cheapCity', vertex });
  }
  return out;
}

export function cardsDescribe(ev: Record<string, any>, name: (seat: number) => string): string | null {
  switch (ev.type) {
    case 'knights.progressPlayed': {
      const card = CARDS[ev.card]?.name ?? ev.card;
      const tail =
        ev.card === 'resourceSweep' || ev.card === 'goodsSweep' ? ` and collected ${Object.keys(ev.taken).length} ${ev.resource}`
        : ev.card === 'harvestOrder' || ev.card === 'commodityOrder' ? ` and took ${(ev.resources as string[]).join(' + ')}`
        : ev.card === 'silverTongue' || ev.card === 'quietSpy' || ev.card === 'turncoat' ? ` on ${name(ev.target)}`
        : ev.card === 'irrigation' || ev.card === 'deepMining' ? ` and took ${ev.amount} ${ev.card === 'irrigation' ? 'grain' : 'ore'}`
        : ev.card === 'alchemy' ? ` and chose ${ev.dice[0]} + ${ev.dice[1]}`
        : '';
      return `${name(ev.seat)} played ${card}${tail}`;
    }
    case 'knights.merchantPlaced': return `${name(ev.seat)} placed the merchant`;
    case 'knights.numbersSwapped': return `${name(ev.seat)} swapped two number tokens`;
    case 'knights.roadRemoved': return `${name(ev.seat)} removed ${ev.owner === ev.seat ? 'their own' : `${name(ev.owner)}'s`} road`;
    case 'knights.knightRemoved': return `${name(ev.seat)} sent a knight home`;
    case 'knights.apothecaryRebate': return `${name(ev.seat)} used the Apothecary discount`;
  }
  return null;
}
