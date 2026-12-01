import { legalCommands } from '../../game.ts';
import { handTotal } from '../../rules.ts';
import { RESOURCES, type Resource } from '../../types.ts';
import type { ModuleBot } from '../api.ts';
import { freeToAct, shortOfGoal } from '../botkit.ts';
import { wantedCost } from '../../bots.ts';
import { coastal, disasterAt, immune, maxReserve, oilCap, oilState, officialOil, wellsOf } from './index.ts';

type S = Parameters<NonNullable<ModuleBot['turn']>>[0];

/** Would a disaster hurt this seat? Old rules: a city on a well. Official: any of its buildings on the coast without a metropolis. */
function exposed(state: S, seat: number): boolean {
  if (officialOil(state)) return Object.entries(state.buildings).some(([v, b]) => b.owner === seat && coastal(state, v) && !immune(state, v));
  const wells = new Set(wellsOf(state));
  return Object.entries(state.buildings).some(([v, b]) => b.owner === seat && b.kind === 'city' && state.board.vertices[v].hexes.some((h) => wells.has(h)));
}

/**
 * Oil Wells. Official rules: build a metropolis whenever it is allowed; sequester a unit when it finishes a point,
 * when the hand is full, or when nothing else wants the oil; refine one oil into 2 of the same card we lack.
 * Old rules: lock away 2 oil for a point first, then refine into the cards we are missing.
 * Every command comes from the legal list, so a computer never offers something the rules refuse.
 */
export const oilBot: ModuleBot = {
  turn(state, seat, level) {
    if (level === 'easy' || !freeToAct(state, seat)) return null;
    const oil = state.players[seat].hand.oil ?? 0;
    if (oil < 1) return null;
    const legal = legalCommands(state, seat);
    const x = oilState(state);
    const official = officialOil(state);
    const metro = legal.find((c) => c.type === 'oil.metropolis');
    if (metro) return metro;
    const lock = legal.some((c) => c.type === 'oil.lock');
    if (lock) {
      if (!official) return { type: 'oil.lock' };
      // Sequester when it completes a point, when the hand is full (more oil would be lost), or when a hard computer is far from any goal.
      const hasCity = Object.values(state.buildings).some((b) => b.owner === seat && b.kind === 'city');
      const wantMetro = hasCity && oil < 2;
      if (x.reserve[seat] % 3 === 2 || oil >= oilCap(state) || (level === 'hard' && x.reserve[seat] < maxReserve(state) * 3 && !wantMetro && shortOfGoal(state, seat, level) === 0)) return { type: 'oil.lock' };
    }
    // Keep the second oil for a lock unless the cards are needed now.
    const short = shortOfGoal(state, seat, level);
    const risky = x.pollution >= disasterAt(state) - 1 && (exposed(state, seat) || level === 'medium');
    if (!legal.some((c) => c.type === 'oil.refine') || risky || short === 0 || short > 2) return null;
    if (!official && oil === 1 && short < 2 && x.reserve[seat] < maxReserve(state) && handTotal(state.players[seat].hand) < 7) return null; // hold: a second oil may arrive
    // Official: two of the same card, the one with the biggest gap. Old: two picks, each the biggest gap.
    const want = wantedCost(state, seat, level);
    const have = { ...state.players[seat].hand };
    const picks: Resource[] = [];
    for (let i = 0; i < 2; i++) {
      const r = RESOURCES.filter((q) => state.bank[q] - picks.filter((p) => p === q).length > 0).sort((p, q) => (want[q] ?? 0) - have[q] - ((want[p] ?? 0) - have[p]))[0];
      if (!r) return null;
      picks.push(r);
      have[r]++;
    }
    if (official) picks[1] = picks[0];
    if (official && state.bank[picks[0]] < 2) return null;
    const cmd = { type: 'oil.refine' as const, resources: picks };
    // Sorted picks match how the legal list spells them; send the legal one if the spelling differs.
    return legal.find((c) => c.type === 'oil.refine' && (c as { resources?: string[] }).resources?.join() === picks.join()) ?? legal.find((c) => c.type === 'oil.refine' && (c as { resources?: string[] }).resources?.join() === [...picks].sort().join()) ?? (official ? null : cmd);
  },

  // Oil is worth about 1.5 ordinary cards: two make a point, one makes two cards.
  cardValue: (_state, _seat, card) => (card === 'oil' ? 1.6 : undefined),
};
