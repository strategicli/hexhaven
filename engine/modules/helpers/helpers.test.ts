// Helping Hands: docs/EXPANSIONS.md "Helping Hands" (HLP-*).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, legalCommands, legalRoadSpots, type Command, type GameState } from '../../index.ts';
import { HELPER_IDS, eligible, helpers, hs } from './index.ts';
import { addVp, ready, refused, run, startGame } from '../eventDeck/testkit.ts';

/** Main phase, my turn, rolled, and `seat` holds `helper`. */
function holding(helper: string, seat = 0): GameState {
  const s = ready(startGame(['helpers']), seat);
  const h = hs(s);
  const old = h.held[seat];
  if (old && old !== helper) h.stack.push(old);
  h.stack = h.stack.filter((x) => x !== helper);
  h.display = h.display.filter((x) => x !== helper);
  for (let i = 0; i < h.held.length; i++) if (h.held[i] === helper) h.held[i] = null;
  h.held[seat] = helper;
  while (h.display.length < 3 && h.stack.length) h.display.push(h.stack.shift()!);
  return s;
}
const use = (helper: string, extra: Record<string, unknown> = {}) => ({ type: 'helpers.use' as const, helper, ...extra });
const cards = (s: GameState, seat = 0) => Object.values(s.players[seat].hand).reduce((a, b) => a + b, 0);

test('HLP-1 at the end of setup each player holds a helper and 3 are shown', () => {
  const s = startGame(['helpers']);
  const h = hs(s);
  assert.equal(h.held.filter(Boolean).length, 3);
  assert.equal(h.display.length, 3);
  assert.equal(new Set([...h.held, ...h.display, ...h.stack]).size, HELPER_IDS.length);
  assert.equal(helpers.check?.(s), null);
});

test('HLP-10 eligibility: below 7 VP, and not leading the best opponent by 2', () => {
  const s = startGame(['helpers']); // everyone on 2
  addVp(s, 0, 1);
  assert.ok(eligible(s, 0)); // lead of 1
  addVp(s, 0, 1);
  assert.ok(!eligible(s, 0)); // lead of 2
  const t = startGame(['helpers']);
  for (const seat of [0, 1, 2]) addVp(t, seat, 4); // all on 6
  assert.ok(eligible(t, 0));
  addVp(t, 0, 1);
  addVp(t, 1, 1);
  addVp(t, 2, 1); // all on 7: still level, but 7 is too many
  assert.ok(!eligible(t, 0));
});

test('HLP-10 a dormant helper cannot be used but can be swapped away', () => {
  const s = holding('ada');
  addVp(s, 0, 3);
  assert.ok(refused(s, 0, use('ada', { resource: 'ore' })));
  assert.ok(!legalCommands(s, 0).some((c) => c.type === 'helpers.use'));
  assert.ok(!refused(s, 0, { type: 'helpers.give' }));
});

test('HLP-11 one use per round; it resets when the holder\'s turn begins', () => {
  let s = holding('ada');
  s.players[0].hand = { ...s.players[0].hand, brick: 0 };
  s = run(s, 0, use('ada', { resource: 'brick' }));
  assert.ok(refused(s, 0, use('ada', { resource: 'brick' })));
  s = apply(s, { type: 'turnEnded', seat: 2, next: 0 });
  assert.equal(hs(s).used[0], false);
});

test('HLP-12 swap with the display once per turn; returned card goes to the bottom', () => {
  let s = holding('ada');
  const take = hs(s).display[0];
  const bottomBefore = hs(s).stack.length;
  s = run(s, 0, { type: 'helpers.swap', take });
  assert.equal(hs(s).held[0], take);
  assert.ok(hs(s).stack.includes('ada') || hs(s).display.includes('ada'));
  assert.equal(hs(s).display.length, 3);
  assert.equal(hs(s).stack.length, bottomBefore); // took 1 from the display, refilled 1, returned 1 to the bottom
  assert.ok(refused(s, 0, { type: 'helpers.give' }));
  s = apply(s, { type: 'turnEnded', seat: 0, next: 1 });
  assert.equal(hs(s).swapped, false);
});

