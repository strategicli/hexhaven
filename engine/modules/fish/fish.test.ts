// Fisherfolk rules (FSH-*). Style follows engine/modules/core.test.ts.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LEGACY_DEFAULTS, apply, buildGraph, createGameEvent, decide, hexCornerKeys, hexId, hexNeighbors, legalCommands, makeRng, replay,
  type Actor, type AdminCommand, type Command, type GameEvent, type GameState, type Hex, type ModEvent,
} from '../../index.ts';
import { fish } from './index.ts';
import type { FishState } from './index.ts';

const admin = { kind: 'admin', seat: 0 } as const;
const seat = (n: number): Actor => ({ kind: 'seat', seat: n });
interface G { state: GameState; log: GameEvent[] }

function game(rules: Record<string, unknown> = {}, seed = 7, players = 3): G {
  const ev = createGameEvent({ players: Array.from({ length: players }, (_, i) => ({ name: `P${i}` })), seed, rules: { modules: ['fish'], ...rules, options: { ...LEGACY_DEFAULTS, ...((rules.options as object) ?? {}) } } });
  const g: G = { state: apply(null, ev), log: [ev] };
  while (g.state.phase === 'setup') run(g, seat(g.state.current), legalCommands(g.state, g.state.current)[0]);
  return g;
}
function step(g: G, actor: Actor, cmd: Command | AdminCommand) {
  const res = decide(g.state, actor, cmd, makeRng(g.log.length));
  if (res.ok) for (const e of res.events) { g.state = apply(g.state, e); g.log.push(e); }
  return res;
}
function run(g: G, actor: Actor, cmd: Command | AdminCommand) {
  const res = step(g, actor, cmd);
  assert.ok(res.ok, res.ok ? '' : `${cmd.type}: ${res.error}`);
  return res.ok ? res.events : [];
}
function refused(g: G, who: number, cmd: Command, pattern: RegExp) {
  const res = decide(g.state, seat(who), cmd, makeRng(1));
  assert.ok(!res.ok, `${cmd.type} should have been refused`);
  if (!res.ok) assert.match(res.error, pattern);
}
const fx = (g: G) => g.state.ext.fish as FishState;
const rollTo = (g: G, total: number) => {
  const a = Math.min(6, total - 1);
  run(g, admin, { type: 'admin.forceDice', dice: [a, total - a] });
  return run(g, seat(g.state.current), { type: 'roll' });
};
const landTerrain = (t: string) => !['sea', 'fog', 'lake'].includes(t);
const hexOf = (g: G, id: string) => g.state.board.hexes.find((h) => h.id === id)!;
/** A corner touching `id` and at least one land tile. */
const coastCorner = (g: G, id: string) => Object.entries(g.state.board.vertices).find(([, v]) => v.hexes.includes(id) && v.hexes.some((h) => landTerrain(hexOf(g, h).terrain)))![0];
const info = (g: G) => g.state.board.ext!.fish as { grounds: string[]; lake: string | null; lakeNumbers: number[]; bag: (number | 'boot')[] };
/** A fresh main-phase game with no homes, so a test places exactly the ones it wants. */
function bare(rules: Record<string, unknown> = {}, seed = 7): G {
  const g = game(rules, seed);
  g.state.buildings = {};
  g.state.roads = {};
  return g;
}
const drawn = (events: GameEvent[]) => events.filter((e) => e.type === 'fish.drawn') as ModEvent[];

test('FSH-1 standard board: 6 new frame sea tiles, one per wedge, each next to 2 or 3 coastal corners', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const g = game({}, seed);
    const sea = g.state.board.hexes.filter((h) => h.terrain === 'sea');
    assert.equal(sea.length, 6);
    assert.equal(g.state.board.hexes.length, 25);
    assert.deepEqual(info(g).grounds.slice().sort(), sea.map((h) => h.id).sort());
    for (const h of sea) {
      assert.equal(Math.max(Math.abs(h.q), Math.abs(h.r), Math.abs(-h.q - h.r)), 3);
      const coastal = hexCornerKeys(h.q, h.r).filter((v) => g.state.board.vertices[v].hexes.some((x) => landTerrain(hexOf(g, x).terrain)));
      assert.ok(coastal.length === 2 || coastal.length === 3, `${coastal.length} coastal corners`);
    }
    // One per wedge: the six angles are all different sixths of the circle.
    const wedge = (h: Hex) => Math.floor(((Math.atan2(h.r * 1.5, h.q + h.r / 2) + Math.PI) / (Math.PI / 3)) % 6);
    assert.equal(new Set(sea.map(wedge)).size, 6);
  }
});

