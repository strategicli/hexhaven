// Helping Hands (helpers). Rules: docs/EXPANSIONS.md "Helping Hands" (HLP-1..13).
//
// state.ext.helpers = { stack, display, held[seat], used[seat], dealt, swapped, protect[seat],
//   pip, settled, rolled }. Eligibility (HLP-10) is computed on demand from public VP.
// With Open Seas on, Barnaby's free piece may be a ship, Marlow may move a ship (SEA-21 rules),
// and Juno also guards against the pirate.

import { handTotal, legalRoadSpots, pieceCount, limits, refreshLongestRoad, robberVictims, victoryPoints } from '../../rules.ts';
import { hiddenShuffle } from '../../rng.ts';
import { RESOURCES, type Command, type GameEvent, type GameState, type Hand, type Pending } from '../../types.ts';
import { fail, isOn, myPending, needFree, ok, opt, type RulesModule } from '../api.ts';
import { helpersBot } from './bot.ts';
import { shipLimit, movable, moveTargets, shipCount, shipSpots } from '../sea/ships.ts';
import { pirateVictims } from '../sea/index.ts';
import type { Rng } from '../../rng.ts';

export const HELPER_IDS = ['tilly', 'barnaby', 'hazel', 'marlow', 'pip', 'rosa', 'finn', 'juno', 'otto', 'ada'] as const;
export const HELPER_INFO: Record<string, { name: string; kind: 'turn' | 'reaction'; text: string }> = {
  tilly: { name: 'Tilly the Trader', kind: 'turn', text: 'Trade 2 identical cards for 1 resource of your choice.' },
  barnaby: { name: 'Barnaby Builder', kind: 'turn', text: 'After building a settlement this turn, build 1 free road (or ship).' },
  hazel: { name: 'Hazel the Shield', kind: 'reaction', text: 'When you must discard on a 7, discard 3 fewer cards.' },
  marlow: { name: 'Marlow the Mover', kind: 'turn', text: 'Pick up a road with an open end and place it on another legal spot.' },
  pip: { name: 'Pip the Planner', kind: 'turn', text: 'Your next build this turn costs 1 card less.' },
  rosa: { name: 'Rosa the Reaper', kind: 'turn', text: 'If a roll gave you fewer than 2 cards, take 1 resource of your choice.' },
  finn: { name: 'Finn the Finder', kind: 'turn', text: 'Take 1 random card from a player with more cards than you.' },
  juno: { name: 'Juno the Guard', kind: 'reaction', text: 'When the robber (or pirate) lands next to your home, move it somewhere else.' },
  otto: { name: 'Otto the Bodyguard', kind: 'turn', text: 'Until your next turn nobody can steal or take cards from you.' },
  ada: { name: 'Ada the Archivist', kind: 'turn', text: 'Take 1 resource of a kind you hold none of.' },
};

interface HelperState {
  stack: string[];
  display: string[];
  held: (string | null)[];
  used: boolean[];
  dealt: boolean;
  swapped: boolean;
  protect: boolean[];
  pip: { seat: number; drop: string } | null;
  settled: boolean;
  rolled: number;
}
export const hs = (s: GameState) => s.ext.helpers as HelperState;

/** HLP-10 (option onlyBehind, on by default): usable only below 7 public VP and not leading the best opponent by 2 or more. */
export function eligible(s: GameState, seat: number): boolean {
  if (!opt(s, 'helpers', 'onlyBehind')) return true;
  const mine = victoryPoints(s, seat);
  const best = Math.max(...s.players.filter((p) => p.seat !== seat).map((p) => victoryPoints(s, p.seat)));
  return mine < opt<number>(s, "helpers", "vpLimit") && mine - best < opt<number>(s, "helpers", "lead");
}

/** Juno's reaction prompt: who moved which piece (robber, or the Open Seas pirate) onto `hex`. */
type Guard = { kind: string; seat: number; mover?: number; hex?: string; piece?: 'robber' | 'pirate' };

