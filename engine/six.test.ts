// 5-6 players: the 30-tile board, bigger bank and deck, and the Special Building Phase.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  apply,
  cardTotals,
  createGameEvent,
  decide,
  emptyHand,
  hexNeighbors,
  hexId,
  legalCommands,
  makeRng,
  RESOURCES,
  replay,
  type Actor,
  type Command,
  type GameEvent,
  type GameState,
  type HouseRules,
} from './index.ts';

const seat = (n: number): Actor => ({ kind: 'seat', seat: n });

function newGame(players: number, rules: Partial<HouseRules> = {}, seed = 7) {
  const log: GameEvent[] = [createGameEvent({ players: Array.from({ length: players }, (_, i) => ({ name: `P${i}` })), seed, rules })];
  return { state: apply(null, log[0]), log };
}
type G = ReturnType<typeof newGame>;

function run(g: G, who: number, cmd: Command) {
  const res = decide(g.state, seat(who), cmd, makeRng(g.log.length));
  assert.ok(res.ok, res.ok ? '' : `${cmd.type}: ${res.error}`);
  if (res.ok) for (const e of res.events) { g.state = apply(g.state, e); g.log.push(e); }
}
const refusedWith = (g: G, who: number, cmd: Command, pattern: RegExp) => {
  const res = decide(g.state, seat(who), cmd, makeRng(1));
  assert.ok(!res.ok, `${cmd.type} should be refused`);
  if (!res.ok) assert.match(res.error, pattern);
};

/** Setup played by the first legal move; then the first player rolls (a seeded roll that is not 7). */
function mainGame(players: number, rules: Partial<HouseRules> = {}, seed = 7): G {
  const g = newGame(players, rules, seed);
  while (g.state.phase === 'setup') run(g, g.state.current, legalCommands(g.state, g.state.current)[0]);
  return g;
}
/** Roll with forced dice (admin) so the test never meets a 7. */
function forcedRoll(g: G, dice: [number, number] = [2, 3]) {
  const res = decide(g.state, { kind: 'admin', seat: 0 }, { type: 'admin.forceDice', dice }, makeRng(1));
  assert.ok(res.ok);
  if (res.ok) for (const e of res.events) { g.state = apply(g.state, e); g.log.push(e); }
  run(g, g.state.current, { type: 'roll' });
}

test('the 5-6 player base board has 30 tiles, 2 deserts, 28 tokens and 11 harbors', () => {
  for (const players of [5, 6]) {
    const ev = createGameEvent({ players: Array.from({ length: players }, (_, i) => ({ name: `P${i}` })), seed: players });
    assert.equal(ev.type, 'gameCreated');
    if (ev.type !== 'gameCreated') return;
    const b = ev.board;
    assert.equal(b.hexes.length, 30);
    assert.equal(b.hexes.filter((h) => h.terrain === 'desert').length, 2);
    assert.equal(b.hexes.filter((h) => h.number !== null).length, 28);
    const count = (t: string) => b.hexes.filter((h) => h.terrain === t).length;
    assert.deepEqual(['forest', 'pasture', 'fields', 'hills', 'mountains'].map(count), [6, 6, 6, 5, 5]);
    assert.equal(b.ports.length, 11);
    assert.equal(b.ports.filter((p) => p.kind === 'any').length, 5, 'BASE-H56: 5 any-card harbors');
    assert.equal(b.ports.filter((p) => p.kind === 'wool').length, 2, 'BASE-H56: wool twice');
    // No 6 or 8 touches another (the default house rule), and no two harbors share a corner.
    const red = new Set(b.hexes.filter((h) => h.number === 6 || h.number === 8).map((h) => h.id));
    for (const id of red) {
      const [q, r] = id.split(',').map(Number);
      assert.ok(!hexNeighbors(q, r).some(([a, c]) => red.has(hexId(a, c))), `6/8 touch at ${id}`);
    }
    const corners = b.ports.flatMap((p) => b.edges[p.edge].vertices);
    assert.equal(new Set(corners).size, corners.length);
    assert.equal(ev.rules.specialBuild, true, 'on by default');
  }
});