test('FSH-1 Open Seas map: grounds go on existing sea tiles that touch land, never two next to each other', () => {
  const base = game({ modules: [] }, 3).state.board;
  const ring = hexNeighbors(0, 0).flatMap(([dq, dr], k) => {
    const [sq, sr] = hexNeighbors(0, 0)[(k + 2) % 6];
    return [0, 1, 2].map((j) => [3 * dq + j * sq, 3 * dr + j * sr] as const);
  });
  const hexes: Hex[] = [...base.hexes, ...ring.map(([q, r]) => ({ id: hexId(q, r), q, r, terrain: 'sea', number: null }))];
  const sea = { ...base, hexes, ...buildGraph(hexes) };
  for (let seed = 1; seed <= 10; seed++) {
    const b = fish.board!(sea, { rules: {} as never, rng: makeRng(seed), players: 3 });
    const grounds = b.ext!.fish.grounds as string[];
    assert.ok(grounds.length >= 4 && grounds.length <= 6);
    assert.equal(b.hexes.length, hexes.length, 'no tiles added when the map already has sea');
    for (const id of grounds) assert.equal(b.hexes.find((h) => h.id === id)!.terrain, 'sea');
    for (const a of grounds) for (const c of grounds) {
      if (a >= c) continue;
      const ha = b.hexes.find((h) => h.id === a)!;
      assert.ok(!hexCornerKeys(ha.q, ha.r).some((v) => hexCornerKeys(...(c.split(',').map(Number) as [number, number])).includes(v)), 'grounds touch');
    }
  }
});

test('FSH-2 grounds get 4 5 6 8 9 10 once each, with 6 and 8 never on a shared corner', () => {
  for (let seed = 1; seed <= 25; seed++) {
    const g = game({}, seed);
    const grounds = info(g).grounds.map((id) => hexOf(g, id));
    assert.deepEqual(grounds.map((h) => h.number).sort((x, y) => x! - y!),[4, 5, 6, 8, 9, 10]);
    const red = grounds.filter((h) => h.number === 6 || h.number === 8);
    assert.ok(!hexCornerKeys(red[0].q, red[0].r).some((v) => hexCornerKeys(red[1].q, red[1].r).includes(v)));
  }
});

test('FSH-3 the lake replaces the desert, has numbers 2 3 11 12, and the robber starts on it', () => {
  const g = game({}, 5);
  assert.equal(g.state.board.hexes.filter((h) => h.terrain === 'desert').length, 0);
  const lake = hexOf(g, info(g).lake!);
  assert.equal(lake.terrain, 'lake');
  assert.deepEqual(info(g).lakeNumbers, [2, 3, 11, 12]);
  assert.equal(g.state.board.robber, lake.id);
});

test('FSH-4 the bag has 30 tokens: 11 ones, 10 twos, 8 threes and the old boot', () => {
  const count = (k: number | string) => info(game()).bag.filter((t) => t === k).length;
  assert.deepEqual([count(1), count(2), count(3), count('boot')], [11, 10, 8, 1]);
});

