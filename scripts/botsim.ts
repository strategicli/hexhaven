// Bot-vs-bot simulation: win rates by difficulty, with invariant checks.
//   node scripts/botsim.ts                      200 games 1 Hard vs 3 Easy, then 200 vs 3 Medium (the full run)
//   node scripts/botsim.ts --quick              20 mixed games (what `npm run check` runs)
//   node scripts/botsim.ts --vs medium --games 50 --seed 3
//   node scripts/botsim.ts --modules sea,fish   the same, with those rule sets on in every game
//   node scripts/botsim.ts --mix --wacky        the --mix run below with random advanced numbers; --paired: 5-6 player games use Paired Players
//   node scripts/botsim.ts --mix --games 60     every game gets a random mix of rule sets (3-6 players), played by
//                                               all-Medium, then all-Hard computers, then 1 Hard vs 3 Easy (win rate)
// The Hard bot rotates through every seat. Exit code 1 on an invariant failure, a stalled
// game, or (full run only) a missed win-rate target. With --mix a game that hits the turn cap also fails.

import { parseArgs } from 'node:util';
import {
  activeModules,
  apply,
  cardKinds,
  cardTotals,
  createGameEvent,
  decide,
  makeRng,
  MODULE_IDS,
  limits,
  BASE_OPTIONS,
  baseDefault,
  pieceCount,
  replay,
  SCENARIOS,
  victoryPoints,
  victoryTarget,
  type GameEvent,
  type GameState,
  type HouseRules,
  type ModuleId,
  type Rng,
} from '../engine/index.ts';
import { nextBotMove, type BotLevel } from '../engine/bots.ts';

const { values } = parseArgs({
  options: {
    games: { type: 'string', default: '200' },
    vs: { type: 'string' },
    seed: { type: 'string', default: '1' },
    quick: { type: 'boolean', default: false },
    players: { type: 'string' }, // all games use this many players (2-6)
    'turn-cap': { type: 'string' }, // default 300 (1000 with --wacky: up to 16 points to win with odd costs takes longer)
    modules: { type: 'string', default: '' }, // rule sets on in every game
    mix: { type: 'boolean', default: false }, // a random mix of rule sets per game
    wacky: { type: 'boolean', default: false }, // with --mix: random advanced numbers too (bank, deck, costs, limits, points, rule-set numbers)
    paired: { type: 'boolean', default: false }, // with --mix: every 5-6 player game uses Paired Players
    humans: { type: 'string', default: '0' }, // this many seats are played by stand-in people (Easy logic) who get trade offers from the computers
    ab: { type: 'boolean', default: false }, // A/B check: Hard with rule-set helpers vs 3 Medium that ignore them, then Hard without them vs the same
  },
});
const turnCap = Number(values['turn-cap'] ?? (values.wacky ? 1000 : 300));
const humansN = Number(values.humans);
const fixedModules = values.modules ? (values.modules.split(',') as ModuleId[]) : [];
for (const m of fixedModules) if (!MODULE_IDS.includes(m)) throw new Error(`unknown module ${m}`);
const pickOne = <T>(rng: Rng, xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)];

function check(state: GameState, ctx: string): void {
  const totals = cardTotals(state.rules, state.players.length);
  for (const r of cardKinds(state)) {
    const held = state.players.reduce((a, p) => a + p.hand[r], 0);
    if (held + state.bank[r] !== totals[r] - (r === "oil" ? (state.ext.oil?.gone ?? 0) : 0)) throw new Error(`${ctx}: ${r} not conserved`);
    if (state.bank[r] < 0 || state.players.some((p) => p.hand[r] < 0)) throw new Error(`${ctx}: negative ${r}`);
  }
  for (const m of activeModules(state.rules)) {
    const bad = m.check?.(state);
    if (bad) throw new Error(`${ctx}: ${m.id}: ${bad}`);
  }
  for (const p of state.players) {
    const c = pieceCount(state, p.seat);
    const sideways = ((state.ext.knights as { sideways?: string[] } | undefined)?.sideways ?? []).filter((v) => state.buildings[v]?.owner === p.seat).length;
    if (c.road > limits(state).road || c.settlement > limits(state).settlement + sideways || c.city > limits(state).city) throw new Error(`${ctx}: piece limit broken`);
  }
  if (state.phase === 'over' && !((state.ext.oil?.destroyed?.length ?? 0) >= (state.players.length >= 5 ? 8 : 5)) && victoryPoints(state, state.winner!, { includeHidden: true }) < victoryTarget(state, state.winner!)) throw new Error(`${ctx}: winner has too few VP`);
}

interface Result {
  winner: number | null;
  turns: number;
  failure?: string;
}

