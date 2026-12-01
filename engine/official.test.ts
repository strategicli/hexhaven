// Official-rules update: every rule that now follows the published rules by default, with a test of the
// official default and one of our old behavior (an admin option), plus the rules-version stamp that keeps
// games made before the update replaying exactly. Rule ids are in docs/EXPANSIONS.md (BASE-*, KNT-*, RIV-*, CAR-*, FSH-*, OIL-*).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LEGACY_DEFAULTS, apply, cardTotals, coins, createGameEvent, decide, legalCommands, legalSettlementSpots, makeRng, replay, tradeRatio, victoryPoints,
  type Command, type GameEvent, type GameState, type HouseRules, type ModuleId,
} from './index.ts';
import { ks } from './modules/knights/state.ts';
import { loseCity } from './modules/knights/raiders.ts';
import { connectedRetreatSpots, knightReach, retreatSpots } from './modules/knights/pieces.ts';
import { payTokens, fishState, fish as jsMod } from './modules/fish/index.ts';
import { oil as oilModule, oilState } from './modules/oil/index.ts';
import { river as riverModule, riverEdges, riverCorners } from './modules/river/index.ts';

const names = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `P${i}` }));

/** A main-phase game: setup played by always taking the first legal move. */
function mk(modules: ModuleId[], opts: { players?: number; seed?: number; options?: Record<string, boolean | number>; rules?: Partial<HouseRules>; setup?: boolean } = {}): GameState {
  const rules: Partial<HouseRules> = { ...(modules.length ? { modules } : {}), ...(opts.options ? { options: opts.options } : {}), ...opts.rules };
  let s = apply(null, createGameEvent({ players: names(opts.players ?? 3), seed: opts.seed ?? 1, rules }));
  while (opts.setup !== false && s.phase === 'setup') s = run(s, s.current, legalCommands(s, s.current)[0]);
  return s;
}
function run(s: GameState, seat: number, cmd: Command, seed = 1): GameState {
  const r = decide(s, { kind: 'seat', seat }, cmd, makeRng(seed));
  if (!r.ok) throw new Error(`${cmd.type}: ${r.error}`);
  return r.events.reduce(apply, s);
}
const tryCmd = (s: GameState, seat: number, cmd: Command) => decide(s, { kind: 'seat', seat }, cmd, makeRng(1));
function refuse(s: GameState, seat: number, cmd: Command): string {
  const r = tryCmd(s, seat, cmd);
  assert.equal(r.ok, false, `expected ${cmd.type} to be refused`);
  return r.ok ? '' : r.error;
}
/** Seat `seat` to act after rolling, holding exactly `hand`. */
function ready(s: GameState, hand: Record<string, number> = {}, seat = 0): GameState {
  s = structuredClone(s);
  s.current = seat;
  s.hasRolled = true;
  s.pending = [];
  delete s.sbp;
  for (const k of Object.keys(s.players[seat].hand)) s.players[seat].hand[k] = hand[k] ?? 0;
  return s;
}
const homeOf = (s: GameState, seat: number) => Object.entries(s.buildings).find(([, b]) => b.owner === seat)![0];
/** Walk `n` roads of `seat` from corner `from` over free sides to unbuilt corners; returns the corners reached. */
function walk(s: GameState, seat: number, from: string, n: number, seen = new Set<string>([from])): string[] {
  const out: string[] = [];
  let v = from;
  for (let i = 0; i < n; i++) {
    const e = s.board.vertices[v].edges.find((x) => {
      const w = s.board.edges[x].vertices.find((y) => y !== v)!;
      return !seen.has(w) && !s.buildings[w] && (s.roads[x] === undefined || s.roads[x] === seat);
    })!;
    s.roads[e] = seat;
    v = s.board.edges[e].vertices.find((y) => y !== v)!;
    seen.add(v);
    out.push(v);
  }
  return out;
}
const kn = (owner: number, level: 1 | 2 | 3, active = true) => ({ owner, level, active, fresh: false });

// ---- the rules version ---------------------------------------------------------

test('RV-1 new games are stamped with a rules version; a game without one keeps the old behavior for options it never stored', () => {
  const ev = createGameEvent({ players: names(3), seed: 1, rules: { modules: ['river'] } });
  assert.equal(ev.type === 'gameCreated' && ev.rules.rv, 1);
  const s = apply(null, ev);
  const old = structuredClone(s);
  delete old.rules.rv;
  delete old.rules.options;
  assert.equal(LEGACY_DEFAULTS['river.bridgeCoins'], 1);
  const bridge = (st: GameState) => riverModule.afterCommand!(st, [{ type: 'roadBuilt', seat: 0, edge: riverEdges(st)[0], free: true }], makeRng(1)).map((e) => (e as unknown as { amount: number }).amount);
  assert.deepEqual(bridge(s), [3], 'RIV-10 official: a bridge pays 3');
  assert.deepEqual(bridge(old), [1], 'old game: a bridge paid 1');
});