test('FSH-10/11 a ground pays a settlement 1 draw and a city 2, roller first then clockwise', () => {
  const g = bare();
  const ground = hexOf(g, info(g).grounds[0]);
  const v = coastCorner(g, ground.id);
  g.state.buildings[v] = { kind: 'settlement', owner: 1 };
  g.state.current = 2;
  fx(g).bag = [3, 2, 1, 1, 1, 1];
  const ev = drawn(rollTo(g, ground.number!));
  assert.deepEqual(ev.map((e) => [e.seat, e.token]), [[1, 3]]);
  assert.equal(fx(g).fish[1], 3);
  // Same ground, a city for seat 1 and a settlement for seat 0, rolled by seat 1: seat 1 draws first (twice).
  const g2 = bare();
  const v2 = coastCorner(g2, ground.id);
  const other = g2.state.board.vertices[v2].neighbors.find((n) => g2.state.board.vertices[n].hexes.includes(ground.id) && !g2.state.board.vertices[v2].neighbors.includes(n))
    ?? Object.keys(g2.state.board.vertices).find((k) => k !== v2 && g2.state.board.vertices[k].hexes.includes(ground.id) && !g2.state.board.vertices[v2].neighbors.includes(k))!;
  g2.state.buildings[v2] = { kind: 'city', owner: 1 };
  g2.state.buildings[other] = { kind: 'settlement', owner: 0 };
  g2.state.current = 1;
  fx(g2).bag = [1, 2, 3, 1, 1, 1];
  assert.deepEqual(drawn(rollTo(g2, ground.number!)).map((e) => [e.seat, e.token]), [[1, 1], [1, 2], [0, 3]]);
});

test('FSH-10 the robber on a ground blocks it; the robber on the lake blocks the lake numbers', () => {
  const g = bare();
  const ground = hexOf(g, info(g).grounds[1]);
  g.state.buildings[coastCorner(g, ground.id)] = { kind: 'settlement', owner: 0 };
  g.state.board = { ...g.state.board, robber: ground.id };
  assert.equal(drawn(rollTo(g, ground.number!)).length, 0);

  const g2 = bare();
  const lake = info(g2).lake!;
  g2.state.buildings[Object.entries(g2.state.board.vertices).find(([, v]) => v.hexes.includes(lake))![0]] = { kind: 'settlement', owner: 0 };
  assert.equal(g2.state.board.robber, lake);
  assert.equal(drawn(rollTo(g2, 11)).length, 0);
  const g3 = bare();
  g3.state.buildings[Object.entries(g3.state.board.vertices).find(([, v]) => v.hexes.includes(lake))![0]] = { kind: 'settlement', owner: 0 };
  g3.state.board = { ...g3.state.board, robber: g3.state.board.hexes.find((h) => h.terrain === 'hills')!.id };
  for (const n of [2, 3, 11, 12]) {
    const g4: G = { state: structuredClone(g3.state), log: [...g3.log] };
    assert.equal(drawn(rollTo(g4, n)).length, 1, `lake number ${n}`);
  }
});

test('FSH-12/13 the old boot: drawer takes it and draws again; the bag refills from the discards, never with the boot', () => {
  const g = bare();
  const ground = hexOf(g, info(g).grounds[0]);
  g.state.buildings[coastCorner(g, ground.id)] = { kind: 'settlement', owner: 0 };
  fx(g).boot = 2;
  fx(g).bag = ['boot', 2, 1];
  const ev = drawn(rollTo(g, ground.number!));
  assert.deepEqual(ev.map((e) => e.token), ['boot', 2]);
  assert.equal(fx(g).boot, 0, 'the old holder lost it');
  assert.equal(fx(g).fish[0], 2, 'the boot is not fish');

  const g2 = bare();
  g2.state.buildings[coastCorner(g2, ground.id)] = { kind: 'settlement', owner: 0 };
  fx(g2).bag = [1, 1];
  fx(g2).idx = 2;
  fx(g2).discard = [3, 2, 1, 3];
  fx(g2).boot = 1;
  const ev2 = drawn(rollTo(g2, ground.number!));
  assert.equal(ev2.length, 1);
  assert.deepEqual((ev2[0].bag as unknown[]).slice().sort(), [1, 2, 3, 3]);
  assert.ok(!(ev2[0].bag as unknown[]).includes('boot'));
  assert.equal(fx(g2).discard.length, 1);
  assert.equal(fx(g2).idx, 1);
});

/** `n` distinct real corners far enough apart to hold homes together. */
const spots = (g: G, n: number) => Object.keys(g.state.board.vertices).filter((_, i) => i % 7 === 0).slice(0, n);

