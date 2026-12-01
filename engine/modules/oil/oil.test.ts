// Oil Wells rules (OIL-*). Style follows engine/modules/core.test.ts.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LEGACY_DEFAULTS, apply, createGameEvent, decide, handTotal, hexNeighbors, hexId, legalCommands, makeRng, replay, victoryPoints,
  type Actor, type AdminCommand, type Command, type GameEvent, type GameState, type ModEvent,
} from '../../index.ts';
import { oil } from './index.ts';
import type { OilState } from './index.ts';

const admin = { kind: 'admin', seat: 0 } as const;
const seat = (n: number): Actor => ({ kind: 'seat', seat: n });
interface G { state: GameState; log: GameEvent[] }

function game(rules: Record<string, unknown> = {}, seed = 7): G {
  const ev = createGameEvent({ players: [{ name: 'A' }, { name: 'B' }, { name: 'C' }], seed, rules: { modules: ['oil'], ...rules, options: { ...LEGACY_DEFAULTS, ...((rules.options as object) ?? {}) } } });
  const g: G = { state: apply(null, ev), log: [ev] };
  while (g.state.phase === 'setup') run(g, seat(g.state.current), legalCommands(g.state, g.state.current)[0]);
  g.state.buildings = {};
  g.state.roads = {};
  return g;
}
function step(g: G, actor: Actor, cmd: Command | AdminCommand) {
  const res = decide(g.state, actor, cmd, makeRng(g.log.length));
  if (res.ok) for (const e of res.events) { g.state = apply(g.state, e); g.log.push(e); }
  return res;
}
function run(g: G, actor: Actor, cmd: Command | AdminCommand) {
  const res = step(g, actor, cmd);
  assert.ok(res.ok, res.ok ? '' : `${cmd.type}: ${res.error}`);
  return res.ok ? res.events : [];
}
function refused(g: G, who: number, cmd: Command, pattern: RegExp) {
  const res = decide(g.state, seat(who), cmd, makeRng(1));
  assert.ok(!res.ok, `${cmd.type} should have been refused`);
  if (!res.ok) assert.match(res.error, pattern);
}
const ox = (g: G) => g.state.ext.oil as OilState;
const wells = (g: G) => g.state.board.ext!.oil.wells as string[];
const hexOf = (g: G, id: string) => g.state.board.hexes.find((h) => h.id === id)!;
const rollTo = (g: G, total: number) => {
  const a = Math.min(6, total - 1);
  run(g, admin, { type: 'admin.forceDice', dice: [a, total - a] });
  return run(g, seat(g.state.current), { type: 'roll' });
};
const corner = (g: G, hex: string, nth = 0) => Object.entries(g.state.board.vertices).filter(([, v]) => v.hexes.includes(hex)).map(([k]) => k)[nth];
/** Give `who` exactly `n` oil from the bank. */
function giveOil(g: G, who: number, n: number) {
  g.state.bank.oil += g.state.players[who].hand.oil - n;
  g.state.players[who].hand.oil = n;
}
/** A main-phase game where seat 0 has rolled a dry 2 (no buildings anywhere). */
function ready(rules: Record<string, unknown> = {}, seed = 7): G {
  const g = game(rules, seed);
  rollTo(g, 2);
  return g;
}

test('OIL-1 four wells on numbered land, no 6 or 8, no two next to each other, no repeated terrain', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const g = game({}, seed);
    const hs = wells(g).map((id) => hexOf(g, id));
    assert.equal(hs.length, 4);
    for (const h of hs) {
      assert.ok(h.number !== null && h.number !== 6 && h.number !== 8, `number ${h.number}`);
      assert.ok(!['desert', 'gold', 'fog', 'lake', 'sea'].includes(h.terrain));
    }
    assert.equal(new Set(hs.map((h) => h.terrain)).size, 4);
    for (const h of hs) for (const [q, r] of hexNeighbors(h.q, h.r)) assert.ok(!wells(g).includes(hexId(q, r)), 'adjacent wells');
  }
});

