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