/** Tiles Juno may send the guarded piece to: other land tiles for the robber, other sea tiles for the pirate. */
function junoHexes(state: GameState, g: Guard): string[] {
  if (g.piece === 'pirate') return state.board.hexes.filter((x) => x.terrain === 'sea' && x.id !== state.ext.sea.pirate).map((x) => x.id);
  return state.board.hexes.filter((x) => x.id !== state.board.robber && x.terrain !== 'sea' && x.terrain !== 'fog').map((x) => x.id);
}

const roadOk = (state: GameState, seat: number) => pieceCount(state, seat).road < limits(state).road && legalRoadSpots(state, seat).length > 0;
const shipOk = (state: GameState, seat: number) => isOn(state, 'sea') && shipCount(state, seat) < shipLimit(state) && shipSpots(state, seat).length > 0;

const PIP_KINDS = new Set(['road', 'settlement', 'city', 'sea.ship', 'knights.knight', 'knights.promote']);
const PIP_EVENTS = new Set(['roadBuilt', 'settlementBuilt', 'cityBuilt', 'sea.shipBuilt', 'knights.knightBuilt', 'knights.knightPromoted']);

const resourcesIn = (bank: Hand) => RESOURCES.filter((r) => bank[r] > 0);
const tremor = (s: GameState) => Boolean(s.ext.eventDeck?.tremor);

/** Free road tip: an own road with one open end (no building, no other own road) and one anchored end. */
function tips(state: GameState, seat: number): string[] {
  const mine = Object.keys(state.roads).filter((e) => state.roads[e] === seat);
  return mine.filter((e) => {
    const [a, b] = state.board.edges[e].vertices;
    const others = (v: string) => state.board.vertices[v].edges.some((x) => x !== e && state.roads[x] === seat);
    const open = (v: string) => !state.buildings[v] && !others(v);
    const anchored = (v: string) => state.buildings[v]?.owner === seat || others(v);
    return (open(a) && anchored(b)) || (open(b) && anchored(a));
  });
}

/** Marlow: every (from, edge) pair that is legal now. */
export function marlowMoves(state: GameState, seat: number): { from: string; edge: string }[] {
  const out: { from: string; edge: string }[] = [];
  for (const from of tips(state, seat)) {
    const roads = { ...state.roads };
    delete roads[from];
    for (const edge of legalRoadSpots({ ...state, roads }, seat)) if (edge !== from) out.push({ from, edge });
  }
  if (isOn(state, 'sea')) {
    for (const from of Object.keys(state.ext.sea.ships)) {
      if (movable(state, seat, from)) for (const edge of moveTargets(state, seat, from)) out.push({ from, edge });
    }
  }
  return out;
}

/** Everything the `helpers.use` command of this helper could carry right now (capped by the caller). */
function useOptions(state: GameState, seat: number, helper: string): Record<string, unknown>[] {
  const p = state.players[seat];
  const h = hs(state);
  const bank = state.bank;
  switch (helper) {
    case 'tilly': {
      const out: Record<string, unknown>[] = [];
      for (const give of RESOURCES) if (p.hand[give] >= 2) for (const resource of resourcesIn(bank)) if (resource !== give) out.push({ give, resource });
      return out;
    }
    case 'barnaby':
      return h.settled && !tremor(state) && (roadOk(state, seat) || shipOk(state, seat)) ? [{}] : [];
    case 'hazel':
      return state.pending.some((x) => x.kind === 'discard' && x.seat === seat) ? [{}] : [];
    case 'marlow':
      return tremor(state) ? [] : marlowMoves(state, seat);
    case 'pip':
      return RESOURCES.map((drop) => ({ drop }));
    case 'rosa':
      return h.rolled < 2 ? resourcesIn(bank).map((resource) => ({ resource })) : [];
    case 'finn':
      return state.players.filter((o) => o.seat !== seat && handTotal(o.hand) > handTotal(p.hand) && !h.protect[o.seat]).map((o) => ({ target: o.seat }));
    case 'otto':
      return [{}];
    case 'ada':
      return RESOURCES.filter((r) => p.hand[r] === 0 && bank[r] > 0).map((resource) => ({ resource }));
  }
  return [];
}

