import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, createGameEvent, decide, legalCommands, makeRng, type GameState } from './index.ts';
import { BOT_LEVELS, chooseBotCommand, nextBotMove, type BotLevel } from './bots.ts';

const start = (n: number, seed: number) => apply(null, createGameEvent({ players: Array.from({ length: n }, (_, i) => ({ name: `P${i}` })), seed }));

describe('bots', () => {
  test('never return an illegal command, in any seat, across many random states', () => {
    const rng = makeRng(42);
    let checked = 0;
    for (let g = 0; g < 24; g++) {
      let state: GameState = start(3 + (g % 2), g);
      const levels = Array.from({ length: state.players.length }, () => BOT_LEVELS[Math.floor(rng() * 3)]);
      for (let step = 0; step < 400 && state.phase !== 'over'; step++) {
        // Every seat is asked every time: whatever it answers must pass decide().
        for (const p of state.players) {
          const level = levels[p.seat];
          const cmd = chooseBotCommand(state, p.seat, level, rng);
          checked++;
          if (cmd) assert.ok(decide(state, { kind: 'seat', seat: p.seat }, cmd, rng).ok, `${level} seat ${p.seat}: ${JSON.stringify(cmd)}`);
        }
        // Advance with a random legal move (or a bot move) so states vary: robbers, discards, road building...
        const mv = rng() < 0.6 ? nextBotMove(state, new Map(levels.map((l, i) => [i, l] as const)), rng) : null;
        const seat = mv?.seat ?? (state.pending.find((x) => x.kind === 'discard')?.seat ?? state.current);
        const legal = legalCommands(state, seat);
        const cmd = mv?.command ?? legal[Math.floor(rng() * legal.length)];
        if (!cmd) break;
        const res = decide(state, { kind: 'seat', seat }, cmd, rng);
        assert.ok(res.ok);
        for (const e of res.events) state = apply(state, e);
      }
    }
    assert.ok(checked > 1000);
  });

  test('bots finish whole games without stalling', () => {
    for (const level of BOT_LEVELS) {
      let state = start(4, 11);
      const bots = new Map([0, 1, 2, 3].map((s) => [s, level as BotLevel] as const));
      const rng = makeRng(3);
      for (let i = 0; i < 20000 && state.phase !== 'over'; i++) {
        const mv = nextBotMove(state, bots, rng);
        assert.ok(mv, `${level} stalled at turn ${state.turn}`);
        const res = decide(state, { kind: 'seat', seat: mv.seat }, mv.command, rng);
        assert.ok(res.ok);
        for (const e of res.events) state = apply(state, e);
      }
      assert.equal(state.phase, 'over', `${level} game did not finish`);
    }
  });

  test('a bot answers a trade offer aimed at it', () => {
    const rng = makeRng(9);
    let state = start(3, 5);
    const admin = { kind: 'admin', seat: 0 } as const;
    const run = (actor: Parameters<typeof decide>[1], cmd: Parameters<typeof decide>[2]) => {
      const res = decide(state, actor, cmd, rng);
      assert.ok(res.ok, JSON.stringify(res));
      for (const e of res.events) state = apply(state, e);
    };
    while (state.phase === 'setup') run({ kind: 'seat', seat: state.current }, legalCommands(state, state.current)[0]);
    run(admin, { type: 'admin.forceDice', dice: [2, 3] });
    run({ kind: 'seat', seat: 0 }, { type: 'roll' });
    run(admin, { type: 'admin.setHand', seat: 0, hand: { brick: 3, lumber: 0, wool: 0, grain: 0, ore: 0 } });
    run(admin, { type: 'admin.setHand', seat: 1, hand: { brick: 0, lumber: 0, wool: 0, grain: 0, ore: 1 } });
    for (const level of BOT_LEVELS) {
      // Wanting a card the bot does not have: always declined.
      run({ kind: 'seat', seat: 0 }, { type: 'offerTrade', give: { brick: 1 }, want: { wool: 1 }, to: [1] });
      const offer = state.offers.find((o) => o.from === 0)!;
      assert.deepEqual(chooseBotCommand(state, 1, level, rng), { type: 'respondTrade', offerId: offer.id, response: 'decline' });
      run({ kind: 'seat', seat: 0 }, { type: 'cancelTrade', offerId: offer.id });
      // An affordable offer gets an accept or a decline, never silence or an illegal move.
      run({ kind: 'seat', seat: 0 }, { type: 'offerTrade', give: { brick: 2 }, want: { ore: 1 }, to: [1] });
      const o2 = state.offers.find((o) => o.from === 0)!;
      const cmd = chooseBotCommand(state, 1, level, rng);
      assert.equal(cmd?.type, 'respondTrade');
      assert.equal((cmd as { offerId: number }).offerId, o2.id);
      run({ kind: 'seat', seat: 0 }, { type: 'cancelTrade', offerId: o2.id });
    }
  });

  test('hard refuses to feed a player who is about to win', () => {
    const rng = makeRng(2);
    let state = start(3, 5);
    const admin = { kind: 'admin', seat: 0 } as const;
    const run = (actor: Parameters<typeof decide>[1], cmd: Parameters<typeof decide>[2]) => {
      const res = decide(state, actor, cmd, rng);
      assert.ok(res.ok, JSON.stringify(res));
      for (const e of res.events) state = apply(state, e);
    };
    while (state.phase === 'setup') run({ kind: 'seat', seat: state.current }, legalCommands(state, state.current)[0]);
    run(admin, { type: 'admin.forceDice', dice: [2, 3] });
    run({ kind: 'seat', seat: 0 }, { type: 'roll' });
    run(admin, { type: 'admin.setHand', seat: 0, hand: { brick: 1, lumber: 0, wool: 0, grain: 0, ore: 0 } });
    run(admin, { type: 'admin.setHand', seat: 1, hand: { brick: 0, lumber: 1, wool: 0, grain: 0, ore: 0 } });
    run({ kind: 'seat', seat: 0 }, { type: 'offerTrade', give: { brick: 1 }, want: { lumber: 1 }, to: [1] });
    state = { ...state, rules: { ...state.rules, victoryPoints: 3 } }; // seat 0 has 2 points: within 2 of winning
    const cmd = chooseBotCommand(state, 1, 'hard', rng);
    assert.equal(cmd?.type === 'respondTrade' && cmd.response, 'decline');
  });

  test('medium and hard offer one trade to a person, wait, confirm a yes, and withdraw after the timeout', () => {
    for (const level of ['medium', 'hard'] as const) {
      const rng = makeRng(4);
      let state = start(3, 5);
      const admin = { kind: 'admin', seat: 0 } as const;
      const run = (actor: Parameters<typeof decide>[1], cmd: Parameters<typeof decide>[2]) => {
        const res = decide(state, actor, cmd, rng);
        assert.ok(res.ok, JSON.stringify(res));
        for (const e of res.events) state = apply(state, e);
      };
      while (state.phase === 'setup') run({ kind: 'seat', seat: state.current }, legalCommands(state, state.current)[0]);
      run(admin, { type: 'admin.forceDice', dice: [2, 3] });
      run({ kind: 'seat', seat: 0 }, { type: 'roll' });
      // The bot (seat 0) is one ore short of a city and holds a spare brick; the person (seat 1) holds ore.
      run(admin, { type: 'admin.setHand', seat: 0, hand: { brick: 1, lumber: 0, wool: 0, grain: 2, ore: 2 } });
      run(admin, { type: 'admin.setHand', seat: 1, hand: { brick: 0, lumber: 0, wool: 0, grain: 0, ore: 2 } });
      const opts = { botSeats: [0], humanSeats: [1], offerHumans: true };
      assert.notEqual(chooseBotCommand(state, 0, level, rng, { ...opts, offerHumans: false })?.type, 'offerTrade'); // option off: no offer
      const offer = chooseBotCommand(state, 0, level, rng, opts);
      assert.deepEqual(offer, { type: 'offerTrade', give: { brick: 1 }, want: { ore: 1 }, to: [1] });
      run({ kind: 'seat', seat: 0 }, offer!);
      const id = state.offers[0].id;
      assert.equal(chooseBotCommand(state, 0, level, rng, opts), null); // waits for the person
      run({ kind: 'seat', seat: 1 }, { type: 'respondTrade', offerId: id, response: 'accept' });
      assert.deepEqual(chooseBotCommand(state, 0, level, rng, opts), { type: 'confirmTrade', offerId: id, with: 1 });
      // Back to waiting, then the timeout: it withdraws, and never offers a second time this turn.
      state = { ...state, offers: [{ ...state.offers[0], responses: {} }] };
      assert.deepEqual(chooseBotCommand(state, 0, level, rng, { ...opts, expired: new Set([id]) }), { type: 'cancelTrade', offerId: id });
      run({ kind: 'seat', seat: 0 }, { type: 'cancelTrade', offerId: id });
      assert.notEqual(chooseBotCommand(state, 0, level, rng, { ...opts, offered: new Set([0]) })?.type, 'offerTrade');
    }
  });

  test('a computer never asks a person for a card they do not hold', () => {
    for (const level of ['medium', 'hard'] as const) {
      const rng = makeRng(4);
      let state = start(3, 5);
      const admin = { kind: 'admin', seat: 0 } as const;
      const run = (actor: Parameters<typeof decide>[1], cmd: Parameters<typeof decide>[2]) => {
        const res = decide(state, actor, cmd, rng);
        assert.ok(res.ok, JSON.stringify(res));
        for (const e of res.events) state = apply(state, e);
      };
      while (state.phase === 'setup') run({ kind: 'seat', seat: state.current }, legalCommands(state, state.current)[0]);
      run(admin, { type: 'admin.forceDice', dice: [2, 3] });
      run({ kind: 'seat', seat: 0 }, { type: 'roll' });
      run(admin, { type: 'admin.setHand', seat: 0, hand: { brick: 1, lumber: 0, wool: 0, grain: 2, ore: 2 } });
      // The person has cards, but no ore: the one card the computer is short of.
      run(admin, { type: 'admin.setHand', seat: 1, hand: { brick: 0, lumber: 3, wool: 0, grain: 0, ore: 0 } });
      const cmd = chooseBotCommand(state, 0, level, rng, { botSeats: [0], humanSeats: [1], offerHumans: true });
      assert.ok(!(cmd?.type === 'offerTrade' && (cmd.to ?? []).some((t) => Object.entries(cmd.want).some(([r, n]) => state.players[t].hand[r] < (n as number)))));
    }
  });
});
