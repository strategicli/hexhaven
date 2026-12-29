// Fisherfolk (fish). Rules: docs/EXPANSIONS.md "Fisherfolk" (FSH-1 .. FSH-18).
// Fish are a private count (state.ext.fish.fish[seat]), not cards. The bag order lives in
// board.ext.fish.bag (static, FSH-4); its draw index, discard pile, the old boot and the
// counts live in state.ext.fish. Every draw is an event, so replay never re-rolls.

import type { RulesModule } from '../api.ts';
import { fishBot } from './bot.ts';
import { fail, isOn, needFree, ok, opt } from '../api.ts';
import { buildGraph, hexCenter, hexCornerKeys, hexId, hexNeighbors } from '../../board.ts';
import { hiddenShuffle, shuffle, type Rng } from '../../rng.ts';
import { handTotal, legalRoadSpots, pieceCount, limits, victoryPoints } from '../../rules.ts';
import { DEV_CARDS, RESOURCES } from '../../types.ts';
import type { Board, Command, GameEvent, GameState, HouseRules, Hex, ModCommand, Pending, Resource } from '../../types.ts';

export type Token = 1 | 2 | 3 | 'boot';

export interface FishState {
  /** Current bag order; `idx` tokens are already drawn. */
  bag: Token[];
  idx: number;
  /** Drawn fish tokens, waiting for the next reshuffle (never holds the boot). */
  discard: (1 | 2 | 3)[];
  /** Seat holding the old boot. */
  boot: number | null;
  /** Fish held, by seat. */
  fish: number[];
  /** Has the boot been given away this turn? */
  passed: boolean;
  /** Official fish rules (option officialFish): the tokens each seat holds (at most 7). `fish` stays their sum. Empty otherwise. */
  tokens: (1 | 2 | 3)[][];
}

/** FSH-20: most fish tokens a player may hold under the official rules. */
export const MAX_TOKENS = 7;
const official = (s: { rules: HouseRules }): boolean => opt<boolean>(s, 'fish', 'officialFish');

/** Apply one `fish.drawn` event to a fish state (shared by the reducer and the roll's own simulation). */
function applyDraw(x: FishState, ev: GameEvent, off: boolean): void {
  const e = ev as GameEvent & Record<string, any>;
  const seat = e.seat as number;
  if (e.bag) {
    x.bag = e.bag as Token[];
    x.idx = 0;
    x.discard = [];
  }
  const token = e.token as Token; // named by the event so a hidden view (face-down bag) agrees
  x.bag[x.idx++] = token;
  if (token === 'boot') {
    x.boot = seat;
  } else if (!off) {
    x.fish[seat] += token;
    x.discard.push(token);
  } else {
    // FSH-20: with 7 tokens a better draw swaps your smallest token; otherwise the draw goes back.
    const mine = x.tokens[seat];
    if (mine.length < MAX_TOKENS) {
      mine.push(token);
      x.fish[seat] += token;
    } else {
      const low = Math.min(...mine) as 1 | 2 | 3;
      if (token > low) {
        mine[mine.indexOf(low)] = token;
        x.fish[seat] += token - low;
        x.discard.push(low);
      } else x.discard.push(token);
    }
  }
}

/** FSH-21: the tokens a player pays for `cost` fish: the fewest wasted fish, then the fewest tokens. No change is given. */
export function payTokens(held: number[], cost: number): number[] {
  let best: number[] = [];
  let waste = Infinity;
  for (let mask = 1; mask < 1 << held.length; mask++) {
    const pick = held.filter((_, i) => mask & (1 << i));
    const sum = pick.reduce((a, b) => a + b, 0);
    if (sum < cost) continue;
    if (sum - cost < waste || (sum - cost === waste && pick.length < best.length)) [best, waste] = [pick, sum - cost];
  }
  return best;
}

export const GROUND_NUMBERS = [4, 5, 6, 8, 9, 10];
/** 5-6 players: eight grounds, the extra two numbered 5 and 9. */
const GROUND_NUMBERS_BIG = [...GROUND_NUMBERS, 5, 9];
export const LAKE_NUMBERS = [2, 3, 11, 12];
/** Fish cost of each reward (FSH-16). */
export const FISH_COST = { robber: 2, steal: 3, bank: 4, road: 5, devcard: 7 } as const;
export type FishOption = keyof typeof FISH_COST;
/** Fish cost of a reward in this game (advanced rules; FISH_COST holds the standard values). */
export const fishCost = (s: { rules: HouseRules }, option: FishOption): number => opt<number>(s, "fish", `cost.${option}`);

