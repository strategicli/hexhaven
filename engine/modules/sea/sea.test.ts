// Open Seas tests. Test names cite rule ids from docs/EXPANSIONS.md (SEA-n, SCN-n).
// Most tests build a tiny hand-drawn board so every spot is known.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  activeModules,
  apply,
  boardFromScenario,
  cardKinds,
  createGameEvent,
  DEFAULT_RULES,
  decide,
  edgeKey,
  hexCornerKeys,
  legalCommands,
  longestRoadLength,
  makeRng,
  replay,
  SCENARIOS,
  victoryPoints,
  type Command as BaseCommand,
  type GameEvent as BaseEvent,
  type DecideResult,
  type GameState,
  type Scenario,
} from '../../index.ts';
import { generateIslandMap, seaBoardError } from './generator.ts';
import { edgeHexes, islandsOf, seaOf } from './geometry.ts';
import { moveTargets, movable, shipSpots } from './ships.ts';

// Module events and commands carry loose fields; the tests read them by name.
type Command = BaseCommand & Record<string, any>;
type GameEvent = BaseEvent & Record<string, any>;
const evs = (r: DecideResult): GameEvent[] => (r.ok ? r.events : []) as GameEvent[];

const seat = (n: number) => ({ kind: 'seat', seat: n }) as const;

// ---- a tiny test board ------------------------------------------------------
//   Home island: (0,0) hills, (1,0) forest, (0,1) fields.   Far island: (3,0) gold (number 8).
//   Everything touching land is sea, except `fog` tiles.

interface Tile { q: number; r: number; terrain: string; number?: number | null }
const HOME: Tile[] = [{ q: 0, r: 0, terrain: 'hills', number: 5 }, { q: 1, r: 0, terrain: 'forest', number: 9 }, { q: 0, r: 1, terrain: 'fields', number: 10 }];
const FAR: Tile[] = [{ q: 3, r: 0, terrain: 'gold', number: 8 }];
const NB = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];

function game(opts: { fog?: { tiles: [number, number][]; stack: { terrain: string; number: number | null }[] }; players?: number; bonus?: number; pirate?: string } = {}): GameState {
  const land = [...HOME, ...FAR];
  const have = new Set(land.map((t) => `${t.q},${t.r}`));
  const fog = new Set((opts.fog?.tiles ?? []).map(([q, r]) => `${q},${r}`));
  const hexes: Tile[] = [...land];
  for (const t of land) for (const [dq, dr] of NB) {
    const id = `${t.q + dq},${t.r + dr}`;
    if (!have.has(id)) {
      have.add(id);
      hexes.push({ q: t.q + dq, r: t.r + dr, terrain: fog.has(id) ? 'fog' : 'sea' });
    }
  }
  for (const f of fog) if (!have.has(f)) { const [q, r] = f.split(',').map(Number); hexes.push({ q, r, terrain: 'fog' }); have.add(f); }
  const sc: Scenario = {
    id: 't', name: 't', hexes: hexes.map((h) => ({ ...h, number: h.number ?? null })) as Scenario['hexes'], ports: [],
    ext: { sea: { homeHexes: HOME.map((t) => `${t.q},${t.r}`), islandBonus: opts.bonus ?? 1, pirate: opts.pirate ?? '4,-1', ...(opts.fog ? { fog: { hexes: [...fog], stack: opts.fog.stack } } : {}) } },
  };
  const names = ['A', 'B', 'C', 'D'].slice(0, opts.players ?? 3);
  const ev = { type: 'gameCreated', board: boardFromScenario(sc), players: names.map((name, i) => ({ seat: i, name, color: '#000' })), rules: { ...DEFAULT_RULES, modules: ['sea'], options: { 'sea.fog': !!opts.fog } } } as GameEvent;
  return apply(null, ev);
}

/** Skip setup: it is seat 0's turn, dice rolled, nothing pending, everyone rich. */
function main(s: GameState): GameState {
  s.phase = 'main';
  s.setup = null;
  s.current = 0;
  s.turn = 1;
  s.hasRolled = true;
  for (const p of s.players) for (const r of ['brick', 'lumber', 'wool', 'grain', 'ore']) { p.hand[r] = 2; s.bank[r] -= 2; }
  return s;
}

const corners = (q: number, r: number) => hexCornerKeys(q, r);
const ring = (q: number, r: number) => { const c = corners(q, r); return c.map((_, i) => edgeKey(c[i], c[(i + 1) % 6])); };
const verts = (s: GameState, e: string) => s.board.edges[e].vertices;
const ship = (s: GameState, e: string, who = 0) => { seaOf(s).ships[e] = who; };
const home = (s: GameState, v: string, who = 0, kind: 'settlement' | 'city' = 'settlement') => { s.buildings[v] = { kind, owner: who }; };
const run = (s: GameState, who: number, c: Command, rng = makeRng(1)) => decide(s, seat(who), c, rng);
const applyAll = (s: GameState, events: GameEvent[]) => events.reduce(apply, s);
const sea = (s: GameState, id: string) => s.board.hexes.find((h) => h.id === id)!.terrain === 'sea';