/** Reaction helpers work off-turn; the rest need my turn, rolled, nothing pending. */
function usable(state: GameState, seat: number, helper: string): string | null {
  const h = hs(state);
  if (!h.dealt || h.held[seat] !== helper) return "You don't hold that helper";
  if (!eligible(state, seat)) return 'That helper is dormant while you are ahead';
  if (h.used[seat]) return 'You already used your helper this round';
  return helper === 'hazel' ? null : needFree(state, seat);
}

const refill = (h: HelperState, size: number) => {
  while (h.display.length < size && h.stack.length) h.display.push(h.stack.shift()!);
};

/** One random card of `hand`, weighted by count. */
function randomCard(rng: Rng, hand: Hand): string {
  const cards = Object.entries(hand).flatMap(([k, n]) => Array<string>(n).fill(k));
  return cards[Math.floor(rng() * cards.length)];
}

function applyUse(s: GameState, seat: number, helper: string, d: Record<string, any>): void {
  const p = s.players[seat];
  const h = hs(s);
  const take = (to: number, from: 'bank' | number, card: string) => {
    if (from === 'bank') s.bank[card]--;
    else s.players[from].hand[card]--;
    s.players[to].hand[card]++;
  };
  switch (helper) {
    case 'tilly':
      p.hand[d.give] -= 2;
      s.bank[d.give] += 2;
      take(seat, 'bank', d.resource);
      break;
    case 'barnaby':
      s.pending.push({ kind: 'roadBuilding', seat, left: 1 });
      break;
    case 'hazel': {
      const i = s.pending.findIndex((x) => x.kind === 'discard' && x.seat === seat);
      const pr = s.pending[i];
      if (pr?.kind === 'discard') {
        pr.count = Math.max(0, pr.count - 3);
        if (!pr.count) s.pending.splice(i, 1);
      }
      break;
    }
    case 'marlow': {
      const ships = s.ext.sea?.ships as Record<string, number> | undefined;
      const pieces = ships?.[d.from] === seat ? ships : s.roads;
      delete pieces[d.from];
      pieces[d.edge] = seat;
      refreshLongestRoad(s);
      break;
    }
    case 'pip':
      h.pip = { seat, drop: d.drop };
      break;
    case 'rosa':
    case 'ada':
      take(seat, 'bank', d.resource);
      break;
    case 'finn':
      take(seat, d.target, d.card);
      break;
    case 'otto':
      h.protect[seat] = true;
      break;
    case 'juno': {
      const g = s.pending.find((x) => x.kind === 'helpers.guard' && x.seat === seat) as Guard | undefined;
      s.pending.splice(s.pending.findIndex((x) => x.kind === 'helpers.guard' && x.seat === seat), 1);
      const pirate = g?.piece === 'pirate';
      if (pirate) s.ext.sea.pirate = d.hex;
      else s.board = { ...s.board, robber: d.hex };
      if (g?.mover !== undefined) {
        const i = s.pending.findIndex((x) => x.kind === 'steal' && x.seat === g.mover);
        if (i >= 0) s.pending.splice(i, 1);
        const victims = (pirate ? pirateVictims(s, d.hex, g.mover) : robberVictims(s, d.hex, g.mover)).filter((v) => !h.protect[v]);
        if (victims.length) s.pending.push({ kind: 'steal', seat: g.mover, victims });
      }
      break;
    }
  }
  h.used[seat] = true;
}

