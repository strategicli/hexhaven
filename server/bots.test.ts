// Computer players on the server: seats, the in-request bot loop, and never reporting results.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, legalCommands, type GameEvent, type GameState } from '../engine/index.ts';
import { Rooms, MAX_SEATS, OFFER_TIMEOUT_MS, offerBook } from './rooms.ts';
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
  const host = await rooms.create('Bots', 'Ann', { botOffers: false }, family); // these tests drive only the human's own turns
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
    await rooms.addBot(host.code, host.token, 'hard');
    await rooms.addBot(host.code, host.token, 'hard');
    await assert.rejects(rooms.addBot(host.code, host.token, 'easy'), /Room is full/);
    let v = await rooms.view(host.code);
    assert.equal(v.seats.length, MAX_SEATS);
    assert.deepEqual(v.seats.map((s) => s.bot), [null, null, 'hard', 'hard', 'hard', 'hard']);
    assert.equal(new Set(v.seats.map((s) => s.color)).size, 6);

    await assert.rejects(rooms.removeBot(host.code, host.token, 1), /No computer player/); // a person, not a bot
    await assert.rejects(rooms.removeBot(host.code, host.token, 2), /last seat/); // only the last seat can go
    await rooms.removeBot(host.code, host.token, 5);
    for (const seat of [4, 3]) await rooms.removeBot(host.code, host.token, seat);
    v = await rooms.view(host.code);
    assert.deepEqual(v.seats.map((s) => [s.seat, s.bot]), [[0, null], [1, null], [2, 'hard']]); // nothing renumbered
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
    const v = await rooms.view(host.code);
    assert.equal(v.state!.seq, seq); // undo removed exactly one bot move and the woken bot redid it
    assert.equal(v.log.filter((l) => l.reverted).length, 1);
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

  test('undoing a computer move wakes the computer: it replays and the human is up again', async () => {
    const rooms = new Rooms(new SqliteStore(':memory:'));
    const host = await oneHumanThreeBots(rooms);
    await rooms.start(host.code, host.token, 7);
    for (let i = 0; i < 2; i++) await rooms.command(host.code, host.token, legalCommands((await rooms.view(host.code)).state!, 0)[0]);
    const before = (await rooms.view(host.code)).state!;
    assert.equal(before.current, 0);
    await rooms.undo(host.code, host.token, 1); // no nudge: undo itself runs the bots
    const after = (await rooms.view(host.code)).state!;
    assert.equal(after.current, 0);
    assert.equal(after.seq, before.seq);
  });

  test('import rejects a claimed computer seat and a game with no human seat; runBots does nothing without a human', async () => {
    const rooms = new Rooms(new SqliteStore(':memory:'));
    const host = await oneHumanThreeBots(rooms);
    const file = JSON.parse(JSON.stringify(await rooms.export(host.code)));
    await assert.rejects(rooms.import(file, 1), /computer player/);
    file.seats[0].bot = 'easy';
    await assert.rejects(rooms.import(file, 0), /computer player/);
    file.seats = file.seats.map((s: { bot: string | null }) => ({ ...s, bot: 'easy' }));
    await assert.rejects(rooms.import(file, 2), /human seat/);
    // A room whose only person is gone: the computers must not play alone.
    const store = new SqliteStore(':memory:');
    const r2 = new Rooms(store);
    const h2 = await r2.create('Solo', 'Ann');
    await r2.addBot(h2.code, h2.token, 'easy');
    await r2.start(h2.code, h2.token, 1);
    store.db.prepare('UPDATE seats SET bot = ? WHERE seat = 0').run('easy');
    assert.equal(await new Rooms(store).runBots(h2.code), 0);
  });

  test('two runBots at once never duplicate a move; the log still replays', async () => {
    const src = new Rooms(new SqliteStore(':memory:'));
    const host = await oneHumanThreeBots(src);
    await src.start(host.code, host.token, 7);
    for (let i = 0; i < 2; i++) await src.command(host.code, host.token, legalCommands((await src.view(host.code)).state!, 0)[0]);
    const file = JSON.parse(JSON.stringify(await src.export(host.code)));
    file.events = file.events.slice(0, 3); // created + the human's settlement and road: the computers owe a whole round
    const rooms = new Rooms(new SqliteStore(':memory:'));
    const copy = await rooms.import(file, 0);
    await Promise.all([rooms.runBots(copy.code), rooms.runBots(copy.code), rooms.runBots(copy.code)]);
    const out = await rooms.export(copy.code);
    assert.deepEqual(out.events.map((e) => e.seq), out.events.map((_, i) => i + 1));
    let state: GameState | null = null;
    for (const e of out.events) if (!e.reverted) state = apply(state, e.event as GameEvent); // throws on an illegal log
    assert.equal(state!.current, 0);
    assert.equal(Object.keys(state!.buildings).length, 7); // each computer placed exactly once per round
  });

  test('a computer rolling a 7 stops the loop with the human discard pending', async () => {
    const rooms = new Rooms(new SqliteStore(':memory:'));
    const host = await oneHumanThreeBots(rooms);
    await rooms.start(host.code, host.token, 7);
    for (let i = 0; i < 4; i++) await rooms.command(host.code, host.token, legalCommands((await rooms.view(host.code)).state!, 0)[0]);
    await rooms.command(host.code, host.token, { type: 'admin.forceDice', dice: [2, 3] });
    await rooms.command(host.code, host.token, { type: 'roll' });
    await rooms.command(host.code, host.token, { type: 'admin.setHand', seat: 0, hand: { brick: 2, lumber: 2, wool: 2, grain: 2, ore: 2 } });
    await rooms.command(host.code, host.token, { type: 'admin.forceDice', dice: [3, 4] });
    await rooms.command(host.code, host.token, { type: 'endTurn' }); // bot 1 rolls the forced 7
    const s = (await rooms.view(host.code)).state!;
    assert.equal(s.dice?.total, 7);
    assert.ok(s.current !== 0, 'a computer is still the current player');
    assert.ok(s.pending.some((p) => p.kind === 'discard' && p.seat === 0), 'the human must discard');
    assert.equal(s.pending.some((p) => p.kind === 'discard' && p.seat !== 0), false, 'computers already discarded');
  });

  test('a computer move in the log blocks reporting even if no seat is flagged as a computer', async () => {
    const sink = new FakeSink();
    const store = new SqliteStore(':memory:');
    const first = new Rooms(store);
    const host = await first.create('Bots', 'Ann', { victoryPoints: 3 });
    await first.addBot(host.code, host.token, 'easy');
    await first.start(host.code, host.token, 7);
    for (let i = 0; i < 4; i++) await first.command(host.code, host.token, legalCommands((await first.view(host.code)).state!, 0)[0]);
    assert.ok((await first.view(host.code)).log.some((l) => l.actor.startsWith('bot:')));
    store.db.prepare('UPDATE seats SET bot = NULL, person = 1').run(); // seat flags say "all people"
    store.db.prepare('UPDATE rooms SET version = version + 1').run();
    const rooms = new Rooms(store, sink);
    const win = async (c: Parameters<Rooms['command']>[2]) => rooms.command(host.code, host.token, c);
    await win({ type: 'admin.forceDice', dice: [2, 3] });
    await win({ type: 'roll' });
    await win({ type: 'admin.setHand', seat: 0, hand: { brick: 0, lumber: 0, wool: 0, grain: 2, ore: 3 } });
    const city = legalCommands((await rooms.view(host.code)).state!, 0).find((c) => c.type === 'placeCity')!;
    await win(city);
    assert.equal((await rooms.view(host.code)).state!.winner, 0);
    assert.deepEqual(sink.calls, []);
  });

  test('four seats: a view taken while the computers are mid-run never grows afterwards (the live stream diffs views by log length)', async () => {
    const base = new SqliteStore(':memory:');
    // Every store call takes a moment, like the real database, so another request can look in mid-run.
    const slow = new Proxy(base, {
      get(t, k) {
        const v = (t as any)[k];
        if (typeof v !== 'function') return v;
        return async (...a: unknown[]) => {
          await new Promise((r) => setTimeout(r, 5));
          return v.apply(t, a);
        };
      },
    }) as SqliteStore;
    const rooms = new Rooms(slow);
    const host = await oneHumanThreeBots(rooms);
    await rooms.start(host.code, host.token, 7);
    await rooms.command(host.code, host.token, legalCommands((await rooms.view(host.code)).state!, 0)[0]); // settlement
    const held: { len: number; log: unknown[] }[] = [];
    let done = false;
    const watcher = (async () => {
      while (!done) {
        const v = await rooms.view(host.code);
        held.push({ len: v.log.length, log: v.log });
      }
    })();
    await rooms.command(host.code, host.token, legalCommands((await rooms.view(host.code)).state!, 0)[0]); // road: the computers play round one
    done = true;
    await watcher;
    assert.ok(held.length > 3);
    for (const h of held) assert.equal(h.log.length, h.len, 'a held view changed after it was handed out');
  });

  test('offerBook: one offer per computer turn, and offers older than the timeout are expired', () => {
    const row = (seq: number, ts: number, actor: string, ev: object) => ({ seq, ts, actor, json: JSON.stringify(ev), reverted: 0, batch: seq });
    const offer = (id: number, from: number) => ({ type: 'tradeOffered', offer: { id, from, to: [1], give: { brick: 1 }, want: { ore: 1 }, responses: {} } });
    const now = 1_000_000;
    const r = {
      state: { offers: [{ id: 7 }] },
      events: [row(1, now - 99_000, 'bot:0', offer(3, 0)), row(2, now - 98_000, 'bot:0', { type: 'turnEnded', seat: 0, next: 1 }), row(3, now - OFFER_TIMEOUT_MS - 1, 'bot:2', offer(7, 2))],
    } as unknown as Parameters<typeof offerBook>[0];
    const early = offerBook(r, [1], now - OFFER_TIMEOUT_MS + 5000);
    assert.deepEqual([...early.offered], [2]); // seat 0's offer was last turn
    assert.deepEqual([...early.expired], []);
    assert.deepEqual([...offerBook(r, [1], now).expired], [7]);
  });
});
