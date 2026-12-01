import { legalCommands } from '../../game.ts';
import { handTotal } from '../../rules.ts';
import { RESOURCES, type Resource } from '../../types.ts';
import type { ModuleBot } from '../api.ts';
import { freeToAct, shortOfGoal } from '../botkit.ts';
import { wantedCost } from '../../bots.ts';
import { DISASTER_AT, oilState, wellsOf } from './index.ts';

/** Is one of this seat's cities on a well? (A disaster would hit it.) */
function exposed(state: Parameters<NonNullable<ModuleBot['turn']>>[0], seat: number): boolean {
  const wells = new Set(wellsOf(state));
  return Object.entries(state.buildings).some(([v, b]) => b.owner === seat && b.kind === 'city' && state.board.vertices[v].hexes.some((h) => wells.has(h)));
}

/**
 * Oil Wells. Two oil lock away for a point, so do that first. One oil refines into two cards of what we
 * are missing, but only when it helps and the pollution counter is not about to flood one of our cities.
 */
export const oilBot: ModuleBot = {
  turn(state, seat, level) {
    if (level === 'easy' || !freeToAct(state, seat)) return null;
    const oil = state.players[seat].hand.oil ?? 0;
    if (oil < 1) return null;
    const legal = legalCommands(state, seat);
    if (legal.some((c) => c.type === 'oil.lock')) return { type: 'oil.lock' };
    const x = oilState(state);
    // Keep the second oil for a lock unless the cards are needed now.
    const short = shortOfGoal(state, seat, level);
    const risky = x.pollution >= DISASTER_AT - 1 && (exposed(state, seat) || level === 'medium');
    if (!legal.some((c) => c.type === 'oil.refine') || risky || short === 0 || short > 2) return null;
    if (oil === 1 && short < 2 && x.reserve[seat] < 3 && handTotal(state.players[seat].hand) < 7) return null; // hold: a second oil may arrive
    // Two picks, each the resource with the biggest gap to what we are saving for.
    const want = wantedCost(state, seat, level);
    const have = { ...state.players[seat].hand };
    const picks: Resource[] = [];
    for (let i = 0; i < 2; i++) {
      const r = RESOURCES.filter((q) => state.bank[q] - picks.filter((p) => p === q).length > 0).sort((p, q) => (want[q] ?? 0) - have[q] - ((want[p] ?? 0) - have[p]))[0];
      if (!r) return null;
      picks.push(r);
      have[r]++;
    }
    return picks.length === 2 ? { type: 'oil.refine', resources: picks } : null;
  },

  // Oil is worth about 1.5 ordinary cards: two make a point, one makes two cards.
  cardValue: (_state, _seat, card) => (card === 'oil' ? 1.6 : undefined),
};
