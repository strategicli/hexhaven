// Random-bot simulation. Bots play whole games to a winner through decide/apply,
// with random trades, admin interventions and undos, asserting invariants after
// every event.
//   node scripts/sim.ts [--games 200] [--steps 6000] [--seed 1] [--replay-every 40]
//                       [--modules sea,knights]   every game uses exactly these rule sets
//                       [--players 2-6]           player count range (default 2-6; 5-6 use the big board and Special Building Phase)
//                       [--mix]                   every game uses a random mix of rule sets
// Rule-set games also run each module's check() invariant and pick module commands often.

import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  apply,
  activeModules,
  cardKinds,
  cardTotals,
  baseCost,
  baseOpt,
  limits,
  BASE_OPTIONS,
  optionSpecs,
  baseDefault,
  canAfford,
  createGameEvent,
  DEV_CARDS,
  decide,
  handTotal,
  legalCommands,
  legalSettlementSpots,
  longestRoadLength,
  makeRng,
  pieceCount,
  replay,
  RESOURCES,
  tradeRatio,
  victoryPoints,
  victoryTarget,
  MODULE_IDS,
  SCENARIOS,
  type Actor,
  type AdminCommand,
  type Command,
  type GameEvent,
  type GameState,
  type HouseRules,
  type ModuleId,
  type Rng,
} from '../engine/index.ts';

const { values } = parseArgs({
  options: {
    games: { type: 'string', default: '200' },
    steps: { type: 'string', default: '6000' }, // decisions per game before we give up
    seed: { type: 'string', default: '1' },
    'replay-every': { type: 'string', default: '40' },
    modules: { type: 'string', default: '' },
    mix: { type: "boolean", default: false },
    wacky: { type: "boolean", default: false }, // randomize advanced rule numbers (bank, deck, costs, limits, rule-set numbers)
    players: { type: 'string', default: '2-6' },
    'max-failures': { type: 'string', default: '3' },
    only: { type: 'string', default: '' }, // debug: play just this game number (writes _sim-fail.json on failure)
  },
});
const fixedModules = values.modules ? (values.modules.split(',') as ModuleId[]) : [];
for (const m of fixedModules) if (!MODULE_IDS.includes(m)) throw new Error(`unknown module ${m}`);
const games = Number(values.games);
const maxSteps = Number(values.steps);
const replayEvery = Number(values['replay-every']);
const master = makeRng(Number(values.seed));
const [minPlayers, maxPlayers] = values.players.split('-').map(Number);
const playerRange: [number, number] = [minPlayers, maxPlayers ?? minPlayers];
if (!(playerRange[0] >= 2 && playerRange[1] <= 6 && playerRange[0] <= playerRange[1])) throw new Error('--players must be like 2-6');

const t0 = performance.now();
let eventsTotal = 0;
let won = 0;
let failures = 0;
const stats: Record<string, number> = {};
const bump = (k: string) => (stats[k] = (stats[k] ?? 0) + 1);

const DEV_KEY: Record<string, string> = { knight: 'devKnight', vp: 'devVp', roadBuilding: 'devRoadBuilding', yearOfPlenty: 'devYearOfPlenty', monopoly: 'devMonopoly' };
/** Dev cards that exist in this game: the advanced setting, else the standard deck for the table size. */
function expectedDeck(state: GameState): Record<string, number> {
  return Object.fromEntries(DEV_CARDS.map((c) => [c, (state.rules.options?.[`base.${DEV_KEY[c]}`] as number | undefined) ?? baseDefault(DEV_KEY[c], state.players.length)]));
}

/** --wacky: a random advanced value. Mostly near the standard one (games still finish), now and then anywhere in range. */
function wackyValue(rng: Rng, o: { min?: number; max?: number }, std: number): number {
  const lo = o.min ?? 0;
  const hi = o.max ?? 10;
  if (rng() < 0.2) return lo + Math.floor(rng() * (hi - lo + 1));
  return Math.min(hi, Math.max(lo, std + Math.floor(rng() * 5) - 2));
}

