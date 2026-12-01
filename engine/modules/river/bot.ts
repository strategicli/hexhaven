import { bestTarget, sum, wantedCost } from '../../bots.ts';
import type { ModuleBot } from '../api.ts';
import { freeToAct, keepsCoreBuild, modLegal, mostWanted, shortOfGoal } from '../botkit.ts';
import { coins } from '../coins.ts';
import { bridgeCost, buyCost } from './index.ts';



/**
 * Gold River. The plain road command is closed on river sides, so a bridge is how our road plan crosses the river:
 * build one when the next road we want is on the river. Spend 2 coins on the card that finishes what we are saving
 * for, but never give up the richest-player point for a road or a development card.
 */
export const riverBot: ModuleBot = {
  turn(state, seat, level) {
    if (level === 'easy' || !freeToAct(state, seat)) return null;
    const legal = modLegal(state, seat, 'river');
    if (!legal.length) return null;

    const buys = legal.filter((c) => c.type === 'river.buy');
    if (buys.length) {
      const short = shortOfGoal(state, seat, level);
      const others = Math.max(...state.players.filter((p) => p.seat !== seat).map((p) => coins(state, p.seat)));
      const richestNow = coins(state, seat) > others && coins(state, seat) >= 1;
      const dropsLead = richestNow && coins(state, seat) - buyCost(state) <= others;
      const big = sum(wantedCost(state, seat, level)) >= 4; // a settlement or city, not a road or card
      const r = mostWanted(state, seat, level);
      const worth = short >= 1 && (short === 1 || (level === 'hard' && short === 2 && coins(state, seat) >= 2 * buyCost(state)));
      if (r && worth && (!dropsLead || big)) return buys.find((c) => c.resource === r) ?? null;
    }

    const bridges = legal.filter((c) => c.type === 'river.buildBridge');
    if (bridges.length && keepsCoreBuild(state, seat, bridgeCost(state))) {
      const first = bestTarget(state, seat, level)?.first;
      const want = bridges.find((c) => c.edge === first);
      if (want) return want;
    }
    return null;
  },
};
