// Desert Caravans (CAR-*): docs/EXPANSIONS.md "Desert Caravans".

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEGACY_DEFAULTS, apply, createGameEvent, legalCommands, longestRoadLength, makeRng, viewEvent, viewState, victoryPoints } from '../../index.ts';
import type { GameState } from '../../index.ts';
import { mainTurn, players, refusal, started, step } from '../river/testkit.ts';
import { CAMELS, camelSides, caravan, openTrails, type CaravanState } from './index.ts';

const cv = (s: GameState) => s.ext.caravan as CaravanState;
const bid = (grain: number, wool: number) => ({ grain, wool });
const winnerOf = (events: { type: string }[]) => (events.find((e) => e.type === 'caravan.revealed') as unknown as { winner: number | null }).winner;

/** Main-phase game where seat 0 can build a settlement on `spot` (one of its roads touches it). */
function readyToBuild(): { s: GameState; spot: string } {
  const s0 = started(['caravan']);
  const spot = Object.keys(s0.board.vertices).find((v) => !s0.buildings[v] && s0.board.vertices[v].neighbors.every((n) => !s0.buildings[n]))!;
  const s = mainTurn(s0, 0, { brick: 1, lumber: 1, wool: 1, grain: 1 });
  s.roads[s.board.vertices[spot].edges[0]] = 0;
  return { s, spot };
}
/** Seat 0 builds; everyone then holds the given hands (grain, wool) and the vote is open. */
function openVote(hands: [number, number][]): GameState {
  const { s, spot } = readyToBuild();
  const built = step(s, 0, { type: 'placeSettlement', vertex: spot }).state;
  hands.forEach(([grain, wool], seat) => Object.assign(built.players[seat].hand, { grain, wool }));
  return built;
}

test('CAR-1, CAR-2: the oasis is the desert; three trails start at its corners 0, 2 and 4', () => {
  const s = apply(null, createGameEvent({ players, seed: 4, rules: { modules: ['caravan'], options: { ...LEGACY_DEFAULTS } } }));
  const desert = s.board.hexes.find((h) => h.terrain === 'desert')!;
  assert.equal(s.board.ext!.caravan.oasis, desert.id);
  assert.equal(cv(s).trails.length, 3);
  assert.equal(new Set(cv(s).trails.map((t) => t.path[0])).size, 3);
  for (const t of cv(s).trails) assert.equal(s.board.vertices[t.path[0]].hexes.includes(desert.id), true);
});

test('CAR-1: with no desert the oasis is the land tile nearest the centre and keeps producing', () => {
  const ev = createGameEvent({ players, seed: 4, rules: { modules: ['caravan'] } });
  if (ev.type !== 'gameCreated') throw new Error();
  const board = { ...ev.board, hexes: ev.board.hexes.map((h) => (h.terrain === 'desert' ? { ...h, terrain: 'fields', number: 5 } : h)), ext: undefined };
  const made = caravan.board!(board, { rules: ev.rules, rng: makeRng(1), players: 3 });
  assert.equal(made.ext!.caravan.oasis, '0,0');
});

test('CAR-10: setup placements start no vote; a settlement in the main game opens one prompt per seat, in seat order', () => {
  const s0 = started(['caravan']);
  assert.deepEqual(s0.pending, []);
  const s = openVote([[0, 0], [0, 0], [0, 0]]);
  assert.deepEqual(s.pending.map((p) => [p.kind, p.seat]), [['caravan.vote', 0], ['caravan.vote', 1], ['caravan.vote', 2]]);
});

test('CAR-10, CAR-25: a city upgrade starts a vote too', () => {
  const s0 = started(['caravan']);
  const v = Object.entries(s0.buildings).find(([, b]) => b.owner === 0)![0];
  const s = mainTurn(s0, 0, { grain: 2, ore: 3 });
  assert.equal(step(s, 0, { type: 'placeCity', vertex: v }).state.pending.length, 3);
});

test('CAR-10: no vote when no trail can grow (supply of 22 used up)', () => {
  const { s, spot } = readyToBuild();
  cv(s).trails[0].edges = Object.keys(s.board.edges).slice(0, CAMELS);
  assert.deepEqual(openTrails(s), []);
  assert.deepEqual(step(s, 0, { type: 'placeSettlement', vertex: spot }).state.pending, []);
});

test('CAR-11: a bid is only grain and wool you hold', () => {
  const s = openVote([[1, 0], [0, 0], [0, 0]]);
  assert.match(refusal(s, 0, { type: 'caravan.vote', trail: 0, bid: bid(2, 0) })!, /have/);
  assert.match(refusal(s, 0, { type: 'caravan.vote', trail: 0, bid: { ore: 1 } })!, /grain and wool/);
  assert.equal(refusal(s, 0, { type: 'caravan.vote', trail: 0, bid: bid(1, 0) }), null);
  assert.match(refusal(s, 0, { type: 'caravan.vote', trail: 7, bid: bid(0, 0) })!, /cannot grow/);
});

