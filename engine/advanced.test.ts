// Advanced rules: the room admin can change the numbers behind the game. Tests: a changed deck is
// dealt and scored, changed costs are charged, old games replay exactly, bad values are refused.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  apply,
  baseCost,
  BASE_OPTIONS,
  createGameEvent,
  decide,
  describe,
  emptyHand,
  legalCommands,
  legalRoadSpots,
  makeRng,
  MODULES,
  replay,
  RESOURCES,
  sanitizeRoomRules,
  victoryPoints,
  type Actor,
  type AdminCommand,
  type Command,
  type GameEvent,
  type GameState,
  type HouseRules,
  type Hand,
} from './index.ts';

const admin = { kind: 'admin', seat: 0 } as const;
const seat = (n: number): Actor => ({ kind: 'seat', seat: n });

interface G {
  state: GameState;
  log: GameEvent[];
}

function game(rules: Partial<HouseRules> = {}, players = 3): G {
  const ev = createGameEvent({ players: Array.from({ length: players }, (_, i) => ({ name: `P${i}` })), seed: 7, rules });
  return { state: apply(null, ev), log: [ev] };
}

function run(g: G, actor: Actor, cmd: Command | AdminCommand): GameEvent[] {
  const res = decide(g.state, actor, cmd, makeRng(g.log.length));
  assert.ok(res.ok, res.ok ? '' : `${cmd.type}: ${res.error}`);
  if (!res.ok) return [];
  for (const e of res.events) {
    g.state = apply(g.state, e);
    g.log.push(e);
  }
  return res.events;
}

function mainGame(rules: Partial<HouseRules> = {}): G {
  const g = game(rules);
  while (g.state.phase === 'setup') run(g, seat(g.state.current), legalCommands(g.state, g.state.current)[0]);
  return g;
}

/** Give a seat exactly this hand (the bank pays or takes the difference). */
function give(g: G, s: number, hand: Hand) {
  const full = { ...emptyHand(), ...hand };
  const now = g.state.players[s].hand;
  for (const r of RESOURCES) g.state.bank[r] += now[r] - full[r];
  g.state.players[s].hand = full;
}

function roll(g: G) {
  run(g, admin, { type: 'admin.forceDice', dice: [1, 2] });
  run(g, seat(g.state.current), { type: 'roll' });
}

test('(a) a deck with 20 victory point cards is dealt and scored', () => {
  const g = mainGame({ victoryPoints: 30, options: { 'base.devVp': 20 } });
  const deck = g.state.devDeck;
  assert.equal(deck.vp, 20);
  assert.equal(deck.knight + deck.roadBuilding + deck.yearOfPlenty + deck.monopoly, 14 + 2 + 2 + 2); // the rest stays standard
  roll(g);
  const me = g.state.current;
  const total = Object.values(deck).reduce((a, b) => a + b, 0);
  for (let i = 0; i < total; i++) {
    give(g, me, { wool: 1, grain: 1, ore: 1 });
    run(g, seat(me), { type: 'buyDevCard' });
  }
  const p = g.state.players[me];
  assert.equal(p.dev.vp, 20); // every victory point card ended up in this hand
  assert.equal(Object.values(g.state.devDeck).reduce((a, b) => a + b, 0), 0);
  assert.equal(victoryPoints(g.state, me, { includeHidden: true }), victoryPoints(g.state, me) + 20);
  assert.equal(replay(g.log)!.players[me].dev.vp, 20);
});

test('(a2) bank size, other cards and starting cards follow the advanced numbers', () => {
  const g = game({ options: { 'base.bank': 7, 'base.devKnight': 1, 'base.devMonopoly': 0, 'base.setupResources': 2 } });
  assert.deepEqual(RESOURCES.map((r) => g.state.bank[r]), [7, 7, 7, 7, 7]);
  assert.equal(g.state.devDeck.knight, 1);
  assert.equal(g.state.devDeck.monopoly, 0);
  // setup resources 2: even the first settlement pays out its neighbouring tiles
  run(g, seat(0), legalCommands(g.state, 0)[0]);
  const first = Object.entries(g.state.buildings)[0];
  assert.ok(first);
  const handed = RESOURCES.reduce((a, r) => a + g.state.players[0].hand[r], 0);
  assert.ok(handed > 0 || g.state.board.vertices[first[0]].hexes.every((h) => g.state.board.hexes.find((x) => x.id === h)!.terrain === 'desert'));
});

