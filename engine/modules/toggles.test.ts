// Admin toggles for the open rules decisions: each option's non-default value (defaults are covered
// by the rule sets' own tests). Brandon's call, 2026-11-30: spec default, plus a lobby switch.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, createGameEvent, legalCommands, type GameState, type ModuleId } from '../index.ts';
import { forceTotal, run } from './eventDeck/testkit.ts';
import { rightHolder } from './harbor/index.ts';
import { eligible } from './helpers/index.ts';
import { isPoorest } from './river/index.ts';
import { addCoins } from './coins.ts';

function game(modules: ModuleId[], options: Record<string, boolean | number>, finishSetup = true): GameState {
  const players = [{ name: 'A' }, { name: 'B' }, { name: 'C' }];
  let s = apply(null, createGameEvent({ players, seed: 3, rules: { modules, options } }));
  while (finishSetup && s.phase === 'setup') s = run(s, s.current, legalCommands(s, s.current)[0]);
  return s;
}

test('charity.tieNothing off: everyone tied for fewest gets the Underdog Coin', () => {
  const s0 = game(['charity'], { 'charity.tieNothing': false });
  const s = run(forceTotal(s0, 7), s0.current, { type: 'roll' });
  assert.deepEqual(s.pending.filter((p) => p.kind === 'charity.pick').map((p) => p.seat).sort(), [0, 1, 2]);
});

test('helpers.onlyBehind off: a leader can still use a helper', () => {
  const s = game(['helpers'], { 'helpers.onlyBehind': false });
  s.players[0].dev.vp = 0;
  assert.equal(eligible(s, 0), true);
  const on = game(['helpers'], {});
  on.buildings = { ...on.buildings, ...Object.fromEntries(Object.keys(on.board.vertices).filter((v) => !on.buildings[v]).slice(0, 8).map((v) => [v, { kind: 'city' as const, owner: 0 }])) };
  assert.equal(eligible(on, 0), false, 'default: 7+ points makes the helper dormant');
});

test('harbor.tieUnheld off: two rivals tied above the holder leave it with the holder', () => {
  assert.equal(rightHolder([3, 4, 4], 0), null);
  assert.equal(rightHolder([3, 4, 4], 0, true), 0);
});

test('river.penaltyLater on (our old rule): no penalty in the first round; the official default is immediate', () => {
  const later = game(['river'], { 'river.penaltyLater': true });
  addCoins(later, 1, 5);
  assert.ok(![0, 2].some((x) => isPoorest(later, x)), 'old rule: no penalty in the first round');
  const s = game(['river'], {});
  addCoins(s, 1, 5);
  const seat = [0, 2].find((x) => isPoorest(s, x));
  assert.notEqual(seat, undefined);
});

test('knights.sleepyRobber off: the robber works from the start', () => {
  assert.equal((game(['knights'], { 'knights.sleepyRobber': false }).ext.knights as { robberActive: boolean }).robberActive, true);
  assert.equal((game(['knights'], {}).ext.knights as { robberActive: boolean }).robberActive, false);
});

test('sea.setupShip off: the second starting piece is always a road', () => {
  let s = game(['sea'], { 'sea.setupShip': false }, false);
  while (s.phase === 'setup' && !(s.setup!.step >= s.players.length && s.setup!.vertex)) s = run(s, s.current, legalCommands(s, s.current)[0]);
  assert.ok(!legalCommands(s, s.current).some((c) => c.type === 'sea.chooseShip'));
});