function check(state: GameState, log: GameEvent[], ctx: string): void {
  if (state.seq !== log.length) throw new Error(`${ctx}: seq ${state.seq} != log ${log.length}`);
  const totals = cardTotals(state.rules, state.players.length);
  const deck = expectedDeck(state);
  for (const r of cardKinds(state)) {
    const held = state.players.reduce((a, p) => a + p.hand[r], 0);
    if (held + state.bank[r] !== totals[r] - (r === "oil" ? (state.ext.oil?.gone ?? 0) : 0)) throw new Error(`${ctx}: ${r} not conserved`);
    if (state.bank[r] < 0 || state.players.some((p) => p.hand[r] < 0)) throw new Error(`${ctx}: negative ${r}`);
  }
  for (const m of activeModules(state.rules)) {
    const bad = m.check?.(state);
    if (bad) throw new Error(`${ctx}: ${m.id}: ${bad}`);
  }
  let devTotal = 0;
  for (const c of DEV_CARDS) {
    const inPlay = state.devDeck[c] + state.players.reduce((a, p) => a + p.dev[c] + p.played[c], 0);
    if (inPlay !== deck[c]) throw new Error(`${ctx}: ${c} cards not conserved`);
    if (state.devDeck[c] < 0 || state.players.some((p) => p.dev[c] < 0 || p.devNew[c] < 0 || p.devNew[c] > p.dev[c])) {
      throw new Error(`${ctx}: bad dev count`);
    }
    devTotal += inPlay;
  }
  if (devTotal !== DEV_CARDS.reduce((a, c) => a + deck[c], 0)) throw new Error(`${ctx}: deck is the wrong size`);
  for (const p of state.players) {
    const c = pieceCount(state, p.seat);
    if (c.road > limits(state).road || c.settlement > limits(state).settlement + ((state.ext.knights as { sideways?: string[] } | undefined)?.sideways ?? []).filter((v) => state.buildings[v]?.owner === p.seat).length || c.city > limits(state).city) {
      throw new Error(`${ctx}: piece limit broken by seat ${p.seat}`);
    }
  }
  // The trail search is the costliest check: run it when routes may have changed, and now and then.
  if (!/Built|Moved|Removed|Lost|Placed|Displaced|undo|handSet/.test(ctx) && log.length % 16 !== 0) return checkEnd(state, ctx);
  const lens = state.players.map((p) => longestRoadLength(state, p.seat));
  const maxLen = Math.max(...lens);
  if (state.longestRoad !== null && (lens[state.longestRoad] < baseOpt(state, "longestRoad") || lens[state.longestRoad] < maxLen)) throw new Error(`${ctx}: bad longest road holder`);
  if (state.longestRoad === null && lens.filter((l) => l === maxLen && l >= baseOpt(state, "longestRoad")).length === 1) throw new Error(`${ctx}: longest road unclaimed`);
  const knights = state.players.map((p) => p.played.knight);
  const maxK = Math.max(...knights);
  if (state.largestArmy !== null && (knights[state.largestArmy] < baseOpt(state, "largestArmy") || knights[state.largestArmy] < maxK)) throw new Error(`${ctx}: bad largest army holder`);
  if (state.largestArmy === null && maxK >= baseOpt(state, "largestArmy")) throw new Error(`${ctx}: largest army unclaimed`);
  checkEnd(state, ctx);
}

function checkEnd(state: GameState, ctx: string): void {
  if (state.order && [...state.order].sort().join() !== state.players.map((p) => p.seat).join()) throw new Error(`${ctx}: bad turn order`);
  if (state.current < 0 || state.current >= state.players.length) throw new Error(`${ctx}: bad current seat`);
  if (state.phase === 'over') {
    if (state.winner === null || state.winner === undefined) throw new Error(`${ctx}: over without a winner`);
    if (!((state.ext.oil?.destroyed?.length ?? 0) >= (state.players.length >= 5 ? 8 : 5)) && victoryPoints(state, state.winner, { includeHidden: true }) < victoryTarget(state, state.winner)) throw new Error(`${ctx}: winner has too few VP`);
  }
}

const pickOne = <T>(rng: Rng, xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)];