const bagOf = (rules: HouseRules): Token[] => {
  const n = (k: string, d: number) => (rules.options?.[`fish.${k}`] as number | undefined) ?? d;
  return [...Array<Token>(n("bag1", 11)).fill(1), ...Array<Token>(n("bag2", 10)).fill(2), ...Array<Token>(n("bag3", 8)).fill(3), "boot"];
};

export const fishState = (s: { ext: Record<string, any> }): FishState => s.ext.fish;

const NOT_LAND = new Set(['sea', 'fog', 'lake']);

/** Corners of hex `h` that also touch land: FSH-1 "coastal corners". */
function coastalCorners(board: Board, h: Hex): number {
  const land = (id: string) => !NOT_LAND.has(board.hexes.find((x) => x.id === id)!.terrain);
  return hexCornerKeys(h.q, h.r).filter((v) => board.vertices[v].hexes.some(land)).length;
}

function sharesCorner(a: Hex, b: Hex): boolean {
  const ca = new Set(hexCornerKeys(a.q, a.r));
  return hexCornerKeys(b.q, b.r).some((v) => ca.has(v));
}

/** FSH-1 for the 5-6 player board: `count` frame tiles touching the coast, evenly spread by angle, none sharing a corner. Deterministic. */
function bigFrame(hexes: Hex[], count: number): Hex[] {
  const have = new Set(hexes.map((h) => h.id));
  const out = new Map<string, Hex>();
  for (const h of hexes) {
    for (const [q, r] of hexNeighbors(h.q, h.r)) if (!have.has(hexId(q, r))) out.set(hexId(q, r), { id: hexId(q, r), q, r, terrain: 'sea', number: null });
  }
  const at = (h: Hex) => hexCenter(h.q, h.r);
  const cx = hexes.reduce((a, h) => a + at(h)[0], 0) / hexes.length;
  const cy = hexes.reduce((a, h) => a + at(h)[1], 0) / hexes.length;
  const angle = (h: Hex) => Math.atan2(at(h)[1] - cy, at(h)[0] - cx);
  const off = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  const picked: Hex[] = [];
  for (let j = 0; j < count; j++) {
    const want = -Math.PI + ((j + 0.5) * 2 * Math.PI) / count;
    const best = [...out.values()]
      .filter((h) => !picked.some((p) => sharesCorner(p, h)))
      .sort((a, b) => off(angle(a), want) - off(angle(b), want) || (a.id < b.id ? -1 : 1))[0];
    if (best) picked.push(best);
  }
  return picked;
}

