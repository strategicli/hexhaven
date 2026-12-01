// Gold River (RIV-*): docs/EXPANSIONS.md "Gold River".

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEGACY_DEFAULTS, apply, createGameEvent, victoryPoints } from '../../index.ts';
import type { GameState } from '../../index.ts';
import { coins } from '../coins.ts';
import { isPoorest, richest, riverCorners, riverEdges } from './index.ts';
import { mainTurn, players, refusal, started, step } from './testkit.ts';

const base = () => started(['river']);
const setCoins = (s: GameState, purse: number[]) => ((s.ext.coins as number[]) = purse);

test('RIV-1: the river is a connected path of 7 to 10 sides on the standard board, ending on the coast', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const s = apply(null, createGameEvent({ players, seed, rules: { modules: ['river'], options: { ...LEGACY_DEFAULTS } } }));
    const edges = riverEdges(s);
    assert.ok(edges.length >= 7 && edges.length <= 10, `seed ${seed}: ${edges.length} sides`);
    // walk it: each side shares a corner with the next, and no corner repeats
    const corners = [...s.board.edges[edges[0]].vertices];
    if (s.board.edges[edges[1]].vertices.includes(corners[0])) corners.reverse();
    for (const e of edges.slice(1)) {
      const [a, b] = s.board.edges[e].vertices;
      const last = corners[corners.length - 1];
      assert.ok(a === last || b === last, `seed ${seed}: path breaks`);
      corners.push(a === last ? b : a);
    }
    assert.equal(new Set(corners).size, corners.length, `seed ${seed}: repeated corner`);
    for (const end of [corners[0], corners[corners.length - 1]]) assert.ok(s.board.vertices[end].hexes.length < 3, `seed ${seed}: end is not on the coast`);
    for (const mid of corners.slice(1, -1)) assert.equal(s.board.vertices[mid].hexes.length, 3, `seed ${seed}: runs along the coast`);
  }
});

test('RIV-10: a bridge costs 2 brick + 1 lumber, pays 1 coin, and plain roads on the river are refused', () => {
  const s = mainTurn(base(), 0, { brick: 2, lumber: 1 });
  const edge = riverEdges(s).find((e) => !s.roads[e])!;
  s.buildings[s.board.edges[edge].vertices[0]] = { kind: 'settlement', owner: 0 }; // gives a road a place to start
  assert.match(refusal(mainTurn(s, 0, { brick: 1, lumber: 1 }), 0, { type: 'placeRoad', edge })!, /bridge/i);
  assert.match(refusal(mainTurn(s, 0, { brick: 1, lumber: 1 }), 0, { type: 'river.buildBridge', edge })!, /afford/i);
  const before = coins(s, 0);
  const { state, events } = step(s, 0, { type: 'river.buildBridge', edge });
  assert.equal(state.roads[edge], 0);
  assert.deepEqual([state.players[0].hand.brick, state.players[0].hand.lumber], [0, 0]);
  assert.equal(coins(state, 0), before + 1);
  assert.ok(events.some((e) => e.type === 'river.coinsGained'));
});

test('RIV-10 edge case: a free Road Building road on a river side costs nothing but still pays 1 coin', () => {
  const s = mainTurn(base(), 0);
  const edge = riverEdges(s).find((e) => !s.roads[e])!;
  s.buildings[s.board.edges[edge].vertices[0]] = { kind: 'settlement', owner: 0 };
  s.pending = [{ kind: 'roadBuilding', seat: 0, left: 2 }];
  const before = coins(s, 0);
  const { state } = step(s, 0, { type: 'placeRoad', edge });
  assert.equal(state.roads[edge], 0);
  assert.equal(coins(state, 0), before + 1);
});

test('RIV-11: a settlement on a river corner pays 1 coin; upgrading it to a city pays nothing (official; saves with no rv paid 1)', () => {
  const s0 = base();
  const corner = [...riverCorners(s0)].find((v) => s0.board.vertices[v].neighbors.every((n) => !s0.buildings[n]) && !s0.buildings[v])!;
  assert.ok(corner);
  let s = mainTurn(s0, 0, { brick: 1, lumber: 1, wool: 1, grain: 3, ore: 3 });
  s.roads[s.board.vertices[corner].edges[0]] = 0; // a road touching the corner
  const c0 = coins(s, 0);
  s = step(s, 0, { type: 'placeSettlement', vertex: corner }).state;
  assert.equal(coins(s, 0), c0 + 1);
  s.pending = [];
  s.players[0].hand = { brick: 0, lumber: 0, wool: 0, grain: 2, ore: 3 };
  s = step(s, 0, { type: 'placeCity', vertex: corner }).state;
  assert.equal(coins(s, 0), c0 + 1);
});