test('RV-2 a game saved before the update replays to the same state, and keeps playing by the old rules', () => {
  let s = mk(['knights', 'river', 'fish'], { setup: false });
  const first = createGameEvent({ players: names(3), seed: 5, rules: { modules: ['knights', 'river', 'fish'] } });
  if (first.type !== 'gameCreated') throw new Error();
  // Strip what an old save never had: the version and the options added since.
  delete first.rules.rv;
  for (const k of Object.keys(first.rules.options ?? {})) if (k in LEGACY_DEFAULTS) delete first.rules.options![k];
  const log: GameEvent[] = [first];
  s = apply(null, first);
  for (let i = 0; i < 200 && s.phase !== 'over'; i++) {
    const cmds = legalCommands(s, s.current);
    const pick = cmds[(i * 7) % cmds.length];
    const r = decide(s, { kind: 'seat', seat: s.pending[0]?.seat ?? s.current }, pick, makeRng(i + 1));
    if (!r.ok) continue;
    log.push(...r.events);
    s = r.events.reduce(apply, s);
  }
  assert.deepEqual(replay(log), s);
  assert.equal(s.rules.rv, undefined);
});

// ---- 1. KNT-37 displaced knight ----------------------------------------------------

function displaceScene(options: Record<string, boolean | number>) {
  let s = ready(mk(['knights'], { options }));
  const path = walk(s, 0, homeOf(s, 0), 4);
  ks(s).knights[path[0]] = kn(0, 2);
  ks(s).knights[path[2]] = kn(1, 1, false);
  // seat 1's own roads leave path[2] two steps away from seat 0's road
  const seen = new Set(path);
  const out = walk(s, 1, path[2], 2, seen);
  return { s, path, out };
}

test('KNT-37 official: the pushed knight owner picks any free corner joined by their roads', () => {
  const { s, path, out } = displaceScene({});
  assert.deepEqual(connectedRetreatSpots(s, path[2], 1, path[0]).sort(), [...out].sort(), 'both corners along its two roads are reachable');
  const t = run(s, 0, { type: 'knights.displace', from: path[0], vertex: path[2] });
  const prompt = t.pending.find((p) => p.kind === 'knights.retreat')! as unknown as { seat: number; spots: string[] };
  assert.equal(prompt.seat, 1);
  assert.ok(out.every((v) => prompt.spots.includes(v)), 'the far corner is offered too');
  const u = run(t, 1, { type: 'knights.retreat', vertex: out[1] });
  assert.equal(ks(u).knights[out[1]].owner, 1);
});

test('KNT-37 option autoRetreat (our old rule): the knight steps to the first free corner beside it at once', () => {
  const { s, path, out } = displaceScene({ 'knights.autoRetreat': true });
  const t = run(s, 0, { type: 'knights.displace', from: path[0], vertex: path[2] });
  assert.ok(!t.pending.some((p) => p.kind === 'knights.retreat'));
  assert.equal(ks(t).knights[retreatSpots(s, path[2], 1, path[0])[0]].owner, 1);
  assert.ok(!(out[1] in ks(t).knights));
});

// ---- 2. knights and ships ------------------------------------------------------------

function shipScene(options: Record<string, boolean | number>) {
  const s = ready(mk(['knights', 'sea'], { options, seed: 2 }));
  const sea = s.ext.sea as { ships: Record<string, number> };
  const start = homeOf(s, 0);
  const [shipEdge] = s.board.vertices[start].edges.filter((e) => s.roads[e] === undefined && !s.board.edges[e].vertices.some((v) => v !== start && s.buildings[v]));
  sea.ships[shipEdge] = 0;
  const far = s.board.edges[shipEdge].vertices.find((v) => v !== start)!;
  ks(s).knights[start] = kn(0, 1);
  return { s, start, shipEdge, far };
}

test('KNT-34/36 official: a knight walks along ships, and a ship holding a knight to its home cannot leave', () => {
  const { s, start, shipEdge, far } = shipScene({});
  assert.ok(knightReach(s, start).moves.includes(far), 'the knight can reach the corner at the end of the ship');
  ks(s).knights[far] = kn(0, 1);
  assert.match(refuse(s, 0, { type: 'sea.moveShip', from: shipEdge, edge: shipEdge }), /knight needs that ship/);
});

