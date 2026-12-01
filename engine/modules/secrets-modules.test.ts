// Module secrets in the per-seat view: Keeps & Raiders progress cards and the Fortune Deck order.
// Includes a 6-player game with the Special Building Phase on, so the hidden views are checked there too.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEGACY_DEFAULTS, apply, createGameEvent, decide, legalCommands, makeRng, viewEvent, viewState, type GameEvent, type GameState, type ModuleId } from '../index.ts';
import { CARDS } from './knights/progress.ts';

const HIDDEN = '?';

function newGame(modules: ModuleId[], players: number, seed = 5): GameState {
  const names = Array.from({ length: players }, (_, i) => ({ name: `P${i}` }));
  return apply(null, createGameEvent({ players: names, seed, rules: { modules, options: { ...LEGACY_DEFAULTS }, ...(players >= 5 ? { specialBuild: true } : {}) } }));
}

/** Play `steps` random legal moves; hand every step to `onStep`. */
function play(s: GameState, steps: number, seed: number, onStep: (before: GameState, events: GameEvent[], after: GameState) => void): GameState {
  const rng = makeRng(seed);
  for (let i = 0; i < steps && s.phase !== 'over'; i++) {
    const seat = s.pending[0]?.seat ?? s.current;
    const legal = legalCommands(s, seat);
    if (!legal.length) break;
    const r = decide(s, { kind: 'seat', seat }, legal[Math.floor(rng() * legal.length)], rng);
    if (!r.ok) continue;
    const after = r.events.reduce<GameState>((st, e) => apply(st, e), s);
    onStep(s, r.events, after);
    s = after;
  }
  return s;
}

/** The leak check: nothing in this seat's view may hold a hidden card's real name. */
const ks = (s: GameState) => s.ext.knights as { hands: string[][]; decks: Record<string, string[]>; vpCards: string[][] };

test('Keeps & Raiders: other hands and every deck are stand-ins; my own hand is real', () => {
  const s = newGame(['knights'], 3);
  const k = ks(s);
  k.hands[0] = ['marketStall', 'crane'];
  k.hands[1] = ['alchemy'];
  const v = viewState(s, 0);
  assert.deepEqual(ks(v).hands[0], ['marketStall', 'crane']);
  assert.deepEqual(ks(v).hands[1], [HIDDEN], 'count only');
  assert.deepEqual(ks(v).hands[2], []);
  for (const t of Object.keys(k.decks)) {
    assert.equal(ks(v).decks[t].length, k.decks[t].length, 'deck size stays');
    assert.ok(ks(v).decks[t].every((c) => c === HIDDEN), 'deck order hidden');
  }
  const order = v.board.ext!.knights.deckOrder as Record<string, string[]>;
  assert.ok(Object.values(order).flat().every((c) => c === HIDDEN), 'the board copy of the decks is hidden too');
  assert.deepEqual(ks(viewState(s, null)).hands[0], [HIDDEN, HIDDEN], 'spectators see counts only');
  assert.equal(viewState(viewState(s, 0), 0).ext.knights.hands[1][0], HIDDEN, 'running it again changes nothing');
});

test('Keeps & Raiders: a drawn or discarded card is named only to its owner; VP cards and played cards are public', () => {
  const s = newGame(['knights'], 3);
  const plain = Object.keys(CARDS).find((c) => !CARDS[c].vp)!;
  const vp = Object.keys(CARDS).find((c) => CARDS[c].vp)!;
  const drawn = (card: string): GameEvent => ({ type: 'knights.progressDrawn', seat: 1, track: CARDS[card].track, card } as GameEvent);
  assert.equal((viewEvent(drawn(plain), s, 1) as any).card, plain);
  assert.equal((viewEvent(drawn(plain), s, 0) as any).card, HIDDEN);
  assert.equal((viewEvent(drawn(plain), s, null) as any).card, HIDDEN);
  assert.equal((viewEvent(drawn(vp), s, 0) as any).card, vp, 'a victory-point card is revealed at once');
  const disc = { type: 'knights.progressDiscarded', seat: 1, card: plain, track: CARDS[plain].track } as GameEvent;
  assert.equal((viewEvent(disc, s, 0) as any).card, HIDDEN);
  const played = { type: 'knights.progressPlayed', seat: 1, card: plain } as GameEvent;
  assert.equal((viewEvent(played, s, 0) as any).card, plain, 'a played card is public');
  const spy = { type: 'knights.progressPlayed', seat: 1, card: 'quietSpy', target: 2, stolen: plain } as GameEvent;
  assert.equal((viewEvent(spy, s, 0) as any).stolen, HIDDEN);
  assert.equal((viewEvent(spy, s, 2) as any).stolen, plain, 'the victim sees what was taken');
});