test('the bank and development deck grow for 5-6 players; smaller games are unchanged', () => {
  const six = newGame(6).state;
  for (const r of RESOURCES) assert.equal(six.bank[r], 24);
  assert.equal(Object.values(six.devDeck).reduce((a, b) => a + b, 0), 34);
  assert.equal(six.devDeck.knight, 20);
  const four = newGame(4).state;
  for (const r of RESOURCES) assert.equal(four.bank[r], 19);
  assert.equal(Object.values(four.devDeck).reduce((a, b) => a + b, 0), 25);
  assert.equal(four.rules.specialBuild, undefined, 'no Special Building Phase below 5 players');
  assert.equal(four.board.hexes.length, 19);
  assert.equal(cardTotals({ ...four.rules, modules: ['knights', 'oil'] }, 4).paper, 12);
  assert.equal(cardTotals({ ...four.rules, modules: ['knights', 'oil'] }, 6).paper, 18);
  assert.equal(cardTotals({ ...four.rules, modules: ['knights', 'oil'] }, 6).oil, 21); // OIL-20: official supply
});

test('the room can switch the Special Building Phase off for 5-6 players', () => {
  const g = newGame(6, { specialBuild: false });
  assert.equal(g.state.rules.specialBuild, false);
});

test('a board made for fewer players is refused at game creation', () => {
  assert.throws(() => createGameEvent({ players: Array.from({ length: 6 }, (_, i) => ({ name: `P${i}` })), rules: { modules: ['sea'], scenario: 'sea-first-voyage' } }), /3 to 4 players/);
  assert.doesNotThrow(() => createGameEvent({ players: Array.from({ length: 6 }, (_, i) => ({ name: `P${i}` })), rules: { modules: ['sea'], scenario: 'sea-grand-fleet' } }));
  assert.throws(() => createGameEvent({ players: Array.from({ length: 7 }, (_, i) => ({ name: `P${i}` })) }), /2-6/);
});

test('Special Building Phase: after a turn every other player in order may build or buy, then the next turn starts', () => {
  const g = mainGame(5);
  const first = g.state.current;
  const turn = g.state.turn;
  forcedRoll(g);
  run(g, first, { type: 'endTurn' });
  assert.ok(g.state.sbp, 'the phase is on');
  const others = [1, 2, 3, 4].map((k) => (first + k) % 5);
  assert.equal(g.state.current, others[0], 'the player after the one who just played builds first');
  assert.deepEqual(g.state.sbp, { then: others[0], left: others.slice(1) });
  assert.equal(g.state.turn, turn, 'still the same turn number');
  for (const [i, who] of others.entries()) {
    assert.equal(g.state.current, who);
    assert.ok(g.state.sbp);
    run(g, who, { type: 'endTurn' }); // Pass
    if (i < others.length - 1) assert.equal(g.state.current, others[i + 1]);
  }
  assert.equal(g.state.sbp, undefined);
  assert.equal(g.state.current, others[0], 'the regular turn goes to the next player');
  assert.equal(g.state.hasRolled, false);
  assert.equal(g.state.turn, turn + 1);
  // The log reads sensibly and the whole game replays to the same state.
  assert.deepEqual(replay(g.log), g.state);
});

