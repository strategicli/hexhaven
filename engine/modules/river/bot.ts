import { bestTarget, sum, wantedCost } from '../../bots.ts';
import { opt, type ModuleBot } from '../api.ts';
import { freeToAct, keepsCoreBuild, modLegal, mostSpare, mostWanted, shortOfGoal } from '../botkit.ts';
import { coins } from '../coins.ts';
import { bridgeCost, buyCost, coinRatio, isPoorest, richest } from './index.ts';

/**
 * Gold River. The plain road command is closed on river sides, so a bridge is how our road plan crosses the river:
 * build one when the next road we want is on the river. Spend coins on the card that finishes what we are saving
 * for, but never give up the richest-player point (or sink to poorest) for it. With coin trading (official), buy a
 * coin with spare cards when it lifts us off the bottom (the poorest player loses points) or makes us richest.
 */
export const riverBot: ModuleBot = {
  turn(state, seat, level) {
    if (level === 'easy' || !freeToAct(state, seat)) return null;
    const legal = modLegal(state, seat, 'river');
    if (!legal.length) return null;
    const mine = coins(state, seat);
    const purses = state.players.filter((p) => p.seat !== seat).map((p) => coins(state, p.seat));

    const coinBuys = legal.filter((c) => c.type === 'river.buyCoin');
    if (coinBuys.length) {
      const escapes = isPoorest(state, seat) && opt<number>(state, 'river', 'poorestPenalty') > 0;
      const crowns = richest(state) !== seat && mine + 1 > Math.max(...purses) && opt<number>(state, 'river', 'richestVp') > 0;
      const give = mostSpare(state, seat, level, coinRatio(state, seat));
      const c = (escapes || crowns) && give ? coinBuys.find((x) => x.give === give) : undefined;
      if (c) return c;
    }

    const buys = legal.filter((c) => c.type === 'river.buy');
    if (buys.length) {
      const short = shortOfGoal(state, seat, level);
      const others = Math.max(...purses);
      const richestNow = mine > others && mine >= 1;
      const dropsLead = richestNow && mine - buyCost(state) <= others;
      const sinks = mine - buyCost(state) < Math.min(...purses) && opt<number>(state, 'river', 'poorestPenalty') > 0; // would make us the poorest
      const big = sum(wantedCost(state, seat, level)) >= 4; // a settlement or city, not a road or card
      const r = mostWanted(state, seat, level);
      const worth = short >= 1 && (short === 1 || (level === 'hard' && short === 2 && mine >= 2 * buyCost(state)));
      if (r && worth && ((!dropsLead && !sinks) || big)) return buys.find((c) => c.resource === r) ?? null;
    }

    const bridges = legal.filter((c) => c.type === 'river.buildBridge');
    if (bridges.length && keepsCoreBuild(state, seat, bridgeCost(state))) {
      const first = bestTarget(state, seat, level)?.first;
      const want = bridges.find((c) => c.edge === first);
      if (want) return want;
    }
    return null;
  },

  // A coin buys a card for buyCost coins and counts toward the richest-player point: worth a bit under one card.
  cardValue: (state, _seat, card) => (card === 'gold' ? 0.5 + 1 / Math.max(1, buyCost(state)) : undefined),
};