test('Fortune Deck: only the cards already drawn show; the rest of the order is hidden', () => {
  const s = newGame(['eventDeck'], 3);
  const d = s.ext.eventDeck as { order: number[]; idx: number };
  d.idx = 4;
  const v = viewState(s, 0).ext.eventDeck as { order: number[]; idx: number };
  assert.equal(v.order.length, 36);
  assert.deepEqual(v.order.slice(0, 4), d.order.slice(0, 4), 'discarded cards stay visible');
  assert.ok(v.order.slice(4).every((c) => c === -1), 'cards left are hidden');
  assert.ok((viewState(s, 0).board.ext!.eventDeck.order as number[]).every((c) => c === -1), 'the board copy is hidden too');
  const again = viewState(viewState(s, 0), 0).ext.eventDeck as { order: number[] };
  assert.deepEqual(again.order, v.order);
});

/** What a browser holds: its first view, then each hidden event applied and hidden again. Must equal the server's view. */
function hiddenReplayMatches(modules: ModuleId[], players: number, steps: number, seed: number) {
  let s = newGame(modules, players, seed);
  const mine: (GameState | null)[] = Array.from({ length: players + 1 }, (_, i) => viewState(s, i === players ? null : i));
  let sawSbp = false;
  play(s, steps, seed, (before, events, after) => {
    if (after.sbp) sawSbp = true;
    for (let i = 0; i <= players; i++) {
      const seat = i === players ? null : i;
      for (const e of events) mine[i] = viewState(apply(mine[i]!, viewEvent(e, before, seat)), seat);
      assert.deepEqual(mine[i], viewState(after, seat), `seat ${seat} hidden replay drifted after ${events.map((e) => e.type).join(',')}`);
    }
    s = after;
  });
  return sawSbp;
}

test('hidden replays stay in step with the server view: knights + Fortune Deck, 6 players, Special Building Phase', () => {
  let sbp = false;
  for (const seed of [1, 2, 3]) sbp = hiddenReplayMatches(['knights', 'eventDeck'], 6, 700, seed) || sbp;
  assert.ok(sbp, 'the games reached the Special Building Phase');
});

test('hidden replays stay in step: knights alone, 4 players', () => {
  for (const seed of [4, 5]) hiddenReplayMatches(['knights'], 4, 900, seed);
});

test('Helping Hands: Finn\'s stolen card is named only to thief and victim; the helper stack order is hidden', () => {
  const s = newGame(['helpers'], 3);
  const finn = { type: 'helpers.used', seat: 0, helper: 'finn', detail: { target: 1, card: 'ore' } } as GameEvent;
  assert.equal((viewEvent(finn, s, 0) as any).detail.card, 'ore');
  assert.equal((viewEvent(finn, s, 1) as any).detail.card, 'ore');
  assert.equal((viewEvent(finn, s, 2) as any).detail.card, HIDDEN);
  assert.equal((viewEvent(finn, s, null) as any).detail.card, HIDDEN);
  const v = viewState(s, 2);
  const h = v.ext.helpers as { stack: string[] };
  assert.equal(h.stack.length, (s.ext.helpers as { stack: string[] }).stack.length);
  assert.ok(h.stack.every((c) => c === HIDDEN), 'stack order hidden');
  assert.ok((v.board.ext!.helpers.order as string[]).every((c) => c === HIDDEN), 'the board copy is hidden too');
});

test('Keeps & Raiders: Silver Tongue does not list the cards it takes to other players', () => {
  const s = newGame(['knights'], 3);
  const ev = { type: 'knights.progressPlayed', seat: 0, card: 'silverTongue', target: 1, cards: { ore: 1, wool: 1 } } as GameEvent;
  assert.deepEqual((viewEvent(ev, s, 0) as any).cards, { ore: 1, wool: 1 });
  assert.deepEqual((viewEvent(ev, s, 1) as any).cards, { ore: 1, wool: 1 });
  assert.deepEqual((viewEvent(ev, s, 2) as any).cards, { [HIDDEN]: 2 });
  assert.deepEqual((viewEvent(ev, s, null) as any).cards, { [HIDDEN]: 2 });
});

