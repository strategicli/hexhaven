// Fortune Deck: docs/EXPANSIONS.md "Fortune Deck" (FOR-*).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, tradeRatio, type GameEvent, type GameState } from '../../index.ts';
import { cardOf, eventDeck, eventOf } from './index.ts';
import { forceTotal, ready, refused, run, startGame, tryRun } from './testkit.ts';

const deckOf = (s: GameState) => s.ext.eventDeck as { order: number[]; idx: number; last: { w: number; r: number; event?: string } | null; tremor: boolean; market: boolean };

/** Apply a roll of card `w`,`r` with nothing owed (a synthetic rolled event; the deck advances as in a real roll). */
function rollCard(s: GameState, w: number, r: number, reshuffle?: number[]): GameState {
  const dice = { white: [w, r] as [number, number], total: w + r, extra: { eventDeck: { w, r, ...(reshuffle ? { order: reshuffle } : {}) } } };
  return apply(s, { type: 'rolled', seat: s.current, dice, gains: {} });
}
const drawn = (s: GameState, w: number, r: number) => apply(s, { type: 'eventDeck.drawn', w, r, event: eventOf(w, r) } as GameEvent);

test('FOR-1 the deck has 36 distinct pairs and the sums match two dice', () => {
  const s = startGame(['eventDeck']);
  const cards = deckOf(s).order.map(cardOf);
  assert.equal(new Set(cards.map((c) => c.join())).size, 36);
  const sums: Record<number, number> = {};
  for (const [w, r] of cards) sums[w + r] = (sums[w + r] ?? 0) + 1;
  for (let t = 2; t <= 12; t++) assert.equal(sums[t], 6 - Math.abs(t - 7), `sum ${t}`);
});

test('FOR-10 a roll draws the next card and uses it as the two number dice', () => {
  let s = startGame(['eventDeck']);
  const first = cardOf(deckOf(s).order[0]);
  s = run(s, s.current, { type: 'roll' });
  assert.deepEqual(s.dice?.white, first);
  assert.equal(s.dice?.total, first[0] + first[1]);
  assert.equal(deckOf(s).idx, 1);
});

test('FOR-11 with 5 or fewer cards left the deck reshuffles to 36 before the draw', () => {
  let s = startGame(['eventDeck']);
  for (let i = 0; i < 31; i++) s = rollCard(s, 1, 1);
  assert.equal(deckOf(s).idx, 31); // 5 cards remain
  s = { ...s, hasRolled: false };
  const before = deckOf(s).order;
  const r = tryRun(s, s.current, { type: 'roll' });
  assert.ok(r.ok);
  if (!r.ok) return;
  const rolled = r.events.find((e) => e.type === 'rolled');
  const fresh = (rolled as unknown as { dice: { extra: { eventDeck: { order?: number[] } } } }).dice.extra.eventDeck.order;
  assert.equal(fresh?.length, 36);
  s = r.events.reduce<GameState>((st, e) => apply(st, e), s);
  assert.equal(deckOf(s).idx, 1);
  assert.equal(deckOf(s).order.length, 36);
  assert.notDeepEqual(deckOf(s).order, before);
});

test('FOR-12 forced dice use their values, draw nothing and run no event', () => {
  let s = startGame(['eventDeck']);
  s = { ...s, forcedDice: [1, 2] }; // would be Plentiful Year if drawn
  const order = deckOf(s).order;
  s = run(s, s.current, { type: 'roll' });
  assert.deepEqual(s.dice?.white, [1, 2]);
  assert.equal(deckOf(s).idx, 0);
  assert.deepEqual(deckOf(s).order, order);
  assert.equal(deckOf(s).last, null);
  assert.equal(s.pending.length, 0);
});

test('FOR-13 no card with an event totals 7', () => {
  for (let w = 1; w <= 6; w++) for (let r = 1; r <= 6; r++) if (eventOf(w, r)) assert.notEqual(w + r, 7);
  assert.equal([1, 2, 3, 4, 5, 6].flatMap((w) => [1, 2, 3, 4, 5, 6].filter((r) => eventOf(w, r))).length, 10);
});

test('FOR-14 Plentiful Year: every player may take a resource, or decline', () => {
  let s = drawn(startGame(['eventDeck']), 1, 2);
  assert.equal(s.pending.filter((p) => p.kind === 'eventDeck.pick').length, 3);
  s = run(s, 1, { type: 'eventDeck.pick', resource: 'ore' });
  s = run(s, 0, { type: 'eventDeck.pick', resource: null });
  assert.equal(s.players[1].hand.ore, 1 + (startGame(['eventDeck']).players[1].hand.ore));
  assert.ok(refused(s, 0, { type: 'eventDeck.pick', resource: 'ore' }));
});

test('FOR-14 Tremor: no roads for the rest of the turn, cleared next turn', () => {
  let s = ready(drawn(startGame(['eventDeck']), 2, 1));
  s.players[0].hand.brick = 2;
  s.players[0].hand.lumber = 2;
  assert.equal(deckOf(s).tremor, true);
  assert.ok(refused(s, 0, { type: 'placeRoad', edge: Object.keys(s.board.edges)[0] }));
  assert.ok(refused(s, 0, { type: 'playRoadBuilding' }));
  s = run(s, 0, { type: 'endTurn' });
  assert.equal(deckOf(s).tremor, false);
});

