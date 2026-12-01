// Computer players with the official-rules shapes and Advanced rules numbers (v3 integration):
// configured costs, Paired Players turns, gold in trade offers, buying coins, open caravan bids, Marlow.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, createGameEvent, decide, makeRng, type Command, type GameState, type HouseRules } from './index.ts';
import { chooseBotCommand, nextBotMove, type BotLevel } from './bots.ts';
import { coins } from './modules/coins.ts';
import { caravanBot } from './modules/caravan/bot.ts';
import { bestMarlow } from './modules/helpers/bot.ts';
import { riverBot } from './modules/river/bot.ts';

const game = (n: number, seed: number, rules: Partial<HouseRules> = {}) =>
  apply(null, createGameEvent({ players: Array.from({ length: n }, (_, i) => ({ name: `P${i}` })), seed, rules }));

/** Medium computers play every seat until `stop` holds (or the game ends). Calls `watch` before each move. */
function play(state: GameState, stop: (s: GameState) => boolean, watch?: (s: GameState, seat: number, c: Command) => void, level: BotLevel = 'medium'): GameState {
  const bots = new Map(state.players.map((p) => [p.seat, level] as const));
  const rng = makeRng(7);
  for (let i = 0; i < 30000 && state.phase !== 'over' && !stop(state); i++) {
    const mv = nextBotMove(state, bots, rng);
    assert.ok(mv, `stalled at turn ${state.turn}`);
    watch?.(state, mv.seat, mv.command);
    const res = decide(state, { kind: 'seat', seat: mv.seat }, mv.command, rng);
    assert.ok(res.ok, JSON.stringify(mv));
    for (const e of res.events) state = apply(state, e);
  }
  return state;
}
const myMove = (s: GameState) => s.phase === 'main' && s.hasRolled && !s.pending.length && !s.offers.length && !s.sbp;

test('bots pay the configured costs (Advanced rules): a city that costs 1 lumber gets built', () => {
  const s = structuredClone(play(game(3, 4, { options: { 'base.cost.city.ore': 0, 'base.cost.city.grain': 0, 'base.cost.city.lumber': 1 } }), myMove));
  const me = s.players[s.current];
  for (const r of Object.keys(me.hand)) me.hand[r] = 0;
  me.hand.lumber = 1;
  const c = chooseBotCommand(s, s.current, 'medium', makeRng(1));
  assert.equal(c?.type, 'placeCity');
});

test('Paired Players: computers finish a 6-player game; in a paired turn they never roll or trade with players', () => {
  let slots = 0;
  let acted = 0;
  const end = play(game(6, 21, { pairedPlayers: true }), () => false, (s, seat, c) => {
    if (!s.sbp?.paired || seat !== s.current) return;
    if (c.type === 'endTurn') slots++;
    else acted++;
    assert.ok(!['roll', 'offerTrade', 'respondTrade', 'confirmTrade'].includes(c.type), c.type);
  });
  assert.equal(end.phase, 'over');
  assert.ok(slots > 10, `paired turns: ${slots}`);
  assert.ok(acted > 0, 'computers build or trade with the bank in paired turns');
});

test('Gold River: a trade offer asking for gold is answered from the coin purse (never from the hand)', () => {
  const s = structuredClone(play(game(3, 5, { modules: ['river'] }), myMove));
  const other = (s.current + 1) % 3;
  s.offers = [{ id: 99, from: s.current, to: [other], give: { brick: 1 }, want: { gold: 1 }, responses: {} }];
  s.ext.coins = [0, 0, 0];
  assert.deepEqual(chooseBotCommand(s, other, 'medium', makeRng(1)), { type: 'respondTrade', offerId: 99, response: 'decline' });
  s.ext.coins[other] = 3;
  const c = chooseBotCommand(s, other, 'hard', makeRng(1));
  assert.equal(c?.type, 'respondTrade');
  assert.ok(decide(s, { kind: 'seat', seat: other }, c!, makeRng(1)).ok);
});

test('Gold River: the poorest computer buys a coin with spare cards (official coin trading)', () => {
  const s = structuredClone(play(game(3, 6, { modules: ['river'] }), myMove));
  const me = s.current;
  s.ext.coins = s.players.map((p) => (p.seat === me ? 0 : 2));
  s.players[me].hand = { ...s.players[me].hand, brick: 0, lumber: 0, wool: 6, grain: 0, ore: 0 };
  assert.equal(coins(s, me), 0);
  assert.deepEqual(riverBot.turn!(s, me, 'medium', makeRng(1)), { type: 'river.buyCoin', give: 'wool' });
});

test('Desert Caravans open bids: a computer never pays for a trail that already leads', () => {
  let checked = 0;
  play(game(4, 8, { modules: ['caravan'] }), (s) => checked >= 12, (s, seat) => {
    const p = s.pending[0];
    if (p?.kind !== 'caravan.vote' || p.seat !== seat) return;
    const c = caravanBot.prompt!(s, seat, p, 'hard', makeRng(1)) as { trail: number; bid: { grain: number; wool: number } } | null;
    if (!c) return;
    const votes = Object.values((s.ext.caravan as { vote: { votes: Record<number, { trail: number; bid: Record<string, number> }> } }).vote.votes);
    const total = (t: number) => votes.filter((v) => v.trail === t).reduce((a, v) => a + (v.bid.grain ?? 0) + (v.bid.wool ?? 0), 0);
    const rival = Math.max(0, ...votes.filter((v) => v.trail !== c.trail).map((v) => total(v.trail)));
    if (total(c.trail) > rival) assert.equal(c.bid.grain + c.bid.wool, 0, 'bid on a trail that already leads');
    assert.ok(c.bid.grain + c.bid.wool <= 2);
    checked++;
  });
  assert.ok(checked >= 12, `votes checked: ${checked}`);
});

test('Helping Hands: Marlow picks a road move of its own that pays (spot, closer target or Longest Road)', () => {
  let s = structuredClone(play(game(3, 9, { modules: ['helpers'] }), myMove));
  const me = s.current;
  // Find a road of ours with an open tip and a spot one road away from our network that a moved road would open.
  let found = false;
  for (let tries = 0; tries < 40 && !found; tries++) {
    const m = bestMarlow(s, me, 'medium');
    if (m) {
      found = true;
      assert.equal(s.roads[m.from], me);
      assert.notEqual(m.from, m.edge);
    } else {
      s = structuredClone(play(s, (x) => myMove(x) && x.turn > s.turn));
    }
  }
  assert.ok(found, 'Marlow found a useful move in some turn');
});