export const fish: RulesModule = {
  id: 'fish',
  name: 'Fisherfolk',
  blurb: 'Fishing grounds and a lake give fish to spend on small favors.',
  group: 'addon',
  options: {
    officialFish: { label: 'Fish are tokens: at most 7 (a better draw swaps your smallest), extra fish are lost when you spend, a short supply pays nobody, and a second settlement beside a fishing ground earns a token (off: fish are a plain count)', default: true, legacy: false },
    cap: { label: 'Most fish a player can keep (0 = no limit)', default: 0, min: 0, max: 30 },
    "cost.robber": { label: "Send the robber away: fish", default: 2, min: 1, max: 30, adv: true, group: "Fish" },
    "cost.steal": { label: "Steal a card: fish", default: 3, min: 1, max: 30, adv: true, group: "Fish" },
    "cost.bank": { label: "Take a card from the bank: fish", default: 4, min: 1, max: 30, adv: true, group: "Fish" },
    "cost.road": { label: "Build a road: fish", default: 5, min: 1, max: 30, adv: true, group: "Fish" },
    "cost.devcard": { label: "Draw a development card: fish", default: 7, min: 1, max: 30, adv: true, group: "Fish" },
    bag1: { label: "One-fish tokens in the bag", default: 11, min: 1, max: 30, adv: true, lock: true, group: "Fish" },
    bag2: { label: "Two-fish tokens in the bag", default: 10, min: 1, max: 30, adv: true, lock: true, group: "Fish" },
    bag3: { label: "Three-fish tokens in the bag", default: 8, min: 1, max: 30, adv: true, lock: true, group: "Fish" },
  },
  bot: fishBot,

  // ---- setup (FSH-1 .. FSH-4) ----
  board(board, ctx) {
    const { rng, players, rules } = ctx;
    const maxGrounds = players >= 5 ? 8 : 6;
    let hexes = board.hexes;
    let graph = { vertices: board.vertices, edges: board.edges };
    const given = board.ext?.fish?.grounds as string[] | undefined;
    let grounds: string[];
    if (given) {
      grounds = given.filter((id) => hexes.some((h) => h.id === id && h.terrain === 'sea'));
    } else if (hexes.some((h) => h.terrain === 'sea')) {
      // Open Seas: sea tiles touching at least 2 coastal corners, no two adjacent, up to 6.
      const ok2 = shuffle(rng, hexes.filter((h) => h.terrain === 'sea' && coastalCorners(board, h) >= 2));
      const picked: Hex[] = [];
      for (const h of ok2) if (picked.length < maxGrounds && !picked.some((p) => sharesCorner(p, h))) picked.push(h);
      grounds = picked.length >= 4 ? picked.map((h) => h.id) : [];
    } else if (hexes.length !== 19) {
      // 5-6 player board (not a hexagon): sea tiles just outside the coast, spread around it.
      const added = bigFrame(hexes, maxGrounds);
      hexes = [...hexes, ...added];
      graph = buildGraph(hexes);
      grounds = added.map((h) => h.id);
    } else {
      // Standard board: one new frame tile per wedge, at distance 3 (not a corner of the frame).
      const dirs = hexNeighbors(0, 0);
      const added: Hex[] = [];
      for (let k = 0; k < 6; k++) {
        const [dq, dr] = dirs[k];
        const [sq, sr] = dirs[(k + 2) % 6];
        const spots = [1, 2].map((j) => [3 * dq + j * sq, 3 * dr + j * sr] as const)
          .filter(([q, r]) => !hexes.some((h) => h.id === hexId(q, r)));
        if (!spots.length) continue;
        const [q, r] = spots[Math.floor(rng() * spots.length)];
        added.push({ id: hexId(q, r), q, r, terrain: 'sea', number: null });
      }
      hexes = [...hexes, ...added];
      graph = buildGraph(hexes);
      grounds = added.map((h) => h.id);
    }
    // FSH-2: numbers, with 6 and 8 kept off shared corners (up to 50 tries).
    let nums: number[] = [];
    const gh = () => grounds.map((id) => hexes.find((h) => h.id === id)!);
    for (let t = 0; t < 50; t++) {
      nums = shuffle(rng, grounds.length > GROUND_NUMBERS.length ? GROUND_NUMBERS_BIG : GROUND_NUMBERS).slice(0, grounds.length);
      const red = gh().filter((_, i) => nums[i] === 6 || nums[i] === 8);
      if (!red.some((a, i) => red.some((b, j) => i < j && sharesCorner(a, b)))) break;
    }
    // FSH-3: the lake replaces the desert with the most land neighbours (tie: lowest id).
    const landNeighbours = (h: Hex) => hexNeighbors(h.q, h.r).filter(([q, r]) => {
      const n = hexes.find((x) => x.id === hexId(q, r));
      return n && !NOT_LAND.has(n.terrain);
    }).length;
    const desert = hexes.filter((h) => h.terrain === 'desert')
      .sort((a, b) => landNeighbours(b) - landNeighbours(a) || (a.id < b.id ? -1 : 1))[0];
    hexes = hexes.map((h) => {
      const i = grounds.indexOf(h.id);
      if (i >= 0) return { ...h, number: nums[i] };
      if (desert && h.id === desert.id) return { ...h, terrain: 'lake', number: null };
      return h;
    });
    return {
      ...board,
      ...graph,
      hexes,
      ext: { ...board.ext, fish: { grounds, lake: desert?.id ?? null, lakeNumbers: desert ? LAKE_NUMBERS : [], bag: hiddenShuffle(ctx, bagOf(rules)) } },
    };
  },

  init(s) {
    s.ext.fish = { bag: [...s.board.ext!.fish.bag], idx: 0, discard: [], boot: null, fish: s.players.map(() => 0), passed: false, tokens: s.players.map(() => []) } satisfies FishState;
  },

  // ---- rolls: FSH-10 .. FSH-13 ----
  afterRoll(state, rng) {
    const total = state.dice?.total ?? 0;
    const { grounds, lake, lakeNumbers } = state.board.ext!.fish as { grounds: string[]; lake: string | null; lakeNumbers: number[] };
    const tiles = grounds.filter((id) => state.board.hexes.find((h) => h.id === id)!.number === total);
    if (lake && lakeNumbers.includes(total)) tiles.push(lake);
    const draws: Record<number, number> = {};
    for (const id of tiles) {
      if (id === state.board.robber) continue;
      for (const [vid, v] of Object.entries(state.board.vertices)) {
        const b = state.buildings[vid];
        if (b && v.hexes.includes(id)) draws[b.owner] = (draws[b.owner] ?? 0) + (b.kind === 'city' ? 2 : 1);
      }
    }
    return drawFor(state, rng, state.current, draws);
  },

  // FSH-22 (official): the second settlement beside a fishing ground earns a fish token.
  afterCommand(state, events, rng) {
    if (!official(state) || state.phase !== 'setup' || !state.setup || state.setup.step < state.players.length) return [];
    const { grounds } = state.board.ext!.fish as { grounds: string[] };
    const draws: Record<number, number> = {};
    for (const e of events) {
      if (e.type !== 'settlementBuilt') continue;
      if (state.board.vertices[e.vertex as string].hexes.some((h) => grounds.includes(h))) draws[e.seat as number] = 1;
    }
    return drawFor(state, rng, state.current, draws);
  },

  victoryTarget: (state, seat, target) => (fishState(state).boot === seat ? target + 1 : target),

  // ---- commands ----
  decide(state, seat, cmd, rng) {
    const bad = problem(state, seat, cmd);
    if (bad) return fail(bad);
    const c = cmd as ModCommand;
    if (cmd.type === 'fish.passBoot') return ok({ type: 'fish.bootPassed', from: seat, to: c.target });
    const option = c.option as FishOption;
    const cost = fishCost(state, option);
    const paid = official(state) ? payTokens(fishState(state).tokens[seat], cost) : undefined;
    const spent = (detail: Record<string, unknown> = {}): GameEvent => ({ type: 'fish.spent', seat, option, cost, detail, ...(paid ? { paid } : {}) });
    switch (option) {
      case 'robber':
        return ok(spent(), { type: 'fish.robberSent', seat });
      case 'steal': {
        const victim = c.target as number;
        const cards = Object.entries(state.players[victim].hand).flatMap(([k, n]) => Array<string>(n).fill(k));
        const card = cards[Math.floor(rng() * cards.length)] as Resource; // may be a module card (oil); the base event type is narrower
        return ok(spent({ target: victim }), { type: 'stolen', seat, victim, card });
      }
      case 'bank':
        return ok(spent({ resource: c.resource }));
      case 'road':
        return ok(spent());
      case 'devcard': {
        if (isOn(state, 'knights')) return ok(spent()); // COMB-13: the knights deck prompt picks the card
        const deck = DEV_CARDS.flatMap((c) => Array<string>(state.devDeck[c]).fill(c));
        return ok(spent({ card: deck[Math.floor(rng() * deck.length)] }));
      }
    }
  },

  apply(s, e) {
    const x = fishState(s);
    switch (e.type) {
      case 'fish.drawn':
        applyDraw(x, e, official(s));
        break;
      case 'fish.spent': {
        const seat = e.seat as number;
        const detail = e.detail as { resource?: string; card?: keyof GameState['devDeck'] };
        const paid = e.paid as (1 | 2 | 3)[] | undefined;
        if (paid) {
          // FSH-21: pay with whole tokens; any extra fish are lost.
          for (const t of paid) {
            x.tokens[seat].splice(x.tokens[seat].indexOf(t), 1);
            x.discard.push(t);
            x.fish[seat] -= t;
          }
        } else x.fish[seat] -= e.cost as number;
        const p = s.players[seat];
        if (e.option === 'bank') {
          p.hand[detail.resource!]++;
          s.bank[detail.resource!]--;
        } else if (e.option === 'road') {
          s.pending.push({ kind: 'roadBuilding', seat, left: 1 });
        } else if (e.option === 'devcard' && !detail.card) {
          s.pending.push({ kind: 'knights.defenderPick', seat } as Pending); // COMB-13: a progress card from a track of choice
        } else if (e.option === 'devcard') {
          s.devDeck[detail.card!]--;
          p.dev[detail.card!]++;
          p.devNew[detail.card!]++;
        }
        break;
      }
      case 'fish.robberSent':
        s.board = { ...s.board, robber: '' };
        break;
      case 'fish.bootPassed':
        x.boot = e.to as number;
        x.passed = true;
        break;
    }
  },

  // Secrets: the order of the face-down token bag (drawn tokens are public) and the card a 7-fish reward draws.
  viewState(state) {
    const x = state.ext.fish as FishState | undefined;
    if (!x) return state;
    const bag = state.board.ext?.fish?.bag as string[] | undefined;
    const board = bag ? { ...state.board, ext: { ...state.board.ext, fish: { ...state.board.ext!.fish, bag: bag.map(() => '?') } } } : state.board;
    return { ...state, board, ext: { ...state.ext, fish: { ...x, bag: x.bag.map((t, i) => (i < x.idx ? t : '?')) } } };
  },
  viewEvent(e, _state, seat) {
    const ev = e as GameEvent & Record<string, any>;
    if (ev.type === 'fish.drawn' && ev.bag) return { ...ev, bag: (ev.bag as unknown[]).map(() => '?') } as GameEvent;
    if (ev.type === 'fish.spent' && ev.option === 'devcard' && ev.detail?.card && seat !== ev.seat) return { ...ev, detail: { ...ev.detail, card: 'knight' } } as GameEvent;
    return e;
  },

  // FSH-17 cap and the once-per-turn boot pass reset at the end of a turn.
  after(s, e) {
    if (e.type !== 'turnEnded' && e.type !== 'admin.currentSet') return;
    const x = fishState(s);
    x.passed = false;
    const cap = opt<number>(s, 'fish', 'cap') || 0;
    if (cap > 0 && !official(s) && e.type === 'turnEnded') x.fish[e.seat as number] = Math.min(x.fish[e.seat as number], cap);
  },

  legal(state, seat) {
    if (needFree(state, seat)) return [];
    const others = state.players.map((p) => p.seat).filter((t) => t !== seat);
    const cands: Command[] = [
      { type: 'fish.spend', option: 'robber' },
      ...others.map((target) => ({ type: 'fish.spend', option: 'steal', target }) as Command),
      ...RESOURCES.map((resource) => ({ type: 'fish.spend', option: 'bank', resource }) as Command),
      { type: 'fish.spend', option: 'road' },
      { type: 'fish.spend', option: 'devcard' },
      ...others.map((target) => ({ type: 'fish.passBoot', target }) as Command),
    ];
    return cands.filter((c) => !problem(state, seat, c));
  },

  describe(e, before) {
    const name = (seat: unknown) => before?.players[seat as number]?.name ?? `Seat ${(seat as number) + 1}`;
    switch (e.type) {
      case 'fish.drawn':
        return e.token === 'boot'
          ? `${name(e.seat)} pulled up the old boot`
          : `${name(e.seat)} hauled in ${e.token} fish${e.bag ? ' (the bag was refilled)' : ''}`;
      case 'fish.spent': {
        const d = e.detail as { target?: number; resource?: string };
        const what: Record<string, string> = {
          robber: 'send the robber away',
          steal: `steal a card from ${name(d.target)}`,
          bank: `take 1 ${d.resource} from the bank`,
          road: 'build a free road',
          devcard: before && isOn(before, 'knights') ? 'draw a progress card' : 'take a development card',
        };
        return `${name(e.seat)} spent ${e.cost} fish to ${what[e.option as string]}`;
      }
      case 'fish.bootPassed':
        return `${name(e.from)} gave the old boot to ${name(e.to)}`;
      case 'fish.robberSent':
        return 'The robber left the board';
      default:
        return e.type;
    }
  },

  check(state) {
    const x = fishState(state);
    if (x.fish.some((f) => !Number.isInteger(f) || f < 0)) return 'negative fish';
    if (x.discard.includes('boot' as never)) return 'boot in the discard pile';
    const held = (x.boot === null ? 0 : 1) + x.tokens.reduce((a, t) => a + t.length, 0);
    if (x.bag.length - x.idx + x.discard.length + held !== bagOf(state.rules).length) return 'fish tokens lost';
    for (const [seat, t] of x.tokens.entries()) {
      if (t.length > MAX_TOKENS) return `seat ${seat} holds ${t.length} fish tokens`;
      if (official(state) && t.reduce((a, b) => a + b, 0) !== x.fish[seat]) return 'fish count and tokens disagree';
    }
    return null;
  },
};

