// Fortune Deck (eventDeck). Rules: docs/EXPANSIONS.md "Fortune Deck" (FOR-1..15).
//
// state.ext.eventDeck = { order, idx, last, tremor, market }.
//  - board hook shuffles the 36 pairs into board.ext.eventDeck.order; init copies it.
//  - dice hook draws at decide time (reshuffling when 5 or fewer remain) and writes the card
//    into dice.extra.eventDeck; `after` on `rolled` advances the deck, so replay is exact.
//  - afterRoll emits `eventDeck.drawn` for the ten cards with an event; its reducer applies it.
// The two number dice become the card's [white, red]. Keeps & Raiders (if it wants the red die)
// can read dice.extra.eventDeck.r.

import { handTotal, pieceCount, limits, victoryPoints } from '../../rules.ts';
import { hiddenShuffle, shuffle } from '../../rng.ts';
import { RESOURCES, type Command, type GameEvent, type GameState } from '../../types.ts';
import { fail, myPending, ok, type RulesModule } from '../api.ts';
import { eventDeckBot } from './bot.ts';
import { bankResources, pickApply, pickDecide, pickLegal } from '../consolation/pick.ts';

/** Cards are numbers 0..35 (cheap to copy on every event): code = (white - 1) * 6 + (red - 1). */
const CODES = Array.from({ length: 36 }, (_, i) => i);
/** The deck for this game: how many cards show each total (advanced rules, "eventDeck.count.N"; standard 1,2,3,4,5,6,5,4,3,2,1). Extra copies cycle through that total's dice pairs. */
export function deckCodes(options?: Record<string, boolean | number>): number[] {
  if (!options || !Object.keys(options).some((k) => k.startsWith("eventDeck.count."))) return CODES;
  const out: number[] = [];
  for (let t = 2; t <= 12; t++) {
    const pairs = CODES.filter((c) => cardOf(c)[0] + cardOf(c)[1] === t);
    const n = options[`eventDeck.count.${t}`];
    for (let i = 0; i < (typeof n === "number" ? n : pairs.length); i++) out.push(pairs[i % pairs.length]);
  }
  return out.length ? out : CODES;
}
export const cardOf = (code: number): [number, number] => [Math.floor(code / 6) + 1, (code % 6) + 1];

/** The ten cards with an event, by "white,red". */
const EVENTS: Record<string, string> = {
  '1,2': 'plentiful', '2,1': 'tremor', '1,3': 'neighbors', '3,1': 'feast', '2,2': 'market',
  '1,4': 'road', '4,1': 'winter', '2,3': 'peddler', '3,2': 'vein', '5,5': 'fair',
};
export const EVENT_NAMES: Record<string, string> = {
  plentiful: 'Plentiful Year: everyone takes 1 resource of their choice',
  tremor: 'Tremor: no roads or ships this turn',
  neighbors: 'Helpful Neighbors: the players with the fewest points take 1 resource',
  feast: 'Harvest Feast: every player with a city takes 1 grain',
  market: 'Market Day: bank trades cost 1 less this turn',
  road: 'Open Road: build 1 free road',
  winter: 'Lean Winter: players with more than 5 cards discard 1',
  peddler: 'Wandering Peddler: swap 1 card for a resource of your choice',
  vein: 'Rich Vein: players with a settlement or city on mountains take 1 ore',
  fair: 'Great Fair: players with fewer than 4 cards take 1 resource',
};
export const eventOf = (w: number, r: number): string | undefined => EVENTS[`${w},${r}`];

/** Stand-in for a card nobody may see yet (the draw order is secret). */
const HIDE = -1;
const hideOrder = (order: number[], seen: number) => order.map((c, i) => (i < seen ? c : HIDE));

interface Deck { order: number[]; idx: number; last: { w: number; r: number; event?: string } | null; tremor: boolean; market: boolean }
const deck = (s: GameState) => s.ext.eventDeck as Deck;

/** Seats starting with the player whose turn it is (so prompts open in table order). */
const fromCurrent = (s: GameState) => s.players.map((_, i) => (s.current + i) % s.players.length);

/** Seats tied for the fewest public VP; empty when everyone is tied. */
function lowest(s: GameState): number[] {
  const vp = s.players.map((p) => victoryPoints(s, p.seat));
  const low = Math.min(...vp);
  const seats = s.players.filter((_, i) => vp[i] === low).map((p) => p.seat);
  return seats.length === s.players.length ? [] : seats;
}