test('OIL-1 with Open Seas info, wells prefer the home island', () => {
  const g0 = game({ modules: [] }, 4);
  const board = { ...g0.state.board, ext: { sea: { homeHexes: g0.state.board.hexes.filter((h) => h.q <= 0).map((h) => h.id) } } };
  for (let seed = 1; seed <= 10; seed++) {
    const b = oil.board!(board, { rules: {} as never, rng: makeRng(seed), players: 3 });
    const home = new Set(board.ext.sea.homeHexes);
    const placed = b.ext!.oil.wells as string[];
    assert.ok(placed.length >= 2);
    assert.ok(placed.filter((id) => home.has(id)).length >= Math.min(placed.length, 2), 'mostly home island');
  }
});

test('OIL-2 pollution starts at 0 and the bank holds 15 oil', () => {
  const g = game();
  assert.equal(ox(g).pollution, 0);
  assert.equal(g.state.bank.oil, 15);
});

test('OIL-10 a well pays a settlement 1 oil and a city 2, on top of the tile; the robber blocks it', () => {
  const g = game();
  const well = hexOf(g, wells(g)[0]);
  g.state.buildings[corner(g, well.id, 0)] = { kind: 'settlement', owner: 1 };
  g.state.buildings[corner(g, well.id, 3)] = { kind: 'city', owner: 2 };
  g.state.board = { ...g.state.board, robber: hexOf(g, wells(g)[1]).id };
  const ev = rollTo(g, well.number!);
  assert.equal(g.state.players[1].hand.oil, 1);
  assert.equal(g.state.players[2].hand.oil, 2);
  const rolled = ev.find((e) => e.type === 'rolled') as { gains: Record<number, Record<string, number>> };
  assert.ok(Object.keys(rolled.gains[2]).length >= 1);

  const g2 = game();
  g2.state.buildings[corner(g2, well.id, 0)] = { kind: 'settlement', owner: 1 };
  g2.state.board = { ...g2.state.board, robber: well.id };
  rollTo(g2, well.number!);
  assert.equal(g2.state.players[1].hand.oil, 0);
});

test('OIL-10 bank shortage: nobody gets oil when two are owed and it runs short; a lone claimant gets what is left', () => {
  const g = game();
  const well = hexOf(g, wells(g)[0]);
  g.state.buildings[corner(g, well.id, 0)] = { kind: 'settlement', owner: 1 };
  g.state.buildings[corner(g, well.id, 3)] = { kind: 'city', owner: 2 };
  g.state.bank.oil = 2;
  g.state.players[0].hand.oil = 13;
  rollTo(g, well.number!);
  assert.deepEqual([g.state.players[1].hand.oil, g.state.players[2].hand.oil], [0, 0]);

  const g2 = game();
  g2.state.buildings[corner(g2, well.id, 3)] = { kind: 'city', owner: 2 };
  g2.state.bank.oil = 1;
  g2.state.players[0].hand.oil = 14;
  rollTo(g2, well.number!);
  assert.equal(g2.state.players[2].hand.oil, 1);
});

test('OIL-11 refine: 1 oil becomes any 2 resources, pollution +1, at most twice a turn', () => {
  const g = ready();
  giveOil(g, 0, 3);
  refused(g, 0, { type: 'oil.refine', resources: ['ore'] }, /Choose 2/);
  const before = handTotal(g.state.players[0].hand);
  const ev = run(g, seat(0), { type: 'oil.refine', resources: ['ore', 'ore'] });
  assert.equal(ev[0].type, 'oil.refined');
  assert.equal(handTotal(g.state.players[0].hand), before + 1);
  assert.equal(g.state.players[0].hand.oil, 2);
  assert.equal(g.state.bank.oil, 13);
  assert.equal(ox(g).pollution, 1);
  run(g, seat(0), { type: 'oil.refine', resources: ['brick', 'lumber'] });
  refused(g, 0, { type: 'oil.refine', resources: ['wool', 'wool'] }, /twice a turn/);
  assert.ok(!legalCommands(g.state, 0).some((c) => c.type === 'oil.refine'));
  run(g, seat(0), { type: 'endTurn' });
  assert.equal(ox(g).refined, 0, 'the count resets each turn');
});