test('Special Building Phase: building and buying work; trading, cards, rolling and trades do not', () => {
  const g = mainGame(6);
  const first = g.state.current;
  forcedRoll(g);
  run(g, first, { type: 'endTurn' });
  const who = g.state.current;
  // Give the builder cards for a road, a development card and a bank trade.
  g.state.players[who].hand = { ...emptyHand(), brick: 4, lumber: 4, wool: 1, grain: 1, ore: 1 };
  for (const r of RESOURCES) g.state.bank[r] = 24 - g.state.players.reduce((a, p) => a + p.hand[r], 0);
  const legal = legalCommands(g.state, who);
  const types = new Set(legal.map((c) => c.type));
  assert.ok(types.has('placeRoad') && types.has('buyDevCard') && types.has('endTurn'));
  for (const bad of ['roll', 'bankTrade', 'playKnight', 'playMonopoly', 'offerTrade']) assert.ok(!types.has(bad as never), bad);
  refusedWith(g, who, { type: 'roll' }, /only build or buy/);
  refusedWith(g, who, { type: 'bankTrade', give: 'brick', get: 'ore' }, /only build or buy/);
  refusedWith(g, who, { type: 'offerTrade', give: { brick: 1 }, want: { ore: 1 } }, /only build or buy/);
  refusedWith(g, who, { type: 'playKnight' }, /only build or buy/);
  refusedWith(g, first, { type: 'endTurn' }, /Not your turn/);
  const road = legal.find((c) => c.type === 'placeRoad')!;
  run(g, who, road);
  run(g, who, { type: 'buyDevCard' });
  assert.equal(g.state.players[who].devNew.knight + g.state.players[who].devNew.vp + g.state.players[who].devNew.roadBuilding + g.state.players[who].devNew.yearOfPlenty + g.state.players[who].devNew.monopoly, 1);
  run(g, who, { type: 'endTurn' });
  // The card bought in the phase can be played in that player's next turn: it is no longer "new" once their slot ended.
  assert.equal(Object.values(g.state.players[who].devNew).reduce((a, b) => a + b, 0), 0);
});

test('with the phase switched off, 5-6 players go straight to the next turn', () => {
  const g = mainGame(5, { specialBuild: false });
  const first = g.state.current;
  forcedRoll(g);
  run(g, first, { type: 'endTurn' });
  assert.equal(g.state.sbp, undefined);
  assert.notEqual(g.state.current, first);
});

test('a 4-player game never has the phase and a saved 4-player log replays as before', () => {
  const g = mainGame(4);
  forcedRoll(g);
  const first = g.state.current;
  run(g, first, { type: 'endTurn' });
  const ended = g.log.find((e) => e.type === 'turnEnded');
  assert.ok(ended && !('sbp' in ended));
  assert.equal(g.state.sbp, undefined);
  assert.deepEqual(replay(g.log), g.state);
});

test('Fisherfolk, Oil Wells, Keeps & Raiders and the other rule sets set up on the 30-tile board', () => {
  const ev = createGameEvent({ players: Array.from({ length: 6 }, (_, i) => ({ name: `P${i}` })), seed: 3, rules: { modules: ['fish', 'oil', 'river', 'caravan', 'harbor', 'knights', 'helpers'] } });
  if (ev.type !== 'gameCreated') throw new Error();
  const b = ev.board;
  const fishExt = b.ext!.fish as { grounds: string[]; lake: string | null };
  assert.equal(fishExt.grounds.length, 8);
  assert.ok(fishExt.lake);
  for (const id of fishExt.grounds) {
    const h = b.hexes.find((x) => x.id === id)!;
    assert.equal(h.terrain, 'sea');
    assert.ok(h.number !== null);
    const touchesLand = b.vertices[Object.keys(b.vertices).find((v) => b.vertices[v].hexes.includes(id) && b.vertices[v].hexes.length > 1)!];
    assert.ok(touchesLand);
  }
  assert.equal((b.ext!.oil as { wells: string[] }).wells.length, 4); // OIL-20: official, 4 springs with 5-6 players
  assert.equal((b.ext!.knights as { deckOrder: Record<string, string[]> }).deckOrder.trade.length, 18); // KNT-2 official: no extra cards at 5-6
  assert.ok((b.ext!.river as { edges: string[] }).edges.length >= 3);
  assert.ok(b.ext!.caravan.oasis);
  const g = mainGame(6, { modules: ['helpers'] });
  assert.equal(g.state.ext.helpers.held.filter((h: unknown) => h).length, 6, 'every player gets a helper');
  assert.equal(g.state.ext.helpers.display.length, 3);
  assert.equal(g.state.ext.helpers.stack.length, 1);
});