test('COMB-2 / FSH-13 the boot holder needs one more point to win', () => {
  const play = (boot: number | null) => {
    const g = bare({ victoryPoints: 3 });
    const [a, b] = spots(g, 2);
    g.state.buildings[a] = { kind: 'city', owner: 0 };
    g.state.buildings[b] = { kind: 'settlement', owner: 0 };
    fx(g).boot = boot;
    // Any command re-checks the win. 3 points is enough without the boot, one short with it.
    run(g, admin, { type: 'admin.forceDice', dice: [1, 1] });
    return g.state.phase;
  };
  assert.equal(play(0), 'main');
  assert.equal(play(null), 'over');
});

test('FSH-14 pass the boot: after rolling, once a turn, only to equal or higher public points', () => {
  const g = bare();
  const [a, b, c] = spots(g, 3);
  g.state.buildings[a] = { kind: 'city', owner: 0 };
  g.state.buildings[b] = { kind: 'settlement', owner: 1 };
  fx(g).boot = 0;
  refused(g, 0, { type: 'fish.passBoot', target: 1 }, /Roll first/);
  rollTo(g, 2);
  refused(g, 0, { type: 'fish.passBoot', target: 0 }, /another player/);
  refused(g, 0, { type: 'fish.passBoot', target: 1 }, /at least as many points/);
  g.state.buildings[c] = { kind: 'city', owner: 1 };
  assert.deepEqual(legalCommands(g.state, 0).filter((x) => x.type === 'fish.passBoot'), [{ type: 'fish.passBoot', target: 1 }]);
  run(g, seat(0), { type: 'fish.passBoot', target: 1 });
  assert.equal(fx(g).boot, 1);
  fx(g).boot = 0;
  refused(g, 0, { type: 'fish.passBoot', target: 1 }, /already gave/);
  run(g, seat(0), { type: 'endTurn' });
  assert.equal(fx(g).passed, false);
});

/** A bare game, current player rolled a dry 2. */
function rich(): G {
  const g = bare();
  rollTo(g, 2);
  assert.equal(g.state.pending.length, 0);
  return g;
}

test('FSH-16 spend 2: send the robber away; the next 7 lets the mover put it on any land tile', () => {
  const g = rich();
  fx(g).fish[0] = 5;
  const ev = run(g, seat(0), { type: 'fish.spend', option: 'robber' });
  assert.deepEqual(ev.map((e) => e.type), ['fish.spent', 'fish.robberSent']);
  assert.equal(g.state.board.robber, '');
  assert.equal(fx(g).fish[0], 3);
  refused(g, 0, { type: 'fish.spend', option: 'robber' }, /already away/);
  run(g, seat(0), { type: 'endTurn' });
  rollTo(g, 7);
  g.state.pending = g.state.pending.filter((p) => p.kind !== 'discard');
  const moves = legalCommands(g.state, g.state.current).filter((c) => c.type === 'moveRobber');
  assert.equal(moves.length, g.state.board.hexes.filter((h) => h.terrain !== 'sea').length, 'every land tile, lake included');
  run(g, seat(g.state.current), moves[0]);
  assert.notEqual(g.state.board.robber, '');
});

test('FSH-16 spend 3: steal one random card; the target must have cards', () => {
  const g = rich();
  fx(g).fish[0] = 3;
  g.state.players[1].hand = { brick: 0, lumber: 0, wool: 0, grain: 0, ore: 0 };
  refused(g, 0, { type: 'fish.spend', option: 'steal', target: 1 }, /has cards/);
  g.state.players[1].hand.ore = 1;
  g.state.bank.ore -= 1;
  run(g, seat(0), { type: 'fish.spend', option: 'steal', target: 1 });
  assert.equal(g.state.players[0].hand.ore, 1);
  assert.equal(g.state.players[1].hand.ore, 0);
  assert.equal(fx(g).fish[0], 0);
  refused(g, 0, { type: 'fish.spend', option: 'steal', target: 1 }, /need 3 fish/);
});

test('FSH-16 spend 4: one resource of your choice, only if the bank has it', () => {
  const g = rich();
  fx(g).fish[0] = 8;
  g.state.bank.grain = 0;
  refused(g, 0, { type: 'fish.spend', option: 'bank', resource: 'grain' }, /none of that/);
  refused(g, 0, { type: 'fish.spend', option: 'bank', resource: 'oil' }, /none of that/);
  const before = g.state.bank.ore;
  run(g, seat(0), { type: 'fish.spend', option: 'bank', resource: 'ore' });
  assert.equal(g.state.bank.ore, before - 1);
  assert.equal(fx(g).fish[0], 4);
});

