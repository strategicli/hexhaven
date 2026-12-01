// What each viewer may see (viewState / viewEvent) and the roll counts the victory chart draws.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, handTotal, HIDDEN_CARD, victoryPoints, viewEvent, viewState, type GameEvent, type GameState } from './index.ts';
import { forceTotal, run, startGame } from './modules/eventDeck/testkit.ts';

/** A main-phase game where seat 1 holds 3 cards and 2 hidden victory-point cards plus a Knight. */
function game(): GameState {
  const s = startGame([]);
  s.players[1].hand = { brick: 2, lumber: 0, wool: 1, grain: 0, ore: 0 };
  s.players[1].dev = { ...s.players[1].dev, vp: 2, knight: 1 };
  return s;
}

test('a seat sees its own cards and only counts for the others', () => {
  const s = game();
  const v = viewState(s, 0);
  assert.deepEqual(v.players[0].hand, s.players[0].hand);
  assert.equal(handTotal(v.players[1].hand), 3);
  assert.equal(v.players[1].hand.brick, 0, 'no card kinds leak');
  assert.equal(v.players[1].hand[HIDDEN_CARD], 3);
  assert.equal(Object.values(v.players[1].dev).reduce((a, b) => a + b, 0), 3, 'only the count of development cards');
  assert.equal(v.players[1].dev.vp, 0, 'hidden victory-point cards stay hidden');
  assert.equal(viewState(s, 1).players[1].dev.vp, 2, 'the owner sees them');
  assert.equal(handTotal(viewState(s, null).players[0].hand), handTotal(s.players[0].hand), 'a spectator sees counts only');
  assert.equal(viewState(s, null).players[0].hand.brick, 0);
  // the deck's makeup is a count too
  assert.equal(Object.values(v.devDeck).reduce((a, b) => a + b, 0), 25);
  assert.equal(v.devDeck.vp, 0);
});

test('other players points exclude hidden victory-point cards until the game is over', () => {
  const s = game();
  const seen = victoryPoints(viewState(s, 0), 1, { includeHidden: true });
  assert.equal(seen, victoryPoints(s, 1), 'public points only');
  assert.equal(victoryPoints(viewState(s, 1), 1, { includeHidden: true }), victoryPoints(s, 1) + 2, 'my own true total');
  const over = viewState({ ...s, phase: 'over', winner: 1 }, 0);
  assert.equal(victoryPoints(over, 1, { includeHidden: true }), victoryPoints(s, 1) + 2, 'revealed at the end');
});

test('a stolen card is named only to the thief and the victim', () => {
  const s = game();
  const e: GameEvent = { type: 'stolen', seat: 0, victim: 1, card: 'brick' };
  assert.equal((viewEvent(e, s, 0) as { card: string }).card, 'brick');
  assert.equal((viewEvent(e, s, 1) as { card: string }).card, 'brick');
  assert.equal((viewEvent(e, s, 2) as { card: string }).card, HIDDEN_CARD);
  assert.equal((viewEvent(e, s, null) as { card: string }).card, HIDDEN_CARD);
});

test('replaying hidden events onto a hidden state matches hiding the real result, for every viewer', () => {
  const s = game();
  const events: GameEvent[] = [
    { type: 'stolen', seat: 0, victim: 1, card: 'brick' },
    { type: 'devBought', seat: 2, card: 'vp' },
    { type: 'bankTraded', seat: 1, give: 'brick', get: 'ore', ratio: 1 },
    { type: 'tradeCompleted', offerId: 1, from: 1, with: 2, give: { wool: 1 }, want: {} },
  ];
  for (const viewer of [0, 1, 2, null]) {
    let real = s;
    let seen = viewState(s, viewer);
    for (const e of events) {
      real = apply(real, e);
      seen = viewState(apply(seen, viewEvent(e, real, viewer)), viewer);
    }
    assert.deepEqual(seen.players.map((p) => handTotal(p.hand)), viewState(real, viewer).players.map((p) => handTotal(p.hand)), `hand counts for viewer ${viewer}`);
    assert.deepEqual(seen.players.map((p) => Object.values(p.dev).reduce((a, b) => a + b, 0)), viewState(real, viewer).players.map((p) => Object.values(p.dev).reduce((a, b) => a + b, 0)), `dev counts for viewer ${viewer}`);
    if (viewer === 1) assert.deepEqual(seen.players[1].hand, real.players[1].hand);
  }
});

test('every roll is counted for the end-of-game chart', () => {
  let s = startGame([]);
  assert.equal(s.rollCounts, undefined);
  s = run(forceTotal(s, 8), s.current, { type: 'roll' });
  assert.deepEqual(s.rollCounts, { 8: 1 });
  s = run(s, s.current, { type: 'endTurn' });
  s = run(forceTotal(s, 8), s.current, { type: 'roll' });
  assert.equal(s.rollCounts![8], 2);
});
