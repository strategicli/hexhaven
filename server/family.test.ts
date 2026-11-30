// collinsgames.com integration: session cookie, family seats, result reporting.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readSession, resultFor, type ResultPlayer, type ResultsSink } from './family.ts';
import { Rooms } from './rooms.ts';
import { finishSetup } from './test-helpers.ts';
import { SqliteStore } from './store-sqlite.ts';
import type { GameState } from '../engine/index.ts';
import type { SeatRow } from './store.ts';

const SECRET = 'test-secret';

/** A cookie the way collinsgames.com's lib/session.ts makes it. */
function cookie(p: number, n: string, expiresAt = Date.now() / 1000 + 3600, secret = SECRET) {
  const body = Buffer.from(JSON.stringify({ p, n, e: Math.floor(expiresAt) })).toString('base64url');
  const mac = createHmac('sha256', secret).update(body).digest('base64url');
  return `other=1; cg_session=${body}.${mac}`;
}

class FakeSink implements ResultsSink {
  calls: string[] = [];
  async record(matchId: string, players: ResultPlayer[]) {
    this.calls.push(`record ${matchId} ${JSON.stringify(players)}`);
  }
  async withdraw(matchId: string) {
    this.calls.push(`withdraw ${matchId}`);
  }
}

describe('family sign-in', () => {
  test('reads a valid hub cookie', () => {
    assert.deepEqual(readSession(cookie(7, 'Sam'), SECRET), { id: 7, name: 'Sam' });
  });

  test('rejects a wrong signature, an expired cookie, or no secret', () => {
    assert.equal(readSession(cookie(7, 'Sam', undefined, 'other'), SECRET), null);
    assert.equal(readSession(cookie(7, 'Sam', Date.now() / 1000 - 10), SECRET), null);
    assert.equal(readSession(cookie(7, 'Sam'), undefined), null);
    assert.equal(readSession('cg_session=garbage', SECRET), null);
    assert.equal(readSession(undefined, SECRET), null);
  });

  test('family members play under their account name and get their seat back on another device', async () => {
    const rooms = new Rooms(new SqliteStore(':memory:'));
    const host = await rooms.create('Game night', 'typed name', {}, { id: 1, name: 'Sam' });
    const p2 = await rooms.join(host.code, 'whatever', undefined, { id: 2, name: 'Lee' });
    const again = await rooms.join(host.code, '', undefined, { id: 2, name: 'Lee' });
    assert.deepEqual(again, p2);
    await rooms.join(host.code, 'Guest');
    const v = await rooms.view(host.code);
    assert.deepEqual(v.seats.map((s) => s.name), ['Sam', 'Lee', 'Guest']);
  });
});

describe('results', () => {
  const seats: SeatRow[] = [
    { seat: 0, name: 'Sam', color: '#f00', token: 'a', admin: 1, person: 1 },
    { seat: 1, name: 'Guest', color: '#0f0', token: 'b', admin: 0, person: null },
    { seat: 2, name: 'Lee', color: '#00f', token: 'c', admin: 0, person: 2 },
  ];

  test('no result until someone wins', () => {
    assert.equal(resultFor({ winner: undefined } as GameState, seats), null);
    assert.equal(resultFor(null, seats), null);
  });

  test('family seats get a win or a loss; guests are left out', () => {
    assert.deepEqual(resultFor({ winner: 1 } as GameState, seats), [
      { personId: 1, outcome: 'loss' },
      { personId: 2, outcome: 'loss' },
    ]);
    assert.deepEqual(resultFor({ winner: 2 } as GameState, seats), [
      { personId: 1, outcome: 'loss' },
      { personId: 2, outcome: 'win' },
    ]);
  });

  test('no family seats, no result', () => {
    assert.equal(resultFor({ winner: 0 } as GameState, seats.map((s) => ({ ...s, person: null }))), null);
  });

  test('an undo that leaves no winner withdraws the result; guest-only rooms never call the hub', async () => {
    const sink = new FakeSink();
    const rooms = new Rooms(new SqliteStore(':memory:'), sink);
    const host = await rooms.create('Game night', '', {}, { id: 1, name: 'Sam' });
    const guest = await rooms.join(host.code, 'Guest');
    await rooms.start(host.code, host.token, 5);
    await finishSetup(rooms, host.code, [host.token, guest.token]);
    await rooms.command(host.code, host.token, { type: 'roll' });
    assert.deepEqual(sink.calls, []);
    await rooms.undo(host.code, host.token, 1);
    assert.deepEqual(sink.calls, [`withdraw hexhaven-${host.code}`]);

    const guests = await rooms.create('Guests', 'Ann');
    const ben = await rooms.join(guests.code, 'Ben');
    await rooms.start(guests.code, guests.token, 5);
    await finishSetup(rooms, guests.code, [guests.token, ben.token]);
    await rooms.command(guests.code, guests.token, { type: 'roll' });
    await rooms.undo(guests.code, guests.token, 1);
    assert.equal(sink.calls.length, 1);
  });
});