test('RIV-11: setup settlements on a river corner pay too', () => {
  const s0 = apply(null, createGameEvent({ players, seed: 3, rules: { modules: ['river'], options: { ...LEGACY_DEFAULTS } } }));
  const corner = [...riverCorners(s0)][0];
  const { state } = step(s0, 0, { type: 'placeSettlement', vertex: corner });
  assert.equal(coins(state, 0), 1);
});

test('RIV-12: 2 coins buy 1 resource of your choice, at most twice per turn', () => {
  let s = mainTurn(base(), 0);
  setCoins(s, [5, 0, 0]);
  const had = s.players[0].hand.ore;
  s = step(s, 0, { type: 'river.buy', resource: 'ore' }).state;
  assert.equal(s.players[0].hand.ore, had + 1);
  assert.equal(coins(s, 0), 3);
  s = step(s, 0, { type: 'river.buy', resource: 'wool' }).state;
  assert.equal(coins(s, 0), 1);
  assert.match(refusal(s, 0, { type: 'river.buy', resource: 'ore' })!, /2 coins|twice/);
  setCoins(s, [5, 0, 0]);
  assert.match(refusal(s, 0, { type: 'river.buy', resource: 'ore' })!, /twice/);
  // a new turn resets the limit
  s = step(s, 0, { type: 'endTurn' }).state;
  assert.equal(s.ext.river.bought, 0);
});

test('RIV-12: not with fewer than 2 coins, and not when the bank has none of it', () => {
  const s = mainTurn(base(), 0);
  setCoins(s, [1, 0, 0]);
  assert.match(refusal(s, 0, { type: 'river.buy', resource: 'ore' })!, /2 coins/);
  setCoins(s, [4, 0, 0]);
  s.bank.ore = 0;
  assert.match(refusal(s, 0, { type: 'river.buy', resource: 'ore' })!, /bank/i);
});

test('RIV-14: the player with strictly the most coins (at least 1) gets +1 VP; a tie gives nobody', () => {
  const s = base();
  setCoins(s, [3, 1, 0]);
  assert.equal(richest(s), 0);
  const rich = victoryPoints(s, 0);
  setCoins(s, [0, 0, 0]);
  assert.equal(rich, victoryPoints(s, 0) + 1);
  setCoins(s, [3, 1, 0]);
  setCoins(s, [3, 3, 0]);
  assert.equal(richest(s), null);
  setCoins(s, [0, 0, 0]);
  assert.equal(richest(s), null);
});

test('RIV-15: the poorest lose 1 VP, but not on equal coins and not before the first full round', () => {
  const s = base();
  s.turn = 1;
  setCoins(s, [2, 1, 0]);
  assert.equal(isPoorest(s, 2), false, 'setup round is not over');
  s.turn = 4; // second round with 3 players
  assert.equal(isPoorest(s, 2), true);
  assert.equal(isPoorest(s, 1), false);
  const before = victoryPoints({ ...s, ext: { ...s.ext, coins: [2, 2, 2] } } as GameState, 2);
  assert.equal(victoryPoints(s, 2), before - 1);
  setCoins(s, [2, 2, 2]);
  assert.equal(isPoorest(s, 2), false, 'all equal');
  setCoins(s, [2, 0, 0]);
  assert.equal(isPoorest(s, 1) && isPoorest(s, 2), true, 'ties for fewest all lose a point');
});

test('RIV-15: never below 0 public VP', () => {
  const s = base();
  s.turn = 9;
  s.buildings = {};
  s.longestRoad = null;
  setCoins(s, [2, 0, 1]);
  assert.equal(victoryPoints(s, 1), 0);
});

test('RIV-13: coins never go below 0', () => {
  const s = base();
  setCoins(s, [0, 0, 0]);
  const after = apply(s, { type: 'river.coinsGained', seat: 0, amount: -3, reason: 'test' });
  assert.equal(coins(after, 0), 0);
});