/** The four coastal sides of the hills tile in a row: P0 - e1 - P1 - e2 - P2 - e3 - P3 - e4 - P4. */
function chain(s: GameState): { e: string[]; p: string[] } {
  const r = ring(0, 0);
  const coastal = r.map((e) => edgeHexes(s.board, e).some((h) => sea(s, h)));
  const start = coastal.findIndex((c, i) => c && !coastal[(i + 5) % 6]);
  const e = [0, 1, 2, 3].map((k) => r[(start + k) % 6]);
  const p = [verts(s, e[0]).find((v) => !verts(s, e[1]).includes(v))!];
  for (let k = 0; k < 4; k++) p.push(verts(s, e[k]).find((v) => v !== p[k])!);
  return { e, p };
}

// ---- ships: where they stand ------------------------------------------------

test('SEA-12: a ship needs a side that touches sea; a side between two land tiles is refused', () => {
  const s = main(game());
  const [inland] = Object.keys(s.board.edges).filter((e) => edgeHexes(s.board, e).length === 2 && edgeHexes(s.board, e).every((h) => !sea(s, h)));
  const v = verts(s, inland)[0];
  home(s, v);
  assert.equal(run(s, 0, { type: 'sea.buildShip', edge: inland }).ok, false);
  const coastal = s.board.vertices[v].edges.find((e) => e !== inland && edgeHexes(s.board, e).some((h) => sea(s, h)))!;
  assert.equal(run(s, 0, { type: 'sea.buildShip', edge: coastal }).ok, true);
});

test('SEA-13: a ship must join an own ship or an own home; SEA-14: road and ship meet only at an own home', () => {
  const s = main(game());
  const { e, p } = chain(s);
  assert.equal(run(s, 0, { type: 'sea.buildShip', edge: e[1] }).ok, false, 'no home, no ship: nothing to join');
  home(s, p[0]);
  assert.equal(run(s, 0, { type: 'sea.buildShip', edge: e[0] }).ok, true, 'a ship may start at a coastal home');
  assert.equal(run(s, 0, { type: 'sea.buildShip', edge: e[1] }).ok, false, 'one side away from the home is not connected');
  // A road ends at P1 (empty): a ship may not continue it.
  s.roads[e[0]] = 0;
  assert.equal(run(s, 0, { type: 'sea.buildShip', edge: e[1] }).ok, false, 'road end at an empty corner');
  // With an own home on P1 the same ship is fine.
  home(s, p[1]);
  assert.equal(run(s, 0, { type: 'sea.buildShip', edge: e[1] }).ok, true);
});

test('SEA-11/SEA-15: a side holds one piece; an opponent home blocks the corner', () => {
  const s = main(game());
  const { e, p } = chain(s);
  home(s, p[0]);
  ship(s, e[0]);
  assert.equal(run(s, 0, { type: 'sea.buildShip', edge: e[0] }).ok, false, 'already a ship there');
  assert.equal(run(s, 0, { type: 'placeRoad', edge: e[0] }).ok, false, 'a road cannot take a ship side');
  // Opponent home on P1 blocks the ship from continuing through it.
  home(s, p[1], 1);
  assert.equal(run(s, 0, { type: 'sea.buildShip', edge: e[1] }).ok, false);
});

test('SEA-10: a ship costs 1 lumber and 1 wool and ends up in the sea state', () => {
  const s = main(game());
  const { e, p } = chain(s);
  home(s, p[0]);
  const res = run(s, 0, { type: 'sea.buildShip', edge: e[0] });
  assert.ok(res.ok);
  const t = applyAll(s, evs(res));
  assert.equal(t.players[0].hand.lumber, 1);
  assert.equal(t.players[0].hand.wool, 1);
  assert.equal(seaOf(t).ships[e[0]], 0);
  s.players[0].hand.wool = 0;
  assert.equal(run(s, 0, { type: 'sea.buildShip', edge: e[0] }).ok, false);
});

test('SEA-19: the longest route counts ships and roads through an own home, not through an empty corner', () => {
  const s = main(game());
  const { e, p } = chain(s);
  s.roads[e[0]] = 0;
  s.roads[e[1]] = 0;
  ship(s, e[2]);
  ship(s, e[3]);
  assert.equal(longestRoadLength(s, 0), 2, 'road meets ship at an empty corner: the route stops');
  home(s, p[2]);
  assert.equal(longestRoadLength(s, 0), 4, 'an own home lets the route switch');
  home(s, p[2], 1);
  assert.equal(longestRoadLength(s, 0), 2, 'an opponent home cuts it');
});

