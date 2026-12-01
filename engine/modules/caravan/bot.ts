import { legalSettlementSpots } from '../../rules.ts';
import type { GameState, ModCommand } from '../../types.ts';
import { opt, type ModuleBot } from '../api.ts';
import { modLegal } from '../botkit.ts';
import { wantedCost } from '../../bots.ts';
import { camelEdges, camelSides, openTrails, camelVpCap, type CaravanState } from './index.ts';

const ct = (state: GameState) => state.ext.caravan as CaravanState;

/** Points a camel on `edge` (next on trail `i`) would earn `seat`: homes on its two corners that no camel touches yet, with a little credit for a spot it could still build on. */
function gain(state: GameState, seat: number, i: number, edge: string, spots: Set<string>, ends: Set<string>, have: number): number {
  const trail = ct(state).trails[i];
  const from = trail.path[trail.path.length - 1];
  const [a, b] = state.board.edges[edge].vertices;
  const far = a === from ? b : a;
  let g = 0;
  for (const v of [from, far]) {
    if (ends.has(v)) continue;
    if (state.buildings[v]?.owner === seat) g += 1;
    else if (!state.buildings[v] && spots.has(v)) g += 0.3;
  }
  return Math.min(g, Math.max(0, camelVpCap(state) - have));
}

/** Best gain over the sides a camel could take on trail `i`, for every seat. */
function trailGains(state: GameState, i: number, sides: string[]): number[] {
  const ends = new Set(camelEdges(state).flatMap((e) => state.board.edges[e].vertices));
  return state.players.map((p) => {
    const have = Math.min(camelVpCap(state), Object.entries(state.buildings).filter(([v, b]) => b.owner === p.seat && ends.has(v)).length);
    const spots = new Set(legalSettlementSpots(state, p.seat));
    return Math.max(0, ...sides.map((e) => gain(state, p.seat, i, e, spots, ends, have)));
  });
}

/** How good trail `i` is for `seat`: its own gain minus a share of the best rival's. */
const score = (state: GameState, seat: number, i: number, builder: boolean): number => {
  const g = trailGains(state, i, camelSides(state, i));
  return (builder ? 1 : 0.6) * g[seat] - 0.35 * Math.max(0, ...g.filter((_, s) => s !== seat));
};

/**
 * Desert Caravans. Vote for the trail that ends beside our homes and away from rivals', bidding spare grain or wool
 * only when the camel really scores for us. The builder picks the tied trail and the side the same way.
 */
export const caravanBot: ModuleBot = {
  prompt(state, seat, p, level) {
    if (p.kind === 'caravan.vote') {
      const open = openTrails(state);
      if (!open.length) return null;
      const builder = ct(state).vote?.builder === seat;
      const ranked = open.map((i) => [i, score(state, seat, i, builder)] as const).sort((a, b) => b[1] - a[1]);
      const [trail] = ranked[0];
      const mine = trailGains(state, trail, camelSides(state, trail))[seat];
      // Bid only what is spare once the thing we are saving for is covered.
      const want = wantedCost(state, seat, level);
      const hand = state.players[seat].hand;
      const spareOf = (r: string) => Math.max(0, hand[r] - (want[r] ?? 0));
      let cap = level === 'hard' && mine >= 1 ? 2 : mine >= 0.8 ? 1 : 0;
      if (opt<boolean>(state, 'caravan', 'openVote')) {
        // Open bids (official): every bidder pays, so bid only the cards that put our trail in front of what is already on the table.
        const total: Record<number, number> = {};
        for (const v of Object.values(ct(state).vote?.votes ?? {})) total[v.trail] = (total[v.trail] ?? 0) + (v.bid.grain ?? 0) + (v.bid.wool ?? 0);
        const rival = Math.max(0, ...Object.entries(total).filter(([t]) => +t !== trail).map(([, n]) => n));
        const need = rival - (total[trail] ?? 0) + (builder ? 0 : 1); // the builder breaks ties
        cap = need <= 0 ? 0 : need <= cap ? need : 0;
      }
      const bid = { grain: 0, wool: 0 };
      for (let n = 0; n < cap; n++) {
        const r = spareOf('grain') - bid.grain >= spareOf('wool') - bid.wool ? 'grain' : 'wool';
        if (spareOf(r) - bid[r] > 0) bid[r]++;
      }
      return { type: 'caravan.vote', trail, bid };
    }
    if (p.kind === 'caravan.choose') {
      const trails = p.trails as number[];
      return { type: 'caravan.choose', trail: trails.map((i) => [i, score(state, seat, i, true)] as const).sort((a, b) => b[1] - a[1])[0][0] };
    }
    if (p.kind === 'caravan.place') {
      const i = p.trail as number;
      const ends = new Set(camelEdges(state).flatMap((e) => state.board.edges[e].vertices));
      const have = Math.min(camelVpCap(state), Object.entries(state.buildings).filter(([v, b]) => b.owner === seat && ends.has(v)).length);
      const spots = new Set(legalSettlementSpots(state, seat));
      const rivals = state.players.filter((q) => q.seat !== seat);
      const edge = modLegal(state, seat, 'caravan')
        .filter((c): c is ModCommand => c.type === 'caravan.place')
        .map((c) => {
          const e = c.edge as string;
          const theirs = Math.max(0, ...rivals.map((q) => gain(state, q.seat, i, e, new Set(), ends, 0)));
          return [e, gain(state, seat, i, e, spots, ends, have) - 0.35 * theirs] as const;
        })
        .sort((a, b) => b[1] - a[1])[0]?.[0];
      return edge ? { type: 'caravan.place', edge } : null;
    }
    return null;
  },
};