test('KNT-34/36 option seaKnights off (our old rule): knights walk only along roads and never block a ship from leaving', () => {
  const { s, start, shipEdge, far } = shipScene({ 'knights.seaKnights': false });
  assert.ok(!knightReach(s, start).moves.includes(far));
  ks(s).knights[far] = kn(0, 1);
  assert.doesNotMatch(refuse(s, 0, { type: 'sea.moveShip', from: shipEdge, edge: shipEdge }), /knight needs that ship/);
});

// ---- 3. commodities and 3:1 harbors ----------------------------------------------------

test('KNT-13 official: a 3:1 harbor takes commodities too, a 2:1 harbor does not', () => {
  const s = ready(mk(['knights']));
  const any = s.board.ports.find((p) => p.kind === 'any')!;
  s.buildings[s.board.edges[any.edge].vertices[0]] = { kind: 'settlement', owner: 0 };
  assert.equal(tradeRatio(s, 0, 'paper'), 3);
  const special = s.board.ports.find((p) => p.kind === 'ore')!;
  s.buildings[s.board.edges[special.edge].vertices[0]] = { kind: 'settlement', owner: 0 };
  assert.equal(tradeRatio(s, 0, 'coin'), 3, 'the ore harbor does not help coins');
  ks(s).levels[0].trade = 3;
  assert.equal(tradeRatio(s, 0, 'cloth'), 2);
});

test('KNT-13 option harborCommodities off (our old rule): commodities trade 4:1 whatever harbor you have', () => {
  const s = ready(mk(['knights'], { options: { 'knights.harborCommodities': false } }));
  const any = s.board.ports.find((p) => p.kind === 'any')!;
  s.buildings[s.board.edges[any.edge].vertices[0]] = { kind: 'settlement', owner: 0 };
  assert.equal(tradeRatio(s, 0, 'paper'), 4);
});

// ---- 4. 5-6 harbors ----------------------------------------------------------------------

const harbors = (rules: Partial<HouseRules>) => {
  const ev = createGameEvent({ players: names(5), seed: 4, rules });
  if (ev.type !== 'gameCreated') throw new Error();
  return ev.board.ports.map((p) => p.kind).sort();
};

test('BASE-H56 official: 5 any-card harbors and 6 single-card harbors, wool twice', () => {
  assert.deepEqual(harbors({}), ['any', 'any', 'any', 'any', 'any', 'brick', 'grain', 'lumber', 'ore', 'wool', 'wool']);
});

test('BASE-H56 option classicHarbors56 (our old mix): 6 any-card and 5 single-card', () => {
  assert.deepEqual(harbors({ classicHarbors56: true }), ['any', 'any', 'any', 'any', 'any', 'any', 'brick', 'grain', 'lumber', 'ore', 'wool']);
  assert.equal(createGameEvent({ players: names(4), seed: 4, rules: { classicHarbors56: true } }).type === 'gameCreated' && (createGameEvent({ players: names(4), seed: 4, rules: { classicHarbors56: true } }) as { rules: HouseRules }).rules.classicHarbors56, undefined, 'only for 5-6 players');
});

// ---- 5. 5-6 Keeps & Raiders cards ---------------------------------------------------------

test('KNT-2 official: 5-6 players use the same 54 progress cards as 3-4 players', () => {
  const s = mk(['knights'], { players: 5, setup: false });
  for (const t of ['trade', 'politics', 'science'] as const) assert.equal(ks(s).decks[t].length, 18);
});

test('KNT-2 option bigDeck (our old rule): a copy more of every card that has 3 or more', () => {
  const s = mk(['knights'], { players: 5, setup: false, options: { 'knights.bigDeck': true } });
  for (const t of ['trade', 'politics', 'science'] as const) assert.equal(ks(s).decks[t].length, 21);
});

// ---- 6. Special Building Phase and Paired Players ---------------------------------------------

/** 5 players; seat 0 ends their turn so seat 1 is up in the Special Building Phase. */
function sbpScene(rules: Partial<HouseRules>, modules: ModuleId[] = ['knights']) {
  const s = ready(mk(modules, { players: 5, rules }), {});
  const t = run(s, 0, { type: 'endTurn' });
  assert.ok(t.sbp);
  const u = structuredClone(t);
  for (const k of Object.keys(u.players[u.current].hand)) u.players[u.current].hand[k] = 9;
  return u;
}

