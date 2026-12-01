// Consolation Prize: docs/EXPANSIONS.md "Consolation Prize" (CON-*).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RESOURCES, type GameState } from '../../index.ts';
import { consolation } from './index.ts';
import { forceTotal, refused, rng, run, startGame, totalWhere } from '../eventDeck/testkit.ts';

const picks = (s: GameState) => s.pending.filter((p) => p.kind === 'consolation.pick').map((p) => p.seat).sort();

test('CON-1 only players who got no cards are offered a pick', () => {
  const s0 = startGame(['consolation']);
  const t = totalWhere(s0, (got) => got.length > 0 && got.length < 3);
  const s = run(forceTotal(s0, t), s0.current, { type: 'roll' });
  const got = s.players.filter((p, i) => RESOURCES.some((r) => p.hand[r] > s0.players[i].hand[r])).map((p) => p.seat);
  assert.deepEqual(picks(s), [0, 1, 2].filter((x) => !got.includes(x)));
});

test('CON-1 a dry roll offers every player a pick; each answers on their own, decline allowed', () => {
  const s0 = startGame(['consolation']);
  let s = run(forceTotal(s0, totalWhere(s0, (got) => got.length === 0)), s0.current, { type: 'roll' });
  assert.deepEqual(picks(s), [0, 1, 2]);
  const ore = s.players[2].hand.ore;
  s = run(s, 2, { type: 'consolation.pick', resource: 'ore' });
  assert.equal(s.players[2].hand.ore, ore + 1);
  s = run(s, 1, { type: 'consolation.pick', resource: null });
  assert.deepEqual(picks(s), [0]);
  assert.ok(refused(s, 0, { type: 'consolation.pick', resource: 'bogus' }));
  assert.ok(refused(s, 1, { type: 'consolation.pick', resource: 'ore' }));
});

test('CON-3 a 7 offers nothing', () => {
  const s0 = startGame(['consolation']);
  const s = run(forceTotal(s0, 7), s0.current, { type: 'roll' });
  assert.deepEqual(picks(s), []);
});

test('CON-4 a player with an aqueduct prompt gets no consolation', () => {
  const s = startGame(['consolation']);
  s.ext.consolation = { total: 5, got: {} };
  s.pending = [{ kind: 'knights.aqueduct', seat: 1 }];
  const ev = consolation.afterRoll!(s, rng());
  assert.deepEqual((ev[0] as { seats?: number[] }).seats, [0, 2]);
});

test('CON-5 an empty bank offers nothing', () => {
  const s0 = startGame(['consolation']);
  const dry = totalWhere(s0, (got) => got.length === 0);
  for (const r of RESOURCES) s0.bank[r] = 0;
  const s = run(forceTotal(s0, dry), s0.current, { type: 'roll' });
  assert.deepEqual(picks(s), []);
});

test('CON-1 the turn cannot end while a pick is open', () => {
  const s0 = startGame(['consolation']);
  const s = run(forceTotal(s0, totalWhere(s0, (got) => got.length === 0)), s0.current, { type: 'roll' });
  assert.ok(refused(s, s.current, { type: 'endTurn' }));
});