test('SEA-17: a ship makes a settlement site reachable', () => {
  const s = main(game());
  const { e, p } = chain(s);
  home(s, p[0]);
  ship(s, e[0]);
  ship(s, e[1]);
  const t = legalCommands(s, 0).filter((c) => c.type === 'placeSettlement').map((c) => c.vertex);
  assert.ok(t.includes(p[2]), 'the ship tip is a legal settlement site');
});

// ---- moving ships -----------------------------------------------------------

/** A two-ship route from a home at P0; the tip ship is e[1]. */
function route(): { s: GameState; e: string[]; p: string[] } {
  const s = main(game());
  const { e, p } = chain(s);
  home(s, p[0]);
  ship(s, e[0]);
  ship(s, e[1]);
  return { s, e, p };
}

test('SEA-20/21: the ship at the tip of an open route may move; one in the middle may not', () => {
  const { s, e } = route();
  assert.equal(movable(s, 0, e[1]), true);
  assert.equal(movable(s, 0, e[0]), false);
  const to = moveTargets(s, 0, e[1])[0];
  assert.ok(to, 'a new side exists');
  const res = run(s, 0, { type: 'sea.moveShip', from: e[1], edge: to });
  assert.ok(res.ok);
  const t = applyAll(s, evs(res));
  assert.equal(seaOf(t).ships[to], 0);
  assert.equal(seaOf(t).ships[e[1]], undefined);
  assert.equal(run(s, 0, { type: 'sea.moveShip', from: e[0], edge: to }).ok, false);
});

test('SEA-21a: only one ship move a turn, and not the turn a ship was built', () => {
  const { s, e } = route();
  seaOf(s).built = [e[1]];
  assert.equal(run(s, 0, { type: 'sea.moveShip', from: e[1], edge: moveTargets(s, 0, e[1])[0] }).ok, false, 'built this turn');
  seaOf(s).built = [];
  const first = run(s, 0, { type: 'sea.moveShip', from: e[1], edge: moveTargets(s, 0, e[1])[0] });
  assert.ok(first.ok);
  const t = applyAll(s, evs(first));
  assert.equal(seaOf(t).moved, true);
  const second = run(t, 0, { type: 'sea.moveShip', from: Object.keys(seaOf(t).ships)[0], edge: Object.keys(t.board.edges)[0] });
  assert.equal(second.ok, false);
  assert.match(second.ok ? '' : second.error, /already moved/);
  // the next turn it works again
  const next = applyAll(t, [{ type: 'turnEnded', seat: 0, next: 1 }, { type: 'turnEnded', seat: 1, next: 2 }, { type: 'turnEnded', seat: 2, next: 0 }]);
  assert.equal(seaOf(next).moved, false);
});

test('SEA-21c: a ship on a route closed between two own homes cannot move', () => {
  const { s, e, p } = route();
  home(s, p[2]);
  assert.equal(movable(s, 0, e[1]), false);
});

test('SEA-21d: a ship beside the pirate cannot move; SEA-16/22: nor can one be built there', () => {
  const { s, e } = route();
  const beside = edgeHexes(s.board, e[1]).find((h) => sea(s, h))!;
  seaOf(s).pirate = beside;
  assert.equal(movable(s, 0, e[1]), false);
  const other = main(game());
  const c = chain(other);
  home(other, c.p[0]);
  const near = edgeHexes(other.board, c.e[0]).find((h) => sea(other, h))!;
  assert.ok(shipSpots(other, 0).includes(c.e[0]));
  seaOf(other).pirate = near;
  assert.equal(shipSpots(other, 0).includes(c.e[0]), false, 'the pirate blocks the sides of its tile');
  assert.equal(run(other, 0, { type: 'sea.buildShip', edge: c.e[0] }).ok, false);
});

// ---- pirate and robber ------------------------------------------------------

test('SEA-23: the robber cannot go to sea, the pirate cannot go on land', () => {
  const s = main(game());
  s.pending.push({ kind: 'moveRobber', seat: 0 });
  assert.equal(run(s, 0, { type: 'moveRobber', hex: '4,-1' }).ok, false);
  assert.equal(run(s, 0, { type: 'sea.movePirate', hex: '1,0' }).ok, false);
  assert.equal(run(s, 0, { type: 'moveRobber', hex: '1,0' }).ok, true);
  const sea2 = s.board.hexes.find((h) => h.terrain === 'sea' && h.id !== seaOf(s).pirate)!.id;
  assert.equal(run(s, 0, { type: 'sea.movePirate', hex: sea2 }).ok, true);
  // legal moves never offer the wrong kind
  const legal = legalCommands(s, 0) as Command[];
  assert.ok(legal.filter((c) => c.type === 'moveRobber').every((c) => !sea(s, c.hex as string)));
  assert.ok(legal.filter((c) => c.type === 'sea.movePirate').every((c) => sea(s, c.hex as string)));
});