/**
 * Draw tokens for each seat in `draws` (the roller first, then clockwise), simulating on a copy so reshuffles and
 * swaps match what the reducer will do. FSH-23 (official): if the face-down supply cannot cover everyone, nobody draws.
 */
function drawFor(state: GameState, rng: Rng, first: number, draws: Record<number, number>): GameEvent[] {
  const off = official(state);
  const w = structuredClone(fishState(state));
  const need = Object.values(draws).reduce((a, b) => a + b, 0);
  const supply = w.idx >= w.bag.length ? w.discard.length : w.bag.length - w.idx;
  if (off && need > supply) return [];
  const out: GameEvent[] = [];
  const n = state.players.length;
  for (let i = 0; i < n; i++) {
    const seat = (first + i) % n;
    for (let d = 0; d < (draws[seat] ?? 0); d++) {
      for (;;) {
        let reshuffled: Token[] | undefined;
        if (w.idx >= w.bag.length) {
          if (!w.discard.length) break; // cannot happen: 30 tokens, and the ones held are at most 7 each
          reshuffled = shuffle(rng, w.discard);
        }
        const token = (reshuffled ?? w.bag)[reshuffled ? 0 : w.idx];
        const ev: GameEvent = { type: 'fish.drawn', seat, token, ...(reshuffled ? { bag: reshuffled } : {}) };
        applyDraw(w, ev, off);
        out.push(ev);
        if (token === 'boot') continue; // FSH-13: draw again
        break;
      }
    }
  }
  return out;
}

