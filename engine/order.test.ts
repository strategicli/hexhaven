// Roll for turn order: ranking, ties, re-roll, and play following the rolled order.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, createGameEvent, decide, type GameState } from './index.ts';

const players = [{ name: 'A' }, { name: 'B' }, { name: 'C' }];
const start = (rules = {}) => apply(null, createGameEvent({ players, seed: 3, rules: { turnOrderRoll: true, ...rules } }));
const roll = (s: GameState, dice: [number, number]) => apply(s, { type: 'orderRolled', seat: s.current, dice });

test('highest roll plays first; setup follows the rolled order', () => {
  let s = start();
  assert.equal(s.current, 0);
  assert.equal(decide(s, { kind: 'seat', seat: 0 }, { type: 'placeSettlement', vertex: '0,0' }).ok, false);
  s = roll(s, [1, 2]); // A: 3
  s = roll(s, [6, 5]); // B: 11
  s = roll(s, [3, 3]); // C: 6
  assert.deepEqual(s.order, [1, 2, 0]);
  assert.equal(s.current, 1);
  assert.equal(decide(s, { kind: 'seat', seat: 0 }, { type: 'rollOrder' }).ok, false);
});

test('a tie rolls again, only for the tied seats', () => {
  let s = start();
  s = roll(s, [3, 3]); // A: 6
  s = roll(s, [6, 5]); // B: 11
  s = roll(s, [4, 2]); // C: 6
  assert.deepEqual(s.orderRoll!.done, [1]);
  assert.deepEqual(s.orderRoll!.todo, [0, 2]);
  s = roll(s, [1, 1]); // A
  s = roll(s, [2, 1]); // C
  assert.deepEqual(s.order, [1, 2, 0]);
});

test('re-roll is refused unless the host allowed it, and only before any piece is placed', () => {
  const done = (s: GameState) => roll(roll(roll(s, [1, 2]), [6, 5]), [3, 3]);
  assert.equal(decide(done(start()), { kind: 'seat', seat: 2 }, { type: 'rerollOrder' }).ok, false);
  const s = done(start({ orderReroll: true }));
  const r = decide(s, { kind: 'seat', seat: 2 }, { type: 'rerollOrder' });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const again = r.events.reduce(apply, s);
  assert.equal(again.orderRoll!.fin, false);
  assert.equal(again.order, undefined);
  assert.equal(again.current, 0);
});

test('without the roll, games are unchanged (seat order, no orderRoll)', () => {
  const s = apply(null, createGameEvent({ players, seed: 3 }));
  assert.equal(s.orderRoll, undefined);
  assert.equal(s.order, undefined);
});

test('one roll each sets the order: equal totals are settled by the hidden tie-breaker, nobody rolls again', () => {
  let s = start();
  const rollTb = (st: GameState, dice: [number, number], tb: number) => apply(st, { type: 'orderRolled', seat: st.current, dice, tb });
  s = rollTb(s, [3, 3], 10); // A: 6
  s = rollTb(s, [6, 5], 5); // B: 11
  s = rollTb(s, [4, 2], 90); // C: 6, wins the tie with A
  assert.equal(s.orderRoll!.fin, true);
  assert.deepEqual(s.order, [1, 2, 0]);
  assert.equal(s.orderRoll!.round, 1);
});

test('rolling through decide always settles in one round, even with five players', () => {
  for (let seed = 1; seed <= 30; seed++) {
    let s = apply(null, createGameEvent({ players: ['A', 'B', 'C', 'D', 'E'].map((name) => ({ name })), seed, rules: { turnOrderRoll: true } }));
    for (let i = 0; i < 5; i++) {
      const r = decide(s, { kind: 'seat', seat: s.current }, { type: 'rollOrder' });
      assert.ok(r.ok);
      if (r.ok) s = r.events.reduce(apply, s);
    }
    assert.equal(s.orderRoll!.fin, true, `seed ${seed}`);
    assert.equal(s.order!.length, 5);
  }
});
