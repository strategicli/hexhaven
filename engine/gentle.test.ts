// Gentle start: 7s are re-rolled (inside decide, stored in the event) until everyone has had 2 turns.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, createGameEvent, decide, describe, legalCommands, makeRng, replay, type GameEvent, type GameState } from './index.ts';

const players = [{ name: 'A' }, { name: 'B' }, { name: 'C' }];

function mainGame(rules: object): { state: GameState; log: GameEvent[] } {
  const log: GameEvent[] = [createGameEvent({ players, seed: 4, rules })];
  let state = apply(null, log[0]);
  while (state.phase === 'setup') {
    const c = legalCommands(state, state.current)[0];
    const r = decide(state, { kind: 'seat', seat: state.current }, c);
    assert.ok(r.ok);
    if (r.ok) for (const e of r.events) (state = apply(state, e)), log.push(e);
  }
  return { state, log };
}

test('a forced 7 on turn 1 is thrown away and re-rolled; both rolls are in the event and log', () => {
  const { state, log } = mainGame({ gentleStart: true });
  const s = apply(state, { type: 'admin.diceForced', dice: [3, 4] });
  const r = decide(s, { kind: 'seat', seat: s.current }, { type: 'roll' }, makeRng(9));
  assert.ok(r.ok);
  if (!r.ok) return;
  const ev = r.events[0];
  assert.equal(ev.type, 'rolled');
  if (ev.type !== 'rolled') return;
  assert.deepEqual(ev.ignored, [[3, 4]]);
  assert.notEqual(ev.dice.total, 7);
  assert.match(describe(ev, s), /skipped/);
  // replay never re-rolls: same events, same state
  assert.deepEqual(replay([...log, { type: 'admin.diceForced', dice: [3, 4] }, ...r.events])?.dice, apply(s, ev).dice);
});

test('after every player has finished 2 turns a 7 stands', () => {
  let { state } = mainGame({ gentleStart: true });
  const n = players.length;
  while (state.turn <= 2 * n) {
    const seat = state.current;
    for (const t of ['roll', 'endTurn'] as const) {
      const r = decide(state, { kind: 'seat', seat }, { type: t }, makeRng(state.turn * 7 + 1));
      assert.ok(r.ok, JSON.stringify(r));
      if (r.ok) for (const e of r.events) {
        if (e.type === 'rolled') assert.notEqual(e.dice.total, 7, 'no 7 in the first two rounds');
        state = apply(state, e);
      }
      if (state.pending.length) state = { ...state, pending: [] };
    }
  }
  state = apply(state, { type: 'admin.diceForced', dice: [3, 4] });
  const r = decide(state, { kind: 'seat', seat: state.current }, { type: 'roll' });
  assert.ok(r.ok);
  if (r.ok && r.events[0].type === 'rolled') assert.equal(r.events[0].dice.total, 7);
});

test('without the rule a 7 on turn 1 stands', () => {
  const { state } = mainGame({});
  const s = apply(state, { type: 'admin.diceForced', dice: [3, 4] });
  const r = decide(s, { kind: 'seat', seat: s.current }, { type: 'roll' });
  assert.ok(r.ok);
  if (r.ok && r.events[0].type === 'rolled') assert.equal(r.events[0].dice.total, 7);
});