test('OIL-11 refine needs oil and a bank that has the cards', () => {
  const g = ready();
  refused(g, 0, { type: 'oil.refine', resources: ['ore', 'ore'] }, /needs 1 oil/);
  giveOil(g, 0, 1);
  g.state.bank.ore = 1;
  g.state.players[1].hand.ore += 18; // keep the total honest
  refused(g, 0, { type: 'oil.refine', resources: ['ore', 'ore'] }, /bank does not/);
  run(g, seat(0), { type: 'oil.refine', resources: ['ore', 'brick'] });
  assert.equal(g.state.bank.ore, 0);
});

test('OIL-12 lock away: 2 oil for 1 point that stays, at most 3 tokens, oil returns to the bank', () => {
  const g = ready();
  giveOil(g, 0, 9);
  const vp = victoryPoints(g.state, 0);
  run(g, seat(0), { type: 'oil.lock' });
  assert.equal(victoryPoints(g.state, 0), vp + 1);
  assert.equal(g.state.bank.oil, 8);
  run(g, seat(0), { type: 'oil.lock' });
  run(g, seat(0), { type: 'oil.lock' });
  assert.equal(victoryPoints(g.state, 0), vp + 3);
  refused(g, 0, { type: 'oil.lock' }, /3 reserve/);
  giveOil(g, 1, 1);
  refused(g, 1, { type: 'oil.lock' }, /Not your turn/);
  giveOil(g, 0, 1);
  refused(g, 0, { type: 'oil.lock' }, /2 oil/);
});

/** A game where seat 0 holds a city on `well` and is one refine from a disaster. */
function brink() {
  const g = ready();
  const well = wells(g)[0];
  const city = corner(g, well, 0);
  g.state.buildings[city] = { kind: 'city', owner: 1 };
  ox(g).pollution = 5;
  giveOil(g, 0, 2);
  return { g, well, city };
}

test('OIL-13 disaster at 6: a flooded well turns its cities into houses, pollution resets', () => {
  const { g, well, city } = brink();
  const settle = corner(g, wells(g)[0], 3);
  g.state.buildings[settle] = { kind: 'settlement', owner: 2 };
  const [e] = run(g, seat(0), { type: 'oil.refine', resources: ['ore', 'ore'] }) as ModEvent[];
  assert.equal((e.disaster as { hex: string }).hex, well);
  assert.deepEqual((e.disaster as { reduced: string[] }).reduced, [city]);
  assert.equal(e.pollution, 0);
  assert.equal(ox(g).pollution, 0);
  assert.deepEqual(g.state.buildings[city], { kind: 'settlement', owner: 1 });
  assert.deepEqual(g.state.buildings[settle], { kind: 'settlement', owner: 2 }, 'houses are not harmed');
  assert.equal(g.state.players[1].hand.oil, 0);
});

test('OIL-13 the flood picks only wells that have a city, uniformly, and nothing floods when none does', () => {
  const picks = new Set<string>();
  for (let seed = 0; seed < 40; seed++) {
    const g = ready();
    g.state.buildings[corner(g, wells(g)[0], 0)] = { kind: 'city', owner: 1 };
    g.state.buildings[corner(g, wells(g)[1], 0)] = { kind: 'city', owner: 2 };
    g.state.buildings[corner(g, wells(g)[2], 0)] = { kind: 'settlement', owner: 2 };
    ox(g).pollution = 5;
    giveOil(g, 0, 1);
    const res = decide(g.state, seat(0), { type: 'oil.refine', resources: ['ore', 'ore'] }, makeRng(seed));
    assert.ok(res.ok);
    if (res.ok) picks.add(((res.events[0] as ModEvent).disaster as { hex: string }).hex);
  }
  assert.deepEqual([...picks].sort(), [wells(ready())[0], wells(ready())[1]].sort());

  const g = ready();
  g.state.buildings[corner(g, wells(g)[0], 0)] = { kind: 'settlement', owner: 1 };
  ox(g).pollution = 5;
  giveOil(g, 0, 1);
  const [e] = run(g, seat(0), { type: 'oil.refine', resources: ['ore', 'ore'] }) as ModEvent[];
  assert.equal((e.disaster as { hex: unknown }).hex, null);
  assert.equal(ox(g).pollution, 0);
});