export const helpers: RulesModule = {
  id: 'helpers',
  name: 'Helping Hands',
  blurb: 'Players who are behind get a helper card with a once-per-turn power.',
  group: 'catchup',
  options: {
    onlyBehind: { label: 'Helpers work only for players under 7 points who are not 2 or more ahead (off: everyone can use them)', default: true },
    vpLimit: { label: "Helpers work only below this many points", default: 7, min: 2, max: 30, adv: true, group: "Helping Hands" },
    lead: { label: "Helpers stop when you lead the best opponent by this many points", default: 2, min: 1, max: 9, adv: true, group: "Helping Hands" },
    display: { label: "Helpers face up to swap for", default: 3, min: 0, max: 4, adv: true, lock: true, group: "Helping Hands" },
  },
  bot: helpersBot,

  board: (board, ctx) => ({ ...board, ext: { ...board.ext, helpers: { order: hiddenShuffle(ctx, HELPER_IDS) } } }), // HLP-1

  init(s) {
    const n = s.players.length;
    s.ext.helpers = {
      stack: [...(s.board.ext?.helpers?.order ?? HELPER_IDS)],
      display: [],
      held: Array(n).fill(null),
      used: Array(n).fill(false),
      dealt: false,
      swapped: false,
      protect: Array(n).fill(false),
      pip: null,
      settled: false,
      rolled: 0,
    } satisfies HelperState;
  },

  // HLP-1: deal when setup placement ends.
  afterCommand(state) {
    const h = hs(state);
    if (state.phase !== 'main' || h.dealt) return [];
    const n = state.players.length;
    return [{ type: 'helpers.dealt', held: h.stack.slice(0, n), display: h.stack.slice(n, n + opt<number>(state, "helpers", "display")) } as GameEvent];
  },

  // Pip the Planner: the next build (road, house, city, ship, knight or promotion) costs 1 card
  // less: the chosen card if the cost has it, else the first card of the cost.
  cost(state, seat, kind, cost) {
    const pip = hs(state).pip;
    if (!pip || pip.seat !== seat || !PIP_KINDS.has(kind)) return cost;
    const card = cost[pip.drop] ? pip.drop : Object.keys(cost).find((k) => cost[k] > 0);
    return card ? { ...cost, [card]: cost[card] - 1 } : cost;
  },

  guard(state, _seat, cmd) {
    const h = hs(state);
    if (cmd.type === 'steal') {
      if (state.pending.some((p) => p.kind === 'helpers.guard')) return 'Waiting for a helper to react';
      if (h.protect[cmd.victim as number]) return 'That player is protected by Otto the Bodyguard';
    }
    return null;
  },

  legal(state, seat) {
    const h = hs(state);
    const out: Command[] = [];
    const guard = myPending<Guard>(state, seat, 'helpers.guard');
    if (guard) {
      out.push({ type: 'helpers.pass' });
      for (const hex of junoHexes(state, guard).slice(0, 19)) out.push({ type: 'helpers.use', helper: 'juno', hex });
      return out;
    }
    const mine = h.held[seat];
    if (mine && !usable(state, seat, mine)) {
      if (mine === 'finn') {
        for (const o of useOptions(state, seat, mine)) out.push({ type: 'helpers.use', helper: mine, ...o });
      } else out.push(...useOptions(state, seat, mine).slice(0, 20).map((o) => ({ type: 'helpers.use' as const, helper: mine, ...o })));
    }
    if (!needFree(state, seat) && h.dealt && !h.swapped) {
      if (mine) out.push({ type: 'helpers.give' });
      if (eligible(state, seat)) for (const take of h.display) out.push({ type: 'helpers.swap', take });
    }
    return out;
  },

  decide(state, seat, cmd, rng) {
    const h = hs(state);
    switch (cmd.type) {
      case 'helpers.pass': {
        if (!myPending(state, seat, 'helpers.guard')) return fail('Nothing to react to');
        return ok({ type: 'helpers.passed', seat });
      }
      case 'helpers.swap':
      case 'helpers.give': {
        const bad = needFree(state, seat) ?? (h.swapped ? 'You already swapped this turn' : null);
        if (bad) return fail(bad);
        const give = h.held[seat];
        if (cmd.type === 'helpers.give') {
          if (!give) return fail('You have no helper to return');
          return ok({ type: 'helpers.swapped', seat, give, take: null });
        }
        if (typeof cmd.take !== 'string' || !h.display.includes(cmd.take)) return fail('That helper is not in the display');
        if (!eligible(state, seat)) return fail('You cannot take a helper while you are ahead');
        return ok({ type: 'helpers.swapped', seat, give, take: cmd.take });
      }
      case 'helpers.use': {
        const helper = cmd.helper as string;
        if (helper === 'juno') {
          const g = myPending<Guard>(state, seat, 'helpers.guard');
          if (!g) return fail('Nothing to guard against');
          if (!junoHexes(state, g).includes(cmd.hex as string)) return fail(g.piece === 'pirate' ? 'Pick a different sea tile' : 'Pick a different land tile');
          return ok({ type: 'helpers.used', seat, helper, detail: { hex: cmd.hex } });
        }
        if (!HELPER_IDS.includes(helper as (typeof HELPER_IDS)[number])) return fail('Unknown helper');
        const bad = usable(state, seat, helper);
        if (bad) return fail(bad);
        const { type: _t, helper: _h, ...params } = cmd;
        const match = useOptions(state, seat, helper).find((o) => Object.entries(o).every(([k, v]) => params[k] === v));
        if (!match) return fail('That helper cannot do that right now');
        const detail: Record<string, unknown> = { ...match };
        if (helper === 'finn') detail.card = randomCard(rng, state.players[match.target as number].hand);
        return ok({ type: 'helpers.used', seat, helper, detail });
      }
    }
    return fail('Unknown command');
  },

  apply(s, ev) {
    const e = ev as Record<string, any>;
    const h = hs(s);
    const seat = e.seat as number;
    switch (e.type) {
      case 'helpers.dealt':
        h.held = e.held as string[];
        h.display = e.display as string[];
        h.stack = h.stack.slice(h.held.length + h.display.length);
        h.dealt = true;
        break;
      case 'helpers.swapped': {
        // HLP-12: the returned card goes to the bottom, then the display refills from the top.
        if (e.give) h.stack.push(e.give as string);
        if (e.take) h.display = h.display.filter((x) => x !== e.take);
        h.held[seat] = (e.take as string | null) ?? null;
        refill(h, opt<number>(s, "helpers", "display"));
        if (e.display) h.display = e.display as string[]; // a hidden view's stack is face down
        h.swapped = true;
        break;
      }
      case 'helpers.used':
        applyUse(s, seat, e.helper as string, e.detail as Record<string, any>);
        break;
      case 'helpers.passed': {
        const i = s.pending.findIndex((x) => x.kind === 'helpers.guard' && x.seat === seat);
        if (i >= 0) s.pending.splice(i, 1);
        break;
      }
    }
  },

  after(s, e) {
    const h = s.ext.helpers as HelperState | undefined;
    if (!h) return;
    switch (e.type) {
      case 'turnEnded': // HLP-11: the holder's use resets when their turn begins
        h.used[e.next] = false;
        h.protect[e.next] = false;
        h.swapped = false;
        h.pip = null;
        h.settled = false;
        break;
      case 'rolled':
        h.rolled = handTotal(e.gains[e.seat] ?? {});
        break;
      case 'settlementBuilt':
        if (!e.free) h.settled = true;
        break;
    }
    // Pip: the discount (the `cost` hook) is used up by the next paid build.
    const ev = e as { type: string; seat?: number; free?: boolean };
    if (h.pip && h.pip.seat === ev.seat && PIP_EVENTS.has(ev.type) && !ev.free) h.pip = null;
    if (e.type === 'robberMoved' || e.type === 'sea.pirateMoved') {
      const mv = e as { seat: number; hex: string };
      // Otto: protected players cannot be robbed.
      const st = s.pending.findIndex((x) => x.kind === 'steal' && x.seat === mv.seat);
      const steal = s.pending[st];
      if (steal?.kind === 'steal') {
        steal.victims = steal.victims.filter((v) => !h.protect[v]);
        if (!steal.victims.length) s.pending.splice(st, 1);
      }
      // Juno: the holder may react before the steal (a home on a corner of the tile).
      const holder = s.players.find((p) => p.seat !== mv.seat && h.held[p.seat] === 'juno' && !h.used[p.seat] && eligible(s, p.seat)
        && Object.entries(s.buildings).some(([v, b]) => b.owner === p.seat && s.board.vertices[v].hexes.includes(mv.hex)));
      const piece = e.type === 'robberMoved' ? 'robber' : 'pirate';
      if (holder) s.pending.unshift({ kind: 'helpers.guard', seat: holder.seat, mover: mv.seat, hex: mv.hex, piece } as Guard as Pending);
    }
    if (e.type === 'devPlayed' && e.card === 'monopoly') {
      // Otto: give back what a monopoly took from protected players.
      for (const [from, k] of Object.entries(e.taken ?? {})) {
        if (!h.protect[+from]) continue;
        s.players[+from].hand[e.resource!] += k;
        s.players[e.seat].hand[e.resource!] -= k;
      }
    }
  },

  describe(ev, before) {
    const e = ev as Record<string, any>;
    const name = (seat: number) => before?.players[seat]?.name ?? `Seat ${seat + 1}`;
    const hn = (id: unknown) => HELPER_INFO[id as string]?.name ?? String(id);
    const d = (e.detail ?? {}) as Record<string, any>;
    switch (e.type) {
      case 'helpers.dealt': return 'Every player was dealt a helper';
      case 'helpers.passed': return `${name(e.seat as number)} let the robber stay`;
      case 'helpers.swapped':
        return e.take ? `${name(e.seat as number)} took ${hn(e.take)}${e.give ? ` and returned ${hn(e.give)}` : ''}` : `${name(e.seat as number)} returned ${hn(e.give)}`;
      default: {
        const who = `${name(e.seat as number)} used ${hn(e.helper)}`;
        switch (e.helper) {
          case 'tilly': return `${who}: 2 ${d.give} for 1 ${d.resource}`;
          case 'rosa': case 'ada': return `${who} and took 1 ${d.resource}`;
          case 'finn': return `${who} and took a card from ${name(d.target)}`;
          case 'hazel': return `${who} and discards 3 fewer cards`;
          case 'juno': return `${who} to move the robber or pirate away`;
          case 'barnaby': return `${who} for a free road`;
          case 'marlow': return `${who} to move a road or ship`;
          case 'pip': return `${who}: the next build costs 1 less`;
          default: return `${who}: nobody can take their cards until their next turn`;
        }
      }
    }
  },

  // Secrets: the face-down helper stack's order (only the count shows) and the card Finn takes (thief and victim only).
  viewState(state) {
    const h = state.ext.helpers as HelperState | undefined;
    if (!h) return state;
    const order = state.board.ext?.helpers?.order as string[] | undefined;
    const board = order ? { ...state.board, ext: { ...state.board.ext, helpers: { ...state.board.ext!.helpers, order: order.map(() => '?') } } } : state.board;
    return { ...state, board, ext: { ...state.ext, helpers: { ...h, stack: h.stack.map(() => '?') } } };
  },
  viewEvent(e, state, seat) {
    const ev = e as GameEvent & Record<string, any>;
    if (ev.type === 'helpers.used' && ev.helper === 'finn' && ev.detail?.card && seat !== ev.seat && seat !== ev.detail.target) {
      return { ...ev, detail: { ...ev.detail, card: '?' } } as GameEvent;
    }
    const h = state.ext.helpers as HelperState | undefined;
    if (ev.type === 'helpers.swapped' && h && !ev.display) {
      // The display refills from the face-down stack, so say what it becomes (a hidden view cannot look).
      const g = { ...h, stack: [...h.stack], display: h.display.filter((x) => x !== ev.take) };
      if (ev.give) g.stack.push(ev.give);
      refill(g, opt<number>(state, "helpers", "display"));
      return { ...ev, display: g.display } as GameEvent;
    }
    return e;
  },

  check(state) {
    const h = hs(state);
    if (h.stack.includes('?')) return null; // a hidden view
    const all = [...h.stack, ...h.display, ...h.held.filter((x): x is string => x !== null)];
    if (all.length !== HELPER_IDS.length || new Set(all).size !== HELPER_IDS.length) return 'helper cards are not conserved';
    if (h.dealt && h.display.length > opt<number>(state, "helpers", "display")) return "display too big";;
    return null;
  },
};