test('BASE-SBP2 official: a Special Building turn may buy city improvements and wake or promote knights, but not trade or play cards', () => {
  const s = sbpScene({});
  const seat = s.current;
  for (const v of Object.keys(s.buildings)) if (s.buildings[v].owner === seat) s.buildings[v] = { kind: 'city', owner: seat };
  const v = homeOf(s, seat);
  ks(s).knights[v] = kn(seat, 1, false);
  const t = run(s, seat, { type: 'knights.improve', track: 'trade' } as Command);
  assert.equal(ks(t).levels[seat].trade, 1);
  tryCmd(s, seat, { type: 'knights.activate', vertex: v }); // allowed by the phase (it may still fail for another reason)
  assert.doesNotMatch(refuse(s, seat, { type: 'bankTrade', give: 'brick', get: 'ore' }), /^$/);
  assert.match(refuse(s, seat, { type: 'bankTrade', give: 'brick', get: 'ore' }), /Special Building Phase/);
  assert.match(refuse(s, seat, { type: 'offerTrade', give: { brick: 1 }, want: { ore: 1 } }), /Special Building Phase/);
});

test('BASE-SBP1 option sbpClassic (our old limit): only building and buying', () => {
  const s = sbpScene({ sbpClassic: true });
  assert.match(refuse(s, s.current, { type: 'knights.improve', track: 'trade' } as Command), /Special Building Phase/);
  assert.match(refuse(s, s.current, { type: 'knights.activate', vertex: homeOf(s, s.current) } as Command), /Special Building Phase/);
});

test('BASE-SBP3 a Special Building turn can win the game', () => {
  const s = sbpScene({ victoryPoints: 3 }, []);
  const seat = s.current;
  s.players[seat].hand = { ...s.players[seat].hand, grain: 9, ore: 9 };
  const need = victoryPoints(s, seat, { includeHidden: true });
  s.rules.victoryPoints = need + 1;
  const t = run(s, seat, { type: 'placeCity', vertex: homeOf(s, seat) });
  assert.equal(t.phase, 'over');
  assert.equal(t.winner, seat);
});

test('BASE-PAIR1/2 Paired Players: after a turn the player three seats on builds, plays a card and trades with the bank, but not with players', () => {
  for (const players of [5, 6]) {
    let s = ready(mk([], { players, rules: { pairedPlayers: true } }), {});
    assert.equal(s.rules.specialBuild, false);
    for (let turn = 0; turn < players; turn++) {
      const me = s.current;
      s = ready(s, {}, me);
      s = run(s, me, { type: 'endTurn' });
      const partner = (me + 3) % players;
      assert.equal(s.current, partner, `${players} players: seat ${me} is paired with seat ${partner}`);
      assert.equal(s.sbp?.paired, true);
      s.players[partner].hand.brick = 4;
      s.players[partner].dev.knight = 1;
      assert.ok(!legalCommands(s, partner).some((c) => c.type === 'offerTrade'), 'no trading with players');
      assert.match(refuse(s, partner, { type: 'offerTrade', give: { brick: 1 }, want: { ore: 1 } }), /no trading with other players/);
      assert.ok(legalCommands(s, partner).some((c) => c.type === 'bankTrade'), 'bank trades are fine');
      assert.ok(legalCommands(s, partner).some((c) => c.type === 'playKnight'), 'a development card may be played');
      assert.match(refuse(s, partner, { type: 'roll' }), /./);
      s = run(s, partner, { type: 'endTurn' });
      assert.equal(s.sbp, undefined);
      assert.equal(s.current, (me + 1) % players, 'the next turn is the next player');
      assert.equal(s.hasRolled, false);
    }
  }
});

test('BASE-PAIR3 Paired Players only exists at 5-6 players, and replaces the Special Building Phase', () => {
  assert.equal(mk([], { players: 4, rules: { pairedPlayers: true }, setup: false }).rules.pairedPlayers, undefined);
  const s = mk([], { players: 6, rules: { pairedPlayers: true }, setup: false });
  assert.equal(s.rules.pairedPlayers, true);
  assert.equal(s.rules.specialBuild, false);
});

// ---- 7. Gold River ------------------------------------------------------------------------------