test('HLP-12 give returns a helper without taking one; a new helper needs eligibility', () => {
  let s = holding('ada');
  s = run(s, 0, { type: 'helpers.give' });
  assert.equal(hs(s).held[0], null);
  const t = holding('ada');
  addVp(t, 0, 2);
  assert.ok(refused(t, 0, { type: 'helpers.swap', take: hs(t).display[0] }));
});

test('HLP-13 Tilly: 2 identical cards become 1 resource of choice', () => {
  let s = holding('tilly');
  s.players[0].hand = { ...s.players[0].hand, brick: 2, ore: 0 };
  const n = cards(s);
  s = run(s, 0, use('tilly', { give: 'brick', resource: 'ore' }));
  assert.equal(cards(s), n - 1);
  assert.equal(s.players[0].hand.ore, 1);
  const t = holding('tilly');
  t.players[0].hand = { ...t.players[0].hand, brick: 1 };
  assert.ok(refused(t, 0, use('tilly', { give: 'brick', resource: 'ore' })));
});

test('HLP-13 Barnaby: after building a house, 1 free road', () => {
  let s = holding('barnaby');
  assert.ok(refused(s, 0, use('barnaby'))); // no house built this turn yet
  hs(s).settled = true;
  s = run(s, 0, use('barnaby'));
  assert.deepEqual(s.pending[0], { kind: 'roadBuilding', seat: 0, left: 1 });
  const edge = legalRoadSpots(s, 0)[0];
  const before = cards(s);
  s = run(s, 0, { type: 'placeRoad', edge });
  assert.equal(cards(s), before); // free
});

test('HLP-13 Hazel: reacts to a 7 by discarding 3 fewer cards, off turn', () => {
  let s = holding('hazel', 1);
  s.current = 0;
  s.players[1].hand = { brick: 8, lumber: 0, wool: 0, grain: 0, ore: 0 };
  s.pending = [{ kind: 'discard', seat: 1, count: 4 }];
  s = run(s, 1, use('hazel'));
  assert.equal(s.pending.length, 1);
  assert.deepEqual(s.pending[0], { kind: 'discard', seat: 1, count: 1 });
  const t = holding('hazel', 1);
  t.current = 0;
  t.players[1].hand = { brick: 6, lumber: 0, wool: 0, grain: 0, ore: 0 };
  t.pending = [{ kind: 'discard', seat: 1, count: 3 }];
  assert.equal(run(t, 1, use('hazel')).pending.length, 0);
});

test('HLP-13 Marlow: move a road with an open end to another legal spot', () => {
  let s = holding('marlow');
  const moves = legalCommands(s, 0).filter((c) => c.type === 'helpers.use');
  assert.ok(moves.length > 0);
  const mv = moves[0] as Command & { from: string; edge: string };
  const n = Object.values(s.roads).filter((o) => o === 0).length;
  s = run(s, 0, mv);
  assert.equal(s.roads[mv.from], undefined);
  assert.equal(s.roads[mv.edge], 0);
  assert.equal(Object.values(s.roads).filter((o) => o === 0).length, n);
  assert.ok(refused(s, 0, use('marlow', { from: mv.edge, edge: mv.from }))); // used this round
});

test('HLP-13 Pip: the next build gives back 1 card of the cost', () => {
  let s = holding('pip');
  s.players[0].hand = { brick: 1, lumber: 1, wool: 0, grain: 0, ore: 0 };
  s = run(s, 0, use('pip', { drop: 'brick' }));
  s = run(s, 0, { type: 'placeRoad', edge: legalRoadSpots(s, 0)[0] });
  assert.deepEqual([s.players[0].hand.brick, s.players[0].hand.lumber], [1, 0]);
  assert.equal(hs(s).pip, null);
});

