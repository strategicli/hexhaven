import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  apply,
  BANK_PER_RESOURCE,
  coastalEdges,
  createGameEvent,
  decide,
  edgeKey,
  emptyHand,
  generateBaseBoard,
  handTotal,
  hexId,
  hexNeighbors,
  legalCommands,
  legalRoadSpots,
  legalSettlementSpots,
  longestRoadLength,
  makeRng,
  production,
  replay,
  RESOURCES,
  tradeRatio,
  victoryPoints,
  type Actor,
  type AdminCommand,
  type Command,
  type GameEvent,
  type GameState,
  type Hand,
} from './index.ts';

const admin = { kind: 'admin', seat: 0 } as const;
const seat = (n: number): Actor => ({ kind: 'seat', seat: n });

interface G {
  state: GameState;
  log: GameEvent[];
}

function newGame(players = 3, seed = 42): G {
  const ev = createGameEvent({ players: Array.from({ length: players }, (_, i) => ({ name: `P${i}` })), seed });
  return { state: apply(null, ev), log: [ev] };
}

function step(g: G, actor: Actor, cmd: Command | AdminCommand) {
  const res = decide(g.state, actor, cmd, makeRng(g.log.length));
  if (res.ok) {
    for (const e of res.events) {
      g.state = apply(g.state, e);
      g.log.push(e);
    }
  }
  return res;
}

function run(g: G, actor: Actor, cmd: Command | AdminCommand) {
  const res = step(g, actor, cmd);
  assert.ok(res.ok, res.ok ? '' : `${cmd.type}: ${res.error}`);
  return res.ok ? res.events : [];
}

function refused(g: G, actor: Actor, cmd: Command | AdminCommand, pattern: RegExp) {
  const res = decide(g.state, actor, cmd, makeRng(1));
  assert.ok(!res.ok, `${cmd.type} should have been refused`);
  if (!res.ok) assert.match(res.error, pattern);
}

/** A game already in the main phase (setup played by taking the first legal move each time). */
function mainGame(players = 3, seed = 42): G {
  const g = newGame(players, seed);
  while (g.state.phase === 'setup') run(g, seat(g.state.current), legalCommands(g.state, g.state.current)[0]);
  return g;
}

/** Set exact hands (bank is recomputed so every resource still totals 19). */
function setHands(g: G, hands: Record<number, Hand>) {
  for (const [s, h] of Object.entries(hands)) g.state.players[+s].hand = { ...emptyHand(), ...h };
  for (const r of RESOURCES) g.state.bank[r] = BANK_PER_RESOURCE - g.state.players.reduce((a, p) => a + p.hand[r], 0);
}

const RICH: Hand = { brick: 5, lumber: 5, wool: 5, grain: 5, ore: 5 };

function roll(g: G, dice: [number, number] = [1, 2]) {
  run(g, admin, { type: 'admin.forceDice', dice });
  return run(g, seat(g.state.current), { type: 'roll' });
}

function passTurn(g: G) {
  if (!g.state.hasRolled) roll(g);
  run(g, seat(g.state.current), { type: 'endTurn' });
}

/** A simple path of `len` edges on the board that avoids the given vertices. */
function findPath(state: GameState, len: number, avoid = new Set<string>()): { verts: string[]; edges: string[] } {
  const verts = Object.keys(state.board.vertices);
  const go = (path: string[]): string[] | null => {
    if (path.length === len + 1) return path;
    for (const n of state.board.vertices[path.at(-1)!].neighbors) {
      if (path.includes(n) || avoid.has(n)) continue;
      const found = go([...path, n]);
      if (found) return found;
    }
    return null;
  };
  for (const v of verts) {
    if (avoid.has(v)) continue;
    const p = go([v]);
    if (p) return { verts: p, edges: p.slice(1).map((x, i) => edgeKey(p[i], x)) };
  }
  throw new Error('no path');
}

const withNeighbors = (state: GameState, vs: string[]) => new Set(vs.flatMap((v) => [v, ...state.board.vertices[v].neighbors]));

/** Fresh main-phase game with no pieces, seat 0 to act having rolled. */
function emptyMain(players = 3, seed = 42): G {
  const g = mainGame(players, seed);
  g.state.buildings = {};
  g.state.roads = {};
  g.state.longestRoad = null;
  g.state.largestArmy = null;
  g.state.hasRolled = true;
  setHands(g, Object.fromEntries(g.state.players.map((p) => [p.seat, {}])));
  return g;
}

// ---- board ------------------------------------------------------------------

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

// ---- setup ------------------------------------------------------------------

test('setup runs in snake order, and only the second settlement pays out', () => {
  const g = newGame(3);
  const order: number[] = [];
  const gained: number[] = [];
  while (g.state.phase === 'setup') {
    const s = g.state.current;
    order.push(s);
    const before = handTotal(g.state.players[s].hand);
    const vertex = legalSettlementSpots(g.state, s)[0];
    refused(g, seat(s), { type: 'roll' }, /Finish setup/);
    refused(g, seat(s), { type: 'placeRoad', edge: legalRoadSpots(g.state, s)[0] ?? 'x' }, /Place a settlement first/);
    run(g, seat(s), { type: 'placeSettlement', vertex });
    gained.push(handTotal(g.state.players[s].hand) - before);
    refused(g, seat(s), { type: 'placeSettlement', vertex: legalSettlementSpots(g.state, s)[0] }, /road next/);
    const far = Object.keys(g.state.board.edges).find((e) => !g.state.board.edges[e].vertices.includes(vertex))!;
    refused(g, seat(s), { type: 'placeRoad', edge: far }, /touch your new settlement/);
    run(g, seat(s), { type: 'placeRoad', edge: legalRoadSpots(g.state, s)[0] });
  }
  assert.deepEqual(order, [0, 1, 2, 2, 1, 0]);
  assert.ok(gained.slice(0, 3).every((n) => n === 0), 'first settlements pay nothing');
  assert.equal(Object.keys(g.state.buildings).length, 6);
  assert.equal(g.state.phase, 'main');
  assert.equal(g.state.current, 0);
  assert.equal(g.state.turn, 1);
  assert.equal(g.state.hasRolled, false);
  assert.ok(gained.slice(3).every((n) => n >= 0 && n <= 3));
});

