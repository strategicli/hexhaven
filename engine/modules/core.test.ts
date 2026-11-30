// The rules-module plumbing: rule sets in gameCreated, option defaults, extra cards, scenario boards.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, boardFromScenario, cardKinds, createGameEvent, legalCommands, MODULES, replay, SCENARIOS, sanitizeRoomRules } from '../index.ts';

const players = [{ name: 'A' }, { name: 'B' }, { name: 'C' }];

test('a base game carries no rule-set fields and an empty ext', () => {
  const ev = createGameEvent({ players, seed: 5 });
  assert.equal(ev.type, 'gameCreated');
  if (ev.type !== 'gameCreated') return;
  assert.equal(ev.rules.modules, undefined);
  assert.equal(ev.rules.options, undefined);
  const s = apply(null, ev);
  assert.deepEqual(s.ext, {});
  assert.deepEqual(cardKinds(s), ['brick', 'lumber', 'wool', 'grain', 'ore']);
});

test('modules, option defaults and module cards land in gameCreated and state', () => {
  const ev = createGameEvent({ players, seed: 5, rules: { modules: ['oil', 'sea'] } });
  if (ev.type !== 'gameCreated') throw new Error();
  assert.deepEqual(ev.rules.modules, ['sea', 'oil']);
  assert.equal(ev.rules.options?.['sea.fog'], false);
  const s = apply(null, ev);
  assert.equal(s.bank.oil, 15);
  assert.equal(s.players[0].hand.oil, 0);
});

test('a module without a board hook leaves the seed\'s base layout unchanged', () => {
  const plain = createGameEvent({ players, seed: 5 });
  const helped = createGameEvent({ players, seed: 5, rules: { modules: ['helpers'] } });
  if (plain.type !== 'gameCreated' || helped.type !== 'gameCreated') throw new Error();
  assert.deepEqual(helped.board.hexes, plain.board.hexes);
});

test('every module has a unique id, an original player-facing name and a blurb', () => {
  const ids = new Set(MODULES.map((m) => m.id));
  assert.equal(ids.size, MODULES.length);
  for (const m of MODULES) {
    assert.ok(m.name && m.blurb, m.id);
    assert.doesNotMatch(`${m.name} ${m.blurb}`, /catan|seafarers|cities\s*&\s*knights|traders\s*&\s*barbarians/i);
  }
});

test('scenario boards load from JSON and play through setup', () => {
  const sc = SCENARIOS.classic;
  const b = boardFromScenario(sc);
  assert.equal(b.hexes.length, 19);
  assert.equal(b.ports.length, 9);
  assert.equal(Object.keys(b.vertices).length, 54);
  const log = [createGameEvent({ players, rules: { scenario: 'classic' } })];
  const s = apply(null, log[0]);
  assert.equal(legalCommands(s, 0).length, 54); // every corner is open for the first house
  assert.deepEqual(replay(log), s);
});

test('lobby settings are cleaned: order, requirements, unknown options dropped', () => {
  assert.deepEqual(sanitizeRoomRules({ modules: ['charity', 'sea'] }), { modules: ['sea', 'charity'] });
  assert.deepEqual(sanitizeRoomRules({ modules: [] }), {});
  assert.throws(() => sanitizeRoomRules({ modules: ['bogus'] }), /Unknown rule set/);
  assert.throws(() => sanitizeRoomRules({ victoryPoints: 'ten' }), /Bad house rule/);
  assert.deepEqual(sanitizeRoomRules({ modules: ['sea'], options: { 'sea.fog': true, 'fish.x': 1 } }), { modules: ['sea'], options: { 'sea.fog': true } });
});
