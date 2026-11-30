// Keeps & Raiders unit tests. Test names cite rule ids from docs/EXPANSIONS.md.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  apply, createGameEvent, decide, discardLimit, legalCommands, makeRng, production, tradeRatio, victoryPoints,
  type Command, type GameState, type ModuleId,
} from '../../index.ts';
import { ks } from './state.ts';

export function game(opts: { players?: number; seed?: number; modules?: ModuleId[] } = {}): GameState {
  let s = apply(null, createGameEvent({ players: Array.from({ length: opts.players ?? 3 }, (_, i) => ({ name: `P${i}` })), seed: opts.seed ?? 1, rules: { modules: ['knights', ...(opts.modules ?? [])] } }));
  while (s.phase === 'setup') s = run(s, s.current, legalCommands(s, s.current)[0]);
  return s;
}

export function run(s: GameState, seat: number, cmd: Command, seed = 1): GameState {
  const r = decide(s, { kind: 'seat', seat }, cmd, makeRng(seed));
  if (!r.ok) throw new Error(r.error);
  return r.events.reduce(apply, s);
}

export function refuse(s: GameState, seat: number, cmd: Command): string {
  const r = decide(s, { kind: 'seat', seat }, cmd, makeRng(1));
  assert.equal(r.ok, false, `expected ${cmd.type} to be refused`);
  return r.ok ? '' : r.error;
}

/** Ready for seat 0 to act after rolling, with this hand (rest zero). */
export function ready(s: GameState, hand: Record<string, number> = {}, seat = 0): GameState {
  s = structuredClone(s);
  s.current = seat;
  s.hasRolled = true;
  s.pending = [];
  for (const k of Object.keys(s.players[seat].hand)) s.players[seat].hand[k] = hand[k] ?? 0;
  return s;
}

/** A home of `seat` (first found). */
export const homeOf = (s: GameState, seat: number, kind = 'settlement') => Object.entries(s.buildings).find(([, b]) => b.owner === seat && b.kind === kind)?.[0];

/** Turn one of seat's settlements into a city (test shortcut). */
export function cityFor(s: GameState, seat: number): string {
  const v = homeOf(s, seat)!;
  s.buildings[v] = { kind: 'city', owner: seat };
  return v;
}

const cornerOn = (s: GameState, terrain: string) => {
  const hex = s.board.hexes.find((h) => h.terrain === terrain && h.number && h.id !== s.board.robber)!;
  const v = Object.keys(s.board.vertices).find((x) => s.board.vertices[x].hexes.includes(hex.id))!;
  return { hex, v };
};

test('KNT-11 a city on forest makes lumber + paper; on hills 2 brick; a settlement 1', () => {
  const s = structuredClone(game());
  s.buildings = {};
  const f = cornerOn(s, 'forest');
  s.buildings[f.v] = { kind: 'city', owner: 0 };
  assert.deepEqual(production(s, f.hex.number!)[0], { lumber: 1, paper: 1 });
  s.buildings[f.v] = { kind: 'settlement', owner: 0 };
  assert.deepEqual(production(s, f.hex.number!)[0], { lumber: 1 });
  s.buildings = {};
  const h = cornerOn(s, 'hills');
  s.buildings[h.v] = { kind: 'city', owner: 1 };
  assert.equal(production(s, h.hex.number!)[1].brick, 2);
});

test('KNT-12 commodity shortage is per kind; the resource half is still paid', () => {
  const s = structuredClone(game());
  s.buildings = {};
  const f = cornerOn(s, 'forest');
  s.buildings[f.v] = { kind: 'city', owner: 0 };
  const other = Object.keys(s.board.vertices).find((x) => x !== f.v && s.board.vertices[x].hexes.includes(f.hex.id) && !s.board.vertices[f.v].neighbors.includes(x))!;
  s.buildings[other] = { kind: 'city', owner: 1 };
  s.bank.paper = 1;
  const owed = production(s, f.hex.number!);
  assert.equal(owed[0].paper, 0);
  assert.equal(owed[1].paper, 0);
  assert.equal(owed[0].lumber, 1);
});

