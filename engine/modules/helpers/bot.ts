import { baseOpt, canAfford, costOf, handTotal, legalSettlementSpots, longestRoadLength } from '../../rules.ts';
import type { GameState, ModCommand } from '../../types.ts';
import type { ModuleBot } from '../api.ts';
import { freeToAct, modLegal, mostWanted, mostSpare, shortOfGoal } from '../botkit.ts';
import { bestTarget, robberHex, siteValue, type BotLevel } from '../../bots.ts';
import { hs, marlowMoves } from './index.ts';

/** How much a helper is worth keeping (higher is better). Juno and Hazel only act when the moment comes; Marlow when a road move pays. */
const RANK: Record<string, number> = { rosa: 8, ada: 8, tilly: 7, barnaby: 7, pip: 6, finn: 5, otto: 4, marlow: 4, hazel: 3, juno: 3 };

const holds = (state: GameState, seat: number) => hs(state).held[seat];

/**
 * Marlow the Mover: the road move (never a ship) that opens a new settlement spot, brings the best open spot a road
 * closer, or wins Longest Road, without losing Longest Road we hold. Null when no move is worth about a road.
 */
export function bestMarlow(state: GameState, seat: number, level: BotLevel): { from: string; edge: string } | null {
  const spots = new Set(legalSettlementSpots(state, seat));
  const target = bestTarget(state, seat, level)?.value ?? -50;
  const len = longestRoadLength(state, seat);
  const rival = Math.max(0, ...state.players.filter((p) => p.seat !== seat).map((p) => longestRoadLength(state, p.seat)));
  const need = Math.max(baseOpt(state, 'longestRoad'), rival + 1);
  const canSettle = canAfford(state.players[seat].hand, costOf(state, seat, 'settlement'));
  let best: { from: string; edge: string } | null = null;
  let bestScore = 2;
  for (const mv of marlowMoves(state, seat)) {
    if (state.roads[mv.from] !== seat) continue;
    const roads = { ...state.roads };
    delete roads[mv.from];
    roads[mv.edge] = seat;
    const s2 = { ...state, roads };
    const fresh = legalSettlementSpots(s2, seat).filter((v) => !spots.has(v));
    let score = fresh.length ? (canSettle ? 6 : 3) + 0.2 * Math.max(...fresh.map((v) => siteValue(s2, seat, v, level))) : 0;
    score += Math.max(0, (bestTarget(s2, seat, level)?.value ?? -50) - target);
    const len2 = longestRoadLength(s2, seat);
    if (state.longestRoad !== seat && len2 >= need) score += 4;
    if (state.longestRoad === seat && len2 < len && len2 <= rival) score -= 10;
    if (score > bestScore) (best = mv), (bestScore = score);
  }
  return best;
}

/**
 * Helping Hands. Use the helper the moment it pays (free cards first), trade a weak helper for a better one in
 * the display, and answer Juno's guard prompt by sending the robber off our tiles.
 */
export const helpersBot: ModuleBot = {
  prompt(state, seat, p, level) {
    if (p.kind !== 'helpers.guard') return null;
    const legal = modLegal(state, seat, 'helpers');
    const hex = p.hex as string | undefined;
    const mine = !!hex && Object.entries(state.buildings).some(([v, b]) => b.owner === seat && state.board.vertices[v].hexes.includes(hex));
    if (!mine) return { type: 'helpers.pass' };
    // Where would the robber hurt the others most (never on us)? Pirate guards just take any other tile.
    const best = p.piece === 'robber' || p.piece === undefined ? robberHex({ ...state, board: { ...state.board, robber: hex! } }, seat, level) : undefined;
    const pick = legal.find((c) => c.type === 'helpers.use' && c.hex === best) ?? legal.find((c) => c.type === 'helpers.use');
    return pick ?? { type: 'helpers.pass' };
  },

  turn(state, seat, level) {
    if (level === 'easy' || state.phase !== 'main') return null;
    const legal = modLegal(state, seat, 'helpers');
    if (!legal.length) return null;
    const mine = holds(state, seat);
    const use = (c: ModCommand) => c.type === 'helpers.use' && c.helper === mine;

    // Hazel: a 7 is about to cost us cards.
    if (state.pending.some((x) => x.kind === 'discard' && x.seat === seat)) return legal.find((c) => use(c) && mine === 'hazel') ?? null;
    if (!freeToAct(state, seat)) return null;

    const hand = state.players[seat].hand;
    const short = shortOfGoal(state, seat, level);
    switch (mine) {
      case 'rosa':
      case 'ada': {
        const want = mostWanted(state, seat, level);
        return legal.find((c) => use(c) && c.resource === want) ?? legal.find(use) ?? null;
      }
      case 'barnaby':
        return legal.find(use) ?? null;
      case 'tilly': {
        const give = mostSpare(state, seat, level, 2);
        const get = give && short > 0 ? mostWanted(state, seat, level, give) : null;
        return legal.find((c) => use(c) && c.give === give && c.resource === get) ?? null;
      }
      case 'pip': {
        if (short !== 1) return null;
        const missing = mostWanted(state, seat, level);
        const c = legal.find((x) => use(x) && x.drop === missing);
        return c ?? null;
      }
      case 'finn':
        return legal.filter(use).sort((a, b) => handTotal(state.players[b.target as number].hand) - handTotal(state.players[a.target as number].hand))[0] ?? null;
      case 'otto':
        return handTotal(hand) >= 4 ? (legal.find(use) ?? null) : null;
      case 'marlow': {
        if (!legal.some(use)) break;
        const m = bestMarlow(state, seat, level);
        if (m) return { type: 'helpers.use', helper: 'marlow', from: m.from, edge: m.edge };
        break;
      }
      default:
        break;
    }

    // Swap a weak (or missing) helper for the best one on offer.
    const swaps = legal.filter((c) => c.type === 'helpers.swap');
    const rank = (h: string | null | undefined) => (h ? (RANK[h] ?? 0) : 0);
    const best = swaps.sort((a, b) => rank(b.take as string) - rank(a.take as string))[0];
    if (best && rank(best.take as string) >= rank(mine) + 2) return best;
    return null;
  },
};
