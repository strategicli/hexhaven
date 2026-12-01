// Advanced rules at the server boundary: the host's numbers are checked, kept, and used by the game.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Rooms } from './rooms.ts';
import { SqliteStore } from './store-sqlite.ts';

describe('advanced rules in rooms', () => {
  test('out-of-range numbers are refused with a plain message; good ones reach the game', async () => {
    const rooms = new Rooms(new SqliteStore(':memory:'));
    const host = await rooms.create('Adv', 'Ann');
    await rooms.join(host.code, 'Ben');
    await assert.rejects(rooms.setRules(host.code, host.token, { options: { 'base.devVp': 61 } }), /between 0 and 60/);
    await assert.rejects(rooms.setRules(host.code, host.token, { options: { 'base.devVp': 'x' as never } }), /needs a number/);
    const set = await rooms.setRules(host.code, host.token, { victoryPoints: 12, options: { 'base.devVp': 20, 'base.cost.road.lumber': 0 } });
    assert.deepEqual(set.options, { 'base.devVp': 20, 'base.cost.road.lumber': 0 });
    await rooms.start(host.code, host.token, 1);
    const { state } = await rooms.view(host.code);
    assert.equal(state!.devDeck.vp, 20);
    assert.equal(state!.rules.victoryPoints, 12);
    // in the game, the host can still change costs, but not the deck
    await rooms.command(host.code, host.token, { type: 'admin.setRules', rules: { options: { 'base.cost.city.ore': 1 } } });
    await assert.rejects(rooms.command(host.code, host.token, { type: 'admin.setRules', rules: { options: { 'base.devVp': 3 } } }), /before the game starts/);
    await assert.rejects(rooms.command(host.code, host.token, { type: 'admin.setRules', rules: { options: { 'base.cost.city.ore': 10 } } }), /between 0 and 9/);
  });

  test('computer players are refused once advanced numbers are set', async () => {
    const rooms = new Rooms(new SqliteStore(':memory:'));
    const host = await rooms.create('Adv', 'Ann');
    await rooms.setRules(host.code, host.token, { options: { 'base.bank': 30 } });
    await assert.rejects(rooms.addBot(host.code, host.token, 'easy'), /only know the base game/);
  });
});
