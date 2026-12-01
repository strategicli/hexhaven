// Harbor Master (HBR-*): docs/EXPANSIONS.md "Harbor Master".

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { victoryPoints } from '../../index.ts';
import type { GameState } from '../../index.ts';
import { mainTurn, started, step } from '../river/testkit.ts';
import { harborPoints, rightHolder } from './index.ts';

const holder = (s: GameState) => s.ext.harbor.holder as number | null;
/** Harbor corners on the board, free of any building. */
const corners = (s: GameState) => [...new Set(s.board.ports.flatMap((p) => s.board.edges[p.edge].vertices))];

/** A main-phase game with every building cleared, so tests place exactly what they need. */
function clear(): GameState {
  const s = mainTurn(started(['harbor']), 0);
  s.buildings = {};
  s.roads = {};
  s.longestRoad = null;
  return s;
}
/** Put homes on harbor corners: owner -> list of kinds. */
function put(s: GameState, homes: Record<number, ('settlement' | 'city')[]>): void {
  const free = corners(s);
  for (const [owner, kinds] of Object.entries(homes)) for (const kind of kinds) s.buildings[free.shift()!] = { kind, owner: +owner };
}
/** Run any command so the Harbor Master bookkeeping (afterCommand) fires. */
const settle = (s: GameState) => step(s, 0, { type: 'endTurn' }).state;

test('HBR-10: a settlement is 1 harbor point, a city 2; a corner shared by two harbors counts once', () => {
  const s = clear();
  put(s, { 0: ['settlement', 'city'], 1: ['settlement'] });
  assert.deepEqual(harborPoints(s), [3, 1, 0]);
  const [e0] = [s.board.ports[0].edge];
  const shared = s.board.edges[e0].vertices[0];
  const other = s.board.vertices[shared].edges.find((e) => e !== e0)!;
  s.board = { ...s.board, ports: [...s.board.ports, { edge: other, kind: 'any', ratio: 3 }] };
  s.buildings = { [shared]: { kind: 'city', owner: 2 } };
  assert.equal(harborPoints(s)[2], 2);
});

test('HBR-11: the first player with 3 harbor points takes the title (+2 VP)', () => {
  let s = clear();
  put(s, { 0: ['settlement', 'city'] });
  const plain = victoryPoints(s, 0);
  s = settle(s);
  assert.equal(holder(s), 0);
  assert.equal(victoryPoints(s, 0), plain + 2);
  s = clear();
  put(s, { 0: ['settlement', 'settlement'] });
  assert.equal(holder(settle(s)), null, '2 points is not enough');
});

test('HBR-12: only strictly more points take the title from the holder; a tie keeps it', () => {
  assert.equal(rightHolder([3, 3, 0], 0), 0);
  assert.equal(rightHolder([3, 4, 0], 0), 1);
  assert.equal(rightHolder([5, 4, 0], 0), 0);
  assert.equal(rightHolder([3, 2, 0], 0), 0);
  // the same through the game: seat 1 draws level with seat 0, then passes it
  let s = clear();
  put(s, { 0: ['settlement', 'city'] });
  s = settle(s);
  s = mainTurn(s, 0);
  const free = corners(s).filter((v) => !s.buildings[v]);
  s.buildings[free[0]] = { kind: 'city', owner: 1 };
  s.buildings[free[1]] = { kind: 'settlement', owner: 1 };
  assert.equal(holder(settle(s)), 0, 'level at 3 keeps the holder');
  s = mainTurn(s, 0);
  s.buildings[free[2]] = { kind: 'settlement', owner: 1 };
  assert.equal(holder(settle(s)), 1, '4 beats 3');
});

test('HBR-13: if the holder falls below 3 the title goes to the single best player with 3+, or becomes unheld', () => {
  assert.equal(rightHolder([2, 3, 1], 0), 1);
  assert.equal(rightHolder([2, 3, 3], 0), null, 'tied rivals');
  assert.equal(rightHolder([2, 2, 1], 0), null, 'nobody has 3');
  assert.equal(rightHolder([3, 0, 0], null), 0);
  assert.equal(rightHolder([3, 3, 0], null), null);
  // through the game: the holder loses a city
  let s = clear();
  put(s, { 0: ['settlement', 'city'] });
  s = settle(s);
  assert.equal(holder(s), 0);
  s = mainTurn(s, 0);
  const lost = Object.keys(s.buildings).find((v) => s.buildings[v].kind === 'city')!;
  delete s.buildings[lost];
  assert.equal(holder(settle(s)), null);
});