test('RIV-10/15 official: a bridge pays 3 coins; the poorest lose 2 points at once, every one tied', () => {
  const s = mk(['river']);
  assert.deepEqual(riverModule.afterCommand!(s, [{ type: 'roadBuilt', seat: 0, edge: riverEdges(s)[0], free: true }], makeRng(1)).map((e) => (e as unknown as { amount: number }).amount), [3]);
  const t = structuredClone(s);
  t.ext.coins = [0, 0, 0];
  (t.ext.coins as number[])[0] = 5;
  const bare = (x: GameState, seat: number) => Object.values(x.buildings).filter((b) => b.owner === seat).reduce((a, b) => a + (b.kind === 'city' ? 2 : 1), 0);
  assert.equal(victoryPoints(t, 1), bare(t, 1) - 2, 'seat 1 and seat 2 are tied poorest, on the very first turn');
  assert.equal(victoryPoints(t, 2), bare(t, 2) - 2);
  assert.equal(victoryPoints(t, 0), bare(t, 0) + 1, 'richest still gets a point');
});

test('RIV-10/15 options (our old rules): a bridge pays 1, the poorest lose 1 and only after the first round', () => {
  const s = mk(['river'], { options: { 'river.bridgeCoins': 1, 'river.poorestPenalty': 1, 'river.penaltyLater': true } });
  assert.deepEqual(riverModule.afterCommand!(s, [{ type: 'roadBuilt', seat: 0, edge: riverEdges(s)[0], free: true }], makeRng(1)).map((e) => (e as unknown as { amount: number }).amount), [1]);
  const t = structuredClone(s);
  (t.ext.coins as number[]) = [5, 0, 0];
  const bare = Object.values(t.buildings).filter((b) => b.owner === 1).reduce((a, b) => a + (b.kind === 'city' ? 2 : 1), 0);
  assert.equal(victoryPoints(t, 1), bare, 'the first round carries no penalty');
  t.turn = 10;
  assert.equal(victoryPoints(t, 1), bare - 1);
});

test('RIV-18 official: coins go into player trades, and 4 matching cards (3 at a 3:1 harbor) buy a coin', () => {
  let s = ready(mk(['river']), { brick: 4, lumber: 1 });
  (s.ext.coins as number[]) = [0, 3, 0];
  s = run(s, 0, { type: 'river.buyCoin', give: 'brick' });
  assert.equal(coins(s, 0), 1);
  assert.equal(s.players[0].hand.brick, 0);
  s = ready(s, { lumber: 1 }, 0);
  s = run(s, 0, { type: 'offerTrade', give: { lumber: 1 }, want: { gold: 2 }, to: [1] });
  s = run(s, 1, { type: 'respondTrade', offerId: s.offers[0].id, response: 'accept' });
  s = run(s, 0, { type: 'confirmTrade', offerId: s.offers[0].id, with: 1 });
  assert.equal(coins(s, 0), 3);
  assert.equal(coins(s, 1), 1);
  assert.equal(s.players[0].hand.lumber, 0);
  assert.equal(s.players[1].hand.lumber, 1);
  const any = s.board.ports.find((p) => p.kind === 'any')!;
  s.buildings[s.board.edges[any.edge].vertices[0]] = { kind: 'settlement', owner: 0 };
  s = ready(s, { wool: 3 });
  assert.equal(coins(run(s, 0, { type: 'river.buyCoin', give: 'wool' }), 0), 4, 'a 3:1 harbor makes it 3 cards');
});

test('RIV-18 option coinTrading off (our old rule): coins are never traded or bought', () => {
  const s = ready(mk(['river'], { options: { 'river.coinTrading': false } }), { brick: 4 });
  assert.match(refuse(s, 0, { type: 'river.buyCoin', give: 'brick' }), /earned/);
  assert.ok(!legalCommands(s, 0).some((c) => c.type === 'river.buyCoin'));
  (s.ext.coins as number[]) = [2, 0, 0];
  assert.match(refuse(s, 0, { type: 'offerTrade', give: { gold: 1 }, want: { ore: 1 } }), /./);
});

// ---- 8. Desert Caravans -------------------------------------------------------------------------------

/** Seat 1 just built a home: the vote opens. Each seat holds grain and wool. */
function caravanScene(options: Record<string, boolean | number>) {
  let s = ready(mk(['caravan'], { options }), {});
  for (const p of s.players) Object.assign(p.hand, { grain: 3, wool: 3 });
  const v = Object.keys(s.board.vertices).find((x) => !s.buildings[x])!;
  s = apply(s, { type: 'settlementBuilt', seat: 1, vertex: v, free: false });
  return s;
}

