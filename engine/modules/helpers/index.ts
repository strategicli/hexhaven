// Helping Hands (helpers). Rules: docs/EXPANSIONS.md "Helping Hands" (HLP-1..13).
//
// state.ext.helpers = { stack, display, held[seat], used[seat], dealt, swapped, protect[seat],
//   pip, settled, rolled }. Eligibility (HLP-10) is computed on demand from public VP.
// Shortcuts, each marked `ponytail:` below and listed in HANDOFF.md core requests:
//  - Pip the Planner refunds one card after the next build (no cost hook in the core yet).
//  - Barnaby and Marlow handle roads only (no ship placement).
//  - Juno reacts to the robber only (not the pirate).

import { handTotal, legalRoadSpots, longestRoadLength, pieceCount, robberVictims, victoryPoints } from '../../rules.ts';
import { shuffle } from '../../rng.ts';
import { COSTS, PIECE_LIMITS, RESOURCES, type Command, type GameEvent, type GameState, type Hand, type Pending } from '../../types.ts';
import { fail, myPending, needFree, ok, type RulesModule } from '../api.ts';
import type { Rng } from '../../rng.ts';

export const HELPER_IDS = ['tilly', 'barnaby', 'hazel', 'marlow', 'pip', 'rosa', 'finn', 'juno', 'otto', 'ada'] as const;
export const HELPER_INFO: Record<string, { name: string; kind: 'turn' | 'reaction'; text: string }> = {
  tilly: { name: 'Tilly the Trader', kind: 'turn', text: 'Trade 2 identical cards for 1 resource of your choice.' },
  barnaby: { name: 'Barnaby Builder', kind: 'turn', text: 'After building a house this turn, build 1 free road.' },
  hazel: { name: 'Hazel the Shield', kind: 'reaction', text: 'When you must discard on a 7, discard 3 fewer cards.' },
  marlow: { name: 'Marlow the Mover', kind: 'turn', text: 'Pick up a road with an open end and place it on another legal spot.' },
  pip: { name: 'Pip the Planner', kind: 'turn', text: 'Your next build this turn costs 1 card less.' },
  rosa: { name: 'Rosa the Reaper', kind: 'turn', text: 'If a roll gave you fewer than 2 cards, take 1 resource of your choice.' },
  finn: { name: 'Finn the Finder', kind: 'turn', text: 'Take 1 random card from a player with more cards than you.' },
  juno: { name: 'Juno the Guard', kind: 'reaction', text: 'When the robber lands on your home, move it somewhere else.' },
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

/** HLP-10: usable only below 7 public VP and not leading the best opponent by 2 or more. */
export function eligible(s: GameState, seat: number): boolean {
  const mine = victoryPoints(s, seat);
  const best = Math.max(...s.players.filter((p) => p.seat !== seat).map((p) => victoryPoints(s, p.seat)));
  return mine < 7 && mine - best <= 1;
}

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
function marlowMoves(state: GameState, seat: number): { from: string; edge: string }[] {
  const out: { from: string; edge: string }[] = [];
  for (const from of tips(state, seat)) {
    const roads = { ...state.roads };
    delete roads[from];
    for (const edge of legalRoadSpots({ ...state, roads }, seat)) if (edge !== from) out.push({ from, edge });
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
      return h.settled && !tremor(state) && pieceCount(state, seat).road < PIECE_LIMITS.road && legalRoadSpots(state, seat).length ? [{}] : [];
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

function refreshLongestRoad(s: GameState): void {
  const lens = s.players.map((p) => longestRoadLength(s, p.seat));
  const max = Math.max(...lens);
  const holder = s.longestRoad;
  if (holder !== null && max >= 5 && lens[holder] >= max) return;
  const best = lens.flatMap((l, seat) => (l === max && max >= 5 ? [seat] : []));
  s.longestRoad = best.length === 1 ? best[0] : null;
}

const refill = (h: HelperState) => {
  while (h.display.length < 3 && h.stack.length) h.display.push(h.stack.shift()!);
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
    case 'marlow':
      delete s.roads[d.from];
      s.roads[d.edge] = seat;
      refreshLongestRoad(s);
      break;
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
      const mover = (s.pending.find((x) => x.kind === 'helpers.guard' && x.seat === seat) as { mover?: number } | undefined)?.mover;
      s.pending.splice(s.pending.findIndex((x) => x.kind === 'helpers.guard' && x.seat === seat), 1);
      s.board = { ...s.board, robber: d.hex };
      if (mover !== undefined) {
        const i = s.pending.findIndex((x) => x.kind === 'steal' && x.seat === mover);
        if (i >= 0) s.pending.splice(i, 1);
        const victims = robberVictims(s, d.hex, mover).filter((v) => !h.protect[v]);
        if (victims.length) s.pending.push({ kind: 'steal', seat: mover, victims });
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

  board: (board, { rng }) => ({ ...board, ext: { ...board.ext, helpers: { order: shuffle(rng, HELPER_IDS) } } }), // HLP-1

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
    return [{ type: 'helpers.dealt', held: h.stack.slice(0, n), display: h.stack.slice(n, n + 3) } as GameEvent];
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
    const guard = myPending<Pending & { mover?: number }>(state, seat, 'helpers.guard');
    if (guard) {
      out.push({ type: 'helpers.pass' });
      for (const hex of state.board.hexes) if (hex.id !== state.board.robber && hex.terrain !== 'sea' && out.length < 20) out.push({ type: 'helpers.use', helper: 'juno', hex: hex.id });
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
          const g = myPending(state, seat, 'helpers.guard');
          if (!g) return fail('Nothing to guard against');
          const hex = state.board.hexes.find((x) => x.id === cmd.hex);
          if (!hex || hex.id === state.board.robber || hex.terrain === 'sea') return fail('Pick a different land tile');
          return ok({ type: 'helpers.used', seat, helper, detail: { hex: hex.id } });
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
        refill(h);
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
    // Pip's refund (ponytail: a refund after the build, since the core has no cost hook).
    const spent =
      e.type === 'roadBuilt' && !e.free ? COSTS.road
      : e.type === 'settlementBuilt' && !e.free ? COSTS.settlement
      : e.type === 'cityBuilt' ? COSTS.city
      : e.type === 'devBought' ? COSTS.devCard
      : null;
    if (spent && h.pip && h.pip.seat === (e as { seat: number }).seat) {
      const card = spent[h.pip.drop] ? h.pip.drop : Object.keys(spent).find((k) => s.bank[k] > 0);
      if (card && s.bank[card] > 0) {
        s.bank[card]--;
        s.players[h.pip.seat].hand[card]++;
      }
      h.pip = null;
    }
    if (e.type === 'robberMoved') {
      // Otto: protected players cannot be robbed.
      const st = s.pending.findIndex((x) => x.kind === 'steal' && x.seat === e.seat);
      const steal = s.pending[st];
      if (steal?.kind === 'steal') {
        steal.victims = steal.victims.filter((v) => !h.protect[v]);
        if (!steal.victims.length) s.pending.splice(st, 1);
      }
      // Juno: the holder may react before the steal.
      const holder = s.players.find((p) => p.seat !== e.seat && h.held[p.seat] === 'juno' && !h.used[p.seat] && eligible(s, p.seat)
        && Object.entries(s.buildings).some(([v, b]) => b.owner === p.seat && s.board.vertices[v].hexes.includes(e.hex)));
      if (holder) s.pending.unshift({ kind: 'helpers.guard', seat: holder.seat, mover: e.seat, hex: e.hex } as Pending);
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
          case 'juno': return `${who} to move the robber away`;
          case 'barnaby': return `${who} for a free road`;
          case 'marlow': return `${who} to move a road`;
          case 'pip': return `${who}: the next build costs 1 less`;
          default: return `${who}: nobody can take their cards until their next turn`;
        }
      }
    }
  },

  check(state) {
    const h = hs(state);
    const all = [...h.stack, ...h.display, ...h.held.filter((x): x is string => x !== null)];
    if (all.length !== HELPER_IDS.length || new Set(all).size !== HELPER_IDS.length) return 'helper cards are not conserved';
    if (h.dealt && h.display.length > 3) return 'display too big';
    return null;
  },
};