test('SEA-24: the pirate may rob only players with a ship beside its new tile', () => {
  const s = main(game());
  const { e } = chain(s);
  ship(s, e[0], 1);
  ship(s, e[3], 2);
  s.pending.push({ kind: 'moveRobber', seat: 0 });
  const target = edgeHexes(s.board, e[0]).find((h) => sea(s, h) && !edgeHexes(s.board, e[3]).includes(h))!;
  const res = run(s, 0, { type: 'sea.movePirate', hex: target });
  assert.ok(res.ok);
  const ev = evs(res).find((x) => x.type === 'sea.pirateMoved')!;
  assert.deepEqual(ev.victims, [1]);
  const t = applyAll(s, evs(res));
  assert.equal(seaOf(t).pirate, target);
  assert.deepEqual(t.pending.map((p) => p.kind), ['steal']);
  assert.equal(run(t, 0, { type: 'steal', victim: 2 }).ok, false);
  assert.equal(run(t, 0, { type: 'steal', victim: 1 }).ok, true);
});

test('SEA-23: a pirate move waits for discards like a robber move', () => {
  const s = main(game());
  s.pending.push({ kind: 'discard', seat: 1, count: 4 }, { kind: 'moveRobber', seat: 0 });
  assert.equal(run(s, 0, { type: 'sea.movePirate', hex: s.board.hexes.find((h) => h.terrain === 'sea' && h.id !== seaOf(s).pirate)!.id }).ok, false);
});

// ---- gold -------------------------------------------------------------------

function goldRoll(s: GameState): GameEvent[] {
  s.hasRolled = false;
  s.forcedDice = [4, 4];
  const res = run(s, 0, { type: 'roll' });
  assert.ok(res.ok);
  return evs(res);
}
const goldVertex = (s: GameState) => corners(3, 0)[0];

test('SEA-26: a city on a rolled gold tile earns 2 picks, a settlement 1, each answered with a resource of choice', () => {
  const s = main(game());
  home(s, goldVertex(s), 1, 'city');
  home(s, corners(3, 0)[3], 2);
  const events = goldRoll(s);
  const due = events.find((e) => e.type === 'sea.goldDue')!;
  assert.deepEqual(due.prompts, [{ seat: 1, count: 2 }, { seat: 2, count: 1 }]);
  let t = applyAll(s, events);
  assert.equal(t.pending.length, 2);
  assert.equal(run(t, 1, { type: 'sea.goldPick', resources: ['ore'] }).ok, false, 'must take exactly the count');
  assert.equal(run(t, 1, { type: 'sea.goldPick', resources: ['ore', 'bogus'] }).ok, false);
  assert.equal(run(t, 0, { type: 'endTurn' }).ok, false, 'the turn waits for the picks');
  const pick = run(t, 1, { type: 'sea.goldPick', resources: ['ore', 'grain'] });
  assert.ok(pick.ok);
  t = applyAll(t, evs(pick));
  assert.equal(t.players[1].hand.ore, 3);
  assert.equal(t.players[1].hand.grain, 3);
  assert.equal(t.pending.length, 1);
  assert.deepEqual((legalCommands(t, 2) as Command[]).filter((c) => c.type === 'sea.goldPick').every((c) => (c.resources as string[]).length === 1), true);
});

test('SEA-25: a robber on the gold tile blocks its picks', () => {
  const s = main(game());
  home(s, goldVertex(s), 1);
  s.board = { ...s.board, robber: '3,0' };
  assert.equal(goldRoll(s).some((e) => e.type === 'sea.goldDue'), false);
});

test('SEA-27: the bank cuts picks to what it holds, earlier seats first', () => {
  const s = main(game());
  home(s, goldVertex(s), 1, 'city');
  home(s, corners(3, 0)[3], 2);
  for (const r of ['brick', 'lumber', 'wool', 'grain']) { s.players[0].hand[r] += s.bank[r]; s.bank[r] = 0; }
  s.bank.ore = 2;
  const events = goldRoll(s);
  const due = events.find((e) => e.type === 'sea.goldDue')!;
  assert.deepEqual(due.prompts, [{ seat: 1, count: 2 }], 'seat 2 gets nothing: the bank ran out');
  const t = applyAll(s, events);
  assert.equal(run(t, 1, { type: 'sea.goldPick', resources: ['brick', 'ore'] }).ok, false, 'brick is gone');
  assert.equal(run(t, 1, { type: 'sea.goldPick', resources: ['ore', 'ore'] }).ok, true);
});