/** Why `seat` cannot do this fish command right now, or null if it is fine. */
function problem(state: GameState, seat: number, cmd: Command): string | null {
  const c = cmd as ModCommand;
  const bad = needFree(state, seat);
  if (bad) return bad;
  const x = fishState(state);
  const other = (t: unknown) => Number.isInteger(t) && t !== seat && !!state.players[t as number];
  if (c.type === 'fish.passBoot') {
    if (x.boot !== seat) return "You don't have the old boot";
    if (x.passed) return 'You already gave the boot away this turn';
    if (!other(c.target)) return 'Pick another player';
    if (victoryPoints(state, c.target as number) < victoryPoints(state, seat)) return 'The boot only goes to a player with at least as many points as you';
    return null;
  }
  if (c.type !== 'fish.spend') return 'Unknown fish command';
  const option = c.option as FishOption;
  const cost = fishCost(state, option);
  if (!cost) return 'Pick something to spend fish on';
  if (x.fish[seat] < cost) return `You need ${cost} fish`;
  switch (option) {
    case 'robber':
      return state.board.robber === '' ? 'The robber is already away' : null;
    case 'steal':
      return !other(c.target) || handTotal(state.players[c.target as number].hand) === 0 ? 'Pick a player who has cards' : null;
    case 'bank':
      return !(RESOURCES as readonly unknown[]).includes(c.resource) || state.bank[c.resource as string] < 1 ? 'The bank has none of that' : null;
    case 'road':
      return pieceCount(state, seat).road >= limits(state).road || legalRoadSpots(state, seat).length === 0 ? 'There is nowhere to build a road' : null;
    case 'devcard':
      if (isOn(state, 'knights')) return Object.values(state.ext.knights.decks as Record<string, unknown[]>).some((d) => d.length) ? null : 'The progress decks are empty';
      return DEV_CARDS.every((d) => state.devDeck[d] === 0) ? 'The development deck is empty' : null;
  }
}
