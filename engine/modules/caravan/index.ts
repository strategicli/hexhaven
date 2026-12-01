// Desert Caravans (caravan). Owner: workstream D. Rules: docs/EXPANSIONS.md "Desert Caravans" (CAR-*).
//
// Flow: a home built in the main game (settlement or city) opens one `caravan.vote` prompt per
// seat (pushed by `after`, seat order). Each vote is stored in state.ext.caravan.vote. When the
// last vote lands, `afterCommand` emits `caravan.revealed` (winner known, losers keep cards) or,
// on a tie, `caravan.revealed` with winner null (the builder gets a `caravan.choose` prompt).
// A winning trail with one legal side gets its camel at once (`caravan.camelPlaced`); with
// several, the builder gets a `caravan.place` prompt. Trails are voted only when they can grow,
// so a winner always has at least one side.

import type { RulesModule } from '../api.ts';
import { caravanBot } from './bot.ts';
import { dropPending, fail, myPending, ok, opt } from '../api.ts';
import { hexCornerKeys } from '../../board.ts';
import { canAfford, refreshLongestRoad as refreshLongest, seatAtTurn } from '../../rules.ts';
import type { Board, Command, GameEvent, GameState, Hand } from '../../types.ts';

export const CAMELS = 22;
export const MAX_CAMEL_VP = 3;
/** The numbers in this game (advanced rules; the constants are the standard values). */
export const camelLimit = (s: GameState): number => opt<number>(s, "caravan", "camels");
export const camelVpCap = (s: GameState): number => opt<number>(s, "caravan", "maxVp");
const NOT_LAND = new Set(['sea', 'fog', 'lake']);

export interface Trail {
  /** Corners walked so far; the first is the start corner on the oasis. */
  path: string[];
  /** Camel sides, in order. */
  edges: string[];
}
export interface CaravanState {
  trails: Trail[];
  /** Open vote: who built, the votes so far (seat -> trail + bid), and the winning trail once known. */
  vote: { builder: number; votes: Record<number, { trail: number; bid: Hand }>; winner: number | null } | null;
}

const cv = (state: GameState): CaravanState => state.ext.caravan;
/** CAR-20 (official, option openVote): bids are open and go round in turn order, one vote per card, and every bidder pays. */
const openVote = (state: GameState): boolean => opt<boolean>(state, 'caravan', 'openVote');
/** Who lays the camel once a trail has won: the builder, or (official) the bidder with the most votes for that trail (a tie leaves it to the builder). */
function placer(state: GameState, trail: number): number {
  const vote = cv(state).vote!;
  if (!openVote(state)) return vote.builder;
  let best = vote.builder;
  let most = bidSize(vote.votes[vote.builder]?.trail === trail ? vote.votes[vote.builder].bid : {});
  for (const [seat, v] of Object.entries(vote.votes)) {
    if (v.trail === trail && bidSize(v.bid) > most) [best, most] = [+seat, bidSize(v.bid)];
  }
  return best;
}
export const oasisOf = (board: Board): string | undefined => board.ext?.caravan?.oasis;
export const camelEdges = (state: GameState): string[] => cv(state).trails.flatMap((t) => t.edges);
const endOf = (t: Trail) => t.path[t.path.length - 1];

// ---- setup (CAR-1, CAR-2) ---------------------------------------------------

/** The first desert (lowest id), else the land tile (not gold) nearest the centre (ties: lowest id). */
function pickOasis(board: Board): string | undefined {
  const sorted = board.hexes.slice().sort((a, b) => (a.id < b.id ? -1 : 1));
  const desert = sorted.find((h) => h.terrain === 'desert');
  if (desert) return desert.id;
  const near = (h: { q: number; r: number }) => Math.max(Math.abs(h.q), Math.abs(h.r), Math.abs(h.q + h.r));
  return sorted.filter((h) => !NOT_LAND.has(h.terrain) && h.terrain !== 'gold').sort((a, b) => near(a) - near(b))[0]?.id;
}

// ---- trail geometry (CAR-14) ------------------------------------------------

/** Sides a camel could go on at the end of trail `i` right now. */
export function camelSides(state: GameState, i: number): string[] {
  const c = cv(state);
  const { vertices, edges } = state.board;
  const used = new Set(c.trails.flatMap((t) => t.path));
  const taken = new Set(camelEdges(state));
  const hexTerrain = new Map(state.board.hexes.map((h) => [h.id, h.terrain]));
  const from = endOf(c.trails[i]);
  return vertices[from].edges.filter((e) => {
    if (taken.has(e)) return false;
    const [a, b] = edges[e].vertices;
    const far = a === from ? b : a;
    if (used.has(far)) return false;
    const shared = vertices[a].hexes.filter((h) => vertices[b].hexes.includes(h));
    return shared.length > 0 && shared.every((h) => !NOT_LAND.has(hexTerrain.get(h)!));
  });
}