test('SEA-28: a gold tile never pays coins or cards by itself', () => {
  const s = main(game());
  home(s, goldVertex(s), 1);
  const events = goldRoll(s);
  const rolled = events.find((e) => e.type === 'rolled')!;
  assert.deepEqual((rolled.gains as Record<number, unknown>)[1] ?? {}, {});
});

// ---- fog --------------------------------------------------------------------

const FOG_STACK = [{ terrain: 'pasture', number: 4 }, { terrain: 'gold', number: 6 }, { terrain: 'sea', number: null }];

test('SEA-30/31/32/34: a road beside two fog tiles reveals them in tile-id order, popping the stack, with a gift and a gold pick', () => {
  const s = main(game({ fog: { tiles: [[2, -1], [2, 0]], stack: FOG_STACK.slice(0, 2) } }));
  const v = corners(1, 0).find((c) => s.board.vertices[c].hexes.includes('2,0') && s.board.vertices[c].hexes.includes('2,-1'))!;
  home(s, v);
  const road = s.board.vertices[v].edges.find((e) => edgeHexes(s.board, e).includes('1,0') && edgeHexes(s.board, e).some((h) => h.startsWith('2,')))!;
  const res = run(s, 0, { type: 'placeRoad', edge: road });
  assert.ok(res.ok);
  const events = evs(res);
  const reveals = events.filter((e) => e.type === 'sea.fogRevealed');
  assert.deepEqual(reveals.map((e) => e.hex), ['2,-1', '2,0']);
  assert.deepEqual(reveals.map((e) => e.terrain), ['pasture', 'gold']);
  assert.equal(reveals[0].gift, 'wool');
  assert.equal(reveals[1].pick, true);
  const t = applyAll(s, events);
  assert.equal(t.board.hexes.find((h) => h.id === '2,-1')!.terrain, 'pasture');
  assert.equal(t.board.hexes.find((h) => h.id === '2,0')!.number, 6);
  assert.equal(t.players[0].hand.wool, 2 + 1 - 0 - 0, 'gift added (road cost 1 lumber + 1 brick only)');
  assert.deepEqual(t.pending.map((p) => p.kind), ['sea.goldPick']);
  assert.equal(seaOf(t).fogUsed, 2);
  assert.equal(activeModules(t.rules)[0].check?.(t), null);
});

test('SEA-31: ships reveal fog too, and a side touching only fog and land cannot hold a ship', () => {
  const s = main(game({ fog: { tiles: [[3, 1]], stack: [{ terrain: 'hills', number: 3 }] } }));
  const v = corners(3, 0).find((c) => s.board.vertices[c].hexes.includes('3,1') && s.board.vertices[c].hexes.includes('2,1'))!;
  home(s, v);
  const sides = s.board.vertices[v].edges;
  const withSea = sides.find((e) => edgeHexes(s.board, e).some((h) => sea(s, h)) && edgeHexes(s.board, e).includes('3,1'))!;
  const noSea = sides.find((e) => !edgeHexes(s.board, e).some((h) => sea(s, h)))!;
  assert.equal(run(s, 0, { type: 'sea.buildShip', edge: noSea }).ok, false);
  const res = run(s, 0, { type: 'sea.buildShip', edge: withSea });
  assert.ok(res.ok);
  assert.deepEqual(evs(res).filter((e) => e.type === 'sea.fogRevealed').map((e) => e.hex), ['3,1']);
});

test('SEA-30: fog reveals replay identically from the event log', () => {
  const s0 = game({ fog: { tiles: [[2, -1], [2, 0]], stack: FOG_STACK.slice(0, 2) } });
  const log: GameEvent[] = [];
  let s = main(s0);
  const v = corners(1, 0).find((c) => s.board.vertices[c].hexes.includes('2,0') && s.board.vertices[c].hexes.includes('2,-1'))!;
  home(s, v);
  const road = s.board.vertices[v].edges.find((e) => edgeHexes(s.board, e).includes('1,0') && edgeHexes(s.board, e).some((h) => h.startsWith('2,')))!;
  const res = run(s, 0, { type: 'placeRoad', edge: road });
  assert.ok(res.ok);
  s = applyAll(s, evs(res));
  log.push(...evs(res));
  assert.equal(log.filter((e) => e.type === 'sea.fogRevealed').length, 2);
  // Replaying just the new events on the same start gives the same board and state.
  assert.deepEqual(applyAll(main(game({ fog: { tiles: [[2, -1], [2, 0]], stack: FOG_STACK.slice(0, 2) } })), log).board.hexes, s.board.hexes);
});