test('FSH-16 spend 5: a free road through the road-building prompt; illegal with nowhere to build', () => {
  const g = rich();
  fx(g).fish[0] = 5;
  refused(g, 0, { type: 'fish.spend', option: 'road' }, /nowhere/);
  g.state.buildings[spots(g, 1)[0]] = { kind: 'settlement', owner: 0 };
  run(g, seat(0), { type: 'fish.spend', option: 'road' });
  assert.deepEqual(g.state.pending, [{ kind: 'roadBuilding', seat: 0, left: 1 }]);
  const brick = g.state.players[0].hand.brick;
  const road = legalCommands(g.state, 0).find((c) => c.type === 'placeRoad')!;
  run(g, seat(0), road);
  assert.equal(g.state.pending.length, 0);
  assert.equal(Object.keys(g.state.roads).length, 1);
  assert.equal(g.state.players[0].hand.brick, brick, 'free');
});

test('FSH-16 spend 7: a development card from the deck; illegal when the deck is empty', () => {
  const g = rich();
  fx(g).fish[0] = 14;
  const left = () => Object.values(g.state.devDeck).reduce((a, b) => a + b, 0);
  run(g, seat(0), { type: 'fish.spend', option: 'devcard' });
  assert.equal(left(), 24);
  assert.equal(Object.values(g.state.players[0].dev).reduce((a, b) => a + b, 0), 1);
  for (const k of Object.keys(g.state.devDeck)) g.state.devDeck[k as keyof typeof g.state.devDeck] = 0;
  refused(g, 0, { type: 'fish.spend', option: 'devcard' }, /deck is empty/);
});

test('FSH-15/18 fish only on your own turn, after rolling, with nothing pending; never below zero', () => {
  const g = bare();
  fx(g).fish[0] = 9;
  fx(g).fish[1] = 9;
  refused(g, 0, { type: 'fish.spend', option: 'robber' }, /Roll first/);
  rollTo(g, 2);
  refused(g, 1, { type: 'fish.spend', option: 'robber' }, /Not your turn/);
  g.state.pending.push({ kind: 'moveRobber', seat: 0 });
  refused(g, 0, { type: 'fish.spend', option: 'robber' }, /prompt/);
  g.state.pending = [];
  fx(g).fish[0] = 1;
  refused(g, 0, { type: 'fish.spend', option: 'robber' }, /need 2 fish/);
  refused(g, 0, { type: 'fish.spend', option: 'nonsense' }, /Pick something/);
});

test('FSH-17 the optional cap trims fish above it at the end of your turn', () => {
  const g = bare({ options: { 'fish.cap': 4 } });
  fx(g).fish[0] = 9;
  rollTo(g, 2);
  run(g, seat(0), { type: 'endTurn' });
  assert.equal(fx(g).fish[0], 4);
  const g2 = bare();
  fx(g2).fish[0] = 9;
  rollTo(g2, 2);
  run(g2, seat(0), { type: 'endTurn' });
  assert.equal(fx(g2).fish[0], 9, 'no cap by default');
});

test('fuzz: random play keeps the token bag whole, fish never negative, and replays identically', () => {
  for (let seed = 1; seed <= 6; seed++) {
    const rng = makeRng(seed);
    const g = game({ modules: ['fish'] }, seed);
    for (let i = 0; i < 700 && g.state.phase !== 'over'; i++) {
      const who = g.state.pending[0]?.seat ?? g.state.current;
      const legal = legalCommands(g.state, who);
      const mine = legal.filter((c) => c.type.startsWith('fish.'));
      const cmd = mine.length && rng() < 0.4 ? mine[Math.floor(rng() * mine.length)] : legal[Math.floor(rng() * legal.length)];
      run(g, seat(who), cmd);
      assert.equal(fish.check!(g.state), null);
    }
    assert.deepEqual(replay(g.log), g.state);
  }
});