test('OIL-13 a Keeps & Raiders metropolis city is immune', () => {
  const { g, city } = brink();
  g.state.ext.knights = { metro: { trade: { seat: 1, vertex: city } } };
  const [e] = run(g, seat(0), { type: 'oil.refine', resources: ['ore', 'ore'] }) as ModEvent[];
  assert.equal((e.disaster as { hex: unknown }).hex, null);
  assert.equal(g.state.buildings[city].kind, 'city');
});

test('OIL-13/14 a city whose owner has no free house piece is spared, so the 5-house limit holds (see HANDOFF)', () => {
  const { g, city } = brink();
  const others = Object.keys(g.state.board.vertices).filter((v) => v !== city).slice(0, 40).filter((_, i) => i % 5 === 0).slice(0, 5);
  for (const v of others) g.state.buildings[v] = { kind: 'settlement', owner: 1 };
  const [e] = run(g, seat(0), { type: 'oil.refine', resources: ['ore', 'ore'] }) as ModEvent[];
  assert.equal((e.disaster as { hex: unknown }).hex, null);
  assert.equal(g.state.buildings[city].kind, 'city');
});

test('OIL-13 the disaster is fully in its event: applying the saved JSON event again gives the same state', () => {  const { g } = brink();  const before = structuredClone(g.state);  const res = decide(g.state, seat(0), { type: 'oil.refine', resources: ['grain', 'wool'] }, makeRng(3));  assert.ok(res.ok);  if (!res.ok) return;  const saved = JSON.parse(JSON.stringify(res.events)) as GameEvent[];  const a = saved.reduce((s, e) => apply(s, e), before);  const b = res.events.reduce((s, e) => apply(s, e), structuredClone(before));  assert.deepEqual(a, b);  assert.equal(a.ext.oil.pollution, 0);});

test('OIL-15 oil never goes to or comes from the bank, but players may trade it', () => {
  const g = ready();
  giveOil(g, 0, 8);
  refused(g, 0, { type: 'bankTrade', give: 'oil', get: 'ore' }, /between players/);
  refused(g, 0, { type: 'bankTrade', give: 'ore', get: 'oil' }, /between players/);
  assert.ok(!legalCommands(g.state, 0).some((c) => c.type === 'bankTrade' && (c.give === 'oil' || c.get === 'oil')));
  run(g, seat(0), { type: 'offerTrade', give: { oil: 1 }, want: { ore: 1 } });
  assert.equal(g.state.offers.length, 1);
});

test('OIL-16 oil counts toward the 7-card limit and can be discarded', () => {
  const g = game();
  for (const r of ['brick', 'lumber', 'wool', 'grain', 'ore']) {
    g.state.bank[r] += g.state.players[1].hand[r] + g.state.players[0].hand[r];
    g.state.players[1].hand[r] = 0;
    g.state.players[0].hand[r] = 0;
  }
  giveOil(g, 1, 8);
  rollTo(g, 7);
  const d = g.state.pending.find((p) => p.kind === 'discard' && p.seat === 1) as { count: number };
  assert.equal(d.count, 4);
  run(g, seat(1), { type: 'discard', cards: { oil: 4 } });
  assert.equal(g.state.players[1].hand.oil, 4);
  assert.equal(g.state.bank.oil, 11);
});

test('fuzz: random play keeps oil conserved, pollution below 6, and replays identically', () => {
  for (let seed = 1; seed <= 6; seed++) {
    const rng = makeRng(seed);
    const g: G = (() => {
      const ev = createGameEvent({ players: [{ name: 'A' }, { name: 'B' }, { name: 'C' }], seed, rules: { modules: ['oil'], options: { ...LEGACY_DEFAULTS } } });
      return { state: apply(null, ev), log: [ev] };
    })();
    for (let i = 0; i < 700 && g.state.phase !== 'over'; i++) {
      const who = g.state.pending[0]?.seat ?? g.state.current;
      const legal = legalCommands(g.state, who);
      const mine = legal.filter((c) => c.type.startsWith('oil.'));
      run(g, seat(who), mine.length && rng() < 0.5 ? mine[Math.floor(rng() * mine.length)] : legal[Math.floor(rng() * legal.length)]);
      assert.equal(oil.check!(g.state), null);
      const held = g.state.players.reduce((a, p) => a + p.hand.oil, 0);
      assert.equal(held + g.state.bank.oil, 15);
    }
    assert.deepEqual(replay(g.log), g.state);
  }
});