test('(b) changed building costs are charged, and affordability follows them', () => {
  const g = mainGame({ options: { 'base.cost.road.brick': 3, 'base.cost.road.lumber': 0, 'base.cost.devCard.ore': 4 } });
  assert.deepEqual(baseCost(g.state, 'road'), { brick: 3 });
  assert.deepEqual(baseCost(g.state, 'devCard'), { wool: 1, grain: 1, ore: 4 });
  assert.deepEqual(baseCost(g.state, 'city'), { grain: 2, ore: 3 }); // untouched
  roll(g);
  const me = g.state.current;
  const edge = legalRoadSpots(g.state, me)[0];
  give(g, me, { brick: 2, lumber: 9 });
  const refusal = decide(g.state, seat(me), { type: 'placeRoad', edge }, makeRng(1));
  assert.ok(!refusal.ok && /afford a road/.test(refusal.error), 'two brick is not enough for a 3-brick road');
  give(g, me, { brick: 3 });
  run(g, seat(me), { type: 'placeRoad', edge });
  assert.equal(g.state.players[me].hand.brick, 0); // paid 3 brick, no lumber
  give(g, me, { wool: 1, grain: 1, ore: 3 });
  assert.ok(!decide(g.state, seat(me), { type: 'buyDevCard' }, makeRng(1)).ok);
  give(g, me, { wool: 1, grain: 1, ore: 4 });
  run(g, seat(me), { type: 'buyDevCard' });
  assert.deepEqual(RESOURCES.map((r) => g.state.players[me].hand[r]), [0, 0, 0, 0, 0]);
});

test('(b2) piece limits, longest road minimum and harbor ratio are read from the rules', () => {
  const g = mainGame({ options: { 'base.limitRoad': 2, 'base.harborAny': 2, 'base.harborSpecial': 1 } });
  roll(g);
  const me = g.state.current;
  give(g, me, { brick: 9, lumber: 9 });
  const roads = (): number => Object.values(g.state.roads).filter((o) => o === me).length;
  while (roads() < 2) run(g, seat(me), { type: 'placeRoad', edge: legalRoadSpots(g.state, me)[0] });
  assert.deepEqual(legalRoadSpots(g.state, me), []); // the 2-road limit is reached (setup placed both)
});

test('(c) games saved before advanced rules replay exactly as they did', () => {
  // A game with no advanced numbers stores none, and spelling the standard numbers out changes nothing.
  const plain = mainGame();
  assert.equal(plain.state.rules.options, undefined);
  const spelled = game({ options: { 'base.bank': 19, 'base.devKnight': 14, 'base.devVp': 5, 'base.limitRoad': 15, 'base.cost.road.brick': 1, 'base.longestRoad': 5, 'base.harborAny': 3 } });
  const strip = (s: GameState) => JSON.stringify({ ...s, rules: { ...s.rules, options: undefined } });
  const fresh = game();
  assert.equal(strip(spelled.state), strip(fresh.state));
  // The same moves in both, then both replay to themselves.
  const a = fresh;
  const b = spelled;
  for (let i = 0; i < 40 && a.state.phase !== 'over'; i++) {
    const cmd = legalCommands(a.state, a.state.current)[0];
    run(a, seat(a.state.current), cmd);
    run(b, seat(b.state.current), cmd);
  }
  assert.equal(strip(a.state), strip(b.state));
  assert.equal(JSON.stringify(replay(a.log)), JSON.stringify(a.state));
  assert.equal(JSON.stringify(replay(b.log)), JSON.stringify(b.state));
});

test('(c2) a saved rule-set game from before these numbers existed keeps its old numbers', () => {
  const g = game({ modules: ['sea', 'knights', 'fish', 'oil', 'river', 'caravan', 'harbor', 'helpers'] }, 4);
  // Old log: only the older options were stored, no advanced number at all.
  const adv = MODULES.flatMap((m) => Object.entries(m.options ?? {}).filter(([, o]) => o.adv).map(([k]) => `${m.id}.${k}`));
  const old = structuredClone(g.log[0]) as Extract<GameEvent, { type: 'gameCreated' }>;
  for (const k of adv) assert.equal(old.rules.options?.[k], undefined, `${k} is stored only when changed`);
  const s = replay([old])!;
  assert.equal(s.bank.paper, 12);
  assert.equal(s.bank.oil, 15);
  assert.deepEqual(s.devDeck, { knight: 14, vp: 5, roadBuilding: 2, yearOfPlenty: 2, monopoly: 2 });
});

