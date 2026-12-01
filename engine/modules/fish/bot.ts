import { handTotal, victoryPoints } from '../../rules.ts';
import { opt, type ModuleBot } from '../api.ts';
import { freeToAct, modLegal, mostWanted, shortOfGoal } from '../botkit.ts';
import { pipsOf } from '../../bots.ts';

import { fishCost } from './index.ts';

/**
 * Fisherfolk. Pass the old boot to the leader (it costs them a point), then spend fish where they win most:
 * a card we are missing, a card stolen from the leader, a development card at 7, and the robber off our best tile.
 */
export const fishBot: ModuleBot = {
  turn(state, seat, level) {
    if (level === 'easy' || !freeToAct(state, seat)) return null;
    const legal = modLegal(state, seat, 'fish');
    const fish = (state.ext.fish.fish as number[])[seat] ?? 0;
    const pass = legal.filter((c) => c.type === 'fish.passBoot');
    if (pass.length && state.ext.fish.boot === seat) {
      // Pass it to the player furthest ahead.
      return pass.sort((a, b) => victoryPoints(state, b.target as number) - victoryPoints(state, a.target as number))[0];
    }
    const spend = (option: 'robber' | 'steal' | 'bank' | 'road' | 'devcard') => legal.filter((c) => c.type === 'fish.spend' && c.option === option);
    const cap = opt<number>(state, 'fish', 'cap') || 0;
    const mustSpend = cap > 0 && fish >= cap; // fish above the cap are lost at the end of the turn
    const short = shortOfGoal(state, seat, level);
    // The robber sits on one of our good tiles: 2 fish send it away.
    const robber = state.board.robber;
    const hex = state.board.hexes.find((h) => h.id === robber);
    const hurts = !!hex && pipsOf(hex.number) >= 4 && Object.entries(state.buildings).some(([v, b]) => b.owner === seat && state.board.vertices[v].hexes.includes(robber));
    if (hurts && spend('robber').length && fish >= fishCost(state, 'robber')) return spend('robber')[0];
    // 4 fish buy exactly the card that finishes what we are saving for.
    if (fish >= fishCost(state, 'bank') && short === 1) {
      const r = mostWanted(state, seat, level);
      const c = spend('bank').find((x) => x.resource === r);
      if (c) return c;
    }
    if (fish >= fishCost(state, 'devcard') && spend('devcard').length) return spend('devcard')[0];
    // 3 fish steal from the leader (or anyone with plenty of cards) once we have a few spare.
    if (fish >= fishCost(state, 'steal') && (fish >= 5 || mustSpend || handTotal(state.players[seat].hand) < 3)) {
      const steals = spend('steal').filter((c) => handTotal(state.players[c.target as number].hand) >= 2);
      if (steals.length) return steals.sort((a, b) => victoryPoints(state, b.target as number) - victoryPoints(state, a.target as number))[0];
    }
    if (mustSpend) return spend('bank')[0] ?? spend('steal')[0] ?? spend('robber')[0] ?? null;
    return null;
  },
};

