// Random-play simulation. Plays many games through decide/apply with random
// admin interventions and undos, asserting invariants after every event.
//   node scripts/sim.ts [--games 200] [--turns 300] [--seed 1]

import { parseArgs } from 'node:util';
import {
  apply,
  BANK_PER_RESOURCE,
  createGameEvent,
  decide,
  makeRng,
  replay,
  RESOURCES,
  type AdminCommand,
  type Command,
  type GameEvent,
  type GameState,
} from '../engine/index.ts';

const { values } = parseArgs({
  options: {
    games: { type: 'string', default: '200' },
    turns: { type: 'string', default: '200' },
    seed: { type: 'string', default: '1' },
  },
});

const games = Number(values.games);
const turns = Number(values.turns);
const master = makeRng(Number(values.seed));
let eventsTotal = 0;
const t0 = performance.now();

function check(state: GameState, log: GameEvent[], ctx: string) {
  for (const r of RESOURCES) {
    const held = state.players.reduce((a, p) => a + p.hand[r], 0);
    if (held + state.bank[r] !== BANK_PER_RESOURCE) throw new Error(`${ctx}: ${r} not conserved`);
    if (state.bank[r] < 0 || state.players.some((p) => p.hand[r] < 0)) throw new Error(`${ctx}: negative ${r}`);
  }
  if (state.current < 0 || state.current >= state.players.length) throw new Error(`${ctx}: bad current seat`);
  if (state.seq !== log.length) throw new Error(`${ctx}: seq ${state.seq} != log ${log.length}`);
}

for (let g = 0; g < games; g++) {
  const rng = makeRng(Math.floor(master() * 2 ** 32));
  const players = 2 + Math.floor(rng() * 3);
  let log: GameEvent[] = [createGameEvent({ players: Array.from({ length: players }, (_, i) => ({ name: `P${i}` })), seed: g })];
  let state = apply(null, log[0]);

  // M0 has no building yet; scatter some settlements/cities so production happens.
  const verts = Object.keys(state.board.vertices);
  for (let i = 0; i < players * 2; i++) {
    state.buildings[verts[Math.floor(rng() * verts.length)]] = { kind: rng() < 0.3 ? 'city' : 'settlement', owner: i % players };
  }
  const buildings = structuredClone(state.buildings);

  for (let t = 0; t < turns * 2; t++) {
    const ctx = `game ${g} step ${t}`;
    const roll = rng();
    let actor: Parameters<typeof decide>[1] = { kind: 'seat', seat: state.current };
    let cmd: Command | AdminCommand = state.hasRolled ? { type: 'endTurn' } : { type: 'roll' };
    if (roll < 0.03) {
      actor = { kind: 'admin', seat: 0 };
      cmd = { type: 'admin.forceDice', dice: [1 + Math.floor(rng() * 6), 1 + Math.floor(rng() * 6)] };
    } else if (roll < 0.05) {
      actor = { kind: 'admin', seat: 0 };
      const seat = Math.floor(rng() * players);
      cmd = { type: 'admin.setHand', seat, hand: { [RESOURCES[Math.floor(rng() * 5)]]: Math.floor(rng() * 3) } };
    } else if (roll < 0.07 && log.length > 2) {
      // Undo: drop the last 1-3 events and replay.
      log = log.slice(0, Math.max(1, log.length - 1 - Math.floor(rng() * 3)));
      state = replay(log)!;
      state.buildings = structuredClone(buildings);
      check(state, log, ctx + ' (undo)');
      continue;
    }
    const res = decide(state, actor, cmd, rng);
    if (!res.ok) continue; // e.g. bank can't cover a random setHand; that's fine
    for (const e of res.events) {
      state = apply(state, e);
      log.push(e);
      eventsTotal++;
    }
    check(state, log, ctx);
  }

  const replayed = replay(log)!;
  replayed.buildings = state.buildings;
  if (JSON.stringify(replayed) !== JSON.stringify(state)) throw new Error(`game ${g}: replay diverged`);
}

const ms = performance.now() - t0;
console.log(`sim ok: ${games} games, ${eventsTotal} events, ${ms.toFixed(0)} ms`);