test('CAR-12, CAR-13: highest total bid wins; only its voters pay (to the bank); others keep their cards', () => {
  let s = openVote([[0, 0], [2, 0], [0, 1]]);
  const bankGrain = s.bank.grain;
  s = step(s, 0, { type: 'caravan.vote', trail: 0, bid: bid(0, 0) }).state;
  s = step(s, 1, { type: 'caravan.vote', trail: 0, bid: bid(2, 0) }).state;
  const last = step(s, 2, { type: 'caravan.vote', trail: 1, bid: bid(0, 1) });
  s = last.state;
  assert.equal(winnerOf(last.events), 0);
  assert.equal(s.players[1].hand.grain, 0, 'winner paid');
  assert.equal(s.players[2].hand.wool, 1, 'loser kept its card');
  assert.equal(s.bank.grain, bankGrain + 2);
  // CAR-14: three sides at the start corner, so the builder is asked to place the camel
  assert.deepEqual(s.pending.map((p) => [p.kind, p.seat]), [['caravan.place', 0]]);
});

test('CAR-12: a tie goes to the builder to break; only the chosen trail\'s voters pay', () => {
  let s = openVote([[1, 0], [1, 0], [0, 0]]);
  s = step(s, 0, { type: 'caravan.vote', trail: 0, bid: bid(1, 0) }).state;
  s = step(s, 1, { type: 'caravan.vote', trail: 1, bid: bid(1, 0) }).state;
  const tie = step(s, 2, { type: 'caravan.vote', trail: 0, bid: bid(0, 0) });
  assert.equal(winnerOf(tie.events), null);
  s = tie.state;
  assert.deepEqual(s.pending.map((p) => [p.kind, p.seat]), [['caravan.choose', 0]]);
  assert.match(refusal(s, 0, { type: 'caravan.choose', trail: 2 })!, /tied/);
  assert.equal(refusal(s, 1, { type: 'caravan.choose', trail: 1 }), 'Nothing to choose');
  s = step(s, 0, { type: 'caravan.choose', trail: 1 }).state;
  assert.equal(s.players[1].hand.grain, 0, 'the chosen trail\'s voter paid');
  assert.equal(s.players[0].hand.grain, 1, 'the builder voted for the other trail and keeps the grain');
});

test('votes are hidden from viewers until the last vote is in', () => {
  let s = openVote([[1, 0], [0, 0], [0, 0]]);
  const r = step(s, 0, { type: 'caravan.vote', trail: 2, bid: bid(1, 0) });
  s = r.state;
  assert.deepEqual(cv(viewState(s, 1)).vote!.votes, { 0: { trail: -1, bid: {} } });
  assert.deepEqual(cv(viewState(s, 0)).vote!.votes[0], { trail: 2, bid: bid(1, 0) }, 'you see your own vote');
  assert.deepEqual(cv(s).vote!.votes[0], { trail: 2, bid: bid(1, 0) }, 'the engine keeps the real vote');
  assert.equal((viewEvent(r.events[0], s, 1) as { trail?: number }).trail, -1);
  assert.equal((viewEvent(r.events[0], s, 0) as { trail?: number }).trail, 2);
  s = step(s, 1, { type: 'caravan.vote', trail: 0, bid: bid(0, 0) }).state;
  s = step(s, 2, { type: 'caravan.vote', trail: 1, bid: bid(0, 0) }).state;
  assert.deepEqual(cv(viewState(s, 1)).vote, cv(s).vote, 'nothing hidden once the votes are in');
});

test('CAR-12: if every bid is 0 the builder chooses any trail', () => {
  let s = openVote([[0, 0], [0, 0], [0, 0]]);
  for (const seat of [0, 1, 2]) s = step(s, seat, { type: 'caravan.vote', trail: seat, bid: bid(0, 0) }).state;
  assert.deepEqual(s.pending.map((p) => [p.kind, p.seat]), [['caravan.choose', 0]]);
  assert.deepEqual(legalCommands(s, 0).map((c) => (c as { trail?: number }).trail), [0, 1, 2]);
});

test('CAR-12: a lone voter with a bid wins and pays', () => {
  let s = openVote([[2, 0], [0, 0], [0, 0]]);
  s = step(s, 0, { type: 'caravan.vote', trail: 2, bid: bid(2, 0) }).state;
  s = step(s, 1, { type: 'caravan.vote', trail: 0, bid: bid(0, 0) }).state;
  s = step(s, 2, { type: 'caravan.vote', trail: 1, bid: bid(0, 0) }).state;
  assert.equal(s.players[0].hand.grain, 0);
  assert.equal(s.pending[0].kind, 'caravan.place');
  assert.equal((s.pending[0] as { trail?: number }).trail, 2);
});