/** Everything about one game except who plays it. */
interface Setup {
  levels: BotLevel[];
  hardSeat: number | null;
  rules?: Partial<HouseRules>;
  /** Seats that ignore the rule-set helpers. */
  plain?: number[];
}

function playGame(levels: BotLevel[], seed: number, rules: Partial<HouseRules> = {}, plain: number[] = []): Result {
  const rng = makeRng(seed * 7919 + 13);
  const bots = new Map(levels.map((l, i) => [i, l] as const));
  const label = (rules.modules?.length ? ` [${rules.modules.join('+')}${rules.scenario ? ` on ${rules.scenario}` : ''}]` : '') + (values.wacky ? ` ${JSON.stringify({ ...rules, modules: undefined, scenario: undefined })}` : '');
  const log: GameEvent[] = [createGameEvent({ players: levels.map((_, i) => ({ name: `Bot${i}` })), seed, rules })];
  let state = apply(null, log[0]);
  let actions = 0;
  // Stand-in people: the last seats play Easy logic, and the computers may offer them trades (which they answer at once).
  const humanSeats = levels.map((_, i) => i).slice(levels.length - Math.min(humansN, levels.length - 1));
  const people = humanSeats.length ? { humanSeats, offerHumans: true, botSeats: levels.map((_, i) => i).filter((i) => !humanSeats.includes(i)) } : {};
  while (state.phase !== 'over') {
    if (state.turn > turnCap) return { winner: null, turns: state.turn, failure: values.mix ? `hit the ${turnCap}-turn cap${label} vp ${state.players.map((p) => victoryPoints(state, p.seat)).join('/')}` : undefined };
    const move = nextBotMove(state, bots, rng, { plain: new Set(plain), ...people });
    if (!move) return { winner: null, turns: state.turn, failure: `stalled${label} (turn ${state.turn}, pending ${JSON.stringify(state.pending)}, offers ${JSON.stringify(state.offers)})` };
    const res = decide(state, { kind: 'seat', seat: move.seat }, move.command, rng);
    if (!res.ok) return { winner: null, turns: state.turn, failure: `seat ${move.seat} (${bots.get(move.seat)}) played an illegal ${JSON.stringify(move.command)}${label}: ${res.error}` };
    try {
      for (const e of res.events) {
        state = apply(state, e);
        log.push(e);
        check(state, `seed ${seed} action ${actions}${label} after ${e.type}`);
      }
    } catch (e) {
      return { winner: null, turns: state.turn, failure: e instanceof Error ? e.message : String(e) };
    }
    if (++actions > 20000) return { winner: null, turns: state.turn, failure: `runaway (20000 actions)${label}` };
  }
  if (JSON.stringify(replay(log)) !== JSON.stringify(state)) return { winner: state.winner ?? null, turns: state.turn, failure: `replay diverged${label}` };
  return { winner: state.winner ?? null, turns: state.turn };
}

/** A random mix of rule sets, board and options for game `g` (the same recipe scripts/sim.ts uses). */
function mixRules(rng: Rng, players: number): Partial<HouseRules> {
  const rules: Partial<HouseRules> = {};
  const modules = MODULE_IDS.filter(() => rng() < 0.3);
  if (modules.length) rules.modules = modules;
  const boards = Object.values(SCENARIOS).filter((sc) => sc.requires?.length && sc.requires.every((m) => modules.includes(m)) && (!sc.players || (sc.players[0] <= players && sc.players[1] >= players)));
  if (boards.length && rng() < 0.5) rules.scenario = pickOne(rng, boards).id;
  // Official 5-6 choices: Paired Players, the old limited Special Building Phase, the old harbor mix.
  if (players >= 5 && (values.paired || rng() < 0.3)) rules.pairedPlayers = true;
  if (players >= 5 && rng() < 0.25) rules.sbpClassic = true;
  if (players >= 5 && rng() < 0.25) rules.classicHarbors56 = true;
  const options: Record<string, boolean | number> = {};
  for (const m of activeModules({ modules })) {
    for (const [k, o] of Object.entries(m.options ?? {})) {
      if (o.adv || rng() >= 1 / 3) continue;
      options[`${m.id}.${k}`] = typeof o.default === 'boolean' ? !o.default : (o.min ?? 0) + Math.floor(rng() * ((o.max ?? 10) - (o.min ?? 0) + 1));
    }
  }
  if (values.wacky) {
    // Advanced numbers (the same recipe as scripts/sim.ts --wacky): each changed about one time in six.
    const adv = [...Object.entries(BASE_OPTIONS).map(([k, o]) => [`base.${k}`, o, baseDefault(k, players)] as const), ...activeModules({ modules }).flatMap((m) => Object.entries(m.options ?? {}).filter(([, o]) => o.adv).map(([k, o]) => [`${m.id}.${k}`, o, o.default as number] as const))];
    for (const [key, o, std] of adv) if (rng() < 1 / 6) options[key] = wackyValue(rng, o, std);
    if (rng() < 0.3) rules.victoryPoints = 3 + Math.floor(rng() * 14);
    if (rng() < 0.2) rules.discardLimit = 2 + Math.floor(rng() * 12);
    if (rng() < 0.2) rules.bankRatio = 2 + Math.floor(rng() * 5);
  }
  if (Object.keys(options).length) rules.options = options;
  return rules;
}