/** Trails that can still grow (and so may be voted for). Empty when the supply is gone. */
export function openTrails(state: GameState): number[] {
  const c = cv(state);
  if (camelEdges(state).length >= camelLimit(state)) return [];
  return c.trails.map((_, i) => i).filter((i) => camelSides(state, i).length > 0);
}

const grainWool = (h: Hand): Hand => ({ grain: h.grain ?? 0, wool: h.wool ?? 0 });
const bidSize = (h: Hand) => (h.grain ?? 0) + (h.wool ?? 0);

/** Tally an open vote: total bid per trail, and what each voter for `winner` pays (capped by their hand). */
function tally(state: GameState) {
  const votes = cv(state).vote!.votes;
  const total: Record<number, number> = {};
  for (const v of Object.values(votes)) total[v.trail] = (total[v.trail] ?? 0) + bidSize(v.bid);
  const best = Math.max(...Object.values(total));
  const top = Object.keys(total).map(Number).filter((t) => total[t] === best);
  return { total, best, top };
}
function payments(state: GameState, trail: number): Record<number, Hand> {
  const paid: Record<number, Hand> = {};
  for (const [seat, v] of Object.entries(cv(state).vote!.votes)) {
    if (v.trail !== trail && !openVote(state)) continue; // official: every bidder pays, whichever trail they backed
    const hand = state.players[+seat].hand;
    const pay = { grain: Math.min(v.bid.grain ?? 0, hand.grain), wool: Math.min(v.bid.wool ?? 0, hand.wool) };
    if (pay.grain + pay.wool > 0) paid[+seat] = pay;
  }
  return paid;
}