// ---- Oil Springs official items: metropolis, disaster track, 12 points, hold cap ----

const OFFICIAL = { options: { 'oil.officialOil': true, 'oil.disasterAt': 5, 'oil.maxRefines': 5 } };
/** A random source that returns these values in turn (then 0). */
const seq = (...v: number[]) => { let i = 0; return () => v[i++] ?? 0; };
/** The value that makes a six-sided die show `n`. */
const face = (n: number) => (n - 0.5) / 6;
const dice = (total: number) => { const a = Math.min(6, total - 1); return [face(a), face(total - a)]; };
const give = (g: G, who: number, hand: Record<string, number>) => { for (const [k, n] of Object.entries(hand)) { g.state.players[who].hand[k] += n; g.state.bank[k] -= n; } };
/** Official game, seat 0 has rolled, pollution at `p`, seat 0 holds exactly 1 oil. */
function official(p = 0, rules: Record<string, unknown> = OFFICIAL): G {
  const g = ready(rules);
  ox(g).pollution = p;
  giveOil(g, 0, 1);
  return g;
}
const coast = (g: G, nth = 0) => Object.entries(g.state.board.vertices).filter(([, v]) => v.hexes.length < 3).map(([k]) => k)[nth];
const lone = (g: G) => g.state.board.hexes.find((h) => h.number && h.number !== 7 && g.state.board.hexes.find((x) => x.number === h.number) === h && !wells(g).includes(h.id))!;
const feed = (g: G, events: GameEvent[]) => { for (const e of events) { g.state = apply(g.state, e); g.log.push(e); } };

test('OIL-24 official: a metropolis costs 1 brick, grain, ore and 2 oil, is worth 3 points, and counts toward pollution', () => {
  const g = official();
  const v = corner(g, wells(g)[0]);
  g.state.buildings[v] = { kind: 'city', owner: 0 };
  giveOil(g, 0, 2);
  give(g, 0, { brick: 1, grain: 1, ore: 1 });
  const before = victoryPoints(g.state, 0);
  refused(g, 1, { type: 'oil.metropolis', vertex: v } as Command, /Not your turn/);
  run(g, seat(0), { type: 'oil.metropolis', vertex: v } as Command);
  assert.equal(victoryPoints(g.state, 0), before + 1, 'city 2 becomes 3');
  assert.equal(g.state.players[0].hand.oil, 0);
  assert.equal(g.state.players[0].hand.ore, 0);
  assert.equal(ox(g).pollution, 2);
  refused(g, 0, { type: 'oil.metropolis', vertex: v } as Command, /already a metropolis|costs/);
});

test('OIL-24 official: a metropolis needs your own city and pollution room', () => {
  const g = official(4);
  const v = corner(g, wells(g)[0]);
  g.state.buildings[v] = { kind: 'settlement', owner: 0 };
  giveOil(g, 0, 2);
  give(g, 0, { brick: 1, grain: 1, ore: 1 });
  refused(g, 0, { type: 'oil.metropolis', vertex: v } as Command, /your cities/);
  g.state.buildings[v] = { kind: 'city', owner: 0 };
  refused(g, 0, { type: 'oil.metropolis', vertex: v } as Command, /past the limit/);
  ox(g).pollution = 0;
  run(g, seat(0), { type: 'oil.metropolis', vertex: v } as Command);
  assert.deepEqual(ox(g).metros, { [v]: 0 });
});