test('Fisherfolk: the 7-fish card goes to its owner only, and the token bag order is hidden', () => {
  const s = newGame(['fish'], 3);
  const ev = { type: 'fish.spent', seat: 1, option: 'devcard', cost: 7, detail: { card: 'victoryPoint' } } as GameEvent;
  assert.equal((viewEvent(ev, s, 1) as any).detail.card, 'victoryPoint');
  assert.equal((viewEvent(ev, s, 0) as any).detail.card, 'knight');
  assert.equal((viewEvent(ev, s, null) as any).detail.card, 'knight');
  const bag = (s.ext.fish as { bag: unknown[] }).bag;
  const v = viewState(s, 0);
  assert.equal((v.ext.fish as { bag: unknown[] }).bag.length, bag.length);
  assert.ok((v.ext.fish as { bag: unknown[] }).bag.every((t) => t === HIDDEN), 'bag order hidden');
  assert.ok((v.board.ext!.fish.bag as unknown[]).every((t) => t === HIDDEN), 'the board copy is hidden too');
  const drawn = { type: 'fish.drawn', seat: 0, token: 2, bag: [1, 2, 3] } as GameEvent;
  assert.deepEqual((viewEvent(drawn, s, 1) as any).bag, [HIDDEN, HIDDEN, HIDDEN]);
});

test('Open Seas: face-down tiles in the stack are hidden in every view', () => {
  const names = [{ name: 'A' }, { name: 'B' }, { name: 'C' }];
  const s = apply(null, createGameEvent({ players: names, seed: 3, rules: { modules: ['sea'], options: { 'sea.fog': true } } }));
  const stack = s.board.ext!.sea.fog.stack as { terrain: string }[];
  assert.ok(stack.length > 0 && stack.some((t) => t.terrain !== HIDDEN), 'the real game has a fog stack');
  for (const seat of [0, null]) {
    const v = viewState(s, seat);
    assert.ok((v.board.ext!.sea.fog.stack as { terrain: string }[]).every((t) => t.terrain === HIDDEN));
    assert.equal(v.board.ext!.sea.fog.stack.length, stack.length);
  }
});

test('hidden replays stay in step: Helping Hands + Fisherfolk + Open Seas fog', () => {
  const names = [{ name: 'A' }, { name: 'B' }, { name: 'C' }];
  for (const seed of [1, 2]) {
    let s = apply(null, createGameEvent({ players: names, seed, rules: { modules: ['helpers', 'fish', 'sea'], options: { 'sea.fog': true } } }));
    const mine = [0, 1, 2, null].map((seat) => viewState(s, seat));
    play(s, 500, seed, (before, events, after) => {
      [0, 1, 2, null].forEach((seat, i) => {
        for (const e of events) mine[i] = viewState(apply(mine[i]!, viewEvent(e, before, seat)), seat);
        assert.deepEqual(mine[i], viewState(after, seat), `seat ${seat} drifted after ${events.map((e) => e.type).join(',')}`);
      });
    });
  }
});

test('garbage commands are refused with an error, never thrown', () => {
  const s = apply(null, createGameEvent({ players: [{ name: 'A' }, { name: 'B' }, { name: 'C' }], seed: 1 }));
  const rng = makeRng(1);
  const junk: unknown[] = [
    null, 7, 'x', [], {}, { type: 5 }, { type: 'bankTrade', give: null, get: 7 },
    { type: 'offerTrade', give: 'ore', get: [] }, { type: 'offerTrade', give: { ore: -1 }, get: { wool: 1.5 } },
    { type: 'discard', cards: 'all' }, { type: 'discard', cards: null }, { type: 'playMonopoly', resource: {} },
    JSON.parse('{"type":"offerTrade","give":{"__proto__":{"x":1}},"get":{"ore":1}}'),
    JSON.parse('{"type":"discard","cards":{"constructor":1}}'),
    { type: 'knights.play', card: ['a'] }, { type: 'helpers.use', helper: {} }, { type: 'admin.setHand', seat: 0, hand: null },
  ];
  for (const seat of [0, 1]) for (const c of junk) {
    const r = decide(s, { kind: 'seat', seat }, c as never, rng);
    assert.equal(r.ok, false, JSON.stringify(c));
  }
});