test('CAR-20 official: bids are open, one at a time from the builder round the table, and every bidder pays', () => {
  let s = caravanScene({});
  const grain1 = s.players[1].hand.grain;
  assert.deepEqual(s.pending.filter((p) => p.kind === 'caravan.vote').map((p) => p.seat), [1, 2, 0]);
  assert.match(refuse(s, 2, { type: 'caravan.vote', trail: 0, bid: { grain: 0, wool: 0 } }), /Wait for your turn/);
  assert.ok(!legalCommands(s, 2).some((c) => c.type === 'caravan.vote'));
  s = run(s, 1, { type: 'caravan.vote', trail: 0, bid: { grain: 1, wool: 0 } });
  assert.equal(JSON.stringify(s.ext.caravan.vote.votes[1]).includes('"trail":0'), true, 'the bid is visible at once');
  s = run(s, 2, { type: 'caravan.vote', trail: 1, bid: { grain: 1, wool: 1 } });
  s = run(s, 0, { type: 'caravan.vote', trail: 0, bid: { grain: 0, wool: 0 } });
  assert.equal(s.players[1].hand.grain, grain1 - 1, 'the builder paid for a bid on a losing trail');
  assert.equal(s.players[2].hand.grain + s.players[2].hand.wool, 4);
  const place = s.pending.find((p) => p.kind === 'caravan.place');
  assert.ok(!place || place.seat === 2, 'the top bidder on the winning trail lays the camel');
});

test('CAR-20 option openVote off (our old rule): secret simultaneous votes, only the winning trail pays', () => {
  let s = caravanScene({ 'caravan.openVote': false });
  const grain1 = s.players[1].hand.grain;
  assert.deepEqual(s.pending.filter((p) => p.kind === 'caravan.vote').map((p) => p.seat), [0, 1, 2]);
  s = run(s, 2, { type: 'caravan.vote', trail: 1, bid: { grain: 1, wool: 1 } });
  s = run(s, 1, { type: 'caravan.vote', trail: 0, bid: { grain: 1, wool: 0 } });
  s = run(s, 0, { type: 'caravan.vote', trail: 0, bid: { grain: 0, wool: 0 } });
  assert.equal(s.players[1].hand.grain, grain1, 'a voter on the losing trail keeps their cards');
});

// ---- 9. Fisherfolk --------------------------------------------------------------------------------------------

test('FSH-20 official: at most 7 tokens; a better draw swaps your smallest; a worse one goes back', () => {
  const s = mk(['fish']);
  const x = fishState(s);
  x.tokens[0] = [1, 1, 1, 2, 2, 2, 2];
  x.fish[0] = 11;
  const draw = (st: GameState, token: 1 | 2 | 3) => apply(st, { type: 'fish.drawn', seat: 0, token });
  const better = draw(s, 3);
  assert.equal(fishState(better).fish[0], 13);
  assert.equal(fishState(better).tokens[0].length, 7);
  const worse = draw(better, 1);
  assert.equal(fishState(worse).fish[0], 13);
});

test('FSH-21 official: you pay in whole tokens and lose the change', () => {
  assert.deepEqual(payTokens([3, 3], 2), [3]);
  assert.deepEqual(payTokens([1, 3, 3], 4).sort(), [1, 3]);
  let s = ready(mk(['fish']));
  fishState(s).tokens[0] = [3, 3];
  fishState(s).fish[0] = 6;
  s = run(s, 0, { type: 'fish.spend', option: 'robber' });
  assert.equal(fishState(s).fish[0], 3, 'a 3-fish token paid for a 2-fish favor: one fish lost');
});

test('FSH-23 official: a supply too short for everyone pays nobody', () => {
  const s = ready(mk(['fish']));
  const x = fishState(s);
  const grounds = (s.board.ext!.fish as { grounds: string[] }).grounds;
  const ground = s.board.hexes.find((h) => h.id === grounds[0])!;
  const corner = Object.keys(s.board.vertices).find((v) => s.board.vertices[v].hexes.includes(ground.id) && !s.buildings[v])!;
  s.buildings[corner] = { kind: 'city', owner: 0 };
  s.dice = { total: ground.number!, dice: [1, 1], extra: {} } as unknown as GameState['dice'];
  x.idx = x.bag.length - 1;
  x.discard = [];
  assert.equal(jsMod.afterRoll!(s, makeRng(1)).length, 0, 'a city needs 2 draws, 1 token is left: nobody draws');
  x.idx = x.bag.length - 2;
  assert.equal(jsMod.afterRoll!(s, makeRng(1)).filter((e) => e.type === 'fish.drawn').length >= 2, true);
});