test('OIL-24 official: a metropolis on a well pays 3 oil and 3 of the tile card', () => {
  const g = official();
  const hex = hexOf(g, wells(g)[0]);
  const v = corner(g, hex.id);
  g.state.buildings[v] = { kind: 'city', owner: 1 };
  ox(g).metros = { [v]: 1 };
  g.state.board = { ...g.state.board, robber: 'none' };
  const res = { hills: 'brick', forest: 'lumber', pasture: 'wool', fields: 'grain', mountains: 'ore' }[hex.terrain as string] as string;
  const had = g.state.players[1].hand[res];
  const hadOil = g.state.players[1].hand.oil;
  run(g, seat(0), { type: 'endTurn' });
  rollTo(g, hex.number!);
  assert.equal(g.state.players[1].hand[res] - had, 3);
  assert.equal(g.state.players[1].hand.oil - hadOil, 3);
});

test('OIL-24 off (old rules): no metropolis command', () => {
  const g = ready();
  const v = corner(g, wells(g)[0]);
  g.state.buildings[v] = { kind: 'city', owner: 0 };
  refused(g, 0, { type: 'oil.metropolis', vertex: v } as Command, /official oil rules/);
  assert.ok(!legalCommands(g.state, 0).some((c) => c.type === 'oil.metropolis'));
});

test('OIL-25 official: pollution 5 rolls the dice; a 7 floods the coast but spares metropolises', () => {
  const g = official(4);
  const a = coast(g, 0), b = coast(g, 5), c = coast(g, 10);
  g.state.buildings[a] = { kind: 'settlement', owner: 1 };
  g.state.buildings[b] = { kind: 'city', owner: 2 };
  g.state.buildings[c] = { kind: 'city', owner: 0 };
  ox(g).metros = { [c]: 0 };
  const res = decide(g.state, seat(0), { type: 'oil.refine', resources: ['ore', 'ore'] }, seq(...dice(7)));
  assert.ok(res.ok);
  if (!res.ok) return;
  const saved = JSON.parse(JSON.stringify(res.events)) as GameEvent[];
  const after = saved.reduce((s, e) => apply(s, e), structuredClone(g.state));
  assert.equal(after.buildings[a], undefined, 'a coastal settlement is removed');
  assert.deepEqual(after.buildings[b], { kind: 'settlement', owner: 2 }, 'a coastal city falls back');
  assert.deepEqual(after.buildings[c], { kind: 'city', owner: 0 }, 'a metropolis is safe');
  assert.equal(after.ext.oil.pollution, 0);
  assert.equal(after.phase, 'main');
});

test('OIL-25 official: another number removes that tile number for good, and no oil can be used after the disaster that turn', () => {
  const g = official(4);
  const hex = lone(g);
  const res = decide(g.state, seat(0), { type: 'oil.refine', resources: ['ore', 'ore'] }, seq(...dice(hex.number!), 0));
  assert.ok(res.ok);
  if (!res.ok) return;
  feed(g, res.events);
  assert.equal(hexOf(g, hex.id).number, null);
  assert.deepEqual(ox(g).destroyed, [hex.id]);
  giveOil(g, 0, 1);
  refused(g, 0, { type: 'oil.refine', resources: ['ore', 'ore'] }, /disaster ended/);
  assert.deepEqual(replay(g.log)!.board.hexes, g.state.board.hexes);
});

test('OIL-25 official: a hit on a well removes 3 oil from the supply for good', () => {
  const g = official(4);
  const hex = hexOf(g, wells(g)[0]);
  const bank = g.state.bank.oil;
  const res = decide(g.state, seat(0), { type: 'oil.refine', resources: ['ore', 'ore'] }, seq(...dice(hex.number!), 0));
  assert.ok(res.ok);
  if (!res.ok) return;
  feed(g, res.events);
  assert.equal(g.state.bank.oil, bank + 1 - 3);
  assert.equal(ox(g).gone, 3);
  assert.equal(hexOf(g, hex.id).number, hex.number, 'the well keeps its number');
});

