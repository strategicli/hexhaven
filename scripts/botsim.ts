// Bot-vs-bot simulation: win rates by difficulty, with invariant checks.
//   node scripts/botsim.ts                      200 games 1 Hard vs 3 Easy, then 200 vs 3 Medium (the full run)
//   node scripts/botsim.ts --quick              20 mixed games (what `npm run check` runs)
//   node scripts/botsim.ts --vs medium --games 50 --seed 3
// The Hard bot rotates through every seat. Exit code 1 on an invariant failure, a stalled
// game, or (full run only) a missed win-rate target.

import { parseArgs } from 'node:util';
import {
  apply,
  cardTotals,
  createGameEvent,
  decide,
  makeRng,
  PIECE_LIMITS,
  pieceCount,
  replay,
  RESOURCES,
  victoryPoints,
  type GameEvent,
  type GameState,
} from '../engine/index.ts';
import { nextBotMove, type BotLevel } from '../engine/bots.ts';

const { values } = parseArgs({
  options: {
    games: { type: 'string', default: '200' },
    vs: { type: 'string' },
    seed: { type: 'string', default: '1' },
    quick: { type: 'boolean', default: false },
    players: { type: 'string' }, // all games use this many players (2-6)
    'turn-cap': { type: 'string', default: '300' },
  },
});
const turnCap = Number(values['turn-cap']);

function check(state: GameState, ctx: string): void {
  for (const r of RESOURCES) {
    const held = state.players.reduce((a, p) => a + p.hand[r], 0);
    if (held + state.bank[r] !== cardTotals(state.rules, state.players.length)[r]) throw new Error(`${ctx}: ${r} not conserved`);
    if (state.bank[r] < 0 || state.players.some((p) => p.hand[r] < 0)) throw new Error(`${ctx}: negative ${r}`);
  }
  for (const p of state.players) {
    const c = pieceCount(state, p.seat);
    if (c.road > PIECE_LIMITS.road || c.settlement > PIECE_LIMITS.settlement || c.city > PIECE_LIMITS.city) throw new Error(`${ctx}: piece limit broken`);
  }
  if (state.phase === 'over' && victoryPoints(state, state.winner!, { includeHidden: true }) < state.rules.victoryPoints) throw new Error(`${ctx}: winner has too few VP`);
}

interface Result {
  winner: number | null;
  turns: number;
  failure?: string;
}

function playGame(levels: BotLevel[], seed: number): Result {
  const rng = makeRng(seed * 7919 + 13);
  const bots = new Map(levels.map((l, i) => [i, l] as const));
  const log: GameEvent[] = [createGameEvent({ players: levels.map((_, i) => ({ name: `Bot${i}` })), seed })];
  let state = apply(null, log[0]);
  let actions = 0;
  while (state.phase !== 'over') {
    if (state.turn > turnCap) return { winner: null, turns: state.turn };
    const move = nextBotMove(state, bots, rng);
    if (!move) return { winner: null, turns: state.turn, failure: `stalled (turn ${state.turn}, pending ${JSON.stringify(state.pending)}, offers ${JSON.stringify(state.offers)})` };
    const res = decide(state, { kind: 'seat', seat: move.seat }, move.command, rng);
    if (!res.ok) return { winner: null, turns: state.turn, failure: `seat ${move.seat} (${bots.get(move.seat)}) played an illegal ${JSON.stringify(move.command)}: ${res.error}` };
    for (const e of res.events) {
      state = apply(state, e);
      log.push(e);
    }
    check(state, `seed ${seed} action ${actions}`);
    if (++actions > 20000) return { winner: null, turns: state.turn, failure: 'runaway (20000 actions)' };
  }
  if (JSON.stringify(replay(log)) !== JSON.stringify(state)) return { winner: state.winner ?? null, turns: state.turn, failure: 'replay diverged' };
  return { winner: state.winner ?? null, turns: state.turn };
}

let problems = 0;

function series(label: string, games: number, make: (g: number) => { levels: BotLevel[]; hardSeat: number | null }, seed0: number, target?: number) {
  let hardWins = 0;
  let hardGames = 0;
  let capped = 0;
  let turns = 0;
  let finished = 0;
  const winsBySeat: Record<string, number> = {};
  const t0 = performance.now();
  for (let g = 0; g < games; g++) {
    const { levels, hardSeat } = make(g);
    const r = playGame(levels, seed0 * 100000 + g);
    if (r.failure) {
      problems++;
      console.error(`  FAILURE in ${label} game ${g}: ${r.failure}`);
      continue;
    }
    if (r.winner === null) {
      capped++;
      continue;
    }
    finished++;
    turns += r.turns;
    const w = levels[r.winner];
    winsBySeat[w] = (winsBySeat[w] ?? 0) + 1;
    if (hardSeat !== null) {
      hardGames++;
      if (r.winner === hardSeat) hardWins++;
    }
  }
  const secs = ((performance.now() - t0) / 1000).toFixed(1);
  const avg = finished ? (turns / finished).toFixed(1) : 'n/a';
  if (hardGames) {
    const pct = (100 * hardWins) / games;
    const ok = target === undefined || pct >= target;
    if (!ok) problems++;
    console.log(`${label}: Hard won ${hardWins}/${games} = ${pct.toFixed(1)}%${target !== undefined ? ` (target >= ${target}%: ${ok ? 'MET' : 'MISSED'})` : ''}; avg ${avg} turns; ${capped} hit the ${turnCap}-turn cap; ${secs}s`);
  } else {
    console.log(`${label}: ${finished}/${games} finished, wins by level ${JSON.stringify(winsBySeat)}; avg ${avg} turns; ${capped} hit the ${turnCap}-turn cap; ${secs}s`);
  }
  if (capped > 0 && !values.quick) problems += 0; // reported, not fatal outside the quick check
  if (values.quick && capped > 0) problems++;
}

const LEVELS: BotLevel[] = ['easy', 'medium', 'hard'];
const seed0 = Number(values.seed);
const games = Number(values.games);

if (values.quick) {
  const n = Number(values.games) === 200 ? 20 : games;
  series('quick mixed', n, (g) => {
    const rng = makeRng(g + 1);
    const count = values.players ? Number(values.players) : 3 + (g % 4); // 3, 4, 5, 6 players in turn
    return { levels: Array.from({ length: count }, () => LEVELS[Math.floor(rng() * 3)]), hardSeat: null };
  }, seed0);
} else {
  const rival = (vs: BotLevel) => (g: number) => {
    const n = values.players ? Number(values.players) : 4;
    const hardSeat = g % n;
    return { levels: Array.from({ length: n }, (_, i) => (i === hardSeat ? 'hard' : vs)) as BotLevel[], hardSeat };
  };
  if (!values.vs || values.vs === 'easy') series('1 Hard vs 3 Easy  ', games, rival('easy'), seed0, 70);
  if (!values.vs || values.vs === 'medium') series('1 Hard vs 3 Medium', games, rival('medium'), seed0, 45);
}

process.exit(problems ? 1 : 0);