test('KNT-1 development cards are refused', () => {
  const s = ready(game(), { wool: 1, grain: 1, ore: 1 });
  assert.match(refuse(s, 0, { type: 'buyDevCard' }), /no development cards/);
  assert.ok(!legalCommands(s, 0).some((c) => c.type === 'buyDevCard'));
});

test('KNT-15/KNT-14 walls: 2 brick, own cities only, max 3; +2 hand limit each', () => {
  let s = ready(game(), { brick: 8 });
  const city = cityFor(s, 0);
  refuse(s, 0, { type: 'knights.buildWall', vertex: homeOf(s, 0)! });
  assert.equal(discardLimit(s, 0), 7);
  s = run(s, 0, { type: 'knights.buildWall', vertex: city });
  assert.equal(s.players[0].hand.brick, 6);
  assert.equal(discardLimit(s, 0), 9);
  refuse(s, 0, { type: 'knights.buildWall', vertex: city });
  // KNT-16: reducing the city removes the wall.
  s = structuredClone(s);
  s.buildings[city] = { kind: 'settlement', owner: 0 };
  s = run(s, 0, { type: 'endTurn' });
  assert.equal(ks(s).walls[city], undefined);
});

test('KNT-17/KNT-18 improvements cost level+1 commodities, need a city, stop at 5', () => {
  let s = ready(game(), { cloth: 20 });
  assert.match(refuse(s, 0, { type: 'knights.improve', track: 'trade' }), /need a city/);
  cityFor(s, 0);
  for (let lvl = 1; lvl <= 5; lvl++) {
    const before = s.players[0].hand.cloth;
    s = run(s, 0, { type: 'knights.improve', track: 'trade' });
    assert.equal(before - s.players[0].hand.cloth, lvl);
    assert.equal(ks(s).levels[0].trade, lvl);
  }
  refuse(s, 0, { type: 'knights.improve', track: 'trade' });
});

test('KNT-13/KNT-21 commodities trade 4:1 even at a 3:1 harbor, 2:1 with the trading house', () => {
  const s = ready(game());
  const port = s.board.ports.find((p) => p.kind === 'any')!;
  s.buildings[s.board.edges[port.edge].vertices[0]] = { kind: 'settlement', owner: 0 };
  assert.equal(tradeRatio(s, 0, 'paper'), 4);
  assert.equal(tradeRatio(s, 0, 'brick'), 3);
  ks(s).levels[0].trade = 3;
  assert.equal(tradeRatio(s, 0, 'cloth'), 2);
});

test('KNT-23 level 4 claims the metropolis (+2 VP); with two cities the player picks', () => {
  let s = ready(game(), { coin: 20 });
  const a = cityFor(s, 0);
  const b = cityFor(s, 0);
  const vp = victoryPoints(s, 0);
  for (let i = 0; i < 4; i++) s = run(s, 0, { type: 'knights.improve', track: 'politics' });
  assert.equal(victoryPoints(s, 0), vp + 2);
  assert.equal(s.pending[0]?.kind, 'knights.metroPlace');
  assert.deepEqual(legalCommands(s, 0).map((c) => (c as any).vertex).sort(), [a, b].sort());
  s = run(s, 0, { type: 'knights.metroPlace', vertex: b });
  assert.equal(ks(s).metro.politics?.vertex, b);
  assert.equal(s.pending.length, 0);
});

test('KNT-23 a claim waits until the player has a free city', () => {
  let s = ready(game(), { coin: 20, paper: 20 });
  const a = cityFor(s, 0);
  for (let i = 0; i < 4; i++) s = run(s, 0, { type: 'knights.improve', track: 'politics' });
  assert.equal(ks(s).metro.politics?.vertex, a);
  for (let i = 0; i < 4; i++) s = run(s, 0, { type: 'knights.improve', track: 'science' });
  assert.equal(ks(s).metro.science, null); // only city already has a metropolis
  s.players[0].hand.grain = 2;
  s.players[0].hand.ore = 3;
  s = run(s, 0, { type: 'placeCity', vertex: homeOf(s, 0)! });
  assert.ok(ks(s).metro.science?.vertex);
});