function drawn(s: GameState, event: string): void {
  const d = deck(s);
  const push = (kind: string, seat: number) => s.pending.push({ kind: `eventDeck.${kind}`, seat, why: event } as GameState['pending'][number]);
  const give = (seat: number, res: string) => {
    if (s.bank[res] > 0) {
      s.bank[res]--;
      s.players[seat].hand[res]++;
    }
  };
  switch (event) {
    case 'plentiful':
      if (bankResources(s).length) for (const seat of fromCurrent(s)) push('pick', seat);
      break;
    case 'tremor': d.tremor = true; break;
    case 'neighbors':
      if (bankResources(s).length) for (const seat of lowest(s)) push('pick', seat);
      break;
    case 'feast':
      for (const seat of fromCurrent(s)) if (Object.values(s.buildings).some((b) => b.owner === seat && b.kind === 'city')) give(seat, 'grain');
      break;
    case 'market': d.market = true; break;
    case 'road':
      if (pieceCount(s, s.current).road < limits(s).road) s.pending.push({ kind: 'roadBuilding', seat: s.current, left: 1 });
      break;
    case 'winter':
      for (const seat of fromCurrent(s)) if (handTotal(s.players[seat].hand) > 5) push('discard', seat);
      break;
    case 'peddler':
      if (handTotal(s.players[s.current].hand) > 0) push('swap', s.current);
      break;
    case 'vein':
      for (const seat of fromCurrent(s)) {
        const home = Object.entries(s.buildings).some(([v, b]) => b.owner === seat && s.board.vertices[v].hexes.some((h) => s.board.hexes.find((x) => x.id === h)?.terrain === 'mountains'));
        if (home) give(seat, 'ore');
      }
      break;
    case 'fair':
      if (bankResources(s).length) for (const seat of fromCurrent(s)) if (handTotal(s.players[seat].hand) < 4) push('pick', seat);
      break;
  }
}

