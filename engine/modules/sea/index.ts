// Open Seas (sea). Owner: workstream A. Rules: docs/EXPANSIONS.md "Open Seas" (SEA-1..37)
// and "Scenario boards". Files: geometry.ts (islands), ships.ts (where ships may stand),
// generator.ts (random island map + board checks).
//
// State: state.ext.sea = { ships, built, moved, pirate, fogUsed, claimed, bonus }.
// Static board data: state.board.ext.sea = { homeHexes, islandBonus, pirate, fog? }.

import { boardFromScenario, buildGraph } from '../../board.ts';
import { shuffle } from '../../rng.ts';
import { advanceSetup, canAfford, costOf, refreshLongestRoad, useFreeRoad, victoryPoints } from '../../rules.ts';
import { SCENARIOS } from '../../scenarios/index.ts';
import { RESOURCES, TERRAIN_RESOURCE, type Board, type Command, type GameEvent, type GameState, type Hand, type Resource } from '../../types.ts';
import { dropPending, fail, myPending, needFree, ok, opt, type RulesModule } from '../api.ts';
import { seaBot } from './bot.ts';
import { generateIslandMap, portsToBoard, type SeaPlan } from './generator.ts';
import { cfgOf, edgeHexes, homeIslandIndexes, isLandTerrain, islandsOf, knownLand, seaOf, terrainAt, type SeaCfg, type SeaState } from './geometry.ts';
import { shipCost, shipLimit, moveTargets, movable, onHomeIsland, setupRoadSpots, setupShipSpots, shipConnects, shipCount, shipSide, shipSpots } from './ships.ts';

const str = (x: unknown) => (typeof x === 'string' ? x : '');
const bankTotal = (state: GameState) => RESOURCES.reduce((a, r) => a + state.bank[r], 0);
const nameOf = (before: GameState | null, seat: number) => before?.players[seat]?.name ?? `Seat ${seat + 1}`;

// ---- board ------------------------------------------------------------------

function fromPlan(plan: SeaPlan): Board {
  const { vertices, edges } = buildGraph(plan.hexes);
  return { hexes: plan.hexes, vertices, edges, ports: portsToBoard(plan.ports), robber: plan.robber, ext: { sea: plan.ext } };
}

/** Fill in what a hand-made board leaves out and shuffle its fog stack (SCN-4, SEA-2, SEA-5). */
function withDefaults(board: Board, rng: () => number): Board {
  const c: Partial<SeaCfg> = { ...(board.ext?.sea ?? {}) };
  const { list } = islandsOf(board.hexes);
  c.homeHexes ??= (list.slice().sort((a, b) => b.length - a.length)[0] ?? []).slice();
  c.islandBonus ??= 1;
  if (!c.pirate) {
    const sea = board.hexes.filter((h) => h.terrain === 'sea').map((h) => h.id).sort();
    const { of } = islandsOf(board.hexes);
    const dry = sea.find((id) => {
      const [q, r] = id.split(',').map(Number);
      return [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]].every(([dq, dr]) => !of.has(`${q + dq},${r + dr}`));
    });
    c.pirate = dry ?? sea[0] ?? '';
  }
  if (c.fog?.stack) c.fog = { hexes: c.fog.hexes ?? board.hexes.filter((h) => h.terrain === 'fog').map((h) => h.id), stack: shuffle(rng, c.fog.stack) };
  return { ...board, ext: { ...board.ext, sea: c } };
}

// ---- helpers ----------------------------------------------------------------

/** SEA-35: the island a new settlement on `vertex` would claim (lowest tile id among unclaimed non-home islands it touches), or null. */
export function claimableIsland(state: GameState, vertex: string): string[] | null {
  const { list, of } = islandsOf(state.board.hexes);
  const home = homeIslandIndexes(state.board);
  const claimed = seaOf(state).claimed;
  const touching = state.board.vertices[vertex].hexes
    .filter((h) => of.has(h) && !home.has(of.get(h)!) && !list[of.get(h)!].some((id) => claimed[id] !== undefined))
    .sort();
  return touching.length ? list[of.get(touching[0])!] : null;
}

/** Is `seat` answering its own free-roads prompt now (so a ship costs nothing)? */
function freeRoadPrompt(state: GameState, seat: number): boolean {
  return state.phase === 'main' && seat === state.current && state.pending[0]?.kind === 'roadBuilding' && state.pending[0].seat === seat;
}