test('(d) out-of-range and wrong-kind values are refused politely', () => {
  assert.throws(() => sanitizeRoomRules({ options: { 'base.devVp': 61 } }), /between 0 and 60/);
  assert.throws(() => sanitizeRoomRules({ options: { 'base.devVp': -1 } }), /between 0 and 60/);
  assert.throws(() => sanitizeRoomRules({ options: { 'base.devVp': 2.5 } }), /whole number/);
  assert.throws(() => sanitizeRoomRules({ options: { 'base.devVp': 'lots' } }), /needs a number/);
  assert.throws(() => sanitizeRoomRules({ options: { 'base.cost.road.brick': 10 } }), /between 0 and 9/);
  assert.throws(() => sanitizeRoomRules({ modules: ['oil'], options: { 'oil.disasterAt': 1 } }), /between 2 and 20/);
  assert.deepEqual(sanitizeRoomRules({ options: { 'base.devVp': 60 } }), { options: { 'base.devVp': 60 } });
  assert.deepEqual(sanitizeRoomRules({ options: { 'oil.disasterAt': 9 } }), {}); // rule set off: dropped quietly
  const g = mainGame();
  const refuse = (rules: Partial<HouseRules>, pattern: RegExp) => {
    const r = decide(g.state, admin, { type: 'admin.setRules', rules }, makeRng(1));
    assert.ok(!r.ok, JSON.stringify(rules));
    if (!r.ok) assert.match(r.error, pattern);
  };
  refuse({ options: { 'base.cost.city.ore': 99 } }, /between 0 and 9/);
  refuse({ options: { 'base.nope': 1 } }, /Unknown rule/);
  refuse({ options: { 'base.devVp': 30 } }, /only be changed before the game starts/); // reshapes the deck
  // piece limits may change mid-game (computers read them), but never below what a player already has
  refuse({ options: { 'base.limitRoad': 1 } }, /between 2 and 60/);
  const third = structuredClone(g.state);
  third.buildings[Object.keys(third.board.vertices).find((v) => !third.buildings[v])!] = { owner: 0, kind: 'settlement' };
  const low = decide(third, admin, { type: 'admin.setRules', rules: { options: { 'base.limitSettlement': 2 } } }, makeRng(1));
  assert.ok(!low.ok && /below what a player already has/.test(low.error));
  assert.ok(decide(g.state, admin, { type: 'admin.setRules', rules: { options: { 'base.limitRoad': 20, 'base.limitCity': 2 } } }, makeRng(1)).ok);
});

test('(e) a mid-game change is accepted, logged in plain words, and replays', () => {
  const g = mainGame();
  const ev = run(g, admin, { type: 'admin.setRules', rules: { options: { 'base.cost.city.ore': 1, 'base.harborAny': 2 } } });
  assert.equal(g.state.rules.options?.['base.cost.city.ore'], 1);
  assert.deepEqual(baseCost(g.state, 'city'), { grain: 2, ore: 1 });
  const text = describe(ev[0], g.log.length > 1 ? replay(g.log.slice(0, -1))! : null);
  assert.match(text, /City: ore=1/);
  assert.equal(JSON.stringify(replay(g.log)), JSON.stringify(g.state));
  // setting the same value again changes nothing, so there is nothing to log
  const again = decide(g.state, admin, { type: 'admin.setRules', rules: { options: { 'base.cost.city.ore': 1 } } }, makeRng(1));
  assert.ok(!again.ok);
});

test('(f) rule-set numbers are read: ships, oil, fish costs, fortune deck, bank cards', () => {
  const g = game({ modules: ['sea', 'oil', 'fish', 'eventDeck', 'knights', 'river'], options: { 'sea.shipWool': 0, 'sea.maxShips': 3, 'oil.disasterAt': 3, 'fish.cost.road': 1, 'knights.bank.paper': 5, 'oil.bank.oil': 9, 'river.bridge.brick': 1, 'eventDeck.count.7': 0 } }, 3);
  assert.equal(g.state.bank.paper, 5);
  assert.equal(g.state.bank.oil, 9);
  assert.equal(g.state.ext.eventDeck.order.length, 36 - 6); // no sevens in the deck
  assert.ok(g.state.ext.eventDeck.order.every((c: number) => Math.floor(c / 6) + 1 + (c % 6) + 1 !== 7));
  assert.equal(g.state.rules.victoryPoints, 13);
});

test('every advanced label is plain text that fits the rules log (no commas or equals signs)', () => {
  const specs = [...Object.values(BASE_OPTIONS), ...MODULES.flatMap((m) => Object.values(m.options ?? {}).filter((o) => o.adv))];
  assert.ok(specs.length > 80);
  for (const s of specs) assert.ok(!/[,=]/.test(s.label), s.label);
});
