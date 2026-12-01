// Underdog Coin: docs/EXPANSIONS.md "Underdog Coin" (UND-*).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coins, type GameState } from '../../index.ts';
import { addVp, forceTotal, refused, run, startGame, totalWhere } from '../eventDeck/testkit.ts';

const picks = (s: GameState, id = 'charity') => s.pending.filter((p) => p.kind === `${id}.pick`).map((p) => p.seat).sort();

/** Seat 0 and 1 ahead by a point, seat 2 alone in last. */
function uneven(modules: Parameters<typeof startGame>[0]): GameState {
  const s = startGame(modules);
  addVp(s, 0, 1);
  addVp(s, 1, 1);
  return s;
}

test('UND-1/2 on a 7 the player in last place may take a resource (Gold River off)', () => {
  const s0 = uneven(['charity']);
  const s = run(forceTotal({ ...s0, current: 0 }, 7), 0, { type: 'roll' });
  assert.deepEqual(picks(s), [2]);
});

test('UND-2 players tied for fewest all receive it', () => {
  const s0 = startGame(['charity']);
  addVp(s0, 0, 1);
  const s = run(forceTotal({ ...s0, current: 0 }, 7), 0, { type: 'roll' });
  assert.deepEqual(picks(s), [1, 2]);
});

test('UND-2 everyone tied: nobody receives anything', () => {
  const s0 = startGame(['charity']);
  const s = run(forceTotal(s0, 7), s0.current, { type: 'roll' });
  assert.deepEqual(picks(s), []);
});

test('UND-1 a dry roll triggers it, a roll somebody gained from does not', () => {
  const s0 = uneven(['charity']);
  const dry = run(forceTotal({ ...s0, current: 0 }, totalWhere(s0, (got) => got.length === 0)), 0, { type: 'roll' });
  assert.deepEqual(picks(dry), [2]);
  const wet = run(forceTotal({ ...s0, current: 0 }, totalWhere(s0, (got) => got.length > 0)), 0, { type: 'roll' });
  assert.deepEqual(picks(wet), []);
});

test('UND-3 without Gold River the pick gives a resource and may be declined', () => {
  const s0 = uneven(['charity']);
  let s = run(forceTotal({ ...s0, current: 0 }, 7), 0, { type: 'roll' });
  const ore = s.players[2].hand.ore;
  assert.ok(refused(s, 1, { type: 'charity.pick', resource: 'ore' }));
  s = run(s, 2, { type: 'charity.pick', resource: 'ore' });
  assert.equal(s.players[2].hand.ore, ore + 1);
  const t = run(forceTotal({ ...uneven(['charity']), current: 0 }, 7), 0, { type: 'roll' });
  assert.equal(picks(run(t, 2, { type: 'charity.pick', resource: null })).length, 0);
});

test('UND-3 with Gold River on the last-place player gets a coin instead', () => {
  const s0 = uneven(['river', 'charity']);
  const s = run(forceTotal({ ...s0, current: 0 }, 7), 0, { type: 'roll' });
  // Setup homes on the river may already have earned coins: compare against the start.
  assert.equal(coins(s, 2), coins(s0, 2) + 1);
  assert.equal(coins(s, 0), coins(s0, 0));
  assert.deepEqual(picks(s), []);
});

test('UND-4 stacks with Consolation Prize on a dry roll', () => {
  const s0 = uneven(['consolation', 'charity']);
  const s = run(forceTotal({ ...s0, current: 0 }, totalWhere(s0, (got) => got.length === 0)), 0, { type: 'roll' });
  assert.deepEqual(picks(s), [2]);
  assert.deepEqual(picks(s, 'consolation'), [2]); // only the player alone in last place (CON-7)
  assert.ok(!refused(s, 2, { type: 'charity.pick', resource: 'ore' }));
});

test('COMB-27 the underdog uses public VP only (hidden cards do not count)', () => {
  const s0 = uneven(['charity']);
  s0.players[2].dev.vp = 3;
  const s = run(forceTotal({ ...s0, current: 0 }, 7), 0, { type: 'roll' });
  assert.deepEqual(picks(s), [2]);
});