test('SEA-33: revealed land that touches a home island joins it and is not a bonus island', () => {
  const s = game({ fog: { tiles: [[2, 0]], stack: [{ terrain: 'hills', number: 3 }] } });
  const before = islandsOf(s.board.hexes).list.length;
  const t = apply(s, { type: 'sea.fogRevealed', seat: 0, hex: '2,0', terrain: 'hills', number: 3 });
  const isl = islandsOf(t.board.hexes);
  assert.equal(isl.list.length, before - 1, 'the new tile joins the home island and the far island: they merge');
  assert.equal(new Set(['0,0', '1,0', '2,0', '3,0'].map((id) => isl.of.get(id))).size, 1);
});

// ---- islands ----------------------------------------------------------------

test('SEA-35: the first settlement on a new island takes its bonus; later ones, cities and setup homes do not', () => {
  const s = main(game({ bonus: 2 }));
  const [a, b] = [corners(3, 0)[0], corners(3, 0)[3]];
  s.board.vertices[a].edges.slice(0, 1).forEach((e) => ship(s, e));
  s.board.vertices[b].edges.slice(0, 1).forEach((e) => ship(s, e, 1));
  const claim = run(s, 0, { type: 'placeSettlement', vertex: a });
  assert.ok(claim.ok);
  const t = applyAll(s, evs(claim));
  const ev = evs(claim).find((e) => e.type === 'sea.islandClaimed')!;
  assert.deepEqual(ev.island, ['3,0']);
  assert.equal(ev.vp, 2);
  assert.equal(victoryPoints(t, 0), 1 + 2);
  // a second player settling there gets nothing
  t.current = 1;
  const again = run(t, 1, { type: 'placeSettlement', vertex: b });
  assert.ok(again.ok);
  assert.equal(evs(again).some((e) => e.type === 'sea.islandClaimed'), false);
  // upgrading to a city never claims
  t.current = 0;
  t.players[0].hand.ore = 3;
  t.players[0].hand.grain = 2;
  const city = run(t, 0, { type: 'placeCity', vertex: a });
  assert.ok(city.ok);
  assert.equal(evs(city).some((e) => e.type === 'sea.islandClaimed'), false);
  assert.equal(victoryPoints(applyAll(t, evs(city)), 0), 2 + 2);
});

test('SEA-35: a home island settlement never claims', () => {
  const s = main(game());
  const { e, p } = chain(s);
  home(s, p[0]);
  ship(s, e[0]);
  ship(s, e[1]);
  const res = run(s, 0, { type: 'placeSettlement', vertex: p[2] });
  assert.ok(res.ok);
  assert.equal(evs(res).some((x) => x.type === 'sea.islandClaimed'), false);
});

// ---- setup ------------------------------------------------------------------

function playSetup(scenario: string | undefined, players: number, seed: number, fog = false): GameState {
  const rng = makeRng(seed);
  let s = apply(null, createGameEvent({ players: Array.from({ length: players }, (_, i) => ({ name: `P${i}` })), seed, rules: { modules: ['sea'], ...(scenario ? { scenario } : {}), options: { 'sea.fog': fog } } }));
  let ships = 0;
  while (s.phase === 'setup') {
    const legal = legalCommands(s, s.current);
    assert.ok(legal.length, 'always a legal setup move');
    const pick = legal[Math.floor(rng() * legal.length)];
    if (pick.type === 'sea.buildShip') ships++;
    const res = decide(s, seat(s.current), pick, rng);
    assert.ok(res.ok, JSON.stringify(pick));
    s = evs(res).reduce(apply, s);
  }
  assert.ok(ships >= 0);
  return s;
}

test('SEA-4/6: setup homes stand on home islands; the second road may be a ship; first-round ships are refused', () => {
  let ships = 0;
  for (let seed = 0; seed < 12; seed++) {
    const s = playSetup('sea-first-voyage', 3, seed);
    const home = new Set<string>();
    islandsOf(s.board.hexes).list.forEach((isl) => { if (isl.some((id) => (s.board.ext!.sea.homeHexes as string[]).includes(id))) isl.forEach((id) => home.add(id)); });
    for (const v of Object.keys(s.buildings)) assert.ok(s.board.vertices[v].hexes.some((h) => home.has(h)), 'setup home on a home island');
    ships += Object.keys(seaOf(s).ships).length;
    assert.equal(s.phase, 'main');
  }
  assert.ok(ships > 0, 'some random setups use a ship');
  const fresh = apply(null, createGameEvent({ players: [{ name: 'a' }, { name: 'b' }, { name: 'c' }], seed: 3, rules: { modules: ['sea'], scenario: 'sea-first-voyage' } }));
  const first = legalCommands(fresh, 0)[0];
  const afterSettle = apply(fresh, (decide(fresh, seat(0), first) as { ok: true; events: GameEvent[] }).events[0]);
  assert.equal(legalCommands(afterSettle, 0).some((c) => c.type === 'sea.buildShip'), false, 'round 1 has no ship option');
  assert.equal(decide(afterSettle, seat(0), { type: 'sea.buildShip', edge: Object.keys(afterSettle.board.edges)[0] }).ok, false);
});

