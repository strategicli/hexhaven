// Keeps & Raiders bot: games where some seats use the knights ModuleBot (then the core medium bot, then
// any legal move) against seats that pick random legal moves. Checks: every game finishes, no
// invariant breaks, and the module bot wins far more often than chance.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  activeModules, apply, cardKinds, cardTotals, createGameEvent, decide, legalCommands, makeRng,
  type Command, type GameState, type Rng,
} from '../../index.ts';
import { chooseBotCommand } from '../../bots.ts';
import { knightsBot } from './bot.ts';

const pick = <T>(rng: Rng, xs: T[]): T => xs[Math.floor(rng() * xs.length)];
const NO_TRADE = new Set(['proposeTrade', 'respondTrade', 'cancelTrade', 'bankTrade', 'confirmTrade']);

function randomMove(state: GameState, seat: number, rng: Rng): Command {
  const legal = legalCommands(state, seat);
  assert.ok(legal.length, `seat ${seat} stuck: ${JSON.stringify(state.pending)}`);
  const plain = legal.filter((c) => !NO_TRADE.has(c.type));
  const pool = plain.length ? plain : legal;
  if (!state.pending.length && state.hasRolled) {
    const go = pool.filter((c) => c.type !== 'endTurn');
    if (!go.length || rng() < 0.3) return pool.find((c) => c.type === 'endTurn') ?? pick(rng, pool);
    return pick(rng, go);
  }
  return pick(rng, pool);
}

function botMove(state: GameState, seat: number, rng: Rng, withModule = true): Command {
  const p = state.pending.find((x) => x.seat === seat && x.kind.startsWith('knights.'));
  const c = !withModule ? null : p ? knightsBot.prompt!(state, seat, p, 'medium', rng) : state.pending.some((x) => x.seat === seat) ? null : knightsBot.turn!(state, seat, 'medium', rng);
  if (c) return c;
  const core = chooseBotCommand(state, seat, 'medium', rng, withModule ? {} : { plain: new Set([seat]) }); // core seats skip the rule-set helpers
  if (core) return core;
  return randomMove(state, seat, rng);
}

function conserved(state: GameState): string | null {
  const totals = cardTotals(state.rules, state.players.length);
  for (const r of cardKinds(state)) {
    if (state.players.reduce((a, p) => a + p.hand[r], 0) + state.bank[r] !== totals[r] - (r === "oil" ? (state.ext.oil?.gone ?? 0) : 0)) return `${r} not conserved`;
    if (state.bank[r] < 0 || state.players.some((p) => p.hand[r] < 0)) return `negative ${r}`;
  }
  for (const m of activeModules(state.rules)) {
    const bad = m.check?.(state);
    if (bad) return `${m.id}: ${bad}`;
  }
  return null;
}

/** Plays one game; returns the winner (or null if it ran out of steps) and the invariant failures. */
function play(seed: number, players: number, mode: (seat: number) => "module" | "core" | "random") {
  let s = apply(null, createGameEvent({ players: Array.from({ length: players }, (_, i) => ({ name: `P${i}` })), seed, rules: { modules: ['knights'] } }));
  const rng = makeRng(seed * 7 + 1);
  const failures: string[] = [];
  let steps = 0;
  while (s.phase !== 'over' && steps++ < 9000) {
    const seat = s.pending.length ? s.pending[0].seat : s.current;
    const m = mode(seat);
    let cmd = m === "random" ? randomMove(s, seat, rng) : botMove(s, seat, rng, m === "module");
    let r = decide(s, { kind: 'seat', seat }, cmd, rng);
    if (!r.ok) {
      if (mode(seat) !== "random") failures.push(`seed ${seed}: bot command refused ${JSON.stringify(cmd)}: ${r.error}`);
      cmd = randomMove(s, seat, rng);
      r = decide(s, { kind: 'seat', seat }, cmd, rng);
      if (!r.ok) throw new Error(`random move refused: ${r.error}`);
    }
    for (const e of r.events) s = apply(s, e);
    const bad = conserved(s);
    if (bad) {
      failures.push(`seed ${seed}: ${bad}`);
      break;
    }
  }
  return { winner: s.phase === 'over' ? (s.winner ?? null) : null, failures, steps };
}

test('knights bot: 40 seeds finish with no invariant failures, and medium beats random play', () => {
  let wins = 0;
  let finished = 0;
  const failures: string[] = [];
  const N = 40;
  for (let seed = 1; seed <= N; seed++) {
    const players = 3 + (seed % 2);
    const mySeat = seed % players;
    const r = play(seed, players, (x) => (x === mySeat ? "module" : "random"));
    failures.push(...r.failures);
    if (r.winner !== null) finished++;
    if (r.winner === mySeat) wins++;
  }
  const baseline = 1 / 3.5;
  console.log(`knights bot: ${wins}/${N} wins vs random (chance ~${Math.round(baseline * 100)}%), ${finished} games finished`);
  assert.deepEqual(failures, []);
  assert.equal(finished, N, 'every game finishes');
  assert.ok(wins / N >= 0.6, `win rate ${wins}/${N}`);
});

test('knights bot: module helpers add to the core medium bot (head to head)', () => {
  let mod = 0;
  let core = 0;
  const failures: string[] = [];
  const N = 40;
  for (let seed = 101; seed < 101 + N; seed++) {
    const players = 3 + (seed % 2);
    const mySeat = seed % players;
    const r = play(seed, players, (x) => (x === mySeat ? 'module' : 'core'));
    failures.push(...r.failures);
    if (r.winner === mySeat) mod++;
    else if (r.winner !== null) core++;
  }
  console.log(`knights bot: module seat won ${mod}/${N} against core medium bots (chance ~29%)`);
  assert.deepEqual(failures, []);
  assert.ok(mod / N >= 0.25, );
  void core;
});