test('FOR-14 Helpful Neighbors: lowest public VP take a resource; all tied means nobody', () => {
  let s = drawn(startGame(['eventDeck']), 1, 3);
  assert.equal(s.pending.length, 0);
  const t = startGame(['eventDeck']);
  t.longestRoad = 0; // seat 0 is ahead, seats 1 and 2 tied for fewest
  s = drawn(t, 1, 3);
  assert.deepEqual(s.pending.map((p) => p.seat).sort(), [1, 2]);
});

test('FOR-14 Harvest Feast: each player with a city takes 1 grain', () => {
  const t = startGame(['eventDeck']);
  const v = Object.keys(t.buildings).find((k) => t.buildings[k].owner === 1)!;
  t.buildings[v] = { kind: 'city', owner: 1 };
  const grain = t.players.map((p) => p.hand.grain);
  const s = drawn(t, 3, 1);
  assert.deepEqual(s.players.map((p) => p.hand.grain), grain.map((g, i) => g + (i === 1 ? 1 : 0)));
});

test('FOR-14 Market Day: the active player\'s best ratio is 1 lower, never below 2', () => {
  const s = drawn(startGame(['eventDeck']), 2, 2);
  assert.equal(tradeRatio(s, s.current, 'ore'), 3);
  const other = (s.current + 1) % 3;
  assert.equal(tradeRatio(s, other, 'ore'), tradeRatio({ ...s, ext: { eventDeck: { ...deckOf(s), market: false } } }, other, 'ore'));
  const t = { ...s, rules: { ...s.rules, bankRatio: 2 } };
  assert.equal(tradeRatio(t, t.current, 'ore'), 2);
});

test('FOR-14 Open Road: the active player builds 1 free road', () => {
  const s = drawn(startGame(['eventDeck']), 1, 4);
  assert.deepEqual(s.pending[0], { kind: 'roadBuilding', seat: s.current, left: 1 });
});

test('FOR-14 Lean Winter: players with more than 5 cards discard 1 card of their choice', () => {
  const t = startGame(['eventDeck']);
  t.players[1].hand.brick = 6;
  let s = drawn(t, 4, 1);
  assert.deepEqual(s.pending.map((p) => [p.kind, p.seat]), [['eventDeck.discard', 1]]);
  assert.ok(refused(s, 1, { type: 'eventDeck.discard', card: 'ore' }));
  s = run(s, 1, { type: 'eventDeck.discard', card: 'brick' });
  assert.equal(s.players[1].hand.brick, 5);
  assert.equal(s.pending.length, 0);
});

test('FOR-14 Wandering Peddler: the active player may swap 1 card for a resource, or decline', () => {
  const t = startGame(['eventDeck']);
  t.players[t.current].hand.brick = 1;
  let s = drawn(t, 2, 3);
  assert.equal(s.pending[0].kind, 'eventDeck.swap');
  const b = s.players[s.current].hand.ore;
  s = run(s, s.current, { type: 'eventDeck.swap', give: 'brick', take: 'ore' });
  assert.equal(s.players[s.current].hand.ore, b + 1);
  const d = drawn(t, 2, 3);
  assert.equal(run(d, d.current, { type: 'eventDeck.swap', give: null }).pending.length, 0);
});

test('FOR-14 Rich Vein: each player with a home on mountains takes 1 ore, once', () => {
  const t = startGame(['eventDeck']);
  const mount = t.board.hexes.find((h) => h.terrain === 'mountains')!;
  const corners = Object.entries(t.board.vertices).filter(([, v]) => v.hexes.includes(mount.id)).map(([k]) => k);
  for (const k of Object.keys(t.buildings)) if (t.buildings[k].owner === 2) delete t.buildings[k];
  t.buildings[corners[0]] = { kind: 'settlement', owner: 2 };
  t.buildings[corners[2]] = { kind: 'settlement', owner: 2 };
  const ore = t.players[2].hand.ore;
  assert.equal(drawn(t, 3, 2).players[2].hand.ore, ore + 1);
});

test('FOR-14 Great Fair: players with fewer than 4 cards may take a resource', () => {
  const t = startGame(['eventDeck']);
  for (const p of t.players) p.hand = { ...p.hand, brick: p.seat === 1 ? 5 : 0, lumber: 0, wool: 0, grain: 0, ore: 0 };
  const s = drawn(t, 5, 5);
  assert.deepEqual(s.pending.map((p) => p.seat).sort(), [0, 2]);
});

test('FOR-1 module data check passes on a fresh game; forced total helper works', () => {
  const s = startGame(['eventDeck']);
  assert.equal(eventDeck.check?.(s), null);
  assert.equal(forceTotal(s, 9).forcedDice?.reduce((a, b) => a + b), 9);
});