export const eventDeck: RulesModule = {
  id: 'eventDeck',
  name: 'Fortune Deck',
  blurb: 'A 36-card deck replaces the dice, so rolls even out. Some cards bring events.',
  group: 'addon',
  options: Object.fromEntries(
    Array.from({ length: 11 }, (_, i) => i + 2).map((t) => [`count.${t}`, { label: `Cards showing a ${t}`, default: 6 - Math.abs(7 - t), min: 0, max: 20, adv: true, lock: true, group: 'Fortune Deck' }]),
  ),
  bot: eventDeckBot,

  board: (board, ctx) => ({ ...board, ext: { ...board.ext, eventDeck: { order: hiddenShuffle(ctx, deckCodes(ctx.rules.options)) } } }), // FOR-1

  init(s) {
    s.ext.eventDeck = { order: [...(s.board.ext?.eventDeck?.order ?? deckCodes(s.rules.options))], idx: 0, last: null, tremor: false, market: false } satisfies Deck;
  },

  // FOR-10..12
  dice(state, dice, rng) {
    if (state.forcedDice) return dice;
    const d = deck(state);
    let { order, idx } = d;
    const reshuffled = order.length - idx <= 5;
    if (reshuffled) [order, idx] = [shuffle(rng, deckCodes(state.rules.options)), 0];
    const [w, r] = cardOf(order[idx]);
    return { ...dice, white: [w, r], total: w + r, extra: { ...dice.extra, eventDeck: { w, r, ...(reshuffled ? { order } : {}) } } };
  },

  after(s, e) {
    const d = s.ext.eventDeck as Deck | undefined;
    if (!d) return;
    if (e.type === 'rolled') {
      const x = e.dice.extra?.eventDeck as { w: number; r: number; order?: number[] } | undefined;
      if (x?.order) [d.order, d.idx] = [x.order, 0];
      if (x) {
        if (d.order[d.idx] === HIDE) d.order[d.idx] = (x.w - 1) * 6 + (x.r - 1); // a hidden view learns each card as it is drawn
        d.idx++;
      }
      d.last = x ? { w: x.w, r: x.r, event: eventOf(x.w, x.r) } : null;
    } else if (e.type === 'turnEnded') {
      d.tremor = d.market = false;
    }
  },

  // Secrets: nobody sees the draw order, only the discarded cards (already drawn) and how many are left.
  viewState(state) {
    const d = state.ext.eventDeck as Deck | undefined;
    if (!d) return state;
    const extra = state.dice?.extra?.eventDeck;
    return {
      ...state,
      board: { ...state.board, ext: { ...state.board.ext, eventDeck: { ...state.board.ext?.eventDeck, order: hideOrder(state.board.ext?.eventDeck?.order ?? [], 0) } } },
      ext: { ...state.ext, eventDeck: { ...d, order: hideOrder(d.order, d.idx) } },
      ...(extra?.order && state.dice ? { dice: { ...state.dice, extra: { ...state.dice.extra, eventDeck: { ...extra, order: hideOrder(extra.order, 0) } } } } : {}),
    };
  },
  viewEvent(e) {
    if (e.type !== 'rolled') return e;
    const x = e.dice.extra?.eventDeck as { order?: number[] } | undefined;
    if (!x?.order) return e;
    return { ...e, dice: { ...e.dice, extra: { ...e.dice.extra, eventDeck: { ...x, order: hideOrder(x.order, 0) } } } };
  },

  // FOR-14: the event resolves right after production.
  afterRoll(state) {
    const last = deck(state).last;
    return last?.event ? [{ type: 'eventDeck.drawn', w: last.w, r: last.r, event: last.event } as GameEvent] : [];
  },

  // Tremor: no roads or ships for the active player this turn (free roads included).
  guard(state, _seat, cmd) {
    if (!deck(state)?.tremor || state.phase !== 'main') return null;
    return cmd.type === 'placeRoad' || cmd.type === 'playRoadBuilding' || cmd.type === 'sea.buildShip' ? 'Tremor: no roads or ships this turn' : null;
  },

  // Market Day: the active player's best ratio is 1 lower (never below 2).
  tradeRatio: (state, seat, _card, best) => (deck(state)?.market && seat === state.current ? Math.min(best, Math.max(2, best - 1)) : best),

  legal(state, seat) {
    const out: Command[] = pickLegal(state, seat, 'eventDeck');
    const hand = state.players[seat].hand;
    if (myPending(state, seat, 'eventDeck.discard')) {
      for (const [card, n] of Object.entries(hand)) if (n > 0) out.push({ type: 'eventDeck.discard', card });
    }
    if (myPending(state, seat, 'eventDeck.swap')) {
      out.push({ type: 'eventDeck.swap', give: null, take: null });
      for (const [give, n] of Object.entries(hand)) {
        if (n > 0) for (const take of bankResources(state)) if (take !== give && out.length < 20) out.push({ type: 'eventDeck.swap', give, take });
      }
    }
    return out;
  },

  decide(state, seat, cmd) {
    switch (cmd.type) {
      case 'eventDeck.pick':
        return pickDecide(state, seat, cmd, 'eventDeck');
      case 'eventDeck.discard': {
        if (!myPending(state, seat, 'eventDeck.discard')) return fail('Nothing to discard');
        if (typeof cmd.card !== 'string' || !(state.players[seat].hand[cmd.card] > 0)) return fail("You don't have that card");
        return ok({ type: 'eventDeck.discarded', seat, card: cmd.card });
      }
      case 'eventDeck.swap': {
        if (!myPending(state, seat, 'eventDeck.swap')) return fail('No swap offered');
        if (cmd.give === null || cmd.give === undefined) return ok({ type: 'eventDeck.swapped', seat, give: null, take: null });
        const { give, take } = cmd as unknown as { give: string; take: string };
        if (!(state.players[seat].hand[give] > 0)) return fail("You don't have that card");
        if (!(RESOURCES as readonly string[]).includes(take) || take === give) return fail('Pick a different resource to take');
        if (!(state.bank[take] > 0)) return fail(`The bank is out of ${take}`);
        return ok({ type: 'eventDeck.swapped', seat, give, take });
      }
    }
    return fail('Unknown command');
  },

  apply(s, ev) {
    const e = ev as Record<string, any>;
    const seat = e.seat as number;
    const drop = (kind: string) => {
      const i = s.pending.findIndex((p) => p.kind === kind && p.seat === seat);
      if (i >= 0) s.pending.splice(i, 1);
    };
    switch (e.type) {
      case 'eventDeck.drawn': drawn(s, e.event as string); break;
      case 'eventDeck.picked': pickApply(s, 'eventDeck', seat, e.resource as string | null); break;
      case 'eventDeck.discarded':
        s.players[seat].hand[e.card as string]--;
        s.bank[e.card as string]++;
        drop('eventDeck.discard');
        break;
      case 'eventDeck.swapped':
        drop('eventDeck.swap');
        if (e.give) {
          s.players[seat].hand[e.give as string]--;
          s.bank[e.give as string]++;
          s.bank[e.take as string]--;
          s.players[seat].hand[e.take as string]++;
        }
        break;
    }
  },

  describe(ev, before) {
    const e = ev as Record<string, any>;
    const name = (seat: number) => before?.players[seat]?.name ?? `Seat ${seat + 1}`;
    switch (e.type) {
      case 'eventDeck.drawn': return `Fortune card ${e.w} + ${e.r}. ${EVENT_NAMES[e.event as string] ?? ''}`;
      case 'eventDeck.picked': return e.resource ? `${name(e.seat as number)} took 1 ${e.resource}` : `${name(e.seat as number)} took nothing`;
      case 'eventDeck.discarded': return `${name(e.seat as number)} discarded 1 ${e.card}`;
      default: return e.give ? `${name(e.seat as number)} swapped 1 ${e.give} for 1 ${e.take}` : `${name(e.seat as number)} kept their hand`;
    }
  },

  check(state) {
    const d = deck(state);
    const want = deckCodes(state.rules.options);
    if (d.order.length !== want.length || [...d.order].sort().join() !== [...want].sort().join()) return "deck does not match the configured cards";
    if (d.idx < 0 || d.idx > d.order.length) return 'bad deck position';
    return null;
  },
};