test('SEA-6: in round 2, ships are offered only after "ship" is chosen, and roads only before', () => {
  let s = apply(null, createGameEvent({ players: [{ name: 'a' }, { name: 'b' }, { name: 'c' }], seed: 5, rules: { modules: ['sea'], scenario: 'sea-first-voyage' } }));
  const step = (c: Command) => {
    const res = decide(s, seat(s.current), c);
    assert.ok(res.ok, JSON.stringify(c));
    s = evs(res).reduce<GameState>(apply, s);
  };
  while (s.setup!.step < 3 || s.setup!.vertex === null) {
    const c = (legalCommands(s, s.current) as Command[]).find((x) => !x.type.startsWith('sea.'))!;
    step(c);
  }
  const at = s.setup!.vertex!;
  const cmds = legalCommands(s, s.current) as Command[];
  assert.ok(cmds.some((c) => c.type === 'placeRoad'));
  assert.equal(cmds.some((c) => c.type === 'sea.buildShip'), false, 'no ship spots until a ship is chosen');
  step({ type: 'sea.chooseShip', ship: true });
  const after = legalCommands(s, s.current) as Command[];
  assert.equal(after.some((c) => c.type === 'placeRoad'), false, 'roads are hidden once a ship is chosen');
  const ships = after.filter((c) => c.type === 'sea.buildShip');
  assert.ok(ships.length > 0 && ships.every((c) => s.board.vertices[at].edges.includes(c.edge)), 'ships touch the new house');
  step(ships[0]);
  assert.equal(s.setup!.vertex, null, 'the ship ended the turn of placing');
  assert.equal(seaOf(s).shipNext, false, 'the choice resets');
  assert.equal(Object.keys(seaOf(s).ships).length, 1);
});

// ---- boards -----------------------------------------------------------------

test('SCN-6: every hand-made sea board passes the board checks and has the required rule sets listed', () => {
  const sea = Object.values(SCENARIOS).filter((sc) => sc.id.startsWith('sea-'));
  assert.equal(sea.length, 5);
  for (const sc of sea) {
    assert.deepEqual(sc.requires, ['sea'], sc.id);
    const board = boardFromScenario(sc);
    const cfg = (sc.ext as { sea: { homeHexes: string[] } }).sea;
    const hexes = board.hexes;
    const specs = sc.ports.map((p) => ({ q: p.q, r: p.r, side: p.side, kind: p.kind }));
    const err = seaBoardError({ hexes, ports: specs, ext: cfg as never, robber: board.robber }, 3);
    assert.equal(err, null, `${sc.id}: ${err}`);
    assert.ok(sc.players && sc.players[0] >= 2 && sc.players[1] <= 6);
    assert.doesNotMatch(`${sc.name} ${sc.blurb}`, /catan|seafarers/i);
  }
});

test('SCN-6: every sea board loads and plays through setup for every allowed player count', () => {
  for (const sc of Object.values(SCENARIOS).filter((x) => x.id.startsWith('sea-'))) {
    for (let players = sc.players![0]; players <= sc.players![1]; players++) {
      const s = playSetup(sc.id, players, players * 7);
      assert.equal(s.phase, 'main', `${sc.id} ${players}p`);
      assert.equal(Object.keys(s.buildings).length, players * 2);
    }
  }
});

test('SCN-4: a fog scenario shuffles its stack at game creation and keeps the same tiles', () => {
  const a = createGameEvent({ players: [{ name: 'a' }, { name: 'b' }, { name: 'c' }], seed: 1, rules: { modules: ['sea'], scenario: 'sea-hidden-coast' } });
  const b = createGameEvent({ players: [{ name: 'a' }, { name: 'b' }, { name: 'c' }], seed: 2, rules: { modules: ['sea'], scenario: 'sea-hidden-coast' } });
  if (a.type !== 'gameCreated' || b.type !== 'gameCreated') throw new Error();
  const key = (st: { terrain: string; number: number | null }[]) => st.map((x) => `${x.terrain}${x.number}`);
  const sa = a.board.ext!.sea.fog.stack, sb = b.board.ext!.sea.fog.stack;
  assert.deepEqual(key(sa).sort(), key(sb).sort());
  assert.notDeepEqual(key(sa), key(sb));
  assert.equal(sa.length, a.board.hexes.filter((h) => h.terrain === 'fog').length);
  assert.equal(sa.filter((x: { terrain: string }) => x.terrain === 'sea').length, 2);
  assert.equal(sa.filter((x: { terrain: string }) => x.terrain === 'gold').length, 2);
  assert.equal(sa.filter((x: { terrain: string }) => x.terrain === 'desert').length, 1);
});