/** --wacky: a random advanced value, mostly near the standard one, now and then anywhere in range. */
function wackyValue(rng: Rng, o: { min?: number; max?: number }, std: number): number {
  const lo = o.min ?? 0;
  const hi = o.max ?? 10;
  if (rng() < 0.2) return lo + Math.floor(rng() * (hi - lo + 1));
  return Math.min(hi, Math.max(lo, std + Math.floor(rng() * 5) - 2));
}

let problems = 0;

function series(label: string, games: number, make: (g: number) => Setup, seed0: number, target?: number) {
  let hardWins = 0;
  let hardGames = 0;
  let capped = 0;
  let turns = 0;
  let finished = 0;
  const winsBySeat: Record<string, number> = {};
  const t0 = performance.now();
  for (let g = 0; g < games; g++) {
    const { levels, hardSeat, rules, plain } = make(g);
    const r = playGame(levels, seed0 * 100000 + g, rules, plain);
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
  if (values.quick && capped > 0) problems++;
}

const LEVELS: BotLevel[] = ['easy', 'medium', 'hard'];
const seed0 = Number(values.seed);
const games = Number(values.games);

/** Players and rule sets for game `g`: --mix draws them, --modules fixes the rule sets, else the base game. */
function table(g: number, fixedCount?: number): { count: number; rules: Partial<HouseRules> } {
  const rng = makeRng(seed0 * 31 + g + 1);
  const count = values.players ? Number(values.players) : (fixedCount ?? 3 + (g % 4)); // 3, 4, 5, 6 players in turn
  const rules = values.mix ? mixRules(rng, count) : fixedModules.length ? { modules: fixedModules } : {};
  const scenario = rules.scenario && SCENARIOS[rules.scenario].players;
  // A fixed board may only seat some player counts: nudge the count into range.
  const n = scenario ? Math.min(scenario[1], Math.max(scenario[0], count)) : count;
  return { count: n, rules };
}

if (values.quick) {
  const n = Number(values.games) === 200 ? 20 : games;
  series('quick mixed', n, (g) => {
    const rng = makeRng(g + 1);
    const { count, rules } = table(g);
    return { levels: Array.from({ length: count }, () => pickOne(rng, LEVELS)), hardSeat: null, rules };
  }, seed0);
} else if (values.ab) {
  const duel = (hardPlain: boolean) => (g: number): Setup => {
    const { count, rules } = table(g, 4);
    const hardSeat = g % count;
    const levels = Array.from({ length: count }, (_, i) => (i === hardSeat ? 'hard' : 'medium')) as BotLevel[];
    return { levels, hardSeat, rules, plain: levels.map((_, i) => i).filter((i) => i !== hardSeat || hardPlain) };
  };
  series('Hard + helpers vs 3 plain Medium', games, duel(false), seed0);
  series('Hard plain vs 3 plain Medium    ', games, duel(true), seed0);
} else if (values.mix) {
  const all = (level: BotLevel) => (g: number): Setup => {
    const { count, rules } = table(g);
    return { levels: Array<BotLevel>(count).fill(level), hardSeat: null, rules };
  };
  series('mix: all Medium     ', games, all('medium'), seed0);
  series('mix: all Hard       ', games, all('hard'), seed0 + 1);
  series('mix: 1 Hard vs Easy ', games, (g) => {
    const { count, rules } = table(g, 3 + (g % 2));
    const hardSeat = g % count;
    return { levels: Array.from({ length: count }, (_, i) => (i === hardSeat ? 'hard' : 'easy')) as BotLevel[], hardSeat, rules };
  }, seed0 + 2);
} else {
  const rival = (vs: BotLevel) => (g: number): Setup => {
    const n = values.players ? Number(values.players) : 4;
    const hardSeat = g % n;
    return { levels: Array.from({ length: n }, (_, i) => (i === hardSeat ? 'hard' : vs)) as BotLevel[], hardSeat, rules: fixedModules.length ? { modules: fixedModules } : {} };
  };
  if (!values.vs || values.vs === 'easy') series('1 Hard vs 3 Easy  ', games, rival('easy'), seed0, 70);
  if (!values.vs || values.vs === 'medium') series('1 Hard vs 3 Medium', games, rival('medium'), seed0, 45);
}

process.exit(problems ? 1 : 0);