test('second setup settlement pays one card per adjacent producing hex (bank permitting)', () => {
  const g = newGame(2);
  for (let i = 0; i < 2; i++) {
    run(g, seat(g.state.current), { type: 'placeSettlement', vertex: legalSettlementSpots(g.state, g.state.current)[0] });
    run(g, seat(g.state.current), { type: 'placeRoad', edge: legalRoadSpots(g.state, g.state.current)[0] });
  }
  // Seat 1 now places their second settlement, seat 0 their second after.
  const s = g.state.current;
  assert.equal(s, 1);
  const vertex = Object.keys(g.state.board.vertices).find(
    (v) => legalSettlementSpots(g.state, s).includes(v) && g.state.board.vertices[v].hexes.length === 3 && g.state.board.vertices[v].hexes.every((h) => g.state.board.hexes.find((x) => x.id === h)!.terrain !== 'desert'),
  )!;
  g.state.bank.ore = 0;
  const ore = g.state.board.vertices[vertex].hexes.filter((h) => g.state.board.hexes.find((x) => x.id === h)!.terrain === 'mountains').length;
  run(g, seat(s), { type: 'placeSettlement', vertex });
  assert.equal(handTotal(g.state.players[s].hand), 3 - ore);
  assert.equal(g.state.players[s].hand.ore, 0, 'empty bank pays nothing');
});

