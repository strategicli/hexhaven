// Rule sets in rooms: lobby settings, and computer players in rule-set games.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Rooms } from './rooms.ts';
import { SqliteStore } from './store-sqlite.ts';

describe('rule sets in rooms', () => {
  test('host sets rule sets in the lobby; bad settings are refused', async () => {
    const rooms = new Rooms(new SqliteStore(':memory:'));
    const host = await rooms.create('Mods', 'Ann');
    const guest = await rooms.join(host.code, 'Ben');
    await assert.rejects(rooms.setRules(host.code, guest.token, { modules: ['sea'] }), /Admin only/);
    await assert.rejects(rooms.setRules(host.code, host.token, { modules: ['nope'] }), /Unknown rule set/);
    await assert.rejects(rooms.setRules(host.code, host.token, { scenario: 'nope' }), /Unknown board/);
    const set = await rooms.setRules(host.code, host.token, { modules: ['knights', 'sea'], options: { 'sea.fog': true, 'zzz.x': 1 } });
    assert.deepEqual(set, { modules: ['sea', 'knights'], options: { 'sea.fog': true } }); // registry order; unknown option dropped
    assert.deepEqual((await rooms.view(host.code)).rules, set);
    await rooms.join(host.code, 'Cat');
    await rooms.start(host.code, host.token, 1);
    const { state } = await rooms.view(host.code);
    assert.deepEqual(state!.rules.modules, ['sea', 'knights']);
    assert.equal(state!.rules.victoryPoints, 13); // knights default
    assert.equal(state!.bank.paper, 12); // knights commodities exist
    await assert.rejects(rooms.setRules(host.code, host.token, {}), /has started/);
  });

  test('computer players can join any room, and rule sets can be switched on with computers seated', async () => {
    const rooms = new Rooms(new SqliteStore(':memory:'));
    const host = await rooms.create('Mods', 'Ann', { modules: ['fish'] });
    await rooms.addBot(host.code, host.token, 'easy');
    await rooms.setRules(host.code, host.token, { modules: ['helpers', 'sea'] });
    await rooms.addBot(host.code, host.token, 'hard');
    await rooms.start(host.code, host.token, 1); // starts with computers seated, no refusal
    assert.deepEqual((await rooms.view(host.code)).state!.rules.modules, ['sea', 'helpers']);
  });

  test('a rule-set game keeps its computer seats when imported', async () => {
    const rooms = new Rooms(new SqliteStore(':memory:'));
    const host = await rooms.create('Mods', 'Ann');
    await rooms.addBot(host.code, host.token, 'easy');
    await rooms.addBot(host.code, host.token, 'medium');
    await rooms.start(host.code, host.token, 3);
    const file = await rooms.export(host.code);
    file.room.rules = { modules: ['oil'] };
    const imp = await rooms.import(file, 0);
    const v = await rooms.view(imp.code);
    assert.deepEqual(v.seats.map((s) => [s.bot, s.claimed]), [[null, true], ['easy', true], ['medium', true]]);
  });
});
