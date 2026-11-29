import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  apply,
  BANK_PER_RESOURCE,
  coastalEdges,
  createGameEvent,
  decide,
  generateBaseBoard,
  hexNeighbors,
  hexId,
  makeRng,
  production,
  replay,
  RESOURCES,
  type GameEvent,
  type GameState,
} from './index.ts';

const admin = { kind: 'admin', seat: 0 } as const;
const seat = (n: number) => ({ kind: 'seat', seat: n }) as const;

function newGame(seed = 42): { state: GameState; log: GameEvent[] } {
  const ev = createGameEvent({ players: [{ name: 'A' }, { name: 'B' }, { name: 'C' }], seed });
  return { state: apply(null, ev), log: [ev] };
}

function run(g: { state: GameState; log: GameEvent[] }, actor: Parameters<typeof decide>[1], cmd: Parameters<typeof decide>[2]) {
  const res = decide(g.state, actor, cmd, makeRng(g.log.length));
  assert.ok(res.ok, res.ok ? '' : res.error);
  for (const e of res.events) {
    g.state = apply(g.state, e);
    g.log.push(e);
  }
}

test('base board has the standard shape', () => {
  const b = generateBaseBoard(1);
  assert.equal(b.hexes.length, 19);
  assert.equal(Object.keys(b.vertices).length, 54);
  assert.equal(Object.keys(b.edges).length, 72);
  assert.equal(coastalEdges(b.hexes).length, 30);
  assert.equal(b.ports.length, 9);
  assert.equal(new Set(b.ports.map((p) => p.edge)).size, 9, 'ports on distinct edges');
  const desert = b.hexes.filter((h) => h.terrain === 'desert');
  assert.equal(desert.length, 1);
  assert.equal(desert[0].number, null);
  assert.equal(b.robber, desert[0].id);
  for (const v of Object.values(b.vertices)) {
    assert.ok(v.hexes.length >= 1 && v.hexes.length <= 3);
    assert.ok(v.neighbors.length >= 2 && v.neighbors.length <= 3);
  }
});

test('board generation is deterministic per seed', () => {
  assert.deepEqual(generateBaseBoard(7), generateBaseBoard(7));
  assert.notDeepEqual(generateBaseBoard(7).hexes, generateBaseBoard(8).hexes);
});

test('balanced boards never put 6 and 8 next to each other', () => {
  for (let seed = 0; seed < 200; seed++) {
    const b = generateBaseBoard(seed, { balancedSixEight: true });
    const red = new Set(b.hexes.filter((h) => h.number === 6 || h.number === 8).map((h) => h.id));
    for (const h of b.hexes) {
      if (!red.has(h.id)) continue;
      for (const [q, r] of hexNeighbors(h.q, h.r)) assert.ok(!red.has(hexId(q, r)), `seed ${seed}`);
    }
  }
});

test('turn order is enforced and rolling is once per turn', () => {
  const g = newGame();
  assert.equal(decide(g.state, seat(1), { type: 'roll' }).ok, false);
  run(g, seat(0), { type: 'roll' });
  assert.equal(decide(g.state, seat(0), { type: 'roll' }).ok, false);
  run(g, seat(0), { type: 'endTurn' });
  assert.equal(g.state.current, 1);
  assert.equal(g.state.turn, 2);
});

test('production pays settlements 1 and cities 2, and the robber blocks', () => {
  const g = newGame();
  const hex = g.state.board.hexes.find((h) => h.number === 8)!;
  const corners = Object.entries(g.state.board.vertices).filter(([, v]) => v.hexes.includes(hex.id)).map(([k]) => k);
  g.state.buildings[corners[0]] = { kind: 'settlement', owner: 0 };
  g.state.buildings[corners[3]] = { kind: 'city', owner: 1 };
  const res = { hills: 'brick', forest: 'lumber', pasture: 'wool', fields: 'grain', mountains: 'ore' }[hex.terrain as 'hills']!;
  const gains = production(g.state, 8);
  assert.equal(gains[0][res], 1);
  assert.equal(gains[1][res], 2);
  g.state.board.robber = hex.id;
  assert.deepEqual(production(g.state, 8), {});
});

test('bank shortage: nobody is paid unless only one seat is owed', () => {
  const g = newGame();
  const hex = g.state.board.hexes.find((h) => h.number === 5)!;
  const res = { hills: 'brick', forest: 'lumber', pasture: 'wool', fields: 'grain', mountains: 'ore' }[hex.terrain as 'hills']!;
  const corners = Object.entries(g.state.board.vertices).filter(([, v]) => v.hexes.includes(hex.id)).map(([k]) => k);
  g.state.buildings[corners[0]] = { kind: 'city', owner: 0 };
  g.state.buildings[corners[3]] = { kind: 'city', owner: 1 };
  g.state.bank[res] = 3;
  const gains = production(g.state, 5);
  assert.equal(gains[0][res], 0);
  assert.equal(gains[1][res], 0);
  delete g.state.buildings[corners[3]];
  assert.equal(production(g.state, 5)[0][res], 2);
  g.state.bank[res] = 1;
  assert.equal(production(g.state, 5)[0][res], 1, 'single seat takes what is left');
});

test('admin can force dice, set hands and change rules; players cannot', () => {
  const g = newGame();
  assert.equal(decide(g.state, seat(0), { type: 'admin.forceDice', dice: [3, 4] }).ok, false);
  run(g, admin, { type: 'admin.forceDice', dice: [3, 4] });
  run(g, seat(0), { type: 'roll' });
  assert.equal(g.state.dice?.total, 7);
  assert.equal(g.state.forcedDice, null, 'forced dice are used once');

  run(g, admin, { type: 'admin.setHand', seat: 2, hand: { ore: 5, wool: 1 } });
  assert.equal(g.state.players[2].hand.ore, 5);
  assert.equal(g.state.bank.ore, BANK_PER_RESOURCE - 5);
  assert.equal(decide(g.state, admin, { type: 'admin.setHand', seat: 2, hand: { ore: 30 } }).ok, false);

  run(g, admin, { type: 'admin.setRules', rules: { victoryPoints: 12 } });
  assert.equal(g.state.rules.victoryPoints, 12);
});

test('replay of the log equals live state, and undo is replay of a prefix', () => {
  const g = newGame(3);
  g.state.buildings = {};
  for (let i = 0; i < 40; i++) {
    run(g, seat(g.state.current), { type: 'roll' });
    run(g, seat(g.state.current), { type: 'endTurn' });
  }
  assert.deepEqual(replay(g.log), g.state);
  const undone = replay(g.log.slice(0, -2))!;
  assert.equal(undone.turn, g.state.turn - 1);
});

test('resources are conserved across a long game', () => {
  const g = newGame(11);
  const verts = Object.keys(g.state.board.vertices);
  for (let i = 0; i < 12; i++) g.state.buildings[verts[i * 4]] = { kind: i % 3 ? 'settlement' : 'city', owner: i % 3 };
  g.log = [];
  for (let i = 0; i < 300; i++) {
    run(g, seat(g.state.current), { type: 'roll' });
    run(g, seat(g.state.current), { type: 'endTurn' });
    for (const r of RESOURCES) {
      const held = g.state.players.reduce((a, p) => a + p.hand[r], 0);
      assert.equal(held + g.state.bank[r], BANK_PER_RESOURCE);
      assert.ok(g.state.bank[r] >= 0);
    }
  }
});