test('distance rule and connection rule', () => {
  const g = emptyMain();
  const path = findPath(g.state, 4);
  const [v0, v1, v2] = path.verts;
  g.state.buildings[v0] = { kind: 'settlement', owner: 0 };
  setHands(g, { 0: RICH });
  refused(g, seat(0), { type: 'placeSettlement', vertex: v1 }, /can't build a settlement there/); // adjacent: distance rule
  refused(g, seat(0), { type: 'placeRoad', edge: edgeKey(path.verts[2], path.verts[3]) }, /can't build a road there/); // not connected
  run(g, seat(0), { type: 'placeRoad', edge: edgeKey(v0, v1) });
  refused(g, seat(0), { type: 'placeSettlement', vertex: v1 }, /can't build a settlement there/); // still adjacent to v0
  refused(g, seat(0), { type: 'placeSettlement', vertex: path.verts[3] }, /can't build a settlement there/); // no road reaches it
  run(g, seat(0), { type: 'placeRoad', edge: edgeKey(v1, v2) });
  run(g, seat(0), { type: 'placeSettlement', vertex: v2 });
  assert.equal(g.state.buildings[v2].owner, 0);
  assert.equal(g.state.players[0].hand.brick, 5 - 3);
  // Roads cannot continue through an opponent's building.
  const next = path.verts[3];
  g.state.buildings[v2] = { kind: 'settlement', owner: 1 };
  assert.ok(!legalRoadSpots(g.state, 0).includes(edgeKey(v2, next)), 'blocked by the opponent settlement');
  g.state.buildings[v2] = { kind: 'settlement', owner: 0 };
  assert.ok(legalRoadSpots(g.state, 0).includes(edgeKey(v2, next)));
});

test('building needs a roll, the right turn and enough cards', () => {
  const g = mainGame();
  const s = g.state.current;
  setHands(g, { [s]: RICH });
  const spot = legalRoadSpots(g.state, s)[0];
  refused(g, seat(s), { type: 'placeRoad', edge: spot }, /Roll first/);
  roll(g);
  setHands(g, { [s]: { brick: 1 } });
  refused(g, seat(s), { type: 'placeRoad', edge: spot }, /afford/);
  setHands(g, { [s]: RICH });
  refused(g, seat(1), { type: 'placeRoad', edge: spot }, /Not your turn/);
  run(g, seat(s), { type: 'placeRoad', edge: spot });
  assert.deepEqual([g.state.players[s].hand.brick, g.state.players[s].hand.lumber], [4, 4]);
  // City upgrades a settlement and frees the settlement piece.
  const v = Object.entries(g.state.buildings).find(([, b]) => b.owner === s)![0];
  run(g, seat(s), { type: 'placeCity', vertex: v });
  assert.equal(g.state.buildings[v].kind, 'city');
  assert.equal(g.state.players[s].hand.ore, 2);
  setHands(g, { [s]: RICH });
  refused(g, seat(s), { type: 'placeCity', vertex: v }, /replace your own settlements/);
});

test('piece limits: 15 roads, 5 settlements, 4 cities; a city frees a settlement', () => {
  const g = emptyMain();
  setHands(g, { 0: RICH });
  const edges = Object.keys(g.state.board.edges);
  for (const e of edges.slice(0, 15)) g.state.roads[e] = 0;
  refused(g, seat(0), { type: 'placeRoad', edge: edges[40] }, /No roads left/);
  assert.deepEqual(legalRoadSpots(g.state, 0), []);
  g.state.roads = {};

  // Five settlements spaced out by the distance rule.
  const spaced: string[] = [];
  for (const v of Object.keys(g.state.board.vertices)) {
    if (spaced.every((u) => !g.state.board.vertices[u].neighbors.includes(v) && u !== v)) spaced.push(v);
  }
  for (const v of spaced.slice(0, 5)) g.state.buildings[v] = { kind: 'settlement', owner: 0 };
  const sixth = spaced[5];
  const road = g.state.board.vertices[sixth].edges[0];
  g.state.roads[road] = 0;
  refused(g, seat(0), { type: 'placeSettlement', vertex: sixth }, /No settlements left/);
  run(g, seat(0), { type: 'placeCity', vertex: spaced[0] });
  run(g, seat(0), { type: 'placeSettlement', vertex: sixth }); // the city freed a settlement piece
  g.state.buildings[spaced[0]].kind = 'city';
  for (const v of spaced.slice(1, 4)) g.state.buildings[v] = { kind: 'city', owner: 0 };
  setHands(g, { 0: { grain: 5, ore: 5 } });
  refused(g, seat(0), { type: 'placeCity', vertex: sixth }, /No cities left/);
});

// ---- production -------------------------------------------------------------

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

// ---- the robber -------------------------------------------------------------

test('host shrinks a hand during a discard: the prompt shrinks with it, every offered discard works', () => {
  const g = mainGame();
  setHands(g, { 1: { ore: 5, grain: 4 }, 2: { wool: 8 } });
  roll(g, [3, 4]);
  run(g, admin, { type: 'admin.setHand', seat: 1, hand: { ore: 1, grain: 1 } });
  assert.deepEqual(g.state.pending.find((p) => p.kind === 'discard' && p.seat === 1), { kind: 'discard', seat: 1, count: 2 });
  for (const c of legalCommands(g.state, 1)) assert.ok(decide(g.state, seat(1), c, makeRng(1)).ok, JSON.stringify(c));
  run(g, admin, { type: 'admin.setHand', seat: 2, hand: { wool: 0 } });
  assert.ok(!g.state.pending.some((p) => p.kind === 'discard' && p.seat === 2));
});

test('rolling 7: discard (any order) -> move robber -> steal', () => {
  const g = mainGame();
  const hexOf = (s: number) => {
    const v = Object.entries(g.state.buildings).find(([, b]) => b.owner === s)![0];
    return g.state.board.vertices[v].hexes.find((h) => h !== g.state.board.robber)!;
  };
  const target = hexOf(1);
  setHands(g, { 0: { brick: 3 }, 1: { ore: 5, grain: 4 }, 2: { wool: 8 } });
  const events = roll(g, [3, 4]);
  assert.equal(events[0].type, 'rolled');
  assert.deepEqual(g.state.pending, [
    { kind: 'discard', seat: 1, count: 4 },
    { kind: 'discard', seat: 2, count: 4 },
    { kind: 'moveRobber', seat: 0 },
  ]);
  refused(g, seat(0), { type: 'moveRobber', hex: target }, /Waiting for discards/);
  refused(g, seat(0), { type: 'endTurn' }, /prompt/);
  refused(g, seat(0), { type: 'roll' }, /Already rolled/);
  refused(g, seat(0), { type: 'buyDevCard' }, /prompt/);
  refused(g, seat(1), { type: 'discard', cards: { ore: 3 } }, /exactly 4/);
  refused(g, seat(1), { type: 'discard', cards: { wool: 4 } }, /don't have/);
  run(g, seat(2), { type: 'discard', cards: { wool: 4 } }); // out of order is fine
  run(g, seat(1), { type: 'discard', cards: { ore: 3, grain: 1 } });
  assert.equal(handTotal(g.state.players[1].hand), 5);
  assert.equal(g.state.bank.wool, 19 - 4);
  refused(g, seat(0), { type: 'moveRobber', hex: g.state.board.robber }, /different hex/);
  run(g, seat(0), { type: 'moveRobber', hex: target });
  assert.equal(g.state.board.robber, target);
  const steal = g.state.pending[0];
  assert.equal(steal.kind, 'steal');
  refused(g, seat(0), { type: 'steal', victim: 0 }, /can't steal/);
  const victim = steal.kind === 'steal' ? steal.victims[0] : -1;
  const before = handTotal(g.state.players[victim].hand);
  const ev = run(g, seat(0), { type: 'steal', victim });
  assert.equal(ev[0].type, 'stolen');
  assert.equal(handTotal(g.state.players[victim].hand), before - 1);
  assert.equal(handTotal(g.state.players[0].hand), 4);
  assert.deepEqual(g.state.pending, []);
  run(g, seat(0), { type: 'endTurn' });
  assert.ok(RESOURCES.includes((ev[0] as Extract<GameEvent, { type: 'stolen' }>).card), 'the stolen card is stored in the event');
});

test('robber: no steal prompt when nobody can be robbed; friendly robber protects low scorers', () => {
  const g = mainGame();
  const v1 = Object.entries(g.state.buildings).find(([, b]) => b.owner === 1)![0];
  const hex = g.state.board.vertices[v1].hexes.find((h) => h !== g.state.board.robber)!;
  setHands(g, { 0: {}, 1: {}, 2: {} });
  roll(g, [3, 4]);
  run(g, seat(0), { type: 'moveRobber', hex });
  assert.ok(!g.state.pending.some((p) => p.kind === 'steal'), 'empty hands: nothing to steal');

  const h = mainGame();
  h.state.rules.friendlyRobber = true;
  setHands(h, { 1: { ore: 3 }, 2: { ore: 3 } });
  roll(h, [3, 4]);
  const victims = (hx: string) => {
    const d = decide(h.state, seat(0), { type: 'moveRobber', hex: hx }, makeRng(1));
    return d.ok ? (d.events[0] as Extract<GameEvent, { type: 'robberMoved' }>).victims : [];
  };
  const target = h.state.board.vertices[Object.entries(h.state.buildings).find(([, b]) => b.owner === 1)![0]].hexes.find((x) => x !== h.state.board.robber)!;
  assert.equal(victims(target).length, 0, 'players on 2 VP are protected');
  const vertex = Object.entries(h.state.buildings).find(([, b]) => b.owner === 1)![0];
  h.state.buildings[vertex].kind = 'city'; // 3 VP: fair game
  assert.ok(victims(target).includes(1));
});

// ---- development cards ------------------------------------------------------

test('dev cards: bought cards cannot be played that turn; VP counts but is never played', () => {
  const g = mainGame();
  g.state.devDeck = { knight: 1, vp: 0, roadBuilding: 0, yearOfPlenty: 0, monopoly: 0 };
  setHands(g, { 0: { wool: 1, grain: 1, ore: 1 } });
  roll(g);
  const ev = run(g, seat(0), { type: 'buyDevCard' });
  assert.deepEqual(ev[0], { type: 'devBought', seat: 0, card: 'knight' });
  assert.equal(g.state.players[0].dev.knight, 1);
  assert.equal(g.state.bank.ore, 19);
  refused(g, seat(0), { type: 'playKnight' }, /bought this turn/);
  refused(g, seat(0), { type: 'buyDevCard' }, /afford/);
  setHands(g, { 0: { wool: 1, grain: 1, ore: 1 } });
  refused(g, seat(0), { type: 'buyDevCard' }, /deck is empty/);
  passTurn(g);
  passTurn(g);
  passTurn(g);
  roll(g);
  run(g, seat(0), { type: 'playKnight' }); // playable on a later turn
  assert.equal(g.state.players[0].played.knight, 1);

  g.state.players[1].dev.vp = 2;
  assert.equal(victoryPoints(g.state, 1), 2);
  assert.equal(victoryPoints(g.state, 1, { includeHidden: true }), 4);
});

test('dev cards: one per turn; a knight may be played before the roll', () => {
  const g = mainGame();
  g.state.players[0].dev = { knight: 2, vp: 0, roadBuilding: 1, yearOfPlenty: 1, monopoly: 1 };
  run(g, seat(0), { type: 'playKnight' }); // before rolling
  assert.deepEqual(g.state.pending, [{ kind: 'moveRobber', seat: 0 }]);
  refused(g, seat(0), { type: 'roll' }, /prompt/);
  run(g, seat(0), { type: 'moveRobber', hex: g.state.board.hexes.find((h) => h.id !== g.state.board.robber)!.id });
  run(g, admin, { type: 'admin.clearPending' }); // admin can always unstick a prompt (no-op when empty)
  roll(g);
  refused(g, seat(0), { type: 'playKnight' }, /one development card/);
  refused(g, seat(0), { type: 'playMonopoly', resource: 'ore' }, /one development card/);
  assert.equal(g.state.players[0].dev.knight, 1);
});

test('dev cards: road building places two free roads and ends early when out of roads', () => {
  const g = emptyMain();
  const path = findPath(g.state, 4);
  g.state.buildings[path.verts[0]] = { kind: 'settlement', owner: 0 };
  g.state.players[0].dev.roadBuilding = 2;
  run(g, seat(0), { type: 'playRoadBuilding' });
  assert.deepEqual(g.state.pending, [{ kind: 'roadBuilding', seat: 0, left: 2 }]);
  refused(g, seat(0), { type: 'endTurn' }, /prompt/);
  run(g, seat(0), { type: 'placeRoad', edge: path.edges[0] });
  assert.equal(g.state.pending[0].kind === 'roadBuilding' && g.state.pending[0].left, 1);
  run(g, seat(0), { type: 'placeRoad', edge: path.edges[1] });
  assert.deepEqual(g.state.pending, []);
  assert.equal(handTotal(g.state.players[0].hand), 0, 'roads were free');

  // Out of roads: only one road piece left, so one free road and the prompt ends.
  g.state.devPlayedThisTurn = false;
  g.state.roads = {};
  const far = findPath(g.state, 14, new Set());
  const spare = Object.keys(g.state.board.edges).filter((e) => !far.edges.includes(e));
  for (const e of spare.slice(0, 14)) g.state.roads[e] = 0;
  assert.equal(g.state.players[0].dev.roadBuilding, 1);
  const spot = legalRoadSpots(g.state, 0)[0];
  if (spot) {
    run(g, seat(0), { type: 'playRoadBuilding' });
    assert.deepEqual(g.state.pending, [{ kind: 'roadBuilding', seat: 0, left: 1 }]);
    run(g, seat(0), { type: 'placeRoad', edge: spot });
    assert.deepEqual(g.state.pending, []);
  }
});

test('dev cards: year of plenty takes only what the bank has', () => {
  const g = emptyMain();
  g.state.players[0].dev.yearOfPlenty = 2;
  refused(g, seat(0), { type: 'playYearOfPlenty', resources: ['ore'] }, /Choose 2/);
  g.state.bank.ore = 1;
  refused(g, seat(0), { type: 'playYearOfPlenty', resources: ['ore', 'ore'] }, /doesn't have/);
  run(g, seat(0), { type: 'playYearOfPlenty', resources: ['ore', 'grain'] });
  assert.equal(g.state.players[0].hand.ore, 1);
  assert.equal(g.state.players[0].hand.grain, 1);
  assert.equal(g.state.bank.ore, 0);
  // With a nearly empty bank the card takes just one card.
  g.state.devPlayedThisTurn = false;
  for (const r of RESOURCES) g.state.bank[r] = 0;
  g.state.bank.wool = 1;
  refused(g, seat(0), { type: 'playYearOfPlenty', resources: ['wool', 'wool'] }, /Choose 1/);
  run(g, seat(0), { type: 'playYearOfPlenty', resources: ['wool'] });
  assert.equal(g.state.players[0].hand.wool, 1);
});

test('dev cards: monopoly takes every card of one resource from everyone', () => {
  const g = emptyMain(4);
  setHands(g, { 0: { ore: 1 }, 1: { ore: 2, brick: 1 }, 2: { ore: 3 }, 3: { grain: 4 } });
  g.state.players[0].dev.monopoly = 1;
  const ev = run(g, seat(0), { type: 'playMonopoly', resource: 'ore' });
  assert.deepEqual(ev[0], { type: 'devPlayed', seat: 0, card: 'monopoly', resource: 'ore', taken: { 1: 2, 2: 3 } });
  assert.equal(g.state.players[0].hand.ore, 6);
  assert.equal(g.state.players[1].hand.ore, 0);
  assert.equal(g.state.players[1].hand.brick, 1);
  assert.equal(g.state.players[3].hand.grain, 4);
});

// ---- longest road / largest army --------------------------------------------

/** Lay `seat`'s roads along `edges` directly, with their own settlement at the start. */
function lay(g: G, seatNo: number, path: { verts: string[]; edges: string[] }) {
  g.state.buildings[path.verts[0]] = { kind: 'settlement', owner: seatNo };
  for (const e of path.edges) g.state.roads[e] = seatNo;
}

test('longest road: needs 5, is taken by the road that reaches it', () => {
  const g = emptyMain();
  const path = findPath(g.state, 5);
  lay(g, 0, { verts: path.verts, edges: path.edges.slice(0, 4) });
  setHands(g, { 0: RICH });
  assert.equal(longestRoadLength(g.state, 0), 4);
  assert.equal(g.state.longestRoad, null);
  run(g, seat(0), { type: 'placeRoad', edge: path.edges[4] });
  assert.equal(longestRoadLength(g.state, 0), 5);
  assert.equal(g.state.longestRoad, 0);
  assert.equal(victoryPoints(g.state, 0), 1 + 2);
});

test('longest road: a tie keeps the holder; passing the holder takes it', () => {
  const g = emptyMain();
  const a = findPath(g.state, 5);
  lay(g, 0, a);
  g.state.longestRoad = 0;
  const b = findPath(g.state, 6, withNeighbors(g.state, a.verts));
  lay(g, 1, { verts: b.verts, edges: b.edges.slice(0, 4) });
  g.state.current = 1;
  setHands(g, { 1: RICH });
  run(g, seat(1), { type: 'placeRoad', edge: b.edges[4] });
  assert.equal(longestRoadLength(g.state, 1), 5);
  assert.equal(g.state.longestRoad, 0, 'tie: holder keeps it');
  run(g, seat(1), { type: 'placeRoad', edge: b.edges[5] });
  assert.equal(g.state.longestRoad, 1);
});

test('longest road: an opponent settlement breaks the road', () => {
  const g = emptyMain(3);
  const a = findPath(g.state, 5);
  lay(g, 0, a);
  g.state.longestRoad = 0;
  const mid = a.verts[2];
  // Seat 1 has a road reaching the middle vertex from the side.
  const side = g.state.board.vertices[mid].edges.find((e) => !a.edges.includes(e))!;
  g.state.roads[side] = 1;
  g.state.current = 1;
  setHands(g, { 1: RICH });
  run(g, seat(1), { type: 'placeSettlement', vertex: mid });
  assert.equal(longestRoadLength(g.state, 0), 3);
  assert.equal(g.state.longestRoad, null, 'nobody else has 5, so nobody holds it');
});

test('longest road: broken road goes to the one player who is now longest; ties among others leave it unheld', () => {
  for (const tie of [false, true]) {
    const g = emptyMain(3);
    const a = findPath(g.state, 5);
    lay(g, 0, a);
    g.state.longestRoad = 0;
    let avoid = withNeighbors(g.state, a.verts);
    const b = findPath(g.state, 5, avoid);
    lay(g, 1, b);
    if (tie) {
      avoid = new Set([...avoid, ...withNeighbors(g.state, b.verts)]);
      lay(g, 2, findPath(g.state, 5, avoid));
    }
    const mid = a.verts[2];
    g.state.roads[g.state.board.vertices[mid].edges.find((e) => !a.edges.includes(e))!] = 1;
    g.state.current = 1;
    setHands(g, { 1: RICH });
    run(g, seat(1), { type: 'placeSettlement', vertex: mid });
    assert.equal(g.state.longestRoad, tie ? null : 1);
  }
});

test('longest road is the longest trail, not the total number of roads', () => {
  const g = emptyMain();
  // A Y shape (trunk of 2, two branches of 2): 6 roads but the longest trail is 4.
  const t = findPath(g.state, 2);
  const tip = t.verts[2];
  const others = g.state.board.vertices[tip].neighbors.filter((n) => n !== t.verts[1]);
  g.state.roads[t.edges[0]] = 0;
  g.state.roads[t.edges[1]] = 0;
  for (const o of others) {
    g.state.roads[edgeKey(tip, o)] = 0;
    const next = g.state.board.vertices[o].neighbors.find((n) => n !== tip && !t.verts.includes(n))!;
    g.state.roads[edgeKey(o, next)] = 0;
  }
  assert.equal(Object.keys(g.state.roads).length, 6);
  assert.equal(longestRoadLength(g.state, 0), 4);
});

test('largest army: 3 knights to claim it, and you must pass the holder', () => {
  const g = emptyMain();
  const knight = (s: number, played: number) => {
    g.state.current = s;
    g.state.devPlayedThisTurn = false;
    g.state.players[s].played.knight = played;
    g.state.players[s].dev.knight = 1;
    g.state.players[s].devNew.knight = 0;
    run(g, seat(s), { type: 'playKnight' });
    run(g, admin, { type: 'admin.clearPending' });
  };
  knight(0, 1);
  assert.equal(g.state.largestArmy, null);
  knight(0, 2);
  assert.equal(g.state.largestArmy, 0);
  knight(1, 2);
  assert.equal(g.state.largestArmy, 0, 'tie does not take it');
  knight(1, 3);
  assert.equal(g.state.largestArmy, 1);
  assert.equal(victoryPoints(g.state, 1), 2);
});

// ---- trading ----------------------------------------------------------------

test('bank and port ratios use the best port you own', () => {
  const g = emptyMain();
  const any = g.state.board.ports.find((p) => p.kind === 'any')!;
  const special = g.state.board.ports.find((p) => p.kind === 'ore')!;
  assert.equal(tradeRatio(g.state, 0, 'brick'), 4);
  g.state.buildings[g.state.board.edges[any.edge].vertices[0]] = { kind: 'settlement', owner: 0 };
  assert.equal(tradeRatio(g.state, 0, 'brick'), 3);
  assert.equal(tradeRatio(g.state, 1, 'brick'), 4, "someone else's port is no use");
  g.state.buildings[g.state.board.edges[special.edge].vertices[1]] = { kind: 'city', owner: 0 };
  assert.equal(tradeRatio(g.state, 0, 'ore'), 2);
  assert.equal(tradeRatio(g.state, 0, 'wool'), 3);
  setHands(g, { 0: { ore: 2, brick: 2 } });
  refused(g, seat(0), { type: 'bankTrade', give: 'brick', get: 'wool' }, /need 3/);
  run(g, seat(0), { type: 'bankTrade', give: 'ore', get: 'wool' });
  assert.deepEqual([g.state.players[0].hand.ore, g.state.players[0].hand.wool], [0, 1]);
  assert.equal(g.state.bank.ore, 19);
  refused(g, seat(0), { type: 'bankTrade', give: 'ore', get: 'ore' }, /different/);
  g.state.rules.bankRatio = 4;
  g.state.buildings = {};
  setHands(g, { 0: { brick: 4 } });
  run(g, seat(0), { type: 'bankTrade', give: 'brick', get: 'grain' });
  assert.equal(g.state.players[0].hand.brick, 0);
  refused(g, seat(0), { type: 'bankTrade', give: 'brick', get: 'grain' }, /need 4/);
});

test('player trade: offer, accept, decline, confirm swaps atomically', () => {
  const g = emptyMain(3);
  setHands(g, { 0: { brick: 2 }, 1: { ore: 1 }, 2: { grain: 1 } });
  const offer = (cmd: Partial<Extract<Command, { type: 'offerTrade' }>> = {}) =>
    ({ type: 'offerTrade', give: { brick: 1 }, want: { ore: 1 }, ...cmd }) as Command;
  g.state.hasRolled = false;
  refused(g, seat(0), offer(), /Roll first/);
  g.state.hasRolled = true;
  refused(g, seat(0), offer({ give: { ore: 1 }, want: { wool: 1 } }), /don't have/);
  refused(g, seat(0), offer({ give: { brick: 1 }, want: { brick: 1 } }), /itself/);
  refused(g, seat(0), offer({ want: {} }), /both sides/);
  run(g, seat(0), offer());
  const id = g.state.offers[0].id;
  assert.deepEqual(g.state.offers[0].to, [1, 2]);
  refused(g, seat(0), { type: 'respondTrade', offerId: id, response: 'accept' }, /No such offer/); // proposer can't answer own offer
  refused(g, seat(2), { type: 'respondTrade', offerId: id, response: 'accept' }, /can't afford/);
  run(g, seat(2), { type: 'respondTrade', offerId: id, response: 'decline' });
  refused(g, seat(0), { type: 'confirmTrade', offerId: id, with: 2 }, /hasn't accepted/);
  run(g, seat(1), { type: 'respondTrade', offerId: id, response: 'accept' });
  refused(g, seat(1), { type: 'confirmTrade', offerId: id, with: 1 }, /No such offer of yours/);
  run(g, seat(0), { type: 'confirmTrade', offerId: id, with: 1 });
  assert.deepEqual([g.state.players[0].hand.brick, g.state.players[0].hand.ore], [1, 1]);
  assert.deepEqual([g.state.players[1].hand.brick, g.state.players[1].hand.ore], [1, 0]);
  assert.deepEqual(g.state.offers, []);
  for (const r of RESOURCES) assert.equal(g.state.bank[r] + g.state.players.reduce((a, p) => a + p.hand[r], 0), 19);
});

test('player trade: confirm re-checks hands; offers vanish on cancel and at end of turn', () => {
  const g = emptyMain(3);
  setHands(g, { 0: { brick: 1 }, 1: { ore: 1 } });
  run(g, seat(0), { type: 'offerTrade', give: { brick: 1 }, want: { ore: 1 }, to: [1] });
  const id = g.state.offers[0].id;
  run(g, seat(1), { type: 'respondTrade', offerId: id, response: 'accept' });
  run(g, admin, { type: 'admin.setHand', seat: 1, hand: { ore: 0 } }); // their ore goes away
  refused(g, seat(0), { type: 'confirmTrade', offerId: id, with: 1 }, /no longer afford/);
  refused(g, seat(1), { type: 'cancelTrade', offerId: id }, /No such offer of yours/);
  run(g, seat(0), { type: 'cancelTrade', offerId: id });
  assert.deepEqual(g.state.offers, []);
  run(g, seat(0), { type: 'offerTrade', give: { brick: 1 }, want: { ore: 1 } });
  run(g, seat(0), { type: 'endTurn' });
  assert.deepEqual(g.state.offers, [], 'offers expire at end of turn');
});

test('player trade: a counter is a new offer back to the proposer', () => {
  const g = emptyMain(3);
  setHands(g, { 0: { brick: 2 }, 1: { ore: 1, wool: 2 }, 2: { grain: 1 } });
  run(g, seat(0), { type: 'offerTrade', give: { brick: 1 }, want: { ore: 1 } });
  const first = g.state.offers[0].id;
  // Non-current players may not trade with each other by default...
  refused(g, seat(1), { type: 'offerTrade', give: { wool: 1 }, want: { grain: 1 }, to: [2] }, /current player/);
  // ...but may counter, which goes back to the proposer.
  run(g, seat(1), { type: 'offerTrade', give: { wool: 2 }, want: { brick: 1 }, counterOf: first });
  const counter = g.state.offers.find((o) => o.from === 1)!;
  assert.deepEqual(counter.to, [0]);
  assert.equal(g.state.offers.find((o) => o.id === first)!.responses[1], 'decline');
  run(g, seat(0), { type: 'respondTrade', offerId: counter.id, response: 'accept' });
  run(g, seat(1), { type: 'confirmTrade', offerId: counter.id, with: 0 });
  assert.deepEqual([g.state.players[0].hand.brick, g.state.players[0].hand.wool], [1, 0 + 2]);
  assert.equal(g.state.players[1].hand.brick, 1);
  // House rule: allow trades between non-current players.
  g.state.rules.tradeBetweenNonCurrent = true;
  setHands(g, { 1: { wool: 1 }, 2: { grain: 1 } });
  run(g, seat(1), { type: 'offerTrade', give: { wool: 1 }, want: { grain: 1 }, to: [2] });
});

test('trades are blocked while a prompt is open', () => {
  const g = mainGame();
  setHands(g, { 0: { brick: 1 }, 1: { ore: 9 } });
  roll(g, [3, 4]);
  refused(g, seat(0), { type: 'offerTrade', give: { brick: 1 }, want: { ore: 1 } }, /prompt/);
  refused(g, seat(0), { type: 'bankTrade', give: 'ore', get: 'wool' }, /prompt/);
});

// ---- winning ----------------------------------------------------------------

test('reaching the victory target on your own turn ends the game and sets the winner', () => {
  const g = mainGame();
  const v = Object.entries(g.state.buildings).find(([, b]) => b.owner === 0)![0];
  g.state.players[0].dev.vp = 7; // 2 settlements + 7 hidden = 9
  roll(g);
  assert.equal(g.state.phase, 'main');
  setHands(g, { 0: { grain: 2, ore: 3 } });
  const ev = run(g, seat(0), { type: 'placeCity', vertex: v });
  assert.deepEqual(ev.map((e) => e.type), ['cityBuilt', 'won']);
  assert.equal(g.state.phase, 'over');
  assert.equal(g.state.winner, 0);
  refused(g, seat(0), { type: 'endTurn' }, /over/);
  assert.equal(replay(g.log.slice(0, -1))!.winner, null, 'undoing the last event removes the win');
});

test('a player who reaches the target off-turn wins when their turn comes', () => {
  const g = mainGame();
  g.state.players[1].dev.vp = 8;
  roll(g);
  run(g, seat(0), { type: 'endTurn' });
  assert.equal(g.state.winner, 1);
  assert.equal(g.state.phase, 'over');
});

test('admin lowering the victory target can end the game', () => {
  const g = mainGame();
  g.state.players[0].dev.vp = 1; // 3 points
  run(g, admin, { type: 'admin.setRules', rules: { victoryPoints: 3 } });
  assert.equal(g.state.winner, 0);
});

// ---- basics kept from M0 ----------------------------------------------------

test('turn order is enforced and rolling is once per turn', () => {
  const g = mainGame();
  refused(g, seat(1), { type: 'roll' }, /Not your turn/);
  roll(g);
  refused(g, seat(0), { type: 'roll' }, /Already rolled/);
  run(g, seat(0), { type: 'endTurn' });
  assert.equal(g.state.current, 1);
  assert.equal(g.state.turn, 2);
});

test('admin can force dice, set hands and change rules; players cannot', () => {
  const g = mainGame();
  refused(g, seat(0), { type: 'admin.forceDice', dice: [3, 4] }, /admin/);
  run(g, admin, { type: 'admin.forceDice', dice: [3, 4] });
  run(g, seat(0), { type: 'roll' });
  assert.equal(g.state.dice?.total, 7);
  assert.equal(g.state.forcedDice, null, 'forced dice are used once');
  run(g, admin, { type: 'admin.clearPending' });
  assert.deepEqual(g.state.pending, []);

  const bank = g.state.bank.ore;
  const had = g.state.players[2].hand.ore;
  run(g, admin, { type: 'admin.setHand', seat: 2, hand: { ore: 5 } });
  assert.equal(g.state.players[2].hand.ore, 5);
  assert.equal(g.state.bank.ore, bank - (5 - had));
  refused(g, admin, { type: 'admin.setHand', seat: 2, hand: { ore: 30 } }, /Bank can't cover/);
  run(g, admin, { type: 'admin.setRules', rules: { victoryPoints: 12 } });
  assert.equal(g.state.rules.victoryPoints, 12);
  refused(newGame(), admin, { type: 'admin.setCurrent', seat: 1 }, /setup/);
});

test('replay of the log equals live state, and undo is replay of a prefix', () => {
  const g = mainGame(3, 3);
  for (let i = 0; i < 12; i++) passTurn(g);
  assert.deepEqual(replay(g.log), g.state);
  const undone = replay(g.log.slice(0, -2))!;
  assert.equal(undone.turn, g.state.turn - 1);
});

test('legalCommands only lists commands decide accepts', () => {
  const g = newGame(4, 9);
  for (let i = 0; i < 40 && g.state.phase !== 'over'; i++) {
    const s = g.state.current;
    const cmds = legalCommands(g.state, s);
    assert.ok(cmds.length > 0);
    for (const c of cmds) assert.ok(decide(g.state, seat(s), c, makeRng(1)).ok, JSON.stringify(c));
    if (g.state.phase === 'main' && !g.state.hasRolled) run(g, admin, { type: 'admin.forceDice', dice: [1, 2] });
    run(g, seat(s), cmds.find((c) => c.type === 'endTurn') ?? cmds[0]);
  }
});

// ---- review fixes -----------------------------------------------------------

test('road building, year of plenty and monopoly can be played before the roll (one card per turn)', () => {
  for (const card of ['playRoadBuilding', 'playYearOfPlenty', 'playMonopoly'] as const) {
    const g = mainGame();
    g.state.players[0].dev = { knight: 1, vp: 0, roadBuilding: 1, yearOfPlenty: 1, monopoly: 1 };
    assert.equal(g.state.hasRolled, false);
    const listed = legalCommands(g.state, 0).map((c) => c.type);
    assert.ok(listed.includes(card), card + ' is listed before the roll');
    const cmd: Command =
      card === 'playRoadBuilding' ? { type: card } : card === 'playYearOfPlenty' ? { type: card, resources: ['ore', 'ore'] } : { type: card, resource: 'ore' };
    run(g, seat(0), cmd);
    run(g, admin, { type: 'admin.clearPending' });
    refused(g, seat(0), { type: 'playKnight' }, /one development card/);
    for (const c of legalCommands(g.state, 0)) assert.ok(decide(g.state, seat(0), c, makeRng(1)).ok);
  }
});

test('road building with no legal road spot is played and its prompt ends at once', () => {
  const g = emptyMain();
  g.state.players[0].dev.roadBuilding = 1;
  const ev = run(g, seat(0), { type: 'playRoadBuilding' });
  assert.deepEqual(ev.map((e) => e.type), ['devPlayed', 'promptCleared']);
  assert.deepEqual(g.state.pending, []);
  assert.equal(g.state.devPlayedThisTurn, true);
});

test('longest road: a ring of 6 is 6, and two rings sharing an edge count every edge', () => {
  const g = emptyMain();
  const hexes = g.state.board.hexes;
  const ringOf = (id: string) => {
    const ids = Object.entries(g.state.board.vertices).filter(([, v]) => v.hexes.includes(id)).map(([k]) => k);
    return Object.keys(g.state.board.edges).filter((e) => g.state.board.edges[e].vertices.every((v) => ids.includes(v)));
  };
  const ring = ringOf('0,0');
  assert.equal(ring.length, 6);
  for (const e of ring) g.state.roads[e] = 0;
  assert.equal(longestRoadLength(g.state, 0), 6);
  // Add the neighbouring hex's ring: 11 edges in all, and an Euler trail uses every one.
  const [q, r] = hexNeighbors(0, 0)[0];
  const next = hexes.find((h) => h.id === hexId(q, r))!;
  for (const e of ringOf(next.id)) g.state.roads[e] = 0;
  assert.equal(Object.keys(g.state.roads).length, 11);
  assert.equal(longestRoadLength(g.state, 0), 11);
});

test('longest road: an opponent building at a branch junction ends the trail there', () => {
  const g = emptyMain();
  const t = findPath(g.state, 2);
  const tip = t.verts[2];
  g.state.roads[t.edges[0]] = 0;
  g.state.roads[t.edges[1]] = 0;
  for (const o of g.state.board.vertices[tip].neighbors.filter((n) => n !== t.verts[1])) {
    g.state.roads[edgeKey(tip, o)] = 0;
    g.state.roads[edgeKey(o, g.state.board.vertices[o].neighbors.find((n) => n !== tip && !t.verts.includes(n))!)] = 0;
  }
  assert.equal(longestRoadLength(g.state, 0), 4);
  g.state.buildings[tip] = { kind: 'settlement', owner: 1 };
  assert.equal(longestRoadLength(g.state, 0), 2);
  g.state.buildings[tip] = { kind: 'settlement', owner: 0 };
  assert.equal(longestRoadLength(g.state, 0), 4, 'your own building does not block');
});

test('offerTrade needs integer seats other than your own', () => {
  const g = emptyMain(3);
  setHands(g, { 0: { brick: 1 } });
  const offer = (to: number[]) => ({ type: 'offerTrade', give: { brick: 1 }, want: { ore: 1 }, to }) as Command;
  refused(g, seat(0), offer([0]), /Bad trade partners/);
  refused(g, seat(0), offer([1.5]), /Bad trade partners/);
  refused(g, seat(0), offer([NaN]), /Bad trade partners/);
  refused(g, seat(0), offer([1, 1]), /Bad trade partners/);
  run(g, seat(0), offer([1]));
});

test('a counter to a counter keeps the proposers original broadcast offer', () => {
  const g = emptyMain(3);
  setHands(g, { 0: { brick: 2 }, 1: { wool: 2, ore: 1 }, 2: { ore: 1 } });
  run(g, seat(0), { type: 'offerTrade', give: { brick: 1 }, want: { ore: 1 } });
  const first = g.state.offers[0].id;
  run(g, seat(1), { type: 'offerTrade', give: { wool: 1 }, want: { brick: 1 }, counterOf: first });
  const second = g.state.offers.find((o) => o.from === 1)!.id;
  run(g, seat(0), { type: 'offerTrade', give: { brick: 2 }, want: { wool: 1 }, counterOf: second });
  assert.ok(g.state.offers.some((o) => o.id === first), 'original offer survives');
  run(g, seat(2), { type: 'respondTrade', offerId: first, response: 'accept' });
  run(g, seat(0), { type: 'confirmTrade', offerId: first, with: 2 });
});

test('admin.setCurrent is refused while a turn-bound prompt is open', () => {
  const g = mainGame();
  roll(g, [3, 4]);
  refused(g, admin, { type: 'admin.setCurrent', seat: 1 }, /open prompt/);
  run(g, admin, { type: 'admin.clearPending' });
  run(g, admin, { type: 'admin.setCurrent', seat: 1 });
  assert.equal(g.state.current, 1);
});

test('stealing from a victim whose hand emptied just clears the prompt', () => {
  const g = mainGame();
  g.state.pending = [{ kind: 'steal', seat: 0, victims: [1] }];
  setHands(g, { 0: {}, 1: {}, 2: {} });
  g.state.hasRolled = true;
  const ev = run(g, seat(0), { type: 'steal', victim: 1 });
  assert.deepEqual(ev.map((e) => e.type), ['promptCleared']);
  assert.deepEqual(g.state.pending, []);
});

test('admin.setHand and admin.setRules validate their input', () => {
  const g = mainGame();
  refused(g, admin, { type: 'admin.setHand', seat: 1, hand: { ore: -1 } }, /whole numbers/);
  refused(g, admin, { type: 'admin.setHand', seat: 1, hand: { ore: 1.5 } }, /whole numbers/);
  refused(g, admin, { type: 'admin.setHand', seat: 1, hand: { gold: 1 } }, /known resources/);
  run(g, admin, { type: 'admin.setRules', rules: { victoryPoints: 1, discardLimit: 0, bankRatio: 99, bogus: 1 } as never });
  assert.deepEqual([g.state.rules.victoryPoints, g.state.rules.discardLimit, g.state.rules.bankRatio], [3, 2, 6]);
  assert.ok(!('bogus' in g.state.rules));
  run(g, admin, { type: 'admin.setRules', rules: { victoryPoints: 500 } });
  assert.equal(g.state.rules.victoryPoints, 30);
  refused(g, admin, { type: 'admin.setRules', rules: { victoryPoints: 'ten' } as never }, /Bad house rule/);
  refused(g, admin, { type: 'admin.setRules', rules: { friendlyRobber: 1 } as never }, /Bad house rule/);
});

test('two-player games still set up and play', () => {
  const g = mainGame(2, 5);
  assert.equal(g.state.players.length, 2);
  for (let i = 0; i < 6; i++) passTurn(g);
  assert.deepEqual(replay(g.log), g.state);
});

test('seat 0 roads count as occupied: nobody can build on them', () => {
  const g = emptyMain();
  const [e] = Object.keys(g.state.board.edges);
  const [a] = g.state.board.edges[e].vertices;
  g.state.roads[e] = 0;
  g.state.buildings[a] = { owner: 1, kind: 'settlement' };
  g.state.current = 1;
  setHands(g, { 1: RICH });
  assert.ok(!legalRoadSpots(g.state, 1).includes(e), 'seat 0 owns this edge');
  refused(g, seat(1), { type: 'placeRoad', edge: e }, /can't build a road there/);
});