test('KNT-24 level 5 takes a metropolis held at level 4; a holder at 5 keeps it', () => {
  let s = ready(game(), { cloth: 20 });
  cityFor(s, 0);
  for (let i = 0; i < 4; i++) s = run(s, 0, { type: 'knights.improve', track: 'trade' });
  assert.equal(ks(s).metro.trade?.seat, 0);
  s = ready(s, { cloth: 20 }, 1);
  cityFor(s, 1);
  for (let i = 0; i < 4; i++) s = run(s, 1, { type: 'knights.improve', track: 'trade' });
  assert.equal(ks(s).metro.trade?.seat, 0, 'first to 4 keeps it');
  s = run(s, 1, { type: 'knights.improve', track: 'trade' });
  assert.equal(ks(s).metro.trade?.seat, 1);
  s = ready(s, { cloth: 20 }, 0);
  s = run(s, 0, { type: 'knights.improve', track: 'trade' });
  assert.equal(ks(s).metro.trade?.seat, 1, 'holder at 5 keeps it');
});

// ---- event die and raiders ----

/** Roll for the current player with fixed number dice; the event die comes from the seed. Returns the state and the face. */
function rollWith(s: GameState, white: [number, number], face: string): GameState {
  s = structuredClone(s);
  s.hasRolled = false;
  s.pending = [];
  s.forcedDice = white;
  for (let seed = 1; seed < 500; seed++) {
    const r = decide(s, { kind: 'seat', seat: s.current }, { type: 'roll' }, makeRng(seed));
    if (!r.ok) throw new Error(r.error);
    const rolled = r.events[0] as any;
    if (rolled.dice.extra.event === face) return r.events.reduce(apply, s);
  }
  throw new Error('face never came up');
}

test('KNT-41 every roll carries a red die (second number die) and an event die', () => {
  const s = rollWith(game(), [2, 5], 'trade');
  assert.equal(s.dice!.extra!.red, 5);
  assert.equal(s.dice!.extra!.event, 'trade');
});

test('KNT-40 before the first attack a 7 makes players discard but nobody moves the robber', () => {
  let s = game();
  s = structuredClone(s);
  for (const k of Object.keys(s.players[1].hand)) s.players[1].hand[k] = 0;
  s.players[1].hand.brick = 9;
  s = rollWith(s, [3, 4], 'trade');
  assert.deepEqual(s.pending.map((p) => p.kind), ['discard']);
  assert.ok(!legalCommands(s, 0).some((c) => c.type === 'knights.chaseRobber'));
});

test('KNT-43 raider faces step the track; the 7th attacks and resets it', () => {
  let s = game();
  s = structuredClone(s);
  ks(s).raider = 5;
  s = rollWith(s, [1, 2], 'raider');
  assert.equal(ks(s).raider, 6);
  s = rollWith(s, [1, 2], 'raider');
  assert.equal(ks(s).raider, 0);
  assert.equal(ks(s).robberActive, true, 'KNT-45: robber wakes after the attack');
});

test('KNT-45 defended: strongest defender gets a point; ties pick a progress card; knights rest after', () => {
  let s = structuredClone(game());
  ks(s).raider = 6;
  ks(s).knights = { a: { owner: 0, level: 3, active: true, fresh: false }, b: { owner: 1, level: 1, active: true, fresh: false } };
  const vp = victoryPoints(s, 0);
  let t = rollWith(s, [1, 2], 'raider');
  assert.equal(ks(t).defender[0], 1);
  assert.equal(victoryPoints(t, 0), vp + 1);
  assert.ok(Object.values(ks(t).knights).every((k) => !k.active));
  ks(s).knights.b.level = 3;
  t = rollWith(s, [1, 2], 'raider');
  assert.deepEqual(t.pending.map((p) => [p.kind, p.seat]), [['knights.defenderPick', 0], ['knights.defenderPick', 1]]);
  t = run(t, 0, { type: 'knights.defenderPick', track: 'science' });
  assert.equal(ks(t).hands[0].length + ks(t).vpCards[0].length, 1);
});

