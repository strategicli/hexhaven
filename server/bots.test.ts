// Computer players on the server: seats, the in-request bot loop, and never reporting results.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { legalCommands } from '../engine/index.ts';
import { Rooms, MAX_SEATS } from './rooms.ts';
import { resultFor, type ResultPlayer, type ResultsSink } from './family.ts';
import { SqliteStore } from './store-sqlite.ts';
import type { SeatRow } from './store.ts';

class FakeSink implements ResultsSink {
  calls: string[] = [];
  async record(matchId: string, players: ResultPlayer[]) {
    this.calls.push(`record ${matchId} ${JSON.stringify(players)}`);
  }
  async withdraw(matchId: string) {
    this.calls.push(`withdraw ${matchId}`);
  }
}

async function oneHumanThreeBots(rooms: Rooms, family: { id: number; name: string } | null = null) {
  const host = await rooms.create('Bots', 'Ann', {}, family);
  await rooms.addBot(host.code, host.token, 'easy');
  await rooms.addBot(host.code, host.token, 'medium');
  await rooms.addBot(host.code, host.token, 'hard');
  return host;
}

describe('computer players', () => {
  test('admin adds and removes computer seats before the start; the view shows them', async () => {
    const rooms = new Rooms(new SqliteStore(':memory:'));
    const host = await rooms.create('Bots', 'Ann');
    const guest = await rooms.join(host.code, 'Ben');
    await assert.rejects(rooms.addBot(host.code, guest.token, 'hard'), /Admin only/);
    await assert.rejects(rooms.addBot(host.code, host.token, 'genius'), /Level must be/);
    const a = await rooms.addBot(host.code, host.token, 'hard');
    assert.deepEqual(a, { seat: 2, name: 'Computer (Hard)' });
    const b = await rooms.addBot(host.code, host.token, 'hard');
    assert.equal(b.name, 'Computer 2 (Hard)');
    await assert.rejects(rooms.addBot(host.code, host.token, 'easy'), /Room is full/);
    let v = await rooms.view(host.code);
    assert.equal(v.seats.length, MAX_SEATS);
    assert.deepEqual(v.seats.map((s) => s.bot), [null, null, 'hard', 'hard']);
    assert.equal(new Set(v.seats.map((s) => s.color)).size, 4);

    await assert.rejects(rooms.removeBot(host.code, host.token, 1), /No computer player/); // a person, not a bot
    await rooms.removeBot(host.code, host.token, 2);
    v = await rooms.view(host.code);
    assert.deepEqual(v.seats.map((s) => [s.seat, s.bot]), [[0, null], [1, null], [2, 'hard']]); // gap closed
    await assert.rejects(rooms.join(host.code, 'Cat', 2), /not available/); // computer seats can't be claimed

    await rooms.start(host.code, host.token, 3);
    await assert.rejects(rooms.addBot(host.code, host.token, 'easy'), /already started/);
    await assert.rejects(rooms.removeBot(host.code, host.token, 2), /already started/);
  });

  test('bot level survives a fresh server instance and export/import', async () => {
    const store = new SqliteStore(':memory:');
    const rooms = new Rooms(store);
    const host = await rooms.create('Bots', 'Ann');
    await rooms.addBot(host.code, host.token, 'medium');
    assert.equal((await new Rooms(store).view(host.code)).seats[1].bot, 'medium');
    const file = JSON.parse(JSON.stringify(await rooms.export(host.code)));
    const copy = await rooms.import(file, 0);
    assert.equal((await rooms.view(copy.code)).seats[1].bot, 'medium');
    await assert.rejects(rooms.join(copy.code, 'Sneaky', 1), /not available/);
  });

  test('1 human + 3 bots: the bots play on after one request and hand the turn back to the human', async () => {
    const rooms = new Rooms(new SqliteStore(':memory:'));
    const host = await oneHumanThreeBots(rooms);
    await rooms.start(host.code, host.token, 7); // human is seat 0 and places first
    let v = await rooms.view(host.code);
    assert.equal(v.state!.current, 0);
    // Human places a settlement and a road; the bots then finish setup round one...
    for (let i = 0; i < 2; i++) {
      const s = (await rooms.view(host.code)).state!;
      await rooms.command(host.code, host.token, legalCommands(s, 0)[0]);
    }
    v = await rooms.view(host.code);
    assert.equal(v.state!.current, 0, 'bots 1-3 placed, then 3-2-1 placed again, so the snake order is back to the human');
    assert.equal(Object.keys(v.state!.buildings).length, 7);
    for (let i = 0; i < 2; i++) {
      const s = (await rooms.view(host.code)).state!;
      await rooms.command(host.code, host.token, legalCommands(s, 0)[0]);
    }
    v = await rooms.view(host.code);
    assert.equal(v.state!.phase, 'main');
    assert.equal(v.state!.current, 0);
    await rooms.command(host.code, host.token, { type: 'roll' });
    // A 7 would hold up the human's own robber step; either way ending is not the point: clear any prompt, then end.
    for (let guard = 0; guard < 6; guard++) {
      const s = (await rooms.view(host.code)).state!;
      if (s.hasRolled && s.current === 0 && !s.pending.length) break;
      const c = legalCommands(s, s.pending.find((p) => p.kind === 'discard')?.seat === 0 ? 0 : s.current)[0];
      await rooms.command(host.code, host.token, c);
    }
    const before = (await rooms.view(host.code)).state!.turn;
    await rooms.command(host.code, host.token, { type: 'endTurn' });
    v = await rooms.view(host.code);
    // One request: three bots each took a full turn, and it is the human's turn again.
    assert.equal(v.state!.current, 0);
    assert.equal(v.state!.turn, before + 4);
    assert.ok(v.log.filter((l) => l.bot).length > 3);
    assert.ok(v.log.filter((l) => l.bot).every((l) => l.seat !== null && l.seat > 0));
    assert.equal(v.log.at(-1)!.bot, true);
  });

  test('the host (always seat 0) moves first; no computer acts before the human', async () => {
    const rooms = new Rooms(new SqliteStore(':memory:'));
    const host = await rooms.create('Bots', 'Ann');
    await rooms.addBot(host.code, host.token, 'hard');
    await rooms.start(host.code, host.token, 1);
    const v = await rooms.view(host.code);
    assert.equal(v.state!.current, 0);
    assert.equal(v.log.filter((l) => l.bot).length, 0);
  });

  test('each bot move is its own undo step', async () => {
    const rooms = new Rooms(new SqliteStore(':memory:'));
    const host = await oneHumanThreeBots(rooms);
    await rooms.start(host.code, host.token, 7);
    for (let i = 0; i < 2; i++) await rooms.command(host.code, host.token, legalCommands((await rooms.view(host.code)).state!, 0)[0]);
    const seq = (await rooms.view(host.code)).state!.seq;
    await rooms.undo(host.code, host.token, 1);
    assert.equal((await rooms.view(host.code)).state!.seq, seq - 1); // exactly one bot event undone
    assert.ok((await rooms.nudgeBots(host.code, host.token)) > 0); // the bot redoes it when woken
  });

  test('games with a computer seat never report to collinsgames.com', async () => {
    const sink = new FakeSink();
    const rooms = new Rooms(new SqliteStore(':memory:'), sink);
    const host = await oneHumanThreeBots(rooms, { id: 1, name: 'Ann' });
    await rooms.start(host.code, host.token, 7);
    // Human always takes a legal move until the game ends (bots reply inside each request).
    for (let i = 0; i < 3000; i++) {
      const s = (await rooms.view(host.code)).state!;
      if (s.phase === 'over') break;
      const seat = s.pending.find((p) => p.kind === 'discard' && p.seat === 0) ? 0 : s.current;
      assert.equal(seat, 0, 'the loop only stops on the human');
      const legal = legalCommands(s, 0);
      const pick = legal.find((c) => c.type === 'placeCity') ?? legal.find((c) => c.type === 'placeSettlement') ?? legal.at(-1)!;
      await rooms.command(host.code, host.token, pick);
    }
    const v = await rooms.view(host.code);
    assert.equal(v.state!.phase, 'over');
    assert.deepEqual(sink.calls, []);
    await rooms.undo(host.code, host.token, 1);
    assert.deepEqual(sink.calls, []);
  });

  test('resultFor ignores any game with a computer seat', () => {
    const seats: SeatRow[] = [
      { seat: 0, name: 'Ann', color: 'x', token: 't', admin: 1, person: 1, bot: null },
      { seat: 1, name: 'Computer (Easy)', color: 'y', token: 'u', admin: 0, person: null, bot: 'easy' },
    ];
    const state = { winner: 0 } as never;
    assert.equal(resultFor(state, seats), null);
    assert.deepEqual(resultFor(state, [{ ...seats[1], bot: null, person: 2, seat: 1 }, seats[0]].map((s) => ({ ...s, bot: null }))), [
      { personId: 2, outcome: 'loss' },
      { personId: 1, outcome: 'win' },
    ]);
  });
});
