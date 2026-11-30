// Rule sets in rooms: lobby settings, and humans-only gating of computer players.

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

  test('computer players are refused while any rule set is on, and vice versa', async () => {
    const rooms = new Rooms(new SqliteStore(':memory:'));
    const host = await rooms.create('Mods', 'Ann', { modules: ['fish'] });
    await assert.rejects(rooms.addBot(host.code, host.token, 'easy'), /only know the base game/);
    await rooms.setRules(host.code, host.token, {});
    await rooms.addBot(host.code, host.token, 'easy');
    await assert.rejects(rooms.setRules(host.code, host.token, { modules: ['helpers'] }), /only know the base game/);
  });

  test('importing a rule-set game turns computer seats into open human seats', async () => {
    const rooms = new Rooms(new SqliteStore(':memory:'));
    const host = await rooms.create('Mods', 'Ann');
    await rooms.addBot(host.code, host.token, 'easy');
    await rooms.addBot(host.code, host.token, 'easy');
    await rooms.start(host.code, host.token, 3);
    const file = await rooms.export(host.code);
    file.room.rules = { modules: ['oil'] };
    const imp = await rooms.import(file, 0);
    const v = await rooms.view(imp.code);
    assert.deepEqual(v.seats.map((s) => [s.bot, s.claimed]), [[null, true], [null, false], [null, false]]);
  });
});
