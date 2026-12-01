// What the server sends each viewer: per-seat views hide other hands, and exports hide open secrets.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { HIDDEN_CARD, handTotal, legalCommands } from '../engine/index.ts';
import { SqliteStore } from './store-sqlite.ts';
import { Rooms } from './rooms.ts';
import { finishSetup } from './test-helpers.ts';

describe('per-seat views', () => {
  async function started() {
    const rooms = new Rooms(new SqliteStore(':memory:'));
    const host = await rooms.create('Secrets', 'Ann');
    const p2 = await rooms.join(host.code, 'Ben');
    const p3 = await rooms.join(host.code, 'Cat');
    await rooms.start(host.code, host.token, 5);
    await finishSetup(rooms, host.code, [host.token, p2.token, p3.token]);
    return { rooms, code: host.code, tokens: [host.token, p2.token, p3.token] };
  }

  test('my cards are real, other hands are only a count, spectators see counts only', async () => {
    const { rooms, code, tokens } = await started();
    const full = (await rooms.view(code)).state!;
    const mine = await rooms.viewFor(code, tokens[1]);
    assert.equal(mine.viewer, 1);
    assert.deepEqual(mine.state!.players[1].hand, full.players[1].hand);
    for (const seat of [0, 2]) {
      const h = mine.state!.players[seat].hand;
      assert.equal(h[HIDDEN_CARD], handTotal(full.players[seat].hand));
      assert.equal(h.brick + h.lumber + h.wool + h.grain + h.ore, 0);
    }
    const watcher = await rooms.viewFor(code, null);
    assert.equal(watcher.viewer, null);
    assert.equal(watcher.state!.players[1].hand[HIDDEN_CARD], handTotal(full.players[1].hand));
    assert.equal((await rooms.viewFor(code, 'not-a-token')).viewer, null);
  });

  test('a stolen card is named in the log only for the thief and the victim', async () => {
    const { rooms, code, tokens } = await started();
    // seat 0 rolls a 7 and moves the robber onto a tile next to one of seat 1's buildings; seat 1 holds a few cards
    await rooms.command(code, tokens[0], { type: 'admin.setHand', seat: 1, hand: { brick: 2, grain: 1 } });
    await rooms.command(code, tokens[0], { type: 'admin.forceDice', dice: [3, 4] });
    await rooms.command(code, tokens[0], { type: 'roll' });
    let s = (await rooms.view(code)).state!;
    assert.deepEqual(s.pending.map((x) => x.kind), ['moveRobber'], 'nobody holds more than 7 cards');
    const vertex = Object.entries(s.buildings).find(([, b]) => b.owner === 1)![0];
    const hex = s.board.vertices[vertex].hexes.find((h) => h !== s.board.robber && s.board.hexes.find((x) => x.id === h)!.terrain !== 'sea')!;
    await rooms.command(code, tokens[0], { type: 'moveRobber', hex });
    s = (await rooms.view(code)).state!;
    const steal = s.pending.find((x) => x.kind === 'steal') as { victims: number[] };
    const victim = steal.victims[0];
    await rooms.command(code, tokens[0], { type: 'steal', victim });
    const bystander = [0, 1, 2].find((x) => x !== 0 && x !== victim)!;
    const cardIn = async (token: string | null) => {
      const log = (await rooms.viewFor(code, token)).log;
      return (log.find((l) => l.ev?.type === 'stolen')!.ev as { card: string }).card;
    };
    assert.notEqual(await cardIn(tokens[0]), HIDDEN_CARD);
    assert.equal(await cardIn(tokens[victim]), await cardIn(tokens[0]));
    assert.equal(await cardIn(tokens[bystander]), HIDDEN_CARD);
    assert.equal(await cardIn(null), HIDDEN_CARD);
  });

  test('a saved game leaves out a caravan vote until it is revealed', async () => {
    const rooms = new Rooms(new SqliteStore(':memory:'));
    const host = await rooms.create('Caravans', 'Ann', { modules: ['caravan'], options: { 'caravan.openVote': false } });
    const p2 = await rooms.join(host.code, 'Ben');
    const p3 = await rooms.join(host.code, 'Cat');
    const { code } = host;
    const tokens = [host.token, p2.token, p3.token];
    await rooms.start(code, host.token, 5);
    await finishSetup(rooms, code, tokens);
    await rooms.command(code, host.token, { type: 'admin.setHand', seat: 0, hand: { grain: 4, ore: 3, wool: 2 } });
    await rooms.command(code, host.token, { type: 'admin.forceDice', dice: [1, 2] });
    await rooms.command(code, host.token, { type: 'roll' });
    const state = (await rooms.view(code)).state!;
    await rooms.command(code, host.token, legalCommands(state, 0).find((c) => c.type === 'placeCity')!);
    const vote = legalCommands((await rooms.view(code)).state!, 0).find((c) => c.type === 'caravan.vote' && (c.bid as { grain: number }).grain === 1)!;
    await rooms.command(code, host.token, vote);
    const votes = (file: Awaited<ReturnType<Rooms['export']>>) => file.events.filter((e) => e.event.type === 'caravan.voted').map((e) => e.event as unknown as { trail: number; bid: object });
    const open = votes(await rooms.export(code));
    assert.equal(open.length, 1);
    assert.deepEqual(open[0], { ...open[0], trail: -1, bid: {} }, 'the open vote is blanked in the file');
    for (const seat of [1, 2]) await rooms.command(code, tokens[seat], legalCommands((await rooms.view(code)).state!, seat).find((c) => c.type === 'caravan.vote')!);
    assert.notEqual(votes(await rooms.export(code))[0].trail, -1, 'revealed votes are saved as they were');
  });
});