test('SCN-10..18: the random island map keeps every board rule for 2 to 6 players (with and without fog)', () => {
  for (const players of [2, 3, 4, 5, 6]) {
    let made = 0;
    for (let seed = 0; seed < 300; seed++) {
      const fog = seed % 3 === 0;
      const plan = generateIslandMap(players, makeRng(seed * 31 + players), fog);
      if (!plan) continue;
      made++;
      assert.equal(seaBoardError(plan, 2), null, `${players}p seed ${seed}`);
      const land = plan.hexes.filter((h) => h.terrain !== 'sea' && h.terrain !== 'fog').length + (plan.ext.fog?.stack.filter((x) => x.terrain !== 'sea').length ?? 0);
      assert.equal(land, { 2: 14, 3: 24, 4: 36, 5: 44, 6: 50 }[players], 'SCN-10 land count');
      const gold = plan.hexes.filter((h) => h.terrain === 'gold').length + (plan.ext.fog?.stack.filter((x) => x.terrain === 'gold').length ?? 0);
      assert.equal(gold, { 2: 1, 3: 2, 4: 3, 5: 3, 6: 4 }[players], 'SCN-13 gold count');
      assert.equal(plan.ports.length, { 2: 6, 3: 9, 4: 11, 5: 13, 6: 15 }[players], 'SCN-15 harbor count');
      assert.ok(plan.ports.filter((p) => p.kind !== 'any').length === 5);
      if (fog) assert.equal(plan.ext.fog!.stack.length, { 2: 4, 3: 6, 4: 8, 5: 10, 6: 12 }[players]);
    }
    assert.ok(made >= 280, `${players}p: the generator should rarely fall back (${made}/300)`);
  }
});

test('SEA-1/SCN-10: with no board chosen, Open Seas builds a random island map; with another seed, another map', () => {
  const mk = (seed: number) => createGameEvent({ players: [{ name: 'a' }, { name: 'b' }, { name: 'c' }], seed, rules: { modules: ['sea'] } });
  const a = mk(1), b = mk(2);
  if (a.type !== 'gameCreated' || b.type !== 'gameCreated') throw new Error();
  assert.ok(a.board.hexes.some((h) => h.terrain === 'sea') && a.board.hexes.some((h) => h.terrain === 'gold'));
  assert.notDeepEqual(a.board.hexes, b.board.hexes);
  assert.deepEqual(mk(1), a, 'same seed, same map');
  const s = apply(null, a);
  assert.equal(seaOf(s).pirate, (a.board.ext!.sea as { pirate: string }).pirate);
  assert.equal(s.board.hexes.find((h) => h.id === seaOf(s).pirate)!.terrain, 'sea');
});

// ---- fuzz -------------------------------------------------------------------

test('SEA fuzz: random games on every sea board and the random map keep every Open Seas invariant and replay exactly', () => {
  const boards: (string | undefined)[] = [undefined, 'sea-first-voyage', 'sea-twin-shores', 'sea-spice-chain', 'sea-hidden-coast', 'sea-grand-fleet'];
  for (const [i, scenario] of boards.entries()) {
    for (let g = 0; g < 2; g++) {
      const rng = makeRng(i * 100 + g);
      const players = scenario ? SCENARIOS[scenario].players![0] + (g % 2) : 3 + (g % 2);
      const log: GameEvent[] = [createGameEvent({ players: Array.from({ length: players }, (_, k) => ({ name: `P${k}` })), seed: i * 10 + g, rules: { modules: ['sea'], ...(scenario ? { scenario } : {}) } })];
      let s = apply(null, log[0]);
      const m = activeModules(s.rules)[0];
      for (let step = 0; step < 1200 && s.phase !== 'over'; step++) {
        const who = s.pending[0]?.seat ?? s.current;
        const legal = legalCommands(s, who);
        assert.ok(legal.length, `a legal move exists (${scenario}, step ${step})`);
        const modCmds = legal.filter((c) => c.type.startsWith('sea.'));
        const c = modCmds.length && rng() < 0.4 ? modCmds[Math.floor(rng() * modCmds.length)] : legal[Math.floor(rng() * legal.length)];
        const res = decide(s, seat(who), c, rng);
        assert.ok(res.ok, JSON.stringify(c));
        for (const e of evs(res)) {
          s = apply(s, e);
          log.push(e);
          assert.equal(m.check?.(s), null, `${scenario} step ${step}`);
        }
      }
      assert.deepEqual(replay(log), s, `${scenario}: replay matches`);
      assert.deepEqual(cardKinds(s), ['brick', 'lumber', 'wool', 'grain', 'ore']);
    }
  }
});