/** Random-but-purposeful bot move for `seat` (always a legal command). */
function botMove(state: GameState, seat: number, rng: Rng): Command {
  const legal = legalCommands(state, seat);
  if (!legal.length) throw new Error(`seat ${seat} has no legal command (phase ${state.phase}, pending ${JSON.stringify(state.pending)})`);
  const of = (t: Command['type']) => legal.filter((c) => c.type === t);
  // Rule-set commands get picked often so every module is exercised.
  const modCmds = legal.filter((c) => c.type.includes('.'));
  if (modCmds.length && rng() < 0.35) return pickOne(rng, modCmds);
  if (state.phase === 'setup' || state.pending.length || !state.hasRolled) {
    const knight = of('playKnight');
    if (!state.pending.length && state.phase === 'main' && knight.length && rng() < 0.3) return knight[0];
    return pickOne(rng, legal);
  }
  const p = state.players[seat];
  const spots = legalSettlementSpots(state, seat).length;
  for (const [t, chance] of [['placeCity', 0.95], ['placeSettlement', 0.95], ['buyDevCard', 0.7]] as const) {
    const c = of(t);
    if (c.length && rng() < chance) return pickOne(rng, c);
  }
  for (const t of ['playKnight', 'playMonopoly', 'playYearOfPlenty', 'playRoadBuilding'] as const) {
    const c = of(t);
    if (c.length && rng() < 0.6) return pickOne(rng, c);
  }
  const roads = of('placeRoad');
  if (roads.length && (spots === 0 || rng() < 0.3) && rng() < 0.8) return pickOne(rng, roads);
  // Bank trade toward the thing we want most.
  const target = Object.values(state.buildings).some((b) => b.owner === seat && b.kind === 'settlement') ? baseCost(state, "city") : baseCost(state, "settlement");
  const missing: string[] = RESOURCES.filter((r) => (p.hand[r] ?? 0) < (target[r] ?? 0));
  const trades = of('bankTrade').filter((c) => c.type === 'bankTrade' && missing.includes(c.get) && p.hand[c.give] - tradeRatio(state, seat, c.give) >= (target[c.give] ?? 0));
  if (trades.length && rng() < 0.7) return pickOne(rng, trades);
  return of('endTurn')[0];
}

/** Run a full offer, respond, confirm/cancel cycle at random. Returns events applied via `emit`. */
function randomTrade(state: GameState, rng: Rng, run: (actor: Actor, c: Command | AdminCommand, mustWork?: boolean) => void): void {
  const me = state.current;
  const mine = RESOURCES.filter((r) => state.players[me].hand[r] > 0);
  if (!mine.length) return;
  const give = pickOne(rng, mine);
  const want = pickOne(rng, RESOURCES.filter((r) => r !== give));
  const offerId = state.nextOffer;
  const others = state.players.map((p) => p.seat).filter((s) => s !== me);
  const to = rng() < 0.5 ? undefined : [pickOne(rng, others)];
  run({ kind: 'seat', seat: me }, { type: 'offerTrade', give: { [give]: 1 }, want: { [want]: 1 }, ...(to ? { to } : {}) }, true);
  bump('trade offered');
  for (const s of to ?? others) {
    const roll = rng();
    const afford = canAfford(cur().players[s].hand, { [want]: 1 });
    if (roll < 0.1) run({ kind: 'seat', seat: s }, { type: 'respondTrade', offerId, response: 'decline' }, true);
    else if (roll < 0.2 && handTotal(cur().players[s].hand) > 1) {
      const sg = pickOne(rng, RESOURCES.filter((r) => cur().players[s].hand[r] > 0 && r !== give));
      if (sg) {
        run({ kind: 'seat', seat: s }, { type: 'offerTrade', give: { [sg]: 1 }, want: { [give]: 1 }, counterOf: offerId });
        bump('trade countered');
        return;
      }
    } else if (afford) run({ kind: 'seat', seat: s }, { type: 'respondTrade', offerId, response: 'accept' }, true);
    else {
      run({ kind: 'seat', seat: s }, { type: 'respondTrade', offerId, response: 'accept' }); // must be rejected
      if (cur().offers.find((o) => o.id === offerId)?.responses[s] === 'accept') throw new Error('accepted a trade they cannot afford');
    }
  }
  const offer = cur().offers.find((o) => o.id === offerId);
  const yes = offer ? Object.entries(offer.responses).filter(([, r]) => r === 'accept').map(([s]) => +s) : [];
  if (yes.length && rng() < 0.8) {
    run({ kind: 'seat', seat: me }, { type: 'confirmTrade', offerId, with: pickOne(rng, yes) }, true);
    bump('trade completed');
  } else if (offer) run({ kind: 'seat', seat: me }, { type: 'cancelTrade', offerId }, true);
}

let cur: () => GameState = () => {
  throw new Error('no game');
};