/** CAR: votes stay secret until every vote is in. Viewers see who voted, not the trail or bid (except their own). */
function blankVotes(state: GameState, seat: number | null): GameState {
  const c = cv(state);
  if (!c?.vote || openVote(state) || !state.pending.some((x) => x.kind === 'caravan.vote')) return state;
  const votes = Object.fromEntries(Object.entries(c.vote.votes).map(([s, v]) => [s, +s === seat ? v : { trail: -1, bid: {} }]));
  return { ...state, ext: { ...state.ext, caravan: { ...c, vote: { ...c.vote, votes } } } };
}
function blankVote(e: GameEvent, state: GameState, seat: number | null): GameEvent {
  if (e.type !== 'caravan.voted' || e.seat === seat || openVote(state) || !state.pending.some((x) => x.kind === 'caravan.vote')) return e;
  return { ...e, trail: -1, bid: {} };
}
export const caravan: RulesModule = {
  id: 'caravan',
  name: 'Desert Caravans',
  blurb: 'Vote to stretch a camel trail. Homes beside it score more.',
  group: 'addon',
  options: {
    openVote: { label: 'Bids are open, one at a time round the table, and every bidder pays (off: secret bids, and only voters on the winning trail pay)', default: true, legacy: false },
    camels: { label: 'Camels in the supply', default: 22, min: 3, max: 60, adv: true, lock: true, group: 'Caravans' },
    maxVp: { label: 'Most points a player can earn from camels', default: 3, min: 0, max: 20, adv: true, group: 'Caravans' },
  },
  bot: caravanBot,

  board(board) {
    if (board.ext?.caravan?.oasis) return board;
    const oasis = pickOasis(board);
    return oasis ? { ...board, ext: { ...board.ext, caravan: { oasis } } } : board;
  },

  init(s) {
    const oasis = oasisOf(s.board);
    const h = s.board.hexes.find((x) => x.id === oasis);
    const corners = h ? hexCornerKeys(h.q, h.r) : [];
    const trails: Trail[] = corners.length ? [0, 2, 4].map((i) => ({ path: [corners[i]], edges: [] })) : [];
    s.ext.caravan = { trails, vote: null } as CaravanState;
  },

  decide(state, seat, cmd: Command) {
    const c = cv(state);
    const p = state.players[seat];
    if (cmd.type === 'caravan.vote') {
      if (!myPending(state, seat, 'caravan.vote') || !c.vote) return fail('There is no vote for you');
      if (openVote(state) && state.pending.find((x) => x.kind === 'caravan.vote')?.seat !== seat) return fail('Wait for your turn to bid');
      const trail = cmd.trail as number;
      if (!openTrails(state).includes(trail)) return fail('That trail cannot grow');
      const raw = (cmd.bid ?? {}) as Hand;
      const bid = grainWool(raw);
      if (Object.entries(raw).some(([k, n]) => (k !== 'grain' && k !== 'wool' && n) || !Number.isInteger(n) || n < 0)) return fail('Bid only grain and wool');
      if (!canAfford(p.hand, bid)) return fail("You don't have those cards");
      return ok({ type: 'caravan.voted', seat, trail, bid });
    }
    if (cmd.type === 'caravan.choose') {
      const pr = myPending<{ kind: string; seat: number; trails: number[] }>(state, seat, 'caravan.choose');
      if (!pr) return fail('Nothing to choose');
      if (!pr.trails.includes(cmd.trail as number)) return fail('Choose one of the tied trails');
      return ok({ type: 'caravan.chosen', seat, trail: cmd.trail as number, paid: payments(state, cmd.trail as number) });
    }
    if (cmd.type === 'caravan.place') {
      const pr = myPending<{ kind: string; seat: number; trail: number }>(state, seat, 'caravan.place');
      if (!pr) return fail('Nothing to place');
      if (!camelSides(state, pr.trail).includes(cmd.edge as string)) return fail("A camel can't go there");
      return ok({ type: 'caravan.camelPlaced', seat, trail: pr.trail, edge: cmd.edge as string });
    }
    return fail('Unknown Desert Caravans command');
  },

  apply(s, e) {
    const c = cv(s);
    if (e.type === 'caravan.voted') {
      c.vote!.votes[e.seat as number] = { trail: e.trail as number, bid: e.bid as Hand };
      dropPending(s, (x) => x.kind === 'caravan.vote' && x.seat === e.seat);
    } else if (e.type === 'caravan.revealed' || e.type === 'caravan.chosen') {
      const winner = e.type === 'caravan.chosen' ? (e.trail as number) : (e.winner as number | null);
      if (e.type === 'caravan.chosen') dropPending(s, (x) => x.kind === 'caravan.choose');
      if (winner === null) {
        s.pending.push({ kind: 'caravan.choose', seat: c.vote!.builder, trails: e.tied as number[] });
        return;
      }
      c.vote!.winner = winner;
      for (const [seat, pay] of Object.entries(e.paid as Record<number, Hand>)) {
        for (const [r, n] of Object.entries(pay)) {
          s.players[+seat].hand[r] -= n;
          s.bank[r] += n;
        }
      }
      if (camelSides(s, winner).length > 1) s.pending.push({ kind: 'caravan.place', seat: placer(s, winner), trail: winner });
    } else if (e.type === 'caravan.camelPlaced') {
      const t = c.trails[e.trail as number];
      const edge = e.edge as string;
      const [a, b] = s.board.edges[edge].vertices;
      t.path.push(a === endOf(t) ? b : a);
      t.edges.push(edge);
      dropPending(s, (x) => x.kind === 'caravan.place');
      c.vote = null;
      refreshLongest(s);
    }
  },

  // CAR-10: a home built in the main game opens a vote (CAR-25: city upgrades too, knights never).
  after(s, e) {
    if (!((e.type === 'settlementBuilt' && !e.free) || e.type === 'cityBuilt')) return;
    if (!openTrails(s).length) return;
    cv(s).vote = { builder: e.seat as number, votes: {}, winner: null };
    // Official: bidding starts with the player who just built and goes round in turn order.
    const first = openVote(s) ? (s.order ? s.order.indexOf(e.seat as number) : (e.seat as number)) : 0;
    for (let i = 0; i < s.players.length; i++) s.pending.push({ kind: 'caravan.vote', seat: openVote(s) ? seatAtTurn(s, (first + i) % s.players.length) : s.players[i].seat });
  },

  afterCommand(state, events) {
    const c = cv(state);
    const out: GameEvent[] = [];
    if (!c.vote) return out;
    // All votes in: reveal.
    if (events.some((e) => e.type === 'caravan.voted') && !state.pending.some((x) => x.kind === 'caravan.vote') && c.vote.winner === null) {
      const { total, best, top } = tally(state);
      const votes = c.vote.votes;
      const open = openTrails(state);
      // All-zero bids: the builder picks any trail that can grow. Otherwise the highest total wins; ties go to the builder.
      const tied = best === 0 ? open : top;
      if (tied.length === 1) out.push({ type: 'caravan.revealed', votes, totals: total, winner: tied[0], tied: null, paid: payments(state, tied[0]) });
      else out.push({ type: 'caravan.revealed', votes, totals: total, winner: null, tied, paid: {} });
    }
    // A winner with exactly one legal side gets the camel at once (several: the builder was prompted).
    const decided = events.some((e) => e.type === 'caravan.chosen' || (e.type === 'caravan.revealed' && e.winner !== null)) || out.some((e) => e.type === 'caravan.revealed' && e.winner !== null);
    if (decided) {
      const trail = c.vote.winner ?? (out[0] as { winner?: number } | undefined)?.winner;
      const edge = trail === undefined || trail === null ? [] : camelSides(state, trail);
      // When the reveal is only in `out` the state does not hold the winner yet; its sides are the same either way.
      if (trail !== undefined && trail !== null && edge.length === 1) out.push({ type: 'caravan.camelPlaced', seat: c.vote.builder, trail, edge: edge[0] });
    }
    return out;
  },

  legal(state, seat) {
    const out: Command[] = [];
    if (state.phase !== 'main') return out;
    const vote = myPending(state, seat, 'caravan.vote');
    if (vote && (!openVote(state) || state.pending.find((x) => x.kind === 'caravan.vote')?.seat === seat)) {
      const hand = state.players[seat].hand;
      // Cheapest first (always valid), then a few real bids per trail.
      const bids: Hand[] = [{ grain: 0, wool: 0 }];
      if (hand.grain >= 1) bids.push({ grain: 1, wool: 0 });
      if (hand.wool >= 1) bids.push({ grain: 0, wool: 1 });
      if (hand.grain >= 1 && hand.wool >= 1) bids.push({ grain: 1, wool: 1 });
      for (const trail of openTrails(state)) for (const bid of bids) out.push({ type: 'caravan.vote', trail, bid });
    }
    const choose = myPending<{ kind: string; seat: number; trails: number[] }>(state, seat, 'caravan.choose');
    if (choose) for (const trail of choose.trails) out.push({ type: 'caravan.choose', trail });
    const place = myPending<{ kind: string; seat: number; trail: number }>(state, seat, 'caravan.place');
    if (place) for (const edge of camelSides(state, place.trail)) out.push({ type: 'caravan.place', edge });
    return out;
  },

  // CAR: votes stay secret until every vote is in. Viewers see who voted, not the trail or bid.
  // `hide*` is for everyone (saved files, spectators); `view*` is for a seat and keeps that seat's own vote.
  hideState: (state) => blankVotes(state, null),
  hideEvent: (e, state) => blankVote(e, state, null),
  viewState: (state, seat) => blankVotes(state, seat),
  viewEvent: (e, state, seat) => blankVote(e, state, seat),

  describe(e, before) {
    const name = (s: number) => before?.players[s]?.name ?? 'A player';
    const hand = (h: Hand) => Object.entries(h).filter(([, n]) => n).map(([r, n]) => `${n} ${r}`).join(' + ');
    switch (e.type) {
      case 'caravan.voted':
        return `${name(e.seat as number)} voted for a camel trail`;
      case 'caravan.revealed': {
        const paid = Object.entries(e.paid as Record<number, Hand>).map(([s, h]) => `${name(+s)} paid ${hand(h)}`);
        return e.winner === null ? `Votes are in: trails ${(e.tied as number[]).map((t) => t + 1).join(' and ')} are tied` : `Trail ${(e.winner as number) + 1} won the vote${paid.length ? ` (${paid.join('; ')})` : ''}`;
      }
      case 'caravan.chosen': {
        const paid = Object.entries(e.paid as Record<number, Hand>).map(([s, h]) => `${name(+s)} paid ${hand(h)}`);
        return `${name(e.seat as number)} chose trail ${(e.trail as number) + 1}${paid.length ? ` (${paid.join('; ')})` : ''}`;
      }
      case 'caravan.camelPlaced':
        return `A camel joined trail ${(e.trail as number) + 1}`;
    }
    return e.type;
  },

  // CAR-16
  edgeWeight(state, edge) {
    return cv(state).trails.some((t) => t.edges.includes(edge)) ? 2 : 1;
  },

  // CAR-17
  vp(state, seat) {
    const ends = new Set(camelEdges(state).flatMap((e) => state.board.edges[e].vertices));
    let n = 0;
    for (const [v, b] of Object.entries(state.buildings)) if (b.owner === seat && ends.has(v)) n++;
    return Math.min(camelVpCap(state), n);
  },

  check(state) {
    const c = cv(state);
    const all = c.trails.flatMap((t) => t.edges);
    if (all.length > camelLimit(state)) return `more than ${camelLimit(state)} camels`;;
    if (new Set(all).size !== all.length) return 'two camels on one side';
    for (const t of c.trails) if (t.path.length !== t.edges.length + 1) return 'trail path and sides disagree';
    return null;
  },
};
