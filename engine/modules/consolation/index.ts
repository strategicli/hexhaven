// Consolation Prize (consolation). Rules: docs/EXPANSIONS.md "Consolation Prize" (CON-1..6).
// A non-7 roll that gave a player no cards at all offers them 1 resource of choice, but only if they
// are clearly losing: alone in last place and under 5 points (CON-7).

import type { GameEvent, GameState } from '../../types.ts';
import { fail, type RulesModule } from '../api.ts';
import { consolationBot } from './bot.ts';
import { victoryPoints } from '../../rules.ts';
import { bankResources, gotFromRoll, owedGold, pickApply, pickDecide, pickLegal, waitsForEarlierStage, sinkPicks } from './pick.ts';

const AQUEDUCT = /^knights\.aqueduct/; // CON-4: the aqueduct pick wins (workstream B names its prompt)

/** CON-7: this rule's own score: points everyone can see, plus half a point per unplayed development card. */
export const consolationScore = (state: GameState, seat: number): number =>
  victoryPoints(state, seat) + 0.5 * Object.values(state.players[seat].dev).reduce((a, b) => a + b, 0);

/** CON-7: the one player alone in last place by that score, if they are under 5; null on a tie for last. */
export function clearlyLosing(state: GameState): number | null {
  const scores = state.players.map((p) => consolationScore(state, p.seat));
  const low = Math.min(...scores);
  const last = state.players.filter((p) => scores[p.seat] === low);
  return last.length === 1 && low < 5 ? last[0].seat : null;
}

export const consolation: RulesModule = {
  id: 'consolation',
  name: 'Consolation Prize',
  blurb: 'If you are alone in last place (under 5 points) and a roll gives you nothing, take one resource of your choice.',
  group: 'catchup',
  bot: consolationBot,

  init(s) {
    s.ext.consolation = { total: 0, got: {} };
  },

  after(s, e) {
    if (e.type === 'rolled') s.ext.consolation = { total: e.dice.total, got: gotFromRoll(e.gains) };
    sinkPicks(s);
  },

  guard(state, _seat, cmd) {
    return cmd.type === 'consolation.pick' && waitsForEarlierStage(state) ? 'Waiting for the other steps of the roll first' : null;
  },

  afterRoll(state) {
    const { total, got } = state.ext.consolation as { total: number; got: Record<number, number> };
    if (total === 7 || !bankResources(state).length) return []; // CON-3, CON-5
    const seats = state.players
      .map((p) => p.seat)
      .filter((seat) => seat === clearlyLosing(state) && !got[seat] && !owedGold(state, seat) && !state.pending.some((p) => p.seat === seat && AQUEDUCT.test(p.kind)))
      .filter((seat) => Object.values(state.buildings).some((b) => b.owner === seat)); // CON-6
    return seats.length ? [{ type: 'consolation.offered', seats } as GameEvent] : [];
  },

  legal: (state, seat) => pickLegal(state, seat, 'consolation'),

  decide(state, seat, cmd) {
    if (cmd.type !== 'consolation.pick') return fail('Unknown command');
    return pickDecide(state, seat, cmd, 'consolation');
  },

  apply(s, e) {
    if (e.type === 'consolation.offered') for (const seat of e.seats as number[]) s.pending.push({ kind: 'consolation.pick', seat });
    else if (e.type === 'consolation.picked') pickApply(s, 'consolation', e.seat as number, e.resource as string | null);
  },

  describe(e, before) {
    const name = (seat: number) => before?.players[seat]?.name ?? `Seat ${seat + 1}`;
    if (e.type === 'consolation.offered') return `${(e.seats as number[]).map(name).join(', ')} got nothing and may take a consolation resource`;
    const x = e as Record<string, any>;
    return x.resource ? `${name(x.seat)} took 1 ${x.resource} as a consolation prize` : `${name(x.seat)} passed on the consolation prize`;
  },
};