for (let g = 0; g < games; g++) {
  const rng = makeRng(Math.floor(master() * 2 ** 32));
  if (values.only && Number(values.only) !== g) continue;
  const rules: Partial<HouseRules> = {};
  const modules = values.mix ? MODULE_IDS.filter(() => rng() < 0.3) : fixedModules;
  if (modules.length) rules.modules = modules;
  const fits = (sc: (typeof SCENARIOS)[string]) => !sc.players || (sc.players[0] <= playerRange[1] && sc.players[1] >= playerRange[0]);
  const boards = Object.values(SCENARIOS).filter((sc) => sc.requires?.length && sc.requires.every((m) => modules.includes(m)) && fits(sc));
  if (boards.length && rng() < 0.5) rules.scenario = pickOne(rng, boards).id;
  const [lo, hi] = (rules.scenario && SCENARIOS[rules.scenario].players) || [2, 6];
  const from = Math.max(lo, playerRange[0]);
  const players = from + Math.floor(rng() * (Math.min(hi, playerRange[1]) - from + 1));
  if (players >= 5 && rng() < 0.2) rules.specialBuild = false;
  // Official 5-6 choices: Paired Players (replaces the Special Building Phase), the old limited phase, the old harbor mix.
  if (players >= 5 && rng() < 0.3) rules.pairedPlayers = true;
  if (players >= 5 && rng() < 0.25) rules.sbpClassic = true;
  if (players >= 5 && rng() < 0.25) rules.classicHarbors56 = true;
  if (rng() < 0.5) rules.turnOrderRoll = true;
  if (rng() < 0.5) rules.orderReroll = true;
  if (rng() < 0.4) rules.gentleStart = true;
  // Module options (fog, rule toggles): each one flipped from its default a third of the time.
  const options: Record<string, boolean | number> = {};
  for (const m of activeModules({ modules })) {
    for (const [k, o] of Object.entries(m.options ?? {})) {
      if (o.adv || rng() >= 1 / 3) continue;
      options[`${m.id}.${k}`] = typeof o.default === 'boolean' ? !o.default : (o.min ?? 0) + Math.floor(rng() * ((o.max ?? 10) - (o.min ?? 0) + 1));
    }
  }
  if (values.wacky) {
    // Advanced numbers: each one changed about one time in six (base game and the rule sets that are on).
    const adv = [...Object.entries(BASE_OPTIONS).map(([k, o]) => [`base.${k}`, o, baseDefault(k, players)] as const), ...activeModules({ modules }).flatMap((m) => Object.entries(m.options ?? {}).filter(([, o]) => o.adv).map(([k, o]) => [`${m.id}.${k}`, o, o.default as number] as const))];
    for (const [key, o, std] of adv) if (rng() < 1 / 6) options[key] = wackyValue(rng, o, std);
    if (rng() < 0.3) rules.victoryPoints = 3 + Math.floor(rng() * 14);
    if (rng() < 0.2) rules.discardLimit = 2 + Math.floor(rng() * 12);
    if (rng() < 0.2) rules.bankRatio = 2 + Math.floor(rng() * 5);
    bump("wacky");
  }
  if (Object.keys(options).length) rules.options = options;
  for (const m of modules) bump(`mod:${m}`);
  let log: GameEvent[] = [createGameEvent({ players: Array.from({ length: players }, (_, i) => ({ name: `P${i}` })), seed: g, rules })];
  let state = apply(null, log[0]);
  // States are immutable (apply copies), so keep one every 32 events: undo restarts from the
  // nearest one instead of replaying the whole log. A full replay(log) still runs at 40, 80,
  // 160, ... events (doubling, so long games stay linear) and at the end of every game.
  const checkpoints = new Map<number, GameState>([[1, state]]);
  let nextReplay = replayEvery;
  cur = () => state;
  let step = 0;
  const ctx = () => `game ${g} step ${step} (seed ${values.seed}${modules.length ? `, modules ${modules.join('+')}` : ''})`;

  /** Decide + apply one command; checks invariants after every event. */
  const run = (actor: Actor, cmd: Command | AdminCommand, mustWork = false): boolean => {
    const res = decide(state, actor, cmd, rng);
    if (!res.ok) {
      if (mustWork) throw new Error(`${ctx()}: ${JSON.stringify(cmd)} was refused: ${res.error}`);
      return false;
    }
    for (const e of res.events) {
      state = apply(state, e);
      log.push(e);
      eventsTotal++;
      bump(e.type);
      if (e.type === 'turnEnded' && e.sbp) bump(e.sbp.paired ? 'paired turn' : 'special build slot');
      check(state, log, `${ctx()} after ${e.type}`);
      if (log.length % 32 === 0) checkpoints.set(log.length, state);
      if (log.length >= nextReplay) {
        nextReplay *= 2;
        if (JSON.stringify(replay(log)) !== JSON.stringify(state)) throw new Error(`${ctx()}: replay diverged`);
      }
    }
    return true;
  };

  try {
    for (; step < maxSteps && state.phase !== 'over'; step++) {
      const roll = rng();
      if (state.phase === 'main' && roll < 0.02) {
        run({ kind: 'admin', seat: 0 }, { type: 'admin.forceDice', dice: [1 + Math.floor(rng() * 6), 1 + Math.floor(rng() * 6)] });
      } else if (state.phase === 'main' && roll < 0.03) {
        const seat = Math.floor(rng() * players);
        run({ kind: 'admin', seat: 0 }, { type: 'admin.setHand', seat, hand: { [pickOne(rng, RESOURCES)]: Math.floor(rng() * 4) } });
      } else if (roll < 0.035 && log.length > 3) {
        // Undo: drop the last 1-3 events and replay (the server's undo does the same).
        log = log.slice(0, Math.max(1, log.length - 1 - Math.floor(rng() * 3)));
        for (const n of [...checkpoints.keys()]) if (n > log.length) checkpoints.delete(n);
        const at = Math.max(...checkpoints.keys());
        state = checkpoints.get(at)!;
        for (const e of log.slice(at)) state = apply(state, e);
        check(state, log, `${ctx()} (undo)`);
        bump('undo');
        continue;
      } else if (values.wacky && state.phase === 'main' && roll >= 0.035 && roll < 0.045) {
        // Mid-game admin change of an advanced number: locked ones are refused politely, the rest take effect and are logged.
        const specs = optionSpecs(activeModules(state.rules));
        const keys = Object.keys(specs).filter((k) => specs[k].adv);
        const key = pickOne(rng, keys);
        const spec = specs[key];
        const value = wackyValue(rng, spec, spec.default as number);
        const cmd: AdminCommand = { type: 'admin.setRules', rules: { options: { [key]: value } } };
        const res = decide(state, { kind: 'admin', seat: 0 }, cmd, rng);
        const same = (state.rules.options?.[key] ?? (key.startsWith('base.') ? baseOpt(state, key.slice(5)) : spec.default)) === value;
        if (spec.lock && !same && res.ok) throw new Error(`${ctx()}: locked rule ${key} was changed mid-game`);
        if (!spec.lock && !res.ok && !same && !/cannot go below/.test(res.error)) throw new Error(`${ctx()}: ${key}=${value} refused: ${res.error}`);
        if (res.ok) run({ kind: 'admin', seat: 0 }, cmd, true);
        bump(res.ok ? 'rule changed mid-game' : 'rule change refused');
      } else if (state.phase === 'main' && state.hasRolled && !state.sbp && !state.pending.length && roll < 0.12) {
        randomTrade(state, rng, run);
        continue;
      }
      // Whoever the first open prompt waits on acts (discards and module prompts can be off-turn).
      const seat = state.pending[0]?.seat ?? state.current;
      const cmd = botMove(state, seat, rng);
      // legalCommands is a promise: sample-check that all of it passes decide().
      if (step % 8 === 0) {
        for (const c of legalCommands(state, seat)) {
          if (!decide(state, { kind: 'seat', seat }, c, rng).ok) throw new Error(`${ctx()}: legalCommands offered ${JSON.stringify(c)} but decide refused it`);
        }
      }
      run({ kind: 'seat', seat }, cmd, true);
    }
    if (JSON.stringify(replay(log)) !== JSON.stringify(state)) throw new Error(`${ctx()}: replay diverged at game end`);
    if (state.phase === 'over') won++;
    else console.log(`game ${g}: no winner after ${step} steps (turn ${state.turn})`);
  } catch (e) {
    failures++;
    console.error(`INVARIANT FAILURE in game ${g}:`, e instanceof Error ? e.message : e);
    if (values.only) writeFileSync('_sim-fail.json', JSON.stringify({ state, log }, null, 1));
    if (failures >= Number(values['max-failures'])) break;
  }
}

const ms = performance.now() - t0;
console.log(`sim: ${won}/${games} games reached a winner, ${failures} invariant failures, ${eventsTotal} events, ${ms.toFixed(0)} ms`);
const modStats = Object.keys(stats).filter((k) => (k.includes('.') && !k.startsWith('admin.')) || k.startsWith('mod:')).sort();
if (modStats.length) console.log(`  rule sets: ${modStats.map((k) => `${k} ${stats[k]}`).join(', ')}`);
console.log(`  coverage: ${['rolled', 'settlementBuilt', 'cityBuilt', 'devBought', 'devPlayed', 'robberMoved', 'stolen', 'discarded', 'bankTraded', 'trade completed', 'trade countered', 'paired turn', 'special build slot', 'undo'].map((k) => `${k} ${stats[k] ?? 0}`).join(', ')}`);
process.exit(failures === 0 && (values.wacky || won === games) ? 0 : 1); // wacky numbers may make a game too long to finish: only broken rules fail the run
