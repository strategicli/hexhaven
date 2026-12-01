// Harbor Master (harbor). Owner: workstream D. Rules: docs/EXPANSIONS.md "Harbor Master" (HBR-*).
// Points are derived from the board; the holder is stored in state.ext.harbor.holder and moved
// only by the event `harbor.master` (emitted by afterCommand when the right holder changes).

import { opt, type RulesModule } from '../api.ts';
import { harborBot } from './bot.ts';
import type { GameState } from '../../types.ts';

export const MASTER_VP = 2;
const MIN_POINTS = 3;

/** Harbor points per seat (HBR-10): settlement 1, city 2, each corner once even if two harbors share it. */
export function harborPoints(state: GameState): number[] {
  const corners = new Set(state.board.ports.flatMap((p) => state.board.edges[p.edge].vertices));
  const pts = state.players.map(() => 0);
  for (const v of corners) {
    const b = state.buildings[v];
    if (b) pts[b.owner] += b.kind === 'city' ? 2 : 1;
  }
  return pts;
}

/** Who should hold the title (HBR-11 to HBR-13). Ties among rivals leave it unheld (or, with `keepOnTie`, with the holder); ties with the holder keep it. */
export function rightHolder(pts: number[], holder: number | null, keepOnTie = false, minPoints = MIN_POINTS): number | null {
  const best = (from: number[]) => {
    const max = Math.max(...from.map((s) => pts[s]));
    const top = from.filter((s) => pts[s] === max);
    return max >= minPoints && top.length === 1 ? top[0] : null;
  };
  const seats = pts.map((_, i) => i);
  if (holder !== null && pts[holder] >= minPoints) {
    const rivals = seats.filter((s) => pts[s] > pts[holder]);
    return rivals.length ? (best(rivals) ?? (keepOnTie ? holder : null)) : holder;
  }
  return best(seats);
}

export const harbor: RulesModule = {
  id: 'harbor',
  name: 'Harbor Master',
  blurb: '2 points for the player with the most homes on harbors.',
  group: 'addon',
  options: {
    tieUnheld: { label: "If two players tie for most harbor points above the holder, nobody holds the title (off: the holder keeps it)", default: true },
    masterVp: { label: "Points for the Harbor Master", default: 2, min: 0, max: 9, adv: true, group: "Harbor Master" },
    minPoints: { label: "Harbor points needed to hold the title", default: 3, min: 1, max: 30, adv: true, group: "Harbor Master" },
  },
  bot: harborBot,

  init(s) {
    s.ext.harbor = { holder: null };
  },

  apply(s, e) {
    if (e.type === 'harbor.master') s.ext.harbor.holder = e.seat as number | null;
  },

  // HBR-14: recompute after any command, whatever moved a home.
  afterCommand(state) {
    const pts = harborPoints(state);
    const holder = rightHolder(pts, state.ext.harbor.holder, !opt(state, "harbor", "tieUnheld"), opt<number>(state, "harbor", "minPoints"));
    return holder === state.ext.harbor.holder ? [] : [{ type: 'harbor.master', seat: holder, points: holder === null ? 0 : pts[holder] }];
  },

  describe(e, before) {
    const seat = (e as unknown as { seat: number | null }).seat;
    if (seat === null) return 'Nobody holds the Harbor Master title now';
    return `${before?.players[seat]?.name ?? 'A player'} is the Harbor Master (${(e as unknown as { points: number }).points} harbor points)`;
  },

  vp(state, seat) {
    return state.ext.harbor.holder === seat ? opt<number>(state, "harbor", "masterVp") : 0;
  },

  check(state) {
    // The title trails a build by one event (the `harbor.master` that follows it), so only check what always holds.
    const h = state.ext.harbor.holder as number | null;
    return h === null || state.players[h] ? null : 'Harbor Master holder is not a player';
  },
};
