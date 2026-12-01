// Underdog Coin (charity). Rules: docs/EXPANSIONS.md "Underdog Coin" (UND-1..5).
// On a 7 or a dry roll, the player(s) tied for fewest public VP get a gold coin
// (Gold River on) or a free resource of choice (off). Everyone tied: nobody.

import { victoryPoints } from '../../rules.ts';
import type { GameEvent } from '../../types.ts';
import { addCoins, coinsOn } from '../coins.ts';
import { fail, opt, type RulesModule } from '../api.ts';
import { charityBot } from './bot.ts';
import { bankResources, gotFromRoll, owedGold, pickApply, pickDecide, pickLegal, waitsForEarlierStage, sinkPicks } from '../consolation/pick.ts';

export const charity: RulesModule = {
  id: 'charity',
  name: 'Underdog Coin',
  blurb: 'On a 7 or a roll nobody gains from, the last-place player gets a gold coin or a free resource.',
  group: 'catchup',
  options: {
    tieNothing: { label: 'When everyone is tied for fewest points, nobody gets the coin (off: everyone does)', default: true },
    coins: { label: "Gold coins the underdog receives", default: 1, min: 1, max: 9, adv: true, group: "Underdog Coin" },
  },
  bot: charityBot,

  init(s) {
    s.ext.charity = { total: 0, got: {} };
  },

  after(s, e) {
    if (e.type === 'rolled') s.ext.charity = { total: e.dice.total, got: gotFromRoll(e.gains) };
    sinkPicks(s);
  },

  guard(state, _seat, cmd) {
    return cmd.type === 'charity.pick' && waitsForEarlierStage(state) ? 'Waiting for the other steps of the roll first' : null;
  },

  afterRoll(state) {
    const { total, got } = state.ext.charity as { total: number; got: Record<number, number> };
    // UND-1: a 7, or a dry roll (no card for anybody; an owed gold pick counts as a card).
    const dry = total !== 7 && state.players.every((p) => !got[p.seat] && !owedGold(state, p.seat));
    if (total !== 7 && !dry) return [];
    const vp = state.players.map((p) => victoryPoints(state, p.seat)); // public VP only (UND-2, COMB-27)
    const low = Math.min(...vp);
    const seats = state.players.filter((_, i) => vp[i] === low).map((p) => p.seat);
    if (seats.length === state.players.length && opt(state, 'charity', 'tieNothing')) return []; // UND-2 (option)
    const reward = coinsOn(state) ? 'coin' : 'pick';
    if (reward === 'pick' && !bankResources(state).length) return []; // UND-3
    return [{ type: 'charity.granted', seats, reward } as GameEvent];
  },

  legal: (state, seat) => pickLegal(state, seat, 'charity'),

  decide(state, seat, cmd) {
    if (cmd.type !== 'charity.pick') return fail('Unknown command');
    return pickDecide(state, seat, cmd, 'charity');
  },

  apply(s, e) {
    if (e.type === 'charity.granted') {
      for (const seat of e.seats as number[]) {
        if (e.reward === 'coin') addCoins(s, seat, opt<number>(s, "charity", "coins"));
        else s.pending.push({ kind: 'charity.pick', seat });
      }
    } else if (e.type === 'charity.picked') pickApply(s, 'charity', e.seat as number, e.resource as string | null);
  },

  describe(e, before) {
    const name = (seat: number) => before?.players[seat]?.name ?? `Seat ${seat + 1}`;
    if (e.type === 'charity.granted') {
      const who = (e.seats as number[]).map(name).join(', ');
      return e.reward === 'coin' ? `${who} got an underdog gold coin` : `${who} may take a free resource as the underdog`;
    }
    const x = e as Record<string, any>;
    return x.resource ? `${name(x.seat)} took 1 ${x.resource} as the underdog` : `${name(x.seat)} passed on the underdog resource`;
  },
};
