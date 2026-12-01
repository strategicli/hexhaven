// Consolation Prize: docs/EXPANSIONS.md "Consolation Prize" (CON-*).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RESOURCES, type GameState } from '../../index.ts';
import { clearlyLosing, consolation } from './index.ts';
import { addVp, forceTotal, refused, rng, run, startGame, totalWhere } from '../eventDeck/testkit.ts';

const picks = (s: GameState) => s.pending.filter((p) => p.kind === 'consolation.pick').map((p) => p.seat).sort();
/** Everyone but `seat` gets a point, so `seat` is alone in last place (CON-7). */
const behind = (s: GameState, seat: number) => s.players.forEach((p) => p.seat !== seat && addVp(s, p.seat, 1));

test('CON-1 the losing player is offered a pick only when the roll gave them nothing', () => {
  const s0 = startGame(['consolation']);
  const t = totalWhere(s0, (got) => got.length > 0 && got.length < 3);
  const after = run(forceTotal(s0, t), s0.current, { type: 'roll' });
  const got = after.players.filter((p, i) => RESOURCES.some((r) => p.hand[r] > s0.players[i].hand[r])).map((p) => p.seat);
  const empty = [0, 1, 2].find((x) => !got.includes(x))!;
  const lucky = got[0];
  const a = startGame(['consolation']);
  behind(a, empty);
  assert.deepEqual(picks(run(forceTotal(a, t), a.current, { type: 'roll' })), [empty]);
  const b = startGame(['consolation']);
  behind(b, lucky);
  assert.deepEqual(picks(run(forceTotal(b, t), b.current, { type: 'roll' })), []);
});

test('CON-1 on a dry roll only the losing player picks; decline allowed, others refused', () => {
  const s0 = startGame(['consolation']);
  behind(s0, 2);
  let s = run(forceTotal(s0, totalWhere(s0, (got) => got.length === 0)), s0.current, { type: 'roll' });
  assert.deepEqual(picks(s), [2]);
  assert.ok(refused(s, 1, { type: 'consolation.pick', resource: 'ore' }));
  assert.ok(refused(s, 2, { type: 'consolation.pick', resource: 'bogus' }));
  const ore = s.players[2].hand.ore;
  s = run(s, 2, { type: 'consolation.pick', resource: 'ore' });
  assert.equal(s.players[2].hand.ore, ore + 1);
  assert.deepEqual(picks(s), []);
});

test('CON-7 a tie for last place is not losing: nobody picks (everyone level after setup)', () => {
  const s0 = startGame(['consolation']);
  const s = run(forceTotal(s0, totalWhere(s0, (got) => got.length === 0)), s0.current, { type: 'roll' });
  assert.deepEqual(picks(s), []);
  const two = startGame(['consolation']);
  addVp(two, 0, 1); // 1 and 2 tied for last
  assert.equal(clearlyLosing(two), null);
});

test('CON-7 only under 5 points: a last place on 5 gets nothing', () => {
  const s = startGame(['consolation']);
  addVp(s, 0, 3); // 5
  addVp(s, 1, 4); // 6
  addVp(s, 2, 5); // 7
  assert.equal(clearlyLosing(s), null);
  const t = startGame(['consolation']);
  addVp(t, 0, 2); // 4: under 5, alone in last
  addVp(t, 1, 3);
  addVp(t, 2, 3);
  assert.equal(clearlyLosing(t), 0);
});

test('CON-7 an unplayed development card counts half a point, for this rule only', () => {
  const s = startGame(['consolation']);
  s.players[0].dev.knight = 1; // 2.5
  s.players[1].dev.vp = 1; // 2.5: a hidden point card is just half here too
  assert.equal(clearlyLosing(s), 2);
  s.players[2].dev.monopoly = 1;
  assert.equal(clearlyLosing(s), null); // all on 2.5
});

test('CON-3 a 7 offers nothing', () => {
  const s0 = startGame(['consolation']);
  behind(s0, 0);
  const s = run(forceTotal(s0, 7), s0.current, { type: 'roll' });
  assert.deepEqual(picks(s), []);
});

test('CON-4 a player with an aqueduct prompt gets no consolation', () => {
  const s = startGame(['consolation']);
  behind(s, 1);
  s.ext.consolation = { total: 5, got: {} };
  s.pending = [{ kind: 'knights.aqueduct', seat: 1 }];
  assert.deepEqual(consolation.afterRoll!(s, rng()), []);
  s.pending = [{ kind: 'knights.aqueduct', seat: 0 }];
  assert.deepEqual((consolation.afterRoll!(s, rng())[0] as { seats?: number[] }).seats, [1]);
});

test('CON-5 an empty bank offers nothing', () => {
  const s0 = startGame(['consolation']);
  behind(s0, 0);
  const dry = totalWhere(s0, (got) => got.length === 0);
  for (const r of RESOURCES) s0.bank[r] = 0;
  const s = run(forceTotal(s0, dry), s0.current, { type: 'roll' });
  assert.deepEqual(picks(s), []);
});

test('CON-1 the turn cannot end while a pick is open', () => {
  const s0 = startGame(['consolation']);
  behind(s0, s0.current);
  const s = run(forceTotal(s0, totalWhere(s0, (got) => got.length === 0)), s0.current, { type: 'roll' });
  assert.deepEqual(picks(s), [s0.current]);
  assert.ok(refused(s, s.current, { type: 'endTurn' }));
});