test('OIL-25 official: the fifth destroyed tile ends the game and the Champion wins', () => {
  const g = official(4);
  const hex = lone(g);
  ox(g).destroyed = ['a', 'b', 'c', 'd'];
  ox(g).champion = 2;
  const res = decide(g.state, seat(0), { type: 'oil.refine', resources: ['ore', 'ore'] }, seq(...dice(hex.number!), 0));
  assert.ok(res.ok);
  if (!res.ok) return;
  assert.equal(res.events.at(-1)!.type, 'won');
  feed(g, res.events);
  assert.equal(g.state.phase, 'over');
  assert.equal(g.state.winner, 2);
});

test('OIL-25 off (old rules): pollution 6 floods a well with no dice, tiles are never destroyed', () => {
  const g = ready();
  ox(g).pollution = 5;
  giveOil(g, 0, 1);
  const [e] = run(g, seat(0), { type: 'oil.refine', resources: ['ore', 'grain'] }) as ModEvent[];
  assert.equal(e.pollution, 0);
  assert.equal((e.disaster as { dice?: unknown } | undefined)?.dice, undefined);
  assert.deepEqual(ox(g).destroyed ?? [], []);
});

test('OIL-27 official: 12 points by default, a room setting or Keeps & Raiders wins, off keeps 10', () => {
  const mk = (rules: Record<string, unknown>) => (createGameEvent({ players: [{ name: 'A' }, { name: 'B' }, { name: 'C' }], seed: 3, rules: { modules: ['oil'], ...rules } }) as unknown as { rules: { victoryPoints: number } }).rules.victoryPoints;
  assert.equal(mk({}), 12);
  assert.equal(mk({ victoryPoints: 8 }), 8);
  assert.equal(mk({ options: { 'oil.officialOil': false } }), 10);
  assert.equal(mk({ modules: ['knights', 'oil'] }), 13);
  const old = createGameEvent({ players: [{ name: 'A' }, { name: 'B' }], seed: 3, rules: { modules: ['oil'], options: { ...LEGACY_DEFAULTS } } }) as unknown as { rules: { victoryPoints: number } };
  assert.equal(old.rules.victoryPoints, 10, 'a game made with the old rules keeps 10');
});

test('OIL-26 official: a steal or Monopoly never takes a hand past 4 oil; the rest stays with the victim', () => {
  const g = official();
  giveOil(g, 0, 2);
  giveOil(g, 1, 3);
  giveOil(g, 2, 3);
  g.state.players[0].dev.monopoly = 1;
  run(g, seat(0), { type: 'playMonopoly', resource: 'oil' } as unknown as Command);
  assert.equal(g.state.players[0].hand.oil, 4);
  assert.equal(g.state.players[1].hand.oil, 1, 'the next player in turn is taken from first');
  assert.equal(g.state.players[2].hand.oil, 3);
  const h1 = g.state.players[1].hand;
  for (const k of ['brick', 'lumber', 'wool', 'grain', 'ore']) h1[k] = 0;
  g.state.pending.push({ kind: 'steal', seat: 0, victims: [1] } as GameState['pending'][number]);
  const [e] = run(g, seat(0), { type: 'steal', victim: 1 } as Command);
  assert.notEqual(e.type, 'stolen', 'only oil to take, and the thief is full');
  assert.equal(g.state.players[0].hand.oil, 4);
  g.state.players[1].hand.wool = 1;
  g.state.pending.push({ kind: 'steal', seat: 0, victims: [1] } as GameState['pending'][number]);
  const [s] = run(g, seat(0), { type: 'steal', victim: 1 } as Command) as ModEvent[];
  assert.equal(s.card, 'wool');
});

test('OIL-26 off (old rules): Monopoly cannot name oil and a steal may take it', () => {
  const g = ready();
  giveOil(g, 0, 4);
  giveOil(g, 1, 1);
  for (const k of ['brick', 'lumber', 'wool', 'grain', 'ore']) g.state.players[1].hand[k] = 0;
  g.state.players[0].dev.monopoly = 1;
  refused(g, 0, { type: 'playMonopoly', resource: 'oil' } as unknown as Command, /Unknown resource/);
  g.state.pending.push({ kind: 'steal', seat: 0, victims: [1] } as GameState['pending'][number]);
  const [s] = run(g, seat(0), { type: 'steal', victim: 1 } as Command) as ModEvent[];
  assert.equal(s.card, 'oil');
});