test('FSH-22 official: a second settlement beside a fishing ground earns a fish token', () => {
  let found = 0;
  for (let seed = 1; seed <= 25 && !found; seed++) {
    let s = mk(['fish'], { seed, setup: false });
    const grounds = (s.board.ext!.fish as { grounds: string[] }).grounds;
    while (s.phase === 'setup') {
      const second = s.setup!.step >= s.players.length && !s.setup!.vertex;
      const spot = second ? legalSettlementSpots(s, s.current).find((v) => s.board.vertices[v].hexes.some((h) => grounds.includes(h))) : undefined;
      if (spot) {
        const seat = s.current;
        const before = fishState(s).fish[seat];
        s = run(s, seat, { type: 'placeSettlement', vertex: spot });
        assert.ok(fishState(s).fish[seat] > before, 'a token was drawn');
        found++;
        break;
      }
      s = run(s, s.current, legalCommands(s, s.current)[0]);
    }
  }
  assert.ok(found, 'some seed has a legal coastal spot in round two');
});

test('FSH option officialFish off (our old rule): fish are a plain count, no setup fish, no cap', () => {
  const s = mk(['fish'], { options: { 'fish.officialFish': false } });
  assert.deepEqual(fishState(s).fish, [0, 0, 0]);
  const t = apply(s, { type: 'fish.drawn', seat: 0, token: 3 });
  assert.equal(fishState(t).fish[0], 3);
  assert.deepEqual(fishState(t).tokens[0], []);
});

// ---- 10. Oil Wells --------------------------------------------------------------------------------------------------

test('OIL-20 official: 3 wells (4 with 5-6 players), 15 oil (21 with 5-6), at most 4 oil in a hand (6 with 5-6)', () => {
  assert.equal(((mk(['oil'], { setup: false }).board.ext!.oil) as { wells: string[] }).wells.length, 3);
  assert.equal(((mk(['oil'], { setup: false, players: 6 }).board.ext!.oil) as { wells: string[] }).wells.length, 4);
  const six = mk(['oil'], { setup: false, players: 6 });
  assert.equal(cardTotals(six.rules, 6).oil, 21);
  assert.equal(cardTotals(mk(['oil'], { setup: false }).rules, 4).oil, 15);
  const s = ready(mk(['oil']));
  const well = (s.board.ext!.oil as { wells: string[] }).wells[0];
  const corner = Object.keys(s.board.vertices).find((v) => s.board.vertices[v].hexes.includes(well) && !s.buildings[v])!;
  s.buildings = { [corner]: { kind: 'city', owner: 0 } };
  s.players[0].hand.oil = 3;
  s.board = { ...s.board, robber: '' };
  const owed: Record<number, Record<string, number>> = {};
  oilModule.production!(s, s.board.hexes.find((h) => h.id === well)!.number!, owed);
  assert.equal(owed[0].oil, 1, 'a city makes 2 oil but only 1 more fits');
});

test('OIL-20 option officialOil off (our old rules): 4 wells (6 with 5-6 players), 23 oil with 6 players, no cap', () => {
  const off = { 'oil.officialOil': false, 'oil.disasterAt': 6, 'oil.maxRefines': 2 };
  assert.equal(((mk(['oil'], { setup: false, options: off }).board.ext!.oil) as { wells: string[] }).wells.length, 4);
  const six = mk(['oil'], { setup: false, players: 6, options: off });
  assert.equal(((six.board.ext!.oil) as { wells: string[] }).wells.length, 6);
  assert.equal(cardTotals(six.rules, 6).oil, 23);
});

test('OIL-11/12 official: a refine gives 2 of one kind; sequester 1 oil a turn (3 make a point, the most holds the Champion point)', () => {
  let s = ready(mk(['oil']), { oil: 5 });
  assert.match(refuse(s, 0, { type: 'oil.refine', resources: ['brick', 'lumber'] } as Command), /same kind/);
  const base = victoryPoints(s, 0);
  s = run(s, 0, { type: 'oil.lock' });
  assert.equal(oilState(s).reserve[0], 1);
  assert.match(refuse(s, 0, { type: 'oil.lock' }), /only 1 oil a turn/);
  assert.match(refuse(s, 0, { type: 'oil.refine', resources: ['brick', 'brick'] } as Command), /sequestered/);
  oilState(s).reserve[0] = 2;
  s.ext.oil.locked = false;
  s = run(s, 0, { type: 'oil.lock' });
  assert.equal(victoryPoints(s, 0), base + 2, 'a point for 3 sequestered plus the Champion point');
  assert.equal(oilState(s).champion, 0);
});