/** Players (other than `seat`) with a ship beside tile `hex` and a card to steal (SEA-24). */
export function pirateVictims(state: GameState, hex: string, seat: number): number[] {
  const out = new Set<number>();
  for (const [e, owner] of Object.entries(seaOf(state).ships)) {
    if (owner === seat || !edgeHexes(state.board, e).includes(hex)) continue;
    if (Object.values(state.players[owner].hand).reduce((a, b) => a + b, 0) === 0) continue;
    if (state.rules.friendlyRobber && victoryPoints(state, owner) <= 2) continue;
    out.add(owner);
  }
  return [...out].sort((a, b) => a - b);
}

function pay(s: GameState, seat: number, cost: Hand): void {
  for (const [r, n] of Object.entries(cost)) {
    s.players[seat].hand[r] -= n;
    s.bank[r] += n;
  }
}

/** Gold picks a player may make: all of one kind, and a spread (legal() has no dice). */
function goldOptions(state: GameState, count: number): Resource[][] {
  const n = Math.min(count, bankTotal(state));
  if (n === 0) return [[]];
  const out: Resource[][] = RESOURCES.filter((r) => state.bank[r] >= n).map((r) => Array<Resource>(n).fill(r));
  const left: Hand = { ...state.bank };
  const mix: Resource[] = [];
  while (mix.length < n) {
    for (const r of RESOURCES) if (mix.length < n && left[r] > 0) { mix.push(r); left[r]--; }
  }
  if (!out.some((o) => JSON.stringify(o) === JSON.stringify(mix))) out.push(mix);
  return out;
}

const WORD: Record<string, string> = { hills: 'hills', forest: 'forest', pasture: 'pasture', fields: 'fields', mountains: 'mountains', desert: 'desert', gold: 'gold', sea: 'open sea', lake: 'lake' };

// ---- the module -------------------------------------------------------------