test('HLP-13 Rosa: fewer than 2 cards from the roll lets you take 1 resource', () => {
  const s = holding('rosa');
  hs(s).rolled = 2;
  assert.ok(refused(s, 0, use('rosa', { resource: 'ore' })));
  hs(s).rolled = 1;
  const t = run(s, 0, use('rosa', { resource: 'ore' }));
  assert.equal(t.players[0].hand.ore, s.players[0].hand.ore + 1);
});

test('HLP-13 Finn: takes 1 random card from a player holding strictly more cards', () => {
  let s = holding('finn');
  s.players[0].hand = { brick: 1, lumber: 0, wool: 0, grain: 0, ore: 0 };
  s.players[1].hand = { brick: 1, lumber: 0, wool: 0, grain: 0, ore: 0 };
  s.players[2].hand = { brick: 0, lumber: 2, wool: 0, grain: 0, ore: 0 };
  assert.ok(refused(s, 0, use('finn', { target: 1 }))); // equal
  s = run(s, 0, use('finn', { target: 2 }));
  assert.equal(cards(s, 0), 2);
  assert.equal(s.players[2].hand.lumber, 1);
});

test('HLP-13 Juno: moves the robber off her home before the steal', () => {
  const s0 = holding('juno', 1);
  s0.current = 0;
  const [vertex] = Object.entries(s0.buildings).find(([, b]) => b.owner === 1)!;
  const hex = s0.board.vertices[vertex].hexes.find((id) => id !== s0.board.robber && s0.board.hexes.find((h) => h.id === id)!.terrain !== 'desert')!;
  s0.players[1].hand = { brick: 2, lumber: 0, wool: 0, grain: 0, ore: 0 };
  s0.pending = [{ kind: 'moveRobber', seat: 0 }];
  let s = run(s0, 0, { type: 'moveRobber', hex });
  assert.equal(s.pending[0].kind, 'helpers.guard');
  assert.ok(refused(s, 0, { type: 'steal', victim: 1 })); // reaction first
  const elsewhere = s.board.hexes.find((h) => h.id !== hex && h.terrain !== 'desert' && !s.board.vertices[vertex].hexes.includes(h.id))!.id;
  s = run(s, 1, use('juno', { hex: elsewhere }));
  assert.equal(s.board.robber, elsewhere);
  assert.ok(s.pending.every((p) => p.kind !== 'helpers.guard'));
  const t = run(s0, 0, { type: 'moveRobber', hex });
  assert.equal(run(t, 1, { type: 'helpers.pass' }).pending[0].kind, 'steal');
});

test('HLP-13 Otto: nobody can steal from the holder, or take their cards with a monopoly', () => {
  let s = holding('otto');
  s = run(s, 0, use('otto'));
  assert.ok(refused({ ...s, current: 1, pending: [{ kind: 'steal', seat: 1, victims: [0] }] }, 1, { type: 'steal', victim: 0 }));
  const mono = apply(s, { type: 'devPlayed', seat: 1, card: 'monopoly', resource: 'brick', taken: { 0: 2, 2: 1 } });
  assert.equal(mono.players[0].hand.brick, s.players[0].hand.brick);
  assert.equal(mono.players[1].hand.brick, s.players[1].hand.brick + 1);
  const turn = apply(s, { type: 'turnEnded', seat: 2, next: 0 });
  assert.equal(hs(turn).protect[0], false);
});

test('HLP-13 Ada: take a resource of a kind you hold none of', () => {
  const s = holding('ada');
  s.players[0].hand = { brick: 1, lumber: 0, wool: 0, grain: 0, ore: 0 };
  assert.ok(refused(s, 0, use('ada', { resource: 'brick' })));
  assert.equal(run(s, 0, use('ada', { resource: 'wool' })).players[0].hand.wool, 1);
});
