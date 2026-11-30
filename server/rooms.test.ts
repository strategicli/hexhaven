// Room service tests. Always run against SQLite (in-memory). Also run against
// Postgres when HEXHAVEN_TEST_PG_URL is set (use a throwaway Neon branch).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteStore } from './store-sqlite.ts';
import { Rooms } from './rooms.ts';
import type { Store } from './store.ts';
import { finishSetup } from './test-helpers.ts';

const backends: [string, () => Promise<Store>][] = [['sqlite', async () => new SqliteStore(':memory:')]];
if (process.env.HEXHAVEN_TEST_PG_URL) {
  backends.push(['postgres', async () => new (await import('./store-pg.ts')).PgStore(process.env.HEXHAVEN_TEST_PG_URL!)]);
}

for (const [backend, makeStore] of backends) {
  describe(`rooms (${backend})`, () => {
    async function setup() {
      const store = await makeStore();
      const rooms = new Rooms(store);
      const host = await rooms.create('Game night', 'Ann');
      const p2 = await rooms.join(host.code, 'Ben');
      const p3 = await rooms.join(host.code, 'Cat');
      return { store, rooms, host, p2, p3, code: host.code };
    }

    test('create, join, start', async () => {
      const { rooms, code, host, p2 } = await setup();
      assert.match(code, /^[A-Z2-9]{5}$/);
      await assert.rejects(rooms.join(code, 'ben'), /Name already taken/);
      await assert.rejects(rooms.start(code, p2.token), /Only the admin/);
      await rooms.start(code, host.token, 5);
      const v = await rooms.view(code);
      assert.equal(v.started, true);
      assert.deepEqual(v.state!.players.map((p) => p.name), ['Ann', 'Ben', 'Cat']);
      await assert.rejects(rooms.join(code, 'Late'), /already started/);
    });

    test('commands respect turns and admin rights', async () => {
      const { rooms, code, host, p2, p3 } = await setup();
      await rooms.start(code, host.token, 5);
      await assert.rejects(rooms.command(code, host.token, { type: 'roll' }), /Finish setup/);
      await finishSetup(rooms, code, [host.token, p2.token, p3.token]);
      await assert.rejects(rooms.command(code, p2.token, { type: 'roll' }), /Not your turn/);
      await assert.rejects(rooms.command(code, p2.token, { type: 'admin.forceDice', dice: [6, 6] }), /Admin only/);
      await rooms.command(code, host.token, { type: 'admin.forceDice', dice: [6, 6] });
      await rooms.command(code, host.token, { type: 'roll' });
      assert.equal((await rooms.view(code)).state!.dice!.total, 12);
    });

    test('undo reverts events, logs it, and a fresh instance sees the same state', async () => {
      const { store, rooms, code, host, p2, p3 } = await setup();
      await rooms.start(code, host.token, 5);
      await finishSetup(rooms, code, [host.token, p2.token, p3.token]);
      await rooms.command(code, host.token, { type: 'admin.forceDice', dice: [1, 2] });
      await rooms.command(code, host.token, { type: 'roll' });
      await rooms.command(code, host.token, { type: 'endTurn' });
      assert.equal((await rooms.view(code)).state!.current, 1);
      await rooms.undo(code, host.token, 3);
      const v = await rooms.view(code);
      assert.equal(v.state!.current, 0);
      assert.equal(v.state!.hasRolled, false);
      assert.equal(v.log.filter((l) => l.reverted && /next roll|rolled|ended/.test(l.text)).length, 3);
      assert.match(v.log.at(-1)!.text, /^Admin undid: /);
      assert.deepEqual((await new Rooms(store).view(code)).state, v.state);
      // Undo everything: gameCreated itself can never be undone.
      await rooms.undo(code, host.token, 1000);
      assert.equal((await rooms.view(code)).state!.phase, 'setup');
      await assert.rejects(rooms.undo(code, host.token, 1), /Nothing to undo/);
    });

    test('undo reverts whole commands: a win goes away with the move that caused it', async () => {
      const store = await makeStore();
      const rooms = new Rooms(store);
      const host = await rooms.create('Game night', 'Ann', { victoryPoints: 2 });
      const p2 = await rooms.join(host.code, 'Ben');
      await rooms.start(host.code, host.token, 5);
      await finishSetup(rooms, host.code, [host.token, p2.token]);
      let v = await rooms.view(host.code);
      // Everyone already has 2 points, so the last setup road ends the game in the same command.
      assert.equal(v.state!.phase, 'over');
      assert.equal(v.state!.winner, 0);
      await rooms.undo(host.code, host.token, 1);
      v = await rooms.view(host.code);
      assert.equal(v.state!.phase, 'setup');
      assert.equal(v.state!.winner, null);
      assert.equal(v.log.filter((l) => l.reverted).length, 2, 'the road and the win are undone together');
      const s = v.state!;
      const edge = Object.keys(s.board.edges).find((e) => !s.roads[e] && s.board.edges[e].vertices.includes(s.setup!.vertex!))!;
      await rooms.command(host.code, host.token, { type: 'placeRoad', edge }); // the game continues
      assert.equal((await rooms.view(host.code)).state!.winner, 0);
    });

    test('two server instances stay consistent and concurrent writes both land', async () => {
      const { store, rooms: a, code, host, p2, p3 } = await setup();
      const b = new Rooms(store); // a second serverless instance with its own cache
      await a.start(code, host.token, 7);
      await finishSetup(a, code, [host.token, p2.token, p3.token]);
      await a.command(code, host.token, { type: 'admin.forceDice', dice: [2, 3] }); // no robber
      await a.view(code); // warm a's cache
      await b.command(code, host.token, { type: 'roll' });
      await a.command(code, host.token, { type: 'endTurn' }); // a must notice b's roll
      assert.equal((await a.view(code)).state!.current, 1);

      // Simultaneous writes from both instances: one conflicts on seq and retries.
      await Promise.all([
        a.command(code, host.token, { type: 'admin.forceDice', dice: [1, 1] }),
        b.command(code, host.token, { type: 'admin.forceDice', dice: [2, 2] }),
      ]);
      const v = await a.view(code);
      assert.equal(v.log.filter((l) => l.text.startsWith('Admin set the next roll')).length, 3);
      await b.command(code, p2.token, { type: 'roll' });
      assert.equal((await a.view(code)).state!.seq, v.state!.seq + 1);
    });

    test('chat is stored and returned in order', async () => {
      const { rooms, code, p3, p2 } = await setup();
      const first = await rooms.postChat(code, p3.token, 'pass the pie');
      await rooms.postChat(code, p2.token, 'no');
      assert.deepEqual((await rooms.chat(code)).map((c) => c.text), ['pass the pie', 'no']);
      assert.deepEqual((await rooms.chat(code, first.id)).map((c) => c.text), ['no']);
    });

    test('export then import reproduces the game; seats are re-claimed', async () => {
      const { rooms, code, host, p2, p3 } = await setup();
      await rooms.start(code, host.token, 9);
      await finishSetup(rooms, code, [host.token, p2.token, p3.token]);
      await rooms.command(code, host.token, { type: 'admin.forceDice', dice: [1, 2] });
      await rooms.command(code, host.token, { type: 'roll' });
      await rooms.command(code, host.token, { type: 'endTurn' });
      await rooms.command(code, host.token, { type: 'admin.forceDice', dice: [1, 2] });
      await rooms.command(code, p2.token, { type: 'roll' });
      await rooms.undo(code, host.token, 1);
      await rooms.postChat(code, p2.token, 'gg');
      const file = await rooms.export(code);
      assert.ok(!JSON.stringify(file).includes(host.token), 'tokens never exported');

      const imported = await rooms.import(JSON.parse(JSON.stringify(file)), 0);
      assert.notEqual(imported.code, code);
      assert.deepEqual((await rooms.view(imported.code)).state, (await rooms.view(code)).state);
      assert.equal((await rooms.chat(imported.code)).length, 1);
      await assert.rejects(rooms.command(imported.code, p2.token, { type: 'roll' }), /Not seated/);
      const ben = await rooms.join(imported.code, 'Ben', 1);
      await rooms.command(imported.code, ben.token, { type: 'roll' });
      await assert.rejects(rooms.join(imported.code, 'Someone', 1), /not available/);
    });
  });
}