test('KNT-45 raided: lowest defender among city owners loses a city (owner picks), wall goes too; metropolis cities are safe', () => {
  let s = structuredClone(game());
  ks(s).raider = 6;
  const a = cityFor(s, 0);
  const b = cityFor(s, 0);
  cityFor(s, 1);
  ks(s).walls[a] = 0;
  ks(s).knights = { x: { owner: 1, level: 1, active: true, fresh: false } };
  let t = rollWith(s, [1, 2], 'raider');
  assert.deepEqual(t.pending.map((p) => [p.kind, p.seat]), [['knights.loseCity', 0]]);
  t = run(t, 0, { type: 'knights.loseCity', vertex: a });
  assert.equal(t.buildings[a].kind, 'settlement');
  assert.equal(ks(t).walls[a], undefined);
  // A metropolis city cannot be taken: seat 0's only other city holds one, so nobody else qualifies but seat 1.
  ks(s).metro.trade = { seat: 0, vertex: b };
  ks(s).levels[0].trade = 4;
  ks(s).metro.science = { seat: 0, vertex: a };
  ks(s).levels[0].science = 4;
  t = rollWith(s, [1, 2], 'raider');
  assert.equal(Object.values(t.buildings).filter((x) => x.owner === 1 && x.kind === 'city').length, 0, 'seat 1 was the only raidable owner');
});

test('KNT-46 gate draw needs level >= 1 and red die <= level + 1, roller first', () => {
  for (let lvl = 0; lvl <= 5; lvl++) {
    for (let red = 1; red <= 6; red++) {
      let s = structuredClone(game());
      ks(s).levels[0].politics = lvl;
      s = rollWith(s, [1, red], 'politics');
      const drew = ks(s).hands[0].length + ks(s).vpCards[0].length;
      assert.equal(drew, lvl >= 1 && red <= lvl + 1 ? 1 : 0, `level ${lvl} red ${red}`);
    }
  }
});

test('KNT-47 more than 4 progress cards: discard one to the bottom of its deck', () => {
  let s = structuredClone(game());
  ks(s).hands[0] = ['crane', 'crane', 'engineer', 'inventor'];
  ks(s).decks.science = ['irrigation', ...ks(s).decks.science.filter((c) => c !== 'irrigation')];
  ks(s).levels[0].science = 5;
  s = rollWith(s, [1, 1], 'science');
  assert.equal(s.pending[0].kind, 'knights.progressDiscard');
  s = run(s, 0, { type: 'knights.progressDiscard', card: 'crane' });
  assert.equal(ks(s).hands[0].length, 4);
  assert.equal(ks(s).decks.science.at(-1), 'crane');
  assert.ok(!s.pending.some((p) => p.kind === 'knights.progressDiscard'));
});

test('KNT-22 aqueduct: a non-7 roll that gives you nothing lets you take 1 resource', () => {
  let s = structuredClone(game());
  s.buildings = {};
  ks(s).levels[1].science = 3;
  s = rollWith(s, [1, 2], 'trade');
  assert.ok(s.pending.some((p) => p.kind === 'knights.aqueductPick' && p.seat === 1));
  const before = s.players[1].hand.ore;
  s = run(s, 1, { type: 'knights.aqueductPick', resource: 'ore' });
  assert.equal(s.players[1].hand.ore, before + 1);
});

// ---- knights ----

/** Give seat a straight road path from its first settlement: returns the corners along it (not the home). */
export function roadPath(s: GameState, seat: number, len: number): string[] {
  let v = homeOf(s, seat)!;
  const out: string[] = [];
  const seen = new Set([v]);
  for (let i = 0; i < len; i++) {
    const e = s.board.vertices[v].edges.find((x) => {
      const n = s.board.edges[x].vertices.find((y) => y !== v)!;
      return !seen.has(n) && !s.buildings[n] && !s.board.vertices[n].neighbors.some((m) => s.buildings[m] && m !== v) && (s.roads[x] === undefined || s.roads[x] === seat);
    })!;
    s.roads[e] = seat;
    v = s.board.edges[e].vertices.find((y) => y !== v)!;
    seen.add(v);
    out.push(v);
  }
  return out;
}