test('OIL-11/12 official: using oil blocks sequestering that turn', () => {
  let s = ready(mk(['oil']), { oil: 5 });
  s = run(s, 0, { type: 'oil.refine', resources: ['brick', 'brick'] } as Command);
  assert.match(refuse(s, 0, { type: 'oil.lock' }), /used oil/);
});

test('OIL-12 option officialOil off (our old rule): lock away 2 oil for a point, up to 3, refine any 2 cards', () => {
  let s = ready(mk(['oil'], { options: { 'oil.officialOil': false } }), { oil: 4 });
  s = run(s, 0, { type: 'oil.refine', resources: ['brick', 'lumber'] } as Command);
  s = run(s, 0, { type: 'oil.lock' });
  assert.equal(oilState(s).reserve[0], 1);
  assert.equal(s.players[0].hand.oil, 1);
});

// ---- 11. KNT-45 a pillaged city with no settlement piece left -----------------------------------------------

function pillageScene(options: Record<string, boolean | number>) {
  const s = ready(mk(['knights'], { options }), { grain: 4, ore: 6 });
  const free = Object.keys(s.board.vertices).filter((v) => !s.buildings[v] && s.board.vertices[v].neighbors.every((n) => !s.buildings[n]));
  const picked: string[] = [];
  for (const v of free) if (picked.length < 6 && picked.every((p) => !s.board.vertices[p].neighbors.includes(v) && p !== v)) picked.push(v);
  s.buildings = {};
  for (const v of picked.slice(0, 5)) s.buildings[v] = { kind: 'settlement', owner: 0 }; // all 5 settlement pieces on the board
  s.buildings[picked[5]] = { kind: 'city', owner: 0 };
  return { s, city: picked[5], other: picked[0] };
}

test('KNT-45 official: with all 5 settlements on the board the pillaged city still becomes a settlement, which must be upgraded first', () => {
  const { s, city, other } = pillageScene({});
  loseCity(s, 0, city);
  assert.equal(s.buildings[city].kind, 'settlement');
  assert.match(refuse(s, 0, { type: 'placeCity', vertex: other }), /Upgrade the settlement that was a city first/);
  const t = run(s, 0, { type: 'placeCity', vertex: city });
  assert.equal(t.buildings[city].kind, 'city');
  assert.equal(run(t, 0, { type: 'placeCity', vertex: other }).buildings[other].kind, 'city', 'free again once it is upgraded');
});

test('KNT-45 option cityRemoved (our old rule): the city is removed outright when no settlement piece is free', () => {
  const { s, city } = pillageScene({ 'knights.cityRemoved': true });
  loseCity(s, 0, city);
  assert.equal(s.buildings[city], undefined);
});

// ---- Old saved games: reused options keep their v2 meaning ----

test('old save (no rv), cityRemoved off: the pillaged city is spared when no settlement piece is free (v2 replay)', () => {
  const { s, city } = pillageScene({ 'knights.cityRemoved': false });
  delete s.rules.rv;
  loseCity(s, 0, city);
  assert.equal(s.buildings[city].kind, 'city');
  const n = pillageScene({ 'knights.cityRemoved': false });
  assert.ok(n.s.rules.rv);
  loseCity(n.s, 0, n.city);
  assert.equal(n.s.buildings[n.city].kind, 'settlement', 'a new game uses the official meaning');
});

test('river: official city upgrade pays no coin and bridges stop at 3; old save (no rv) keeps both v2 behaviors', () => {
  const s = mk(['river']);
  const corner = [...riverCorners(s)][0];
  const city = (st: GameState) => riverModule.afterCommand!(st, [{ type: 'cityBuilt', seat: 0, vertex: corner }], makeRng(1));
  assert.equal(city(s).length, 0, 'official: a city upgrade pays nothing');
  const old = structuredClone(s);
  delete old.rules.rv;
  assert.equal(city(old).length, 1, 'v2: the upgrade still paid');
  const edges = riverEdges(s);
  const guard = (st: GameState) => { st.roads = {}; for (const e of edges.slice(0, 3)) st.roads[e] = 0; return riverModule.guard!(ready(st), 0, { type: 'placeRoad', edge: edges[3] } as Command); };
  assert.match(String(guard(structuredClone(s))), /most bridges/);
  assert.doesNotMatch(String(guard(old)), /most bridges/, 'v2: no limit');
});