test('CAR-14, CAR-15: the builder places the camel; the trail end moves; a camel never repeats a corner', () => {
  let s = openVote([[0, 0], [0, 0], [0, 0]]);
  for (const seat of [0, 1, 2]) s = step(s, seat, { type: 'caravan.vote', trail: 0, bid: bid(0, 0) }).state;
  s = step(s, 0, { type: 'caravan.choose', trail: 0 }).state; // all bids 0: the builder picks
  assert.equal(s.pending[0].kind, 'caravan.place');
  const sides = camelSides(s, 0);
  assert.equal(sides.length, 3);
  assert.match(refusal(s, 1, { type: 'caravan.place', edge: sides[0] })!, /Nothing to place/);
  assert.match(refusal(s, 0, { type: 'caravan.place', edge: 'nope' })!, /can't go/);
  const start = cv(s).trails[0].path[0];
  s = step(s, 0, { type: 'caravan.place', edge: sides[0] }).state;
  assert.deepEqual(s.pending, []);
  assert.equal(cv(s).vote, null);
  assert.deepEqual(cv(s).trails[0].edges, [sides[0]]);
  assert.notEqual(cv(s).trails[0].path[1], start);
  assert.ok(!camelSides(s, 0).includes(sides[0]));
  for (const e of camelSides(s, 0)) assert.ok(!s.board.edges[e].vertices.every((v) => v !== cv(s).trails[0].path[1]));
});

test('CAR-14: a trail with exactly one legal side gets its camel without asking', () => {
  const { s, spot } = readyToBuild();
  const from = cv(s).trails[0].path[0];
  const [a, b, c] = s.board.vertices[from].edges;
  cv(s).trails[1].edges = [a, b]; // pretend two of the three sides already hold camels
  assert.deepEqual(camelSides(s, 0), [c]);
  let t = step(s, 0, { type: 'placeSettlement', vertex: spot }).state;
  // trail 0 is the only trail left that can grow from a cut-off start: vote for it
  const open = openTrails(t);
  assert.ok(open.includes(0));
  for (const seat of [0, 1, 2]) t = step(t, seat, { type: 'caravan.vote', trail: 0, bid: bid(0, 0) }).state;
  // the builder picks trail 0 (only trail voted); with all-zero bids and several open trails that is a choice
  if (t.pending[0]?.kind === 'caravan.choose') t = step(t, 0, { type: 'caravan.choose', trail: 0 }).state;
  assert.deepEqual(t.pending, []);
  assert.deepEqual(cv(t).trails[0].edges, [c]);
});

test('CAR-14: a trail that cannot grow is stopped and cannot be voted for', () => {
  const { s } = readyToBuild();
  const from = cv(s).trails[0].path[0];
  cv(s).trails[1].edges = [...s.board.vertices[from].edges];
  assert.deepEqual(camelSides(s, 0), []);
  assert.ok(!openTrails(s).includes(0));
});

test('CAR-16: a road under a camel counts 2 in the longest route', () => {
  const s = started(['caravan']);
  s.roads = {};
  s.buildings = {};
  const v = Object.keys(s.board.vertices).find((k) => s.board.vertices[k].edges.length === 3 && s.board.vertices[k].hexes.length === 3)!;
  const [e1, e2] = s.board.vertices[v].edges;
  s.roads[e1] = 0;
  s.roads[e2] = 0;
  assert.equal(longestRoadLength(s, 0), 2);
  cv(s).trails[2].edges = [e1];
  assert.equal(longestRoadLength(s, 0), 3);
});

test('CAR-17: each home on a camel side scores +1 VP, at most 3 per player', () => {
  const s = started(['caravan']);
  s.buildings = {};
  s.longestRoad = null;
  const none = victoryPoints(s, 0);
  const five = Object.keys(s.board.edges).slice(0, 5);
  cv(s).trails[0].edges = five;
  const homes = [...new Set(five.flatMap((e) => s.board.edges[e].vertices))];
  homes.slice(0, 2).forEach((v) => (s.buildings[v] = { kind: 'settlement', owner: 0 }));
  assert.equal(victoryPoints(s, 0), none + 2 + 2); // 2 homes (1 VP each) + 2 camel points
  homes.slice(2, 5).forEach((v) => (s.buildings[v] = { kind: 'city', owner: 0 }));
  assert.equal(victoryPoints(s, 0), none + 2 + homes.slice(2, 5).length * 2 + 3); // cap at 3
});