export const sea: RulesModule = {
  id: 'sea',
  name: 'Open Seas',
  blurb: 'Ships, sea and gold tiles, and islands to discover.',
  group: 'expansion',
  bot: seaBot,
  options: {
    fog: { label: 'Hidden tiles: some sea tiles are face down until a ship or road reaches them', default: false },
    setupShip: { label: 'Your second starting road may be a ship', default: true },
    setupGold: { label: 'Gold found under fog during setup gives a resource pick', default: false },
    shipLumber: { label: "Ship: lumber", default: 1, min: 0, max: 9, adv: true, group: "Open Seas" },
    shipWool: { label: "Ship: wool", default: 1, min: 0, max: 9, adv: true, group: "Open Seas" },
    maxShips: { label: "Ships per player", default: 15, min: 1, max: 60, adv: true, lock: true, group: "Open Seas" },
    islandBonus: { label: "Points for discovering a new island", default: 1, min: 0, max: 5, adv: true, group: "Open Seas" },
  },

  board(board, { rules, rng, players }) {
    if (rules.scenario) return withDefaults(board, rng);
    const plan = generateIslandMap(players, rng, rules.options?.['sea.fog'] === true);
    if (plan) return fromPlan(plan);
    // SCN-10: after 500 tries, the nearest hand-made board.
    return withDefaults(boardFromScenario(SCENARIOS[players === 2 ? 'sea-twin-shores' : players >= 5 ? 'sea-grand-fleet' : 'sea-first-voyage']), rng);
  },

  init(s) {
    s.ext.sea = { ships: {}, built: [], moved: false, shipNext: false, pirate: cfgOf(s.board).pirate, fogUsed: 0, claimed: {}, bonus: s.players.map(() => 0) };
  },

  // Secrets: the face-down fog tiles still in the stack (turned-over ones are on the board anyway).
  viewState(state) {
    const sea = state.ext.sea as SeaState | undefined;
    const fog = state.board.ext?.sea?.fog as SeaCfg['fog'];
    if (!sea || !fog) return state;
    const stack = fog.stack.map((t, i) => (i < sea.fogUsed ? t : { terrain: '?', number: null }));
    return { ...state, board: { ...state.board, ext: { ...state.board.ext, sea: { ...state.board.ext!.sea, fog: { ...fog, stack } } } } };
  },

  guard(state, seat, cmd) {
    switch (cmd.type) {
      case 'moveRobber': {
        const t = terrainAt(state.board, str(cmd.hex));
        // FSH-3: the lake counts as land for the robber, like the desert it replaced.
        return t === 'sea' || t === 'fog' ? 'The robber stays on land' : null;
      }
      case 'placeRoad': {
        const e = str(cmd.edge);
        if (!state.board.edges[e]) return null;
        if (seaOf(state).ships[e] !== undefined) return 'A ship is already on that side';
        if (state.phase === 'setup' && seaOf(state).shipNext) return 'You chose a ship: tap a ship spot, or switch back to a road';
        if (!knownLand(state.board, edgeHexes(state.board, e))) return "There's no known land there yet";
        return null;
      }
      case 'placeSettlement': {
        const v = str(cmd.vertex);
        if (!state.board.vertices[v]) return null;
        if (!knownLand(state.board, state.board.vertices[v].hexes)) return "There's no known land there yet";
        if (state.phase === 'setup') {
          if (!onHomeIsland(state, v)) return 'Start on a home island';
          const second = state.setup!.step >= state.players.length;
          if (second && setupRoadSpots(state, v).length + setupShipSpots(state, v).length === 0) return 'No room for a road or ship there';
        }
        return null;
      }
      default:
        return null;
    }
  },

  decide(state, seat, cmd: Command, rng) {
    const sea = seaOf(state);
    switch (cmd.type) {
      case 'sea.buildShip': {
        const edge = str(cmd.edge);
        if (!state.board.edges[edge]) return fail('No such side');
        if (state.phase === 'setup') {
          const n = state.players.length;
          if (seat !== state.current) return fail('Not your turn');
          if (!state.setup?.vertex || state.setup.step < n || !opt(state, 'sea', 'setupShip')) return fail('A ship can only be your second road');
          if (!setupShipSpots(state, state.setup.vertex).includes(edge)) return fail("You can't put a ship there");
          return ok({ type: 'sea.shipBuilt', seat, edge, free: true });
        }
        // A free-roads prompt (Road Building, Road Crew, Barnaby, fish) may place ships too.
        const prompt = freeRoadPrompt(state, seat);
        const bad = prompt ? null : needFree(state, seat);
        if (bad) return fail(bad);
        if (!prompt && !canAfford(state.players[seat].hand, costOf(state, seat, 'sea.ship', shipCost(state)))) return fail("You can't afford a ship");
        if (shipCount(state, seat) >= shipLimit(state)) return fail('No ships left');
        if (!shipSide(state, edge)) return fail("You can't put a ship there");
        if (!shipConnects(state, seat, edge)) return fail('A ship must join your ships or a home of yours on the coast');
        return ok({ type: 'sea.shipBuilt', seat, edge, free: prompt });
      }
      case 'sea.chooseShip': {
        // SEA-6: the second setup piece is a road or a ship; this switch tells the board which spots to offer.
        if (state.phase !== 'setup' || seat !== state.current || !state.setup?.vertex || state.setup.step < state.players.length || !opt(state, 'sea', 'setupShip')) return fail('There is no road or ship to choose now');
        return ok({ type: 'sea.shipChoice', seat, ship: cmd.ship === true });
      }
      case 'sea.moveShip': {
        const bad = needFree(state, seat);
        if (bad) return fail(bad);
        const from = str(cmd.from);
        const edge = str(cmd.edge);
        if (!state.board.edges[edge] || sea.ships[from] !== seat) return fail('Pick one of your ships');
        if (sea.moved) return fail('You already moved a ship this turn');
        if (sea.built.includes(from)) return fail("A ship can't move the turn it is built");
        if (!movable(state, seat, from)) return fail('Only the ship at the end of an open route can move');
        if (!moveTargets(state, seat, from).includes(edge)) return fail("That ship can't go there");
        return ok({ type: 'sea.shipMoved', seat, from, edge });
      }
      case 'sea.movePirate': {
        if (!myPending(state, seat, 'moveRobber')) return fail('You cannot move the pirate now');
        if (state.pending.some((x) => x.kind === 'discard')) return fail('Waiting for discards');
        const hex = str(cmd.hex);
        if (terrainAt(state.board, hex) !== 'sea') return fail('The pirate sails on open sea');
        if (hex === sea.pirate) return fail('The pirate must move to a different sea tile');
        return ok({ type: 'sea.pirateMoved', seat, hex, victims: pirateVictims(state, hex, seat) });
      }
      case 'sea.goldPick': {
        const pr = myPending<{ kind: string; seat: number; count: number }>(state, seat, 'sea.goldPick');
        if (!pr) return fail('You have no gold to pick');
        const picks = Array.isArray(cmd.resources) ? (cmd.resources as unknown[]) : [];
        const need = Math.min(pr.count, bankTotal(state));
        if (picks.length !== need || !picks.every((r): r is Resource => (RESOURCES as readonly unknown[]).includes(r))) return fail(`Choose ${need} resource(s)`);
        const want: Hand = {};
        for (const r of picks) want[r] = (want[r] ?? 0) + 1;
        if (Object.entries(want).some(([r, k]) => k > state.bank[r])) return fail("The bank doesn't have that");
        return ok({ type: 'sea.goldPicked', seat, resources: picks });
      }
      default:
        return fail('Unknown Open Seas command');
    }
  },

  apply(s, e) {
    const sea = seaOf(s);
    switch (e.type) {
      case 'sea.shipBuilt': {
        const seat = e.seat as number;
        sea.ships[e.edge as string] = seat;
        if (!e.free) pay(s, seat, costOf(s, seat, "sea.ship", shipCost(s)));
        if (s.setup) advanceSetup(s); // the second setup road may be a ship
        else {
          sea.built.push(e.edge as string);
          if (e.free) useFreeRoad(s, seat);
        }
        refreshLongestRoad(s);
        break;
      }
      case 'sea.shipMoved':
        delete sea.ships[e.from as string];
        sea.ships[e.edge as string] = e.seat as number;
        sea.moved = true;
        refreshLongestRoad(s);
        break;
      case 'sea.pirateMoved': {
        sea.pirate = e.hex as string;
        dropPending(s, (x) => x.kind === 'moveRobber' && x.seat === e.seat);
        const victims = e.victims as number[];
        if (victims.length) s.pending.push({ kind: 'steal', seat: e.seat as number, victims });
        break;
      }
      case 'sea.shipChoice':
        sea.shipNext = e.ship === true;
        break;
      case 'sea.goldDue':
        for (const p of e.prompts as { seat: number; count: number }[]) s.pending.push({ kind: 'sea.goldPick', seat: p.seat, count: p.count });
        break;
      case 'sea.goldPicked': {
        const seat = e.seat as number;
        for (const r of e.resources as string[]) {
          s.bank[r]--;
          s.players[seat].hand[r]++;
        }
        dropPending(s, (x) => x.kind === 'sea.goldPick' && x.seat === seat);
        break;
      }
      case 'sea.fogRevealed': {
        const seat = e.seat as number;
        s.board = { ...s.board, hexes: s.board.hexes.map((h) => (h.id === e.hex ? { ...h, terrain: e.terrain as string, number: e.number as number | null } : h)) };
        const fog = s.board.ext?.sea?.fog as SeaCfg['fog'];
        if (fog) fog.stack[sea.fogUsed] = { terrain: e.terrain as string, number: e.number as number | null }; // a hidden view learns the tile as it turns over
        sea.fogUsed++;
        if (e.gift) {
          s.bank[e.gift as string]--;
          s.players[seat].hand[e.gift as string]++;
        }
        if (e.pick) s.pending.push({ kind: 'sea.goldPick', seat, count: 1 });
        break;
      }
      case 'sea.islandClaimed':
        for (const id of e.island as string[]) sea.claimed[id] = e.seat as number;
        sea.bonus[e.seat as number] += e.vp as number;
        break;
    }
  },

  after(s, e) {
    const sea = seaOf(s);
    if (e.type === 'turnEnded' || e.type === 'admin.currentSet') {
      sea.built = [];
      sea.moved = false;
    }
    if (!s.setup?.vertex) sea.shipNext = false;
  },

  legal(state, seat) {
    const out: Command[] = [];
    const sea = seaOf(state);
    const gold = myPending<{ kind: string; seat: number; count: number }>(state, seat, 'sea.goldPick');
    if (gold) for (const resources of goldOptions(state, gold.count)) out.push({ type: 'sea.goldPick', resources });
    if (seat !== state.current) return out;
    if (state.phase === 'setup') {
      const v = state.setup?.vertex;
      if (v && state.setup!.step >= state.players.length && opt(state, 'sea', 'setupShip')) {
        out.push({ type: 'sea.chooseShip', ship: !sea.shipNext });
        if (sea.shipNext) for (const edge of setupShipSpots(state, v)) out.push({ type: 'sea.buildShip', edge });
      }
      return out;
    }
    if (myPending(state, seat, 'moveRobber') && !state.pending.some((x) => x.kind === 'discard')) {
      for (const h of state.board.hexes) if (h.terrain === 'sea' && h.id !== sea.pirate) out.push({ type: 'sea.movePirate', hex: h.id });
      return out;
    }
    if (freeRoadPrompt(state, seat)) {
      if (shipCount(state, seat) < shipLimit(state)) for (const edge of shipSpots(state, seat)) out.push({ type: 'sea.buildShip', edge });
      return out;
    }
    if (needFree(state, seat)) return out;
    if (canAfford(state.players[seat].hand, costOf(state, seat, 'sea.ship', shipCost(state))) && shipCount(state, seat) < shipLimit(state)) {
      for (const edge of shipSpots(state, seat)) out.push({ type: 'sea.buildShip', edge });
    }
    // Ship moves: every valid pair, thinned to 20 (the sim only needs a spread).
    const moves: Command[] = [];
    for (const from of Object.keys(sea.ships)) {
      if (!movable(state, seat, from)) continue;
      for (const edge of moveTargets(state, seat, from)) moves.push({ type: 'sea.moveShip', from, edge });
    }
    const step = Math.max(1, Math.ceil(moves.length / 20));
    out.push(...moves.filter((_, i) => i % step === 0));
    return out;
  },

  afterRoll(state) {
    const total = state.dice?.total ?? 0;
    if (total === 7) return [];
    // SEA-26: each home next to a rolled gold tile earns picks (settlement 1, city 2).
    const picks: Record<number, number> = {};
    for (const hex of state.board.hexes) {
      if (hex.terrain !== 'gold' || hex.number !== total || hex.id === state.board.robber) continue;
      for (const [v, info] of Object.entries(state.board.vertices)) {
        const b = state.buildings[v];
        if (b && info.hexes.includes(hex.id)) picks[b.owner] = (picks[b.owner] ?? 0) + (b.kind === 'city' ? 2 : 1);
      }
    }
    // SEA-27: seat order starting with the roller; the bank cuts the total.
    let left = bankTotal(state);
    const n = state.players.length;
    const prompts: { seat: number; count: number }[] = [];
    for (let i = 0; i < n; i++) {
      const seat = (state.current + i) % n;
      const count = Math.min(picks[seat] ?? 0, left);
      if (count > 0) prompts.push({ seat, count });
      left -= count;
    }
    return prompts.length ? [{ type: 'sea.goldDue', prompts }] : [];
  },

  afterCommand(state, events, rng) {
    void rng;
    const out: GameEvent[] = [];
    const sea = seaOf(state);
    const cfg = cfgOf(state.board);
    // SEA-35: first settlement on an unclaimed non-home island takes its bonus.
    for (const e of events as Record<string, any>[]) {
      if (e.type !== 'settlementBuilt' || e.free) continue;
      const island = claimableIsland(state, e.vertex as string);
      if (island) out.push({ type: 'sea.islandClaimed', seat: e.seat, island, vp: (state.rules.options?.["sea.islandBonus"] as number | undefined) ?? cfg.islandBonus });
    }
    // SEA-31..34: pieces placed or moved next to fog turn those tiles over, lowest id first.
    if (cfg.fog) {
      const seen = new Set<string>();
      const bank = { ...state.bank };
      let goldBank = bankTotal(state);
      let used = sea.fogUsed;
      for (const e of events as Record<string, any>[]) {
        const vs: string[] =
          e.type === 'roadBuilt' || e.type === 'sea.shipBuilt' || e.type === 'sea.shipMoved' ? state.board.edges[e.edge as string].vertices
          : e.type === 'settlementBuilt' ? [e.vertex as string]
          : [];
        const fog = [...new Set(vs.flatMap((v) => state.board.vertices[v].hexes))].filter((h) => terrainAt(state.board, h) === 'fog' && !seen.has(h)).sort();
        for (const hex of fog) {
          const tile: { terrain: string; number: number | null } | undefined = cfg.fog.stack[used++];
          if (!tile || tile.terrain === '?') break; // a hidden view cannot turn tiles over; the server does
          seen.add(hex);
          const res: string | null = TERRAIN_RESOURCE[tile.terrain] ?? null;
          const gift = res && bank[res] > 0 ? res : undefined;
          if (gift) bank[gift]--;
          // Gold gives a pick, except in setup (option setupGold, off by default) or with an empty bank.
          const pick = tile.terrain === 'gold' && (state.phase === 'main' || opt(state, 'sea', 'setupGold')) && goldBank > 0;
          if (pick) goldBank--;
          out.push({ type: 'sea.fogRevealed', seat: e.seat, hex, terrain: tile.terrain, number: tile.number, ...(gift ? { gift } : {}), ...(pick ? { pick: true } : {}) });
        }
      }
    }
    return out;
  },

  // No road under a ship or beside only fog (so free roads, Marlow and Road Building skip them).
  blocksEdge: (state, e) => seaOf(state).ships[e] !== undefined || !knownLand(state.board, edgeHexes(state.board, e)),

  vp: (state, seat) => seaOf(state)?.bonus[seat] ?? 0,

  connects(state, seat, v) {
    const ships = seaOf(state).ships;
    return state.board.vertices[v].edges.some((e) => ships[e] === seat);
  },

  blocksVertex(state, seat, v, from, to) {
    // SEA-14: a road and a ship meet only at the owner's own home.
    if (to === undefined) return false;
    const ships = seaOf(state).ships;
    const kind = (e: string) => (ships[e] === seat ? 'ship' : 'road');
    return kind(from) !== kind(to) && state.buildings[v]?.owner !== seat;
  },

  routeEdges: (state, seat) => Object.entries(seaOf(state).ships).filter(([, o]) => o === seat).map(([e]) => e),

  describe(e, before) {
    const who = nameOf(before, (e as { seat?: number }).seat as number);
    switch (e.type) {
      case 'sea.shipBuilt': return `${who} built a ship`;
      case 'sea.shipMoved': return `${who} moved a ship`;
      case 'sea.pirateMoved': {
        const v = e.victims as number[];
        return `${who} moved the pirate${v.length ? ` (${v.map((x) => nameOf(before, x)).join(' or ')} can be robbed)` : ''}`;
      }
      case 'sea.shipChoice': return `${who} ${e.ship ? 'will place a ship' : 'will place a road'} next`;
      case 'sea.goldDue': return `Gold! ${(e.prompts as { seat: number; count: number }[]).map((p) => `${nameOf(before, p.seat)} picks ${p.count}`).join(', ')}`;
      case 'sea.goldPicked': return `${who} took ${(e.resources as string[]).join(' + ') || 'nothing'} from the gold`;
      case 'sea.fogRevealed':
        return `${who} uncovered ${WORD[e.terrain as string] ?? e.terrain}${e.number ? ` (${e.number})` : ''}${e.gift ? ` and received 1 ${e.gift}` : ''}${e.pick ? ' and may pick a resource' : ''}`;
      case 'sea.islandClaimed': return `${who} discovered a new island: +${e.vp} point${e.vp === 1 ? '' : 's'}`;
      default: return e.type;
    }
  },

  check(state) {
    const sea = seaOf(state);
    const counts: Record<number, number> = {};
    for (const [e, owner] of Object.entries(sea.ships)) {
      counts[owner] = (counts[owner] ?? 0) + 1;
      if (counts[owner] > shipLimit(state)) return `seat ${owner} has more than ${shipLimit(state)} ships`;
      if (!state.board.edges[e]) return `ship on a missing side ${e}`;
      if (!edgeHexes(state.board, e).some((h) => terrainAt(state.board, h) === 'sea')) return `ship on ${e} touches no sea`;
      if (state.roads[e] !== undefined) return `road and ship share ${e}`;
    }
    const hasSea = state.board.hexes.some((h) => h.terrain === 'sea');
    if (hasSea && terrainAt(state.board, sea.pirate) !== 'sea') return `the pirate stands on ${terrainAt(state.board, sea.pirate) || 'nothing'}`;
    const rob = terrainAt(state.board, state.board.robber);
    if (state.board.robber && !isLandTerrain(rob) && rob !== 'lake') return `the robber stands on ${rob}`;
    const cfg = cfgOf(state.board);
    if (cfg.fog) {
      const hidden = state.board.hexes.filter((h) => h.terrain === 'fog').length;
      if (cfg.fog.stack.length - sea.fogUsed !== hidden) return `fog stack holds ${cfg.fog.stack.length - sea.fogUsed} but ${hidden} tiles are hidden`;
    }
    return null;
  },
};