test('KNT-30/KNT-31/KNT-32 build, promote, activate: costs and limits; mighty needs the fortress', () => {
  let s = ready(game(), { wool: 9, ore: 9, grain: 3 });
  const path = roadPath(s, 0, 4);
  s = run(s, 0, { type: 'knights.buildKnight', vertex: path[1] });
  assert.deepEqual(ks(s).knights[path[1]], { owner: 0, level: 1, active: false, fresh: true });
  assert.equal(s.players[0].hand.wool, 8);
  s = run(s, 0, { type: 'knights.buildKnight', vertex: path[3] });
  refuse(s, 0, { type: 'knights.buildKnight', vertex: path[2] }); // only 2 basic knights
  s = run(s, 0, { type: 'knights.promote', vertex: path[1] });
  assert.equal(ks(s).knights[path[1]].level, 2);
  assert.match(refuse(s, 0, { type: 'knights.promote', vertex: path[1] }), /fortress/);
  ks(s).levels[0].politics = 3;
  s = run(s, 0, { type: 'knights.promote', vertex: path[1] });
  assert.equal(ks(s).knights[path[1]].level, 3);
  s = run(s, 0, { type: 'knights.activate', vertex: path[1] });
  assert.equal(ks(s).knights[path[1]].active, true);
  assert.equal(s.players[0].hand.grain, 2);
  refuse(s, 0, { type: 'knights.activate', vertex: path[1] });
});

test('KNT-35/KNT-36 a knight acts only when active and not new this turn; moves along own roads', () => {
  let s = ready(game(), { wool: 1, ore: 1, grain: 1 });
  const path = roadPath(s, 0, 4);
  s = run(s, 0, { type: 'knights.buildKnight', vertex: path[0] });
  s = run(s, 0, { type: 'knights.activate', vertex: path[0] });
  assert.match(refuse(s, 0, { type: 'knights.moveKnight', from: path[0], vertex: path[3] }), /not ready/);
  s = ready(run(s, 0, { type: 'endTurn' }), {}, 0);
  s = run(s, 0, { type: 'knights.moveKnight', from: path[0], vertex: path[3] });
  assert.equal(ks(s).knights[path[3]].active, false);
  assert.equal(ks(s).knights[path[0]], undefined);
});

test('KNT-36/KNT-37 paths stop at knights; displace needs a weaker knight, which retreats or leaves', () => {
  let s = ready(game());
  const path = roadPath(s, 0, 4);
  ks(s).knights[path[0]] = { owner: 0, level: 2, active: true, fresh: false };
  ks(s).knights[path[2]] = { owner: 1, level: 1, active: false, fresh: false };
  const reach = legalCommands(s, 0).filter((c) => c.type === 'knights.moveKnight').map((c) => (c as any).vertex);
  assert.ok(reach.includes(path[1]) && !reach.includes(path[3]));
  s = run(s, 0, { type: 'knights.displace', from: path[0], vertex: path[2] });
  assert.equal(ks(s).knights[path[2]].owner, 0);
  assert.ok(!Object.values(ks(s).knights).some((k) => k.owner === 1), 'no road of seat 1 there: removed');
  s = ready(s);
  ks(s).knights[path[2]] = { owner: 0, level: 1, active: true, fresh: false };
  ks(s).knights[path[3]] = { owner: 1, level: 1, active: false, fresh: false };
  refuse(s, 0, { type: 'knights.displace', from: path[2], vertex: path[3] }); // equal level
});

test('KNT-33 an opponent knight blocks roads through its corner and stops settling there', () => {
  const s = ready(game(), { brick: 5, lumber: 5, wool: 1, grain: 1 });
  const path = roadPath(s, 0, 3);
  const end = path[2];
  const lonely = (n: string) => !s.buildings[n] && !s.board.vertices[n].edges.some((x) => s.roads[x] === 0);
  const beyond = s.board.vertices[end].edges.filter((e) => !s.roads[e] && lonely(s.board.edges[e].vertices.find((y) => y !== end)!));
  assert.ok(legalCommands(s, 0).some((c) => c.type === 'placeRoad' && beyond.includes((c as any).edge)));
  ks(s).knights[end] = { owner: 1, level: 1, active: false, fresh: false };
  assert.ok(!legalCommands(s, 0).some((c) => c.type === 'placeRoad' && beyond.includes((c as any).edge)));
  assert.match(refuse(s, 0, { type: 'placeSettlement', vertex: end }), /knight/);
});
