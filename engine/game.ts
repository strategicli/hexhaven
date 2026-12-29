// Event-sourced game core.
//
//   decide(state, actor, command) -> events   (validation; may use randomness)
//   apply(state, event)           -> state    (pure fold; never random)
//   replay(events)                -> state
//
// Random outcomes (dice, dev-card draws, stolen cards) are generated in decide()
// and stored in the event, so a saved or exported log replays identically forever.

import { generateBaseBoard } from './board.ts';
import { makeRng, randInt, randomSeed, secureRng, type Rng } from './rng.ts';
import {
  BANK_PER_RESOURCE,
  SEA,
  canAfford,
  cardKinds,
  cardTotals,
  isBig,
  sbpOn,
  discardLimit,
  holdCap,
  victoryTarget,
  devPlayable,
  handTotal,
  legalCitySpots,
  legalRoadSpots,
  legalSettlementSpots,
  longestRoadLength,
  pieceCount,
  limits,
  baseOpt,
  advanceSetup,
  costOf,
  refreshLongestRoad,
  robberVictims,
  setupSeat,
  useFreeRoad,
  seatAtTurn,
  nextSeat,
  tradeRatio,
  tradeKinds,
  canPay,
  victoryPoints,
} from './rules.ts';
import {
  COSTS,
  DEFAULT_RULES,
  DEV_CARDS,
  DEV_DECK,
  DEV_DECK_BIG,
  RESOURCES,
  TERRAIN_RESOURCE,
  type Actor,
  type AdminCommand,
  type Command,
  type DecideResult,
  type DevCard,
  type DevHand,
  type GameEvent,
  type GameState,
  type Hand,
  type HouseRules,
  type Pending,
  type Resource,
  type TradeOffer,
  type BaseCommand,
  type BaseEvent,
  type Dice,
  type ModuleId,
  type OrderRoll,
} from './types.ts';
import { activeModules, moduleById, MODULE_IDS } from './modules/index.ts';
import { addCoins } from './modules/coins.ts';
import { RULES_VERSION, optionDefault, type RulesModule } from './modules/api.ts';
import { BASE_OPTIONS } from './modules/baseOptions.ts';
import { boardFromScenario, SCENARIOS } from './scenarios/index.ts';

export const SEAT_COLORS = ['#d64545', '#3b6fd6', '#e8902e', '#f2f2f2', '#3f9c52', '#8a5a2b'];
const mods = (state: GameState) => activeModules(state.rules);
/** The module that owns a prefixed command/event/prompt type ("sea.buildShip" -> sea), if it is on. */
const ownerOf = (state: GameState, type: string): RulesModule | undefined => {
  const dot = type.indexOf('.');
  return dot > 0 ? mods(state).find((m) => m.id === type.slice(0, dot)) : undefined;
};

export function emptyHand(): Hand {
  return Object.fromEntries(RESOURCES.map((r) => [r, 0]));
}

export function emptyDev(): DevHand {
  return Object.fromEntries(DEV_CARDS.map((c) => [c, 0])) as DevHand;
}

/** The development deck a new game starts with: the standard one for the table size, changed by any advanced "base.dev*" rule. */
function startDeck(rules: HouseRules, players: number): DevHand {
  const deck = { ...(isBig(players) ? DEV_DECK_BIG : DEV_DECK) };
  const key: Record<DevCard, string> = { knight: 'devKnight', vp: 'devVp', roadBuilding: 'devRoadBuilding', yearOfPlenty: 'devYearOfPlenty', monopoly: 'devMonopoly' };
  for (const c of DEV_CARDS) {
    const n = rules.options?.[`base.${key[c]}`];
    if (typeof n === 'number') deck[c] = n;
  }
  return deck;
}

export interface NewGameOptions {
  players: { name: string; color?: string }[];
  rules?: Partial<HouseRules>;
  seed?: number;
}

/** Build the opening event. The whole board is stored in it. */
export function createGameEvent(opts: NewGameOptions): GameEvent {
  const count = opts.players.length;
  if (count < 2 || count > 6) throw new Error('The game supports 2-6 players');
  const asked = opts.rules ?? {};
  const on = activeModules(asked);
  const rules: HouseRules = { ...DEFAULT_RULES, ...Object.assign({}, ...on.map((m) => m.rules ?? {})), ...asked };
  // Advanced base rules ("base.*") are kept only when set; rule-set options are all stored with their defaults.
  const options: Record<string, boolean | number> = {};
  for (const [k, v] of Object.entries(asked.options ?? {})) if (k.startsWith('base.') && k.slice(5) in BASE_OPTIONS) options[k] = v;
  if (on.length) {
    rules.modules = on.map((m) => m.id as ModuleId);
    for (const m of on) {
      for (const [k, o] of Object.entries(m.options ?? {})) {
        const key = m.id + "." + k;
        const set = asked.options?.[key];
        if (!o.adv) options[key] = set ?? o.default;
        else if (set !== undefined) options[key] = set; // advanced numbers are stored only when changed
      }
    }
  } else {
    delete rules.modules;
  }
  if (Object.keys(options).length) rules.options = options;
  else delete rules.options;
  // Lobby shuffles fix the board through boardSeeds (an explicit seed, used by tests, wins).
  const fixed = opts.seed === undefined ? rules.boardSeeds : undefined;
  const seed = opts.seed ?? fixed?.[0] ?? randomSeed();
  const scenario = rules.scenario ? SCENARIOS[rules.scenario] : undefined;
  if (rules.scenario && !scenario) throw new Error('Unknown board ' + rules.scenario);
  if (scenario?.players && (count < scenario.players[0] || count > scenario.players[1])) {
    throw new Error(`${scenario.name} is for ${scenario.players[0]} to ${scenario.players[1]} players`);
  }
  // 5-6 players: the Special Building Phase is on unless the room switched it off; smaller games never have it.
  if (isBig(count)) {
    rules.pairedPlayers = asked.pairedPlayers === true;
    if (asked.classicHarbors56 !== true) delete rules.classicHarbors56;
    rules.specialBuild = rules.pairedPlayers ? false : asked.specialBuild ?? true;
    if (!rules.pairedPlayers) delete rules.pairedPlayers;
  } else {
    delete rules.specialBuild;
    delete rules.pairedPlayers;
    delete rules.classicHarbors56;
    delete rules.sbpClassic;
  }
  if (asked.sbpClassic !== true) delete rules.sbpClassic;
  rules.rv = RULES_VERSION; // new games get the official rule defaults
  if (scenario?.victoryPoints && asked.victoryPoints === undefined) rules.victoryPoints = scenario.victoryPoints;
  // Oil Springs (official): 12 points, unless the room or another rule set (Keeps & Raiders 13) already chose a number.
  else if (asked.victoryPoints === undefined && rules.victoryPoints === DEFAULT_RULES.victoryPoints && on.some((m) => m.id === 'oil') && asked.options?.['oil.officialOil'] !== false) rules.victoryPoints = 12;
  let board = scenario ? boardFromScenario(scenario) : generateBaseBoard(seed, { balancedSixEight: rules.balancedSixEight, seeds: fixed, big: isBig(count), classicHarbors: rules.classicHarbors56 });
  // Module boards use their own stream so the base layout for a seed never changes.
  const rng = makeRng((seed ^ 0x9e3779b9) >>> 0);
  // That stream follows from the board seeds, which every browser has. So hidden orders (decks, the fish bag)
  // are shuffled from the secure source instead, unless an explicit seed (tests, scripts) asks for a repeatable game.
  const secret = opts.seed === undefined ? secureRng() : undefined;
  for (const m of on) if (m.board) board = m.board(board, { rules, rng, secret, players: opts.players.length });
  return {
    type: 'gameCreated',
    board,
    rules,
    players: opts.players.map((p, seat) => ({ seat, name: p.name, color: p.color ?? SEAT_COLORS[seat] })),
  };
}

// ---- decide -----------------------------------------------------------------

export function decide(
  state: GameState,
  actor: Actor,
  command: Command | AdminCommand,
  rng: Rng = secureRng(), // dice and card draws: no seed to search
): DecideResult {
  const bad = junk(command);
  if (bad) return { ok: false, error: bad };
  try {
    return decideChecked(state, actor, command, rng);
  } catch {
    return { ok: false, error: 'That move is not valid' }; // whatever shape it was, bad input never crashes the server
  }
}

const DANGEROUS = new Set(['__proto__', 'constructor', 'prototype']);

/** Refuse garbage at the door: odd command shapes, prototype keys, huge or deeply nested input (rules refuse bad counts themselves). */
function junk(command: unknown, depth = 0): string | null {
  const refuse = 'That move is not valid';
  if (depth === 0 && (!command || typeof command !== 'object' || Array.isArray(command) || typeof (command as { type?: unknown }).type !== 'string')) return refuse;
  if (!command || typeof command !== 'object') return null;
  if (depth > 6) return refuse;
  if (Array.isArray(command)) return command.length > 500 ? refuse : command.map((x) => junk(x, depth + 1)).find(Boolean) ?? null;
  for (const [k, v] of Object.entries(command)) {
    if (DANGEROUS.has(k)) return refuse;
    const inner = junk(v, depth + 1);
    if (inner) return inner;
  }
  return null;
}

function decideChecked(state: GameState, actor: Actor, command: Command | AdminCommand, rng: Rng): DecideResult {
  let res: DecideResult;
  if (command.type.startsWith('admin.')) {
    res = actor.kind === 'admin' ? decideAdmin(state, command as AdminCommand) : { ok: false, error: 'Only the room admin can do that' };
  } else {
    const cmd = command as Command;
    if (state.phase === 'over') return { ok: false, error: 'The game is over' };
    if (!state.players[actor.seat]) return { ok: false, error: 'No such seat' };
    const veto = guardError(state, actor.seat, cmd);
    if (veto) return { ok: false, error: veto };
    if (cmd.type.includes('.')) {
      const m = ownerOf(state, cmd.type);
      if (!m?.decide) return { ok: false, error: 'That rule set is not switched on in this game' };
      res = m.decide(state, actor.seat, cmd, rng);
    } else {
      res = baseDecide(state, actor.seat, cmd as BaseCommand, rng);
    }
  }
  return res.ok ? finalize(state, res.events, rng) : res;
}

/** First module veto for this command (guard, or beforeEndTurn for endTurn), or null. */
function guardError(state: GameState, seat: number, cmd: Command): string | null {
  const veto = sbpError(state, seat, cmd);
  if (veto) return veto;
  for (const m of mods(state)) {
    const e = m.guard?.(state, seat, cmd) ?? (cmd.type === 'endTurn' ? m.beforeEndTurn?.(state, seat) : null);
    if (e) return e;
  }
  return null;
}

/** Add the follow-on events any command can trigger: auto-ended Road Building, and the win. */
function finalize(state: GameState, events: GameEvent[], rng: Rng): DecideResult {
  let s = events.reduce<GameState>((st, e) => apply(st, e), state);
  const out = events.slice();
  const add = (more: GameEvent[] | undefined) => {
    for (const e of more ?? []) {
      out.push(e);
      s = apply(s, e);
    }
  };
  const ms = mods(state);
  if (events.some((e) => e.type === 'rolled')) for (const m of ms) add(m.afterRoll?.(s, rng));
  for (const m of ms) if (m.afterCommand) add(m.afterCommand(s, out.slice(), rng));
  const top = s.pending[0];
  // A free-roads prompt with no side left to fill ends. Module pieces count (a ship: any legal
  // command with an `edge`), and module guards (knights, ships on a side) apply.
  if (top?.kind === 'roadBuilding' && !legalCommands(s, top.seat).some((c) => 'edge' in c)) {
    const e: GameEvent = { type: 'promptCleared', seat: top.seat, kind: 'roadBuilding' };
    out.push(e);
    s = apply(s, e);
  }
  if (s.phase === 'main' && victoryPoints(s, s.current, { includeHidden: true }) >= victoryTarget(s, s.current)) {
    out.push({ type: 'won', seat: s.current });
  }
  return { ok: true, events: out };
}

/** Commands that build or buy (the only moves of the Special Building Phase), besides answering a prompt and passing. */
const SBP_BUILD = new Set(['placeRoad', 'placeSettlement', 'placeCity', 'buyDevCard', 'endTurn', 'sea.buildShip', 'knights.buildKnight', 'knights.buildWall', 'river.buildBridge']);
/** BASE-SBP2 (official): a Special Building turn may also buy city improvements and wake or promote knights. */
const SBP_KNIGHT_UPGRADES = new Set(['knights.improve', 'knights.promote', 'knights.activate']);
/** Trading with other players: the one thing a paired player's turn never allows. */
const PLAYER_TRADES = new Set(['offerTrade', 'respondTrade', 'confirmTrade']);

/**
 * Special Building Phase (BASE-SBP1/2): no trading and no cards; building, buying, and (official) knight upgrades and
 * city improvements. A game made before the official-rules update (no rv), or with sbpClassic, keeps build-and-buy only.
 * Paired Players (BASE-PAIR2): the paired player may do everything except roll and trade with players.
 * A prompt addressed to you may always be answered.
 */
function sbpError(state: GameState, seat: number, cmd: Command): string | null {
  if (!state.sbp || state.pending.some((p) => p.seat === seat)) return null;
  if (state.sbp.paired) return PLAYER_TRADES.has(cmd.type) ? 'Your paired turn has no trading with other players' : null;
  if (SBP_BUILD.has(cmd.type) || (state.rules.rv && !state.rules.sbpClassic && SBP_KNIGHT_UPGRADES.has(cmd.type))) return null;
  return 'In the Special Building Phase you can only build or buy';
}

const OFF_TURN = new Set(['rerollOrder', 'discard', 'offerTrade', 'respondTrade', 'confirmTrade', 'cancelTrade']);
const isResource = (r: unknown) => (RESOURCES as readonly unknown[]).includes(r);

/** A hand of known card kinds (resources plus module cards), whole non-negative counts; null if bad. */
function cleanHand(state: GameState, h: Hand | undefined, trade = false): Hand | null {
  if (!h || typeof h !== 'object') return null;
  const kinds = trade ? tradeKinds(state) : cardKinds(state);
  const out: Hand = {};
  for (const [k, n] of Object.entries(h)) {
    if (!kinds.includes(k) || !Number.isInteger(n) || n < 0) return null;
    if (n > 0) out[k] = n;
  }
  return out;
}

/** Random key of `weights`, weighted by its counts. */
function pick<T>(rng: Rng, weights: Record<string, number>): T {
  const total = Object.values(weights).reduce((a, b) => a + b, 0);
  let i = Math.floor(rng() * total);
  for (const [k, n] of Object.entries(weights)) {
    if (i < n) return k as T;
    i -= n;
  }
  throw new Error('empty draw');
}

/** The event that ends `me`'s turn, or their Special Building slot: it names who is up next and what phase follows. */
function turnEndedEvent(state: GameState, me: number): GameEvent {
  if (state.sbp) {
    const [next, ...left] = state.sbp.left;
    return next === undefined ? { type: 'turnEnded', seat: me, next: state.sbp.then } : { type: 'turnEnded', seat: me, next, sbp: { then: state.sbp.then, left, ...(state.sbp.paired ? { paired: true as const } : {}) } };
  }
  const then = nextSeat(state);
  // Paired Players: after the turn, the player three seats on takes a paired turn (BASE-PAIR1).
  if (state.rules.pairedPlayers && isBig(state.players.length)) {
    const at = state.order ? state.order.indexOf(me) : me;
    return { type: 'turnEnded', seat: me, next: seatAtTurn(state, (at + 3) % state.players.length), sbp: { then, left: [], paired: true } };
  }
  if (!sbpOn(state)) return { type: 'turnEnded', seat: me, next: then };
  // Everyone else, in turn order starting after the player who just played.
  const n = state.players.length;
  const at = state.order ? state.order.indexOf(me) : me;
  const others = Array.from({ length: n - 1 }, (_, i) => seatAtTurn(state, (at + 1 + i) % n));
  return { type: 'turnEnded', seat: me, next: others[0], sbp: { then, left: others.slice(1) } };
}

function baseDecide(state: GameState, me: number, cmd: BaseCommand, rng: Rng): DecideResult {
  const fail = (error: string): DecideResult => ({ ok: false, error });
  const ok = (...events: GameEvent[]): DecideResult => ({ ok: true, events });
  const p = state.players[me];
  if (!OFF_TURN.has(cmd.type) && me !== state.current) return fail('Not your turn');
  const n = state.players.length;

  // ---- setup ----
  if (state.phase === 'setup') {
    const setup = state.setup!;
    const oroll = state.orderRoll;
    if (cmd.type === 'rollOrder') {
      if (!oroll || oroll.fin) return fail('Nobody needs to roll for turn order');
      return ok({ type: 'orderRolled', seat: me, dice: [randInt(rng, 1, 6), randInt(rng, 1, 6)], tb: randInt(rng, 1, 1_000_000) });
    }
    if (cmd.type === 'rerollOrder') {
      if (!oroll?.fin) return fail('The turn order is not decided yet');
      if (!state.rules.orderReroll) return fail('The host has not allowed a re-roll');
      if (setup.step > 0 || setup.vertex) return fail('Too late, someone has already placed a piece');
      return ok({ type: 'orderRerolled', seat: me });
    }
    if (oroll && !oroll.fin) return fail('Roll for turn order first');
    if (cmd.type === 'placeSettlement') {
      if (setup.vertex) return fail('Place your road next');
      if (!legalSettlementSpots(state, me).includes(cmd.vertex)) return fail("You can't build a settlement there");
      let gains: Hand | undefined;
      const startCards = baseOpt(state, 'setupResources');
      if (startCards === 2 || (startCards === 1 && setup.step >= n)) {
        gains = {};
        for (const h of state.board.vertices[cmd.vertex].hexes) {
          const res = TERRAIN_RESOURCE[state.board.hexes.find((x) => x.id === h)!.terrain];
          if (res) gains[res] = Math.min((gains[res] ?? 0) + 1, state.bank[res]);
        }
      }
      return ok({ type: 'settlementBuilt', seat: me, vertex: cmd.vertex, free: true, ...(gains ? { gains } : {}) });
    }
    if (cmd.type === 'placeRoad') {
      if (!setup.vertex) return fail('Place a settlement first');
      if (!legalRoadSpots(state, me).includes(cmd.edge)) return fail('The road must touch your new settlement');
      return ok({ type: 'roadBuilt', seat: me, edge: cmd.edge, free: true });
    }
    return fail('Finish setup first');
  }

  const busy = state.pending.length > 0;
  /** Normal actions need a roll and no open prompt. */
  const needFree = (): string | null => (!state.hasRolled ? 'Roll first' : busy ? 'Finish the current prompt first' : null);
  const mine = <K extends Pending['kind']>(kind: K) =>
    state.pending.find((x) => x.kind === kind && x.seat === me) as Extract<Pending, { kind: K }> | undefined;

  switch (cmd.type) {
    case 'roll': {
      if (state.hasRolled) return fail('Already rolled this turn');
      if (busy) return fail('Finish the current prompt first');
      // Gentle start: no robber until everyone has had 2 turns, so a 7 is thrown away and rolled again (both rolls are stored).
      const gentle = !!state.rules.gentleStart && state.turn <= 2 * n;
      const ignored: [number, number][] = [];
      let dice: Dice;
      for (let k = 0; ; k++) {
        const white: [number, number] = (k === 0 && state.forcedDice) || [randInt(rng, 1, 6), randInt(rng, 1, 6)];
        dice = { white, total: white[0] + white[1] };
        for (const m of mods(state)) if (m.dice) dice = m.dice(state, dice, rng);
        if (!gentle || dice.total !== 7 || k >= 50) break;
        ignored.push(white);
      }
      return ok({ type: 'rolled', seat: me, dice, gains: production(state, dice.total), ...(ignored.length ? { ignored } : {}) });
    }
    case 'endTurn': {
      const bad = needFree();
      if (bad) return fail(bad);
      return ok(turnEndedEvent(state, me));
    }

    // ---- robber ----
    case 'discard': {
      const pr = mine('discard');
      if (!pr) return fail('Nothing to discard');
      const cards = cleanHand(state, cmd.cards);
      if (!cards || handTotal(cards) !== pr.count) return fail(`Discard exactly ${pr.count} cards`);
      if (!canAfford(p.hand, cards)) return fail("You don't have those cards");
      return ok({ type: 'discarded', seat: me, cards });
    }
    case 'moveRobber': {
      if (!mine('moveRobber')) return fail('You cannot move the robber now');
      if (state.pending.some((x) => x.kind === 'discard')) return fail('Waiting for discards');
      if (!state.board.hexes.some((h) => h.id === cmd.hex)) return fail('No such hex');
      if (cmd.hex === state.board.robber) return fail('The robber must move to a different hex');
      if (state.board.hexes.find((h) => h.id === cmd.hex)!.terrain === SEA) return fail('The robber stays on land');
      return ok({ type: 'robberMoved', seat: me, hex: cmd.hex, victims: robberVictims(state, cmd.hex, me) });
    }
    case 'steal': {
      const pr = mine('steal');
      if (!pr) return fail('Nobody to steal from');
      if (!pr.victims.includes(cmd.victim)) return fail("You can't steal from that player");
      if (handTotal(state.players[cmd.victim].hand) === 0) return ok({ type: 'promptCleared', seat: me, kind: 'steal' });
      // A card the thief may not hold (oil past its cap) stays with the victim; if that is all they have, nothing is taken.
      const takeable = Object.fromEntries(Object.entries(state.players[cmd.victim].hand).filter(([k, c]) => c > 0 && !(holdCap(state, me, k) !== null && p.hand[k] >= holdCap(state, me, k)!)));
      if (handTotal(takeable) === 0) return ok({ type: 'promptCleared', seat: me, kind: 'steal' });
      return ok({ type: 'stolen', seat: me, victim: cmd.victim, card: pick<Resource>(rng, takeable) });
    }

    // ---- building ----
    case 'placeRoad': {
      const free = mine('roadBuilding') !== undefined;
      if (!free) {
        const bad = needFree();
        if (bad) return fail(bad);
        if (!canAfford(p.hand, costOf(state, me, 'road'))) return fail("You can't afford a road");
      }
      if (pieceCount(state, me).road >= limits(state).road) return fail('No roads left');
      if (!legalRoadSpots(state, me).includes(cmd.edge)) return fail("You can't build a road there");
      return ok({ type: 'roadBuilt', seat: me, edge: cmd.edge, free });
    }
    case 'placeSettlement': {
      const bad = needFree();
      if (bad) return fail(bad);
      if (!canAfford(p.hand, costOf(state, me, 'settlement'))) return fail("You can't afford a settlement");
      if (pieceCount(state, me).settlement >= limits(state).settlement) return fail('No settlements left');
      if (!legalSettlementSpots(state, me).includes(cmd.vertex)) return fail("You can't build a settlement there");
      return ok({ type: 'settlementBuilt', seat: me, vertex: cmd.vertex, free: false });
    }
    case 'placeCity': {
      const bad = needFree();
      if (bad) return fail(bad);
      if (!canAfford(p.hand, costOf(state, me, 'city'))) return fail("You can't afford a city");
      if (pieceCount(state, me).city >= limits(state).city) return fail('No cities left');
      if (!legalCitySpots(state, me).includes(cmd.vertex)) return fail('Cities replace your own settlements');
      return ok({ type: 'cityBuilt', seat: me, vertex: cmd.vertex });
    }
    case 'buyDevCard': {
      const bad = needFree();
      if (bad) return fail(bad);
      if (!canAfford(p.hand, costOf(state, me, 'devCard'))) return fail("You can't afford a development card");
      if (DEV_CARDS.every((c) => state.devDeck[c] === 0)) return fail('The development deck is empty');
      return ok({ type: 'devBought', seat: me, card: pick<DevCard>(rng, state.devDeck) });
    }

    // ---- development cards ----
    case 'playKnight':
    case 'playRoadBuilding':
    case 'playYearOfPlenty':
    case 'playMonopoly': {
      const card: DevCard =
        cmd.type === 'playKnight' ? 'knight'
        : cmd.type === 'playRoadBuilding' ? 'roadBuilding'
        : cmd.type === 'playYearOfPlenty' ? 'yearOfPlenty'
        : 'monopoly';
      if (busy) return fail('Finish the current prompt first');
      if (state.devPlayedThisTurn) return fail('Only one development card per turn');
      if (devPlayable(state, me, card) < 1) {
        return fail(p.dev[card] > 0 ? "You can't play a card you bought this turn" : "You don't have that card");
      }
      if (cmd.type === 'playRoadBuilding' && pieceCount(state, me).road >= limits(state).road) return fail('No roads left');
      if (cmd.type === 'playYearOfPlenty') {
        const choose = Math.min(2, handTotal(state.bank));
        if (choose === 0) return fail('The bank is empty');
        const picks = cmd.resources ?? [];
        if (picks.length !== choose || !picks.every(isResource)) return fail(`Choose ${choose} resource(s)`);
        const want: Hand = {};
        for (const r of picks) want[r] = (want[r] ?? 0) + 1;
        if (Object.entries(want).some(([r, k]) => k > state.bank[r])) return fail("The bank doesn't have that");
        return ok({ type: 'devPlayed', seat: me, card, resources: picks });
      }
      if (cmd.type === 'playMonopoly') {
        const cap = holdCap(state, me, cmd.resource);
        if (!isResource(cmd.resource) && cap === null) return fail('Unknown resource');
        const taken: Record<number, number> = {};
        // Next player first, clockwise; a capped card (oil) is taken from each player in turn until the cap is reached.
        let room = cap === null ? Infinity : cap - p.hand[cmd.resource];
        for (let i = 1; i < n && room > 0; i++) {
          const o = state.players[(me + i) % n];
          const k = Math.min(o.hand[cmd.resource] ?? 0, room);
          if (k > 0) taken[o.seat] = k;
          room -= k;
        }
        return ok({ type: 'devPlayed', seat: me, card, resource: cmd.resource, taken });
      }
      return ok({ type: 'devPlayed', seat: me, card });
    }

    // ---- bank trade ----
    case 'bankTrade': {
      const bad = needFree();
      if (bad) return fail(bad);
      const kinds = cardKinds(state);
      if (!kinds.includes(cmd.give) || !kinds.includes(cmd.get) || cmd.give === cmd.get) return fail('Pick two different resources');
      const ratio = tradeRatio(state, me, cmd.give);
      if (p.hand[cmd.give] < ratio) return fail(`You need ${ratio} ${cmd.give} for that`);
      if (state.bank[cmd.get] < 1) return fail(`The bank is out of ${cmd.get}`);
      return ok({ type: 'bankTraded', seat: me, give: cmd.give, get: cmd.get, ratio });
    }

    // ---- player trades ----
    case 'offerTrade': {
      const bad = needFree();
      if (bad) return fail(bad);
      const give = cleanHand(state, cmd.give, true);
      const want = cleanHand(state, cmd.want, true);
      if (!give || !want || handTotal(give) === 0 || handTotal(want) === 0) return fail('A trade needs something on both sides');
      if (Object.keys(give).some((r) => want[r])) return fail("Don't trade a resource for itself");
      if (!canPay(state, me, give)) return fail("You don't have those cards");
      let to: number[];
      if (cmd.counterOf !== undefined) {
        const orig = state.offers.find((o) => o.id === cmd.counterOf);
        if (!orig || !orig.to.includes(me)) return fail('No such offer to counter');
        to = [orig.from];
      } else {
        to = cmd.to ?? state.players.filter((o) => o.seat !== me).map((o) => o.seat);
        if (!to.length || new Set(to).size !== to.length || to.some((t) => !Number.isInteger(t) || t === me || !state.players[t])) return fail('Bad trade partners');
        if (me !== state.current && !state.rules.tradeBetweenNonCurrent && !(to.length === 1 && to[0] === state.current)) {
          return fail('Only the current player can trade with others');
        }
      }
      const offer: TradeOffer = { id: state.nextOffer, from: me, to, give, want, responses: {}, ...(cmd.counterOf !== undefined ? { counterOf: cmd.counterOf } : {}) };
      return ok({ type: 'tradeOffered', offer, ...(cmd.counterOf !== undefined ? { counterOf: cmd.counterOf } : {}) });
    }
    case 'respondTrade': {
      const bad = needFree();
      if (bad) return fail(bad);
      const offer = state.offers.find((o) => o.id === cmd.offerId);
      if (!offer || !offer.to.includes(me)) return fail('No such offer');
      if (cmd.response !== 'accept' && cmd.response !== 'decline') return fail('Accept or decline');
      if (cmd.response === 'accept' && !canPay(state, me, offer.want)) return fail("You can't afford that trade");
      return ok({ type: 'tradeResponded', offerId: offer.id, seat: me, response: cmd.response });
    }
    case 'confirmTrade': {
      const bad = needFree();
      if (bad) return fail(bad);
      const offer = state.offers.find((o) => o.id === cmd.offerId);
      if (!offer || offer.from !== me) return fail('No such offer of yours');
      if (offer.responses[cmd.with] !== 'accept') return fail("That player hasn't accepted");
      if (!canPay(state, me, offer.give)) return fail('You no longer have those cards');
      if (!canPay(state, cmd.with, offer.want)) return fail('They can no longer afford that');
      return ok({ type: 'tradeCompleted', offerId: offer.id, from: me, with: cmd.with, give: offer.give, want: offer.want });
    }
    case 'cancelTrade': {
      const offer = state.offers.find((o) => o.id === cmd.offerId);
      if (!offer || offer.from !== me) return fail('No such offer of yours');
      return ok({ type: 'tradeCancelled', offerId: offer.id });
    }
    default:
      return fail(`Unknown command ${(cmd as { type: string }).type}`);
  }
}

/** A plain-English reason a rule value is refused (out of range, wrong kind), or null if it is fine. */
export function optionProblem(spec: NonNullable<RulesModule['options']>[string], v: unknown): string | null {
  if (typeof v !== typeof spec.default) return `"${spec.label}" needs ${typeof spec.default === 'number' ? 'a number' : 'on or off'}.`;
  if (typeof v === 'number') {
    if (!Number.isInteger(v)) return `"${spec.label}" must be a whole number.`;
    if (v < (spec.min ?? -Infinity) || v > (spec.max ?? Infinity)) return `"${spec.label}" must be between ${spec.min} and ${spec.max}.`;
  }
  return null;
}

/** Keep only known house rules. Throws a player-readable message if a value is out of range or the wrong kind. Options are merged with the current ones. */
function sanitizeRules(input: Partial<HouseRules>, state?: GameState): Partial<HouseRules> {
  const out: Partial<HouseRules> = {};
  if (input.modules !== undefined || input.scenario !== undefined) throw new Error('Rule sets and the board are fixed once the game starts');
  if (input.options !== undefined) {
    if (!state) throw new Error('Bad house rule value');
    const known = optionSpecs(mods(state));
    if (typeof input.options !== 'object' || input.options === null) throw new Error('Bad house rule value');
    const o: Record<string, boolean | number> = { ...state.rules.options };
    let changed = false;
    for (const [k, v] of Object.entries(input.options)) {
      const spec = known[k];
      if (!spec) throw new Error('Unknown rule ' + k);
      const bad = optionProblem(spec, v);
      if (bad) throw new Error(bad);
      const was = o[k] ?? (k.startsWith('base.') ? baseOpt(state, k.slice(5)) : optionDefault(state.rules, k));
      if (was === v) continue;
      if (spec.lock) throw new Error(`"${spec.label}" can only be changed before the game starts.`);
      const piece = ({ 'base.limitRoad': 'road', 'base.limitSettlement': 'settlement', 'base.limitCity': 'city' } as const)[k as 'base.limitRoad'];
      if (piece && state.players.some((p) => pieceCount(state, p.seat)[piece] > (v as number))) throw new Error(`"${spec.label}" cannot go below what a player already has on the board.`);
      o[k] = v;
      changed = true;
    }
    if (changed) out.options = o;
  }
  const num = (k: 'victoryPoints' | 'discardLimit' | 'bankRatio', lo: number, hi: number) => {
    const v = input[k];
    if (v === undefined) return true;
    if (typeof v !== 'number' || !Number.isFinite(v)) return false;
    out[k] = Math.min(hi, Math.max(lo, Math.round(v)));
    return true;
  };
  const flag = (k: 'friendlyRobber' | 'balancedSixEight' | 'tradeBetweenNonCurrent' | 'turnOrderRoll' | 'orderReroll' | 'gentleStart' | 'specialBuild' | 'pairedPlayers' | 'classicHarbors56' | 'sbpClassic') => {
    const v = input[k];
    if (v === undefined) return true;
    if (typeof v !== 'boolean') return false;
    out[k] = v;
    return true;
  };
  const ok = num('victoryPoints', state ? 3 : 2, 30) && num('discardLimit', 2, 30) && num('bankRatio', 2, 6)
    && flag('friendlyRobber') && flag('balancedSixEight') && flag('tradeBetweenNonCurrent') && flag('turnOrderRoll') && flag('orderReroll') && flag('gentleStart') && flag('specialBuild') && flag('pairedPlayers') && flag('classicHarbors56') && flag('sbpClassic');
  if (!ok) throw new Error('Bad house rule value');
  return out;
}

function decideAdmin(state: GameState, command: AdminCommand): DecideResult {
  switch (command.type) {
    case 'admin.forceDice':
      return { ok: true, events: [{ type: 'admin.diceForced', dice: command.dice }] };
    case 'admin.setHand': {
      if (!state.players[command.seat]) return { ok: false, error: 'No such seat' };
      if (!cleanHand(state, command.hand)) return { ok: false, error: 'Hands hold whole numbers of known resources' };
      for (const r of cardKinds(state)) {
        const want = command.hand[r] ?? state.players[command.seat].hand[r];
        const delta = want - state.players[command.seat].hand[r];
        if (want < 0 || delta > state.bank[r]) return { ok: false, error: `Bank can't cover ${r}` };
      }
      return { ok: true, events: [{ type: 'admin.handSet', seat: command.seat, hand: command.hand }] };
    }
    case 'admin.setRules': {
      let rules: Partial<HouseRules>;
      try { rules = sanitizeRules(command.rules, state); } catch (e) { return { ok: false, error: (e as Error).message }; }
      return Object.keys(rules).length ? { ok: true, events: [{ type: 'admin.rulesSet', rules }] } : { ok: false, error: 'Nothing to change' };
    }
    case 'admin.setCurrent':
      if (!state.players[command.seat]) return { ok: false, error: 'No such seat' };
      if (state.phase === 'setup') return { ok: false, error: "Can't change turns during setup" };
      if (state.pending.some((x) => x.kind !== 'discard')) return { ok: false, error: 'Resolve or clear the open prompt first' };
      return { ok: true, events: [{ type: 'admin.currentSet', seat: command.seat }] };
    case 'admin.clearPending':
      return { ok: true, events: [{ type: 'admin.pendingCleared' }] };
  }
}

/**
 * Resources each seat receives for a roll. Bank-shortage rule: if the bank
 * can't pay everyone owed a resource, nobody gets it unless only one seat is owed.
 */
export function production(state: GameState, total: number): Record<number, Hand> {
  const owed: Record<number, Hand> = {};
  if (total === 7) return owed;
  for (const hex of state.board.hexes) {
    if (hex.number !== total || hex.id === state.board.robber) continue;
    const res = TERRAIN_RESOURCE[hex.terrain];
    if (!res) continue;
    for (const [vid, v] of Object.entries(state.board.vertices)) {
      if (!v.hexes.includes(hex.id)) continue;
      const b = state.buildings[vid];
      if (!b) continue;
      const hand = (owed[b.owner] ??= {});
      hand[res] = (hand[res] ?? 0) + (b.kind === 'city' ? 2 : 1);
    }
  }
  for (const m of mods(state)) m.production?.(state, total, owed);
  for (const res of cardKinds(state)) {
    const seats = Object.keys(owed).filter((s) => owed[+s][res]);
    const need = seats.reduce((a, s) => a + owed[+s][res], 0);
    if (need <= state.bank[res]) continue;
    for (const s of seats) {
      owed[+s][res] = seats.length === 1 ? state.bank[res] : 0;
    }
  }
  return owed;
}

// ---- apply ------------------------------------------------------------------

/** Move `hand` from one pile of cards to another. */
function move(from: Hand, to: Hand, hand: Hand): void {
  for (const [r, n] of Object.entries(hand)) {
    from[r] -= n;
    to[r] += n;
  }
}

function dropPending(s: GameState, pred: (p: Pending) => boolean): void {
  const i = s.pending.findIndex(pred);
  if (i >= 0) s.pending.splice(i, 1);
}

export function apply(state: GameState | null, event: GameEvent): GameState {
  if (event.type === 'gameCreated') {
    const totals = cardTotals(event.rules, event.players.length);
    const s: GameState = {
      phase: 'setup',
      rules: { ...event.rules },
      board: structuredClone(event.board),
      players: event.players.map((p) => ({ ...p, hand: Object.fromEntries(Object.keys(totals).map((k) => [k, 0])), dev: emptyDev(), devNew: emptyDev(), played: emptyDev() })),
      bank: totals,
      devDeck: startDeck(event.rules, event.players.length),
      current: 0,
      turn: 0,
      dice: null,
      hasRolled: false,
      forcedDice: null,
      buildings: {},
      roads: {},
      seq: 1,
      setup: { step: 0, vertex: null },
      ...(event.rules.turnOrderRoll ? { orderRoll: freshOrderRoll(event.players.length, 1) } : {}),
      pending: [],
      devPlayedThisTurn: false,
      longestRoad: null,
      largestArmy: null,
      offers: [],
      nextOffer: 1,
      winner: null,
      ext: {},
    };
    for (const m of activeModules(s.rules)) m.init?.(s);
    return s;
  }
  if (!state) throw new Error(`Event ${event.type} before gameCreated`);
  // Copy-on-write: the board's static geometry is shared between states; a
  // reducer that changes the board must replace `s.board` itself.
  const s: GameState = {
    ...state,
    rules: { ...state.rules },
    players: state.players.map((p) => ({ ...p, hand: { ...p.hand }, dev: { ...p.dev }, devNew: { ...p.devNew }, played: { ...p.played } })),
    bank: { ...state.bank },
    devDeck: { ...state.devDeck },
    ...(state.rollCounts ? { rollCounts: { ...state.rollCounts } } : {}),
    buildings: { ...state.buildings },
    roads: { ...state.roads },
    pending: state.pending.map((x) => ({ ...x })),
    offers: state.offers.map((o) => ({ ...o, responses: { ...o.responses } })),
    setup: state.setup ? { ...state.setup } : null,
    ...(state.orderRoll ? { orderRoll: { ...state.orderRoll, todo: [...state.orderRoll.todo], rolls: { ...state.orderRoll.rolls }, groups: state.orderRoll.groups.map((g) => [...g]), done: [...state.orderRoll.done], ...(state.orderRoll.tb ? { tb: { ...state.orderRoll.tb } } : {}) } } : {}),
    seq: state.seq + 1,
    // ponytail: deep-copies all module state per event (plain-JSON copy, ~5x faster than
    // structuredClone); per-module copy-on-write if long replays get slow again
    ext: Object.keys(state.ext).length ? copyPlain(state.ext) : {},
  };
  if (event.type.includes('.') && !event.type.startsWith('admin.')) ownerOf(s, event.type)?.apply?.(s, event);
  else baseApply(s, event as BaseEvent);
  for (const m of mods(s)) m.after?.(s, event);
  return s;
}

/** Deep copy of plain JSON data (module state holds only objects, arrays and primitives). */
function copyPlain<T>(v: T): T {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(copyPlain) as T;
  const out: Record<string, unknown> = {};
  for (const k in v) out[k] = copyPlain((v as Record<string, unknown>)[k]);
  return out as T;
}

function freshOrderRoll(n: number, round: number): OrderRoll {
  const all = Array.from({ length: n }, (_, i) => i);
  return { todo: all, rolls: {}, groups: [all], done: [], round, fin: false };
}

/**
 * One roll for turn order. When the round is complete, sort the group by total. Ties are settled by the
 * tie-breaker drawn with each roll, so one roll each sets the order; old games (no tie-breaker) roll again.
 */
function applyOrderRolled(s: GameState, seat: number, dice: [number, number], tb?: number): void {
  const r = s.orderRoll!;
  r.rolls[seat] = dice;
  if (tb !== undefined) r.tb = { ...r.tb, [seat]: tb };
  r.todo = r.todo.filter((x) => x !== seat);
  if (r.todo.length === 0) {
    const total = (x: number) => r.rolls[x][0] + r.rolls[x][1];
    const tbOf = (x: number) => r.tb?.[x];
    if (r.groups[0].every((x) => tbOf(x) !== undefined)) {
      const sorted = [...r.groups[0]].sort((a, b) => total(b) - total(a) || tbOf(b)! - tbOf(a)! || a - b);
      r.groups = [...sorted.map((x) => [x]), ...r.groups.slice(1)];
    }
    const byTotal = new Map<number, number[]>();
    for (const x of r.groups[0]) byTotal.set(total(x), [...(byTotal.get(total(x)) ?? []), x]);
    const subs = [...byTotal].sort((a, b) => b[0] - a[0]).map(([, g]) => g);
    r.groups = [...subs, ...r.groups.slice(1)];
    while (r.groups.length && r.groups[0].length === 1) r.done.push(r.groups.shift()![0]);
    if (r.groups.length) {
      r.todo = [...r.groups[0]];
      r.round++;
    } else {
      r.fin = true;
      s.order = [...r.done];
    }
  }
  s.current = r.fin ? s.order![0] : r.todo[0];
}

function baseApply(s: GameState, event: BaseEvent): void {
  switch (event.type) {
    case 'orderRolled':
      applyOrderRolled(s, event.seat, event.dice, event.tb);
      break;
    case 'orderRerolled':
      s.orderRoll = freshOrderRoll(s.players.length, s.orderRoll!.round + 1);
      delete s.order;
      s.current = 0;
      break;
    case 'rolled': {
      s.dice = event.dice;
      s.rollCounts = { ...s.rollCounts, [event.dice.total]: (s.rollCounts?.[event.dice.total] ?? 0) + 1 };
      s.hasRolled = true;
      s.forcedDice = null;
      for (const [seat, gains] of Object.entries(event.gains)) move(s.bank, s.players[+seat].hand, gains);
      if (event.dice.total === 7) {
        for (const p of s.players) {
          const total = handTotal(p.hand);
          if (total > discardLimit(s, p.seat)) s.pending.push({ kind: 'discard', seat: p.seat, count: Math.floor(total / 2) });
        }
        s.pending.push({ kind: 'moveRobber', seat: event.seat });
      }
      break;
    }
    case 'turnEnded': {
      // Cards bought in a Special Building slot become playable on that player's next turn, so only the builder's are cleared.
      if (event.sbp || s.sbp) s.players[event.seat].devNew = emptyDev();
      else for (const p of s.players) p.devNew = emptyDev();
      s.current = event.next;
      if (event.sbp) {
        s.sbp = { then: event.sbp.then, left: [...event.sbp.left], ...(event.sbp.paired ? { paired: true } : {}) };
        s.hasRolled = true; // a builder needs no roll
      } else {
        delete s.sbp;
        s.turn++;
        s.hasRolled = false;
      }
      s.dice = null;
      s.devPlayedThisTurn = false;
      s.offers = [];
      break;
    }
    case 'settlementBuilt': {
      const p = s.players[event.seat];
      s.buildings[event.vertex] = { kind: 'settlement', owner: event.seat };
      if (!event.free) move(p.hand, s.bank, costOf(s, event.seat, 'settlement'));
      if (event.gains) move(s.bank, p.hand, event.gains);
      if (s.setup) s.setup.vertex = event.vertex;
      refreshLongestRoad(s); // a settlement can cut an opponent's road
      break;
    }
    case 'roadBuilt': {
      s.roads[event.edge] = event.seat;
      if (!event.free) move(s.players[event.seat].hand, s.bank, costOf(s, event.seat, 'road'));
      if (s.setup) advanceSetup(s);
      else if (event.free) useFreeRoad(s, event.seat);
      refreshLongestRoad(s);
      break;
    }
    case 'cityBuilt':
      s.buildings[event.vertex] = { kind: 'city', owner: event.seat };
      move(s.players[event.seat].hand, s.bank, costOf(s, event.seat, 'city'));
      break;
    case 'devBought': {
      const p = s.players[event.seat];
      move(p.hand, s.bank, costOf(s, event.seat, 'devCard'));
      s.devDeck[event.card]--;
      p.dev[event.card]++;
      p.devNew[event.card]++;
      break;
    }
    case 'devPlayed': {
      const p = s.players[event.seat];
      p.dev[event.card]--;
      p.played[event.card]++;
      s.devPlayedThisTurn = true;
      if (event.card === 'knight') {
        s.pending.push({ kind: 'moveRobber', seat: event.seat });
        const la = s.largestArmy;
        if (p.played.knight >= baseOpt(s, 'largestArmy') && la !== event.seat && (la === null || p.played.knight > s.players[la].played.knight)) {
          s.largestArmy = event.seat;
        }
      } else if (event.card === 'roadBuilding') {
        const left = Math.min(2, limits(s).road - pieceCount(s, event.seat).road);
        if (left > 0) s.pending.push({ kind: 'roadBuilding', seat: event.seat, left });
      } else if (event.card === 'yearOfPlenty') {
        for (const r of event.resources ?? []) {
          p.hand[r]++;
          s.bank[r]--;
        }
      } else if (event.card === 'monopoly') {
        for (const [seat, k] of Object.entries(event.taken ?? {})) {
          s.players[+seat].hand[event.resource!] -= k;
          p.hand[event.resource!] += k;
        }
      }
      break;
    }
    case 'discarded':
      move(s.players[event.seat].hand, s.bank, event.cards);
      dropPending(s, (x) => x.kind === 'discard' && x.seat === event.seat);
      break;
    case 'robberMoved':
      s.board = { ...s.board, robber: event.hex };
      dropPending(s, (x) => x.kind === 'moveRobber' && x.seat === event.seat);
      if (event.victims.length) s.pending.push({ kind: 'steal', seat: event.seat, victims: event.victims });
      break;
    case 'stolen':
      s.players[event.victim].hand[event.card]--;
      s.players[event.seat].hand[event.card]++;
      dropPending(s, (x) => x.kind === 'steal' && x.seat === event.seat);
      break;
    case 'promptCleared':
      dropPending(s, (x) => x.kind === event.kind && x.seat === event.seat);
      break;
    case 'bankTraded': {
      const p = s.players[event.seat];
      p.hand[event.give] -= event.ratio;
      s.bank[event.give] += event.ratio;
      p.hand[event.get]++;
      s.bank[event.get]--;
      break;
    }
    case 'tradeOffered': {
      const o = event.offer;
      // A new offer replaces your old one of the same kind; a counter never deletes your own broadcast offer.
      s.offers = s.offers.filter((x) => x.from !== o.from || (x.counterOf === undefined) !== (o.counterOf === undefined));
      if (event.counterOf !== undefined) {
        const orig = s.offers.find((x) => x.id === event.counterOf);
        if (orig) orig.responses[o.from] = 'decline';
      }
      s.offers.push({ ...o, responses: { ...o.responses } });
      s.nextOffer = Math.max(s.nextOffer, o.id + 1);
      break;
    }
    case 'tradeResponded': {
      const o = s.offers.find((x) => x.id === event.offerId);
      if (o) o.responses[event.seat] = event.response;
      break;
    }
    case 'tradeCancelled':
      s.offers = s.offers.filter((x) => x.id !== event.offerId);
      break;
    case 'tradeCompleted':
      {
        // RIV-18: "gold" in an offer is coins, not a card.
        const { gold: giveGold = 0, ...give } = event.give;
        const { gold: wantGold = 0, ...want } = event.want;
        move(s.players[event.from].hand, s.players[event.with].hand, give);
        move(s.players[event.with].hand, s.players[event.from].hand, want);
        if (giveGold || wantGold) {
          addCoins(s, event.from, wantGold - giveGold);
          addCoins(s, event.with, giveGold - wantGold);
        }
      }
      s.offers = s.offers.filter((x) => x.from !== event.from);
      break;
    case 'won':
      s.phase = 'over';
      s.winner = event.seat;
      break;
    case 'admin.diceForced':
      s.forcedDice = event.dice;
      break;
    case 'admin.handSet': {
      const hand = s.players[event.seat].hand;
      for (const [res, n] of Object.entries(event.hand)) {
        s.bank[res] -= n - hand[res];
        hand[res] = n;
      }
      // A hand edited below an open discard prompt lowers that prompt (a 0-card discard closes it).
      const total = handTotal(hand);
      for (const pr of s.pending) if (pr.kind === 'discard' && pr.seat === event.seat) pr.count = Math.min(pr.count, total);
      dropPending(s, (x) => x.kind === 'discard' && x.seat === event.seat && x.count === 0);
      break;
    }
    case 'admin.rulesSet':
      s.rules = { ...s.rules, ...event.rules };
      break;
    case 'admin.currentSet':
      delete s.sbp;
      s.current = event.seat;
      s.hasRolled = false;
      s.dice = null;
      s.devPlayedThisTurn = false;
      s.offers = [];
      break;
    case 'admin.pendingCleared':
      s.pending = [];
      break;
    case 'gameCreated':
      break;
  }
}

export function replay(events: GameEvent[]): GameState | null {
  let state: GameState | null = null;
  for (const e of events) state = apply(state, e);
  return state;
}

// ---- legal commands (bots, UI hints) ----------------------------------------

/** A few ways to shed `count` cards: most-plentiful first, least first, fixed order. */
function discardOptions(hand: Hand, count: number, kinds: string[]): Hand[] {
  const take = (order: string[]) => {
    const left = { ...hand };
    const cards: Hand = {};
    for (let need = count; need > 0; ) {
      const before = need;
      for (const r of order) {
        if (need > 0 && left[r] > 0) {
          left[r]--;
          cards[r] = (cards[r] ?? 0) + 1;
          need--;
        }
      }
      if (need === before) break; // nothing left to take in these kinds: never spin forever
    }
    return cards;
  };
  const byCount = [...kinds].sort((a, b) => hand[b] - hand[a]);
  const out: Hand[] = [];
  for (const order of [byCount, [...byCount].reverse(), [...kinds]]) {
    const c = take(order);
    if (!out.some((o) => JSON.stringify(o) === JSON.stringify(c))) out.push(c);
  }
  return out;
}

/**
 * Non-trade commands `seat` could legally issue right now, plus every bank trade
 * and a few representative discards. Player trades are free-form and not listed.
 * Every entry passes decide() (the sim asserts this).
 */
export function legalCommands(state: GameState, seat: number): Command[] {
  if (state.phase === 'over' || !state.players[seat]) return [];
  const out = baseLegal(state, seat);
  const ms = mods(state);
  for (const m of ms) if (m.legal) out.push(...m.legal(state, seat));
  return ms.length || state.sbp ? out.filter((c) => !guardError(state, seat, c)) : out;
}

function baseLegal(state: GameState, seat: number): Command[] {
  const p = state.players[seat];
  const out: Command[] = [];
  const dsc = state.pending.find((x) => x.kind === 'discard' && x.seat === seat);
  if (dsc?.kind === 'discard') for (const cards of discardOptions(p.hand, dsc.count, cardKinds(state))) out.push({ type: 'discard', cards });
  if (seat !== state.current) return out;

  if (state.phase === 'setup') {
    if (state.orderRoll && !state.orderRoll.fin) return [{ type: 'rollOrder' }];
    if (state.setup!.vertex) for (const edge of legalRoadSpots(state, seat)) out.push({ type: 'placeRoad', edge });
    else for (const vertex of legalSettlementSpots(state, seat)) out.push({ type: 'placeSettlement', vertex });
    return out;
  }

  if (state.pending.some((x) => x.kind === 'discard')) return out;
  const top = state.pending.find((x) => x.seat === seat);
  if (top?.kind === 'moveRobber') {
    for (const h of state.board.hexes) if (h.id !== state.board.robber && h.terrain !== SEA) out.push({ type: 'moveRobber', hex: h.id });
    return out;
  }
  if (top?.kind === 'steal') {
    for (const victim of top.victims) out.push({ type: 'steal', victim });
    return out;
  }
  if (top?.kind === 'roadBuilding') {
    for (const edge of legalRoadSpots(state, seat)) out.push({ type: 'placeRoad', edge });
    return out;
  }
  if (state.pending.length) return out;

  const dev = (c: DevCard) => devPlayable(state, seat, c) > 0 && !state.devPlayedThisTurn;
  const devPlays = () => {
    if (dev('knight')) out.push({ type: 'playKnight' });
    if (dev('roadBuilding') && pieceCount(state, seat).road < limits(state).road) out.push({ type: 'playRoadBuilding' });
    if (dev('yearOfPlenty') && handTotal(state.bank) > 0) {
      const avail = RESOURCES.filter((r) => state.bank[r] > 0);
      if (handTotal(state.bank) === 1) for (const a of avail) out.push({ type: 'playYearOfPlenty', resources: [a] });
      else for (const a of avail) for (const b of avail) if (a <= b && (a !== b || state.bank[a] >= 2)) out.push({ type: 'playYearOfPlenty', resources: [a, b] });
    }
    if (dev('monopoly')) for (const resource of [...RESOURCES, ...cardKinds(state).filter((k) => holdCap(state, seat, k) !== null)]) out.push({ type: 'playMonopoly', resource: resource as Resource });
  };
  if (!state.hasRolled) {
    out.push({ type: 'roll' });
    devPlays();
    return out;
  }
  const afford = (k: keyof typeof COSTS) => canAfford(p.hand, costOf(state, seat, k));
  if (afford('road')) for (const edge of legalRoadSpots(state, seat)) out.push({ type: 'placeRoad', edge });
  if (afford('settlement')) for (const vertex of legalSettlementSpots(state, seat)) out.push({ type: 'placeSettlement', vertex });
  if (afford('city')) for (const vertex of legalCitySpots(state, seat)) out.push({ type: 'placeCity', vertex });
  if (afford('devCard') && DEV_CARDS.some((c) => state.devDeck[c] > 0)) out.push({ type: 'buyDevCard' });
  devPlays();
  const kinds = cardKinds(state);
  for (const give of kinds) {
    if (p.hand[give] < tradeRatio(state, seat, give)) continue;
    for (const get of kinds) if (get !== give && state.bank[get] > 0) out.push({ type: 'bankTrade', give, get });
  }
  out.push({ type: 'endTurn' });
  return out;
}

// ---- describe (log lines) ---------------------------------------------------

function handText(hand: Hand): string {
  return Object.entries(hand)
    .filter(([, n]) => n)
    .map(([r, n]) => `${n} ${r}`)
    .join(', ');
}

const CARD_NAMES: Record<DevCard, string> = {
  knight: 'a Knight',
  vp: 'a Victory Point card',
  roadBuilding: 'Road Building',
  yearOfPlenty: 'Year of Plenty',
  monopoly: 'Monopoly',
};

/** One plain-English log line. `before` is the state the event was applied to. */
export function describe(event: GameEvent, before: GameState | null): string {
  if (event.type.includes('.') && !event.type.startsWith('admin.')) {
    const m = before ? ownerOf(before, event.type) : undefined;
    return m?.describe?.(event, before) ?? event.type;
  }
  return baseDescribe(event as BaseEvent, before);
}

function baseDescribe(event: BaseEvent, before: GameState | null): string {
  const name = (seat: number) => before?.players[seat]?.name ?? `Seat ${seat + 1}`;
  switch (event.type) {
    case 'gameCreated':
      return `Game started with ${event.players.map((p) => p.name).join(', ')}`;
    case 'orderRolled':
      return `${name(event.seat)} rolled ${event.dice[0] + event.dice[1]} for turn order`;
    case 'orderRerolled':
      return `${name(event.seat)} asked for a new turn-order roll`;
    case 'rolled': {
      const gains = Object.entries(event.gains)
        .map(([s, h]) => [s, handText(h)] as const)
        .filter(([, t]) => t)
        .map(([s, t]) => `${name(+s)} +${t}`);
      const skipped = event.ignored?.length ? `${event.ignored.map((d) => `${d[0] + d[1]}`).join(', ')} (a 7: skipped), then ` : '';
      const tail = event.dice.total === 7 ? ' — robber!' : gains.length ? ` — ${gains.join('; ')}` : ' — no production';
      return `${name(event.seat)} rolled ${skipped}${event.dice.total}${tail}`;
    }
    case 'turnEnded':
      if (before?.sbp) return `${name(event.seat)} finished building`;
      return `${name(event.seat)} ended their turn${event.sbp ? '. Special Building Phase: the others may build or buy' : ''}`;
    case 'settlementBuilt':
      return `${name(event.seat)} built a settlement${event.gains && handText(event.gains) ? ` and received ${handText(event.gains)}` : ''}`;
    case 'roadBuilt':
      return `${name(event.seat)} built a road`;
    case 'cityBuilt':
      return `${name(event.seat)} built a city`;
    case 'devBought':
      return `${name(event.seat)} bought a development card`;
    case 'devPlayed': {
      const extra =
        event.card === 'yearOfPlenty' ? ` and took ${(event.resources ?? []).join(' + ')}`
        : event.card === 'monopoly' ? ` on ${event.resource} and took ${Object.values(event.taken ?? {}).reduce((a, b) => a + b, 0)}`
        : '';
      return `${name(event.seat)} played ${CARD_NAMES[event.card]}${extra}`;
    }
    case 'discarded':
      return `${name(event.seat)} discarded ${handText(event.cards)}`;
    case 'robberMoved':
      return `${name(event.seat)} moved the robber`;
    case 'stolen':
      return `${name(event.seat)} stole a card from ${name(event.victim)}`;
    case 'promptCleared':
      return `${name(event.seat)} has no more roads to place`;
    case 'bankTraded':
      return `${name(event.seat)} traded ${event.ratio} ${event.give} for 1 ${event.get} with the bank`;
    case 'tradeOffered':
      return `${name(event.offer.from)} offered ${handText(event.offer.give)} for ${handText(event.offer.want)}${event.counterOf !== undefined ? ' (counter)' : ''}`;
    case 'tradeResponded':
      return `${name(event.seat)} ${event.response === 'accept' ? 'accepted' : 'declined'} a trade`;
    case 'tradeCancelled':
      return 'A trade offer was withdrawn';
    case 'tradeCompleted':
      return `${name(event.from)} traded ${handText(event.give)} to ${name(event.with)} for ${handText(event.want)}`;
    case 'won':
      return `${name(event.seat)} won the game!`;
    case 'admin.diceForced':
      return event.dice ? `Admin set the next roll to ${event.dice[0] + event.dice[1]}` : 'Admin cleared the forced roll';
    case 'admin.handSet':
      return `Admin set ${name(event.seat)}'s hand to ${handText(event.hand) || 'nothing'}`;
    case 'admin.rulesSet':
      return `Admin changed house rules: ${Object.entries(event.rules)
        .flatMap(([k, v]) => {
          if (k !== 'options') return [`${k}=${v}`];
          const specs = optionSpecs(before ? mods(before) : []);
          const was = (before?.rules.options ?? {}) as Record<string, boolean | number>;
          return Object.entries(v as Record<string, boolean | number>)
            .filter(([ok, nv]) => was[ok] !== nv)
            .map(([ok, nv]) => `${specs[ok]?.label ?? ok}=${typeof nv === 'boolean' ? (nv ? 'on' : 'off') : nv}`);
        })
        .join(', ')}`;
    case 'admin.currentSet':
      return `Admin made it ${name(event.seat)}'s turn`;
    case 'admin.pendingCleared':
      return 'Admin cleared the waiting prompts';
  }
}

// ---- the base game as a module ----------------------------------------------

/**
 * The base game in module shape. The core dispatches unprefixed commands and events
 * here; prefixed ones ("sea.*") go to their module. Optional modules then layer
 * their hooks on top (see engine/modules/api.ts).
 */
export const BASE: RulesModule = {
  id: 'base',
  name: 'Base game',
  blurb: 'Roads, settlements, cities, development cards, the robber and trading.',
  group: 'expansion',
  decide: (state, seat, cmd, rng) => baseDecide(state, seat, cmd as BaseCommand, rng),
  apply: (s, e) => baseApply(s, e as BaseEvent),
  legal: baseLegal,
  describe: (e, before) => baseDescribe(e as BaseEvent, before),
};

/** The state as every viewer may see it (module secrets such as open caravan votes blanked). */
export function publicState(state: GameState): GameState {
  return mods(state).reduce((s, m) => m.hideState?.(s) ?? s, state);
}

/** What stands in for cards nobody but their owner may see (a hand shows as one count under this key; a stolen card in the log). */
export const HIDDEN_CARD = '?';

const collapseDev = (d: DevHand): DevHand => ({ ...emptyDev(), knight: DEV_CARDS.reduce((a, c) => a + d[c], 0) });

/**
 * The state as the player in `seat` (null = a spectator) may see it. Other players' hands become one count
 * under HIDDEN_CARD, their development cards a plain count (hidden victory-point cards stay hidden until the
 * game is over), and the deck's makeup a plain count. Safe to run again on its own output, so the browser
 * re-runs it after replaying an event onto a hidden state.
 */
export function viewState(state: GameState, seat: number | null): GameState {
  const s0 = state; // module iewState hooks do the hiding for a seat (they may keep what that seat owns), so no hideState here
  const over = s0.phase === 'over';
  // Module secrets first (a game that is over shows everything).
  const s = over ? s0 : mods(s0).reduce((x, m) => m.viewState?.(x, seat) ?? x, s0);
  return {
    ...s,
    devDeck: collapseDev(s.devDeck),
    players: s.players.map((p) => {
      if (p.seat === seat) return p;
      const hand = { ...Object.fromEntries(Object.keys(s.bank).map((k) => [k, 0])), [HIDDEN_CARD]: handTotal(p.hand) };
      return over ? { ...p, hand } : { ...p, hand, dev: collapseDev(p.dev), devNew: emptyDev() };
    }),
  };
}

/** A logged event as the player in `seat` may see it: only the thief and the victim see a stolen card; only the buyer sees which development card was bought. */
export function viewEvent(event: GameEvent, state: GameState, seat: number | null): GameEvent {
  const e0 = event; // as in viewState: the module iewEvent hooks do the hiding
  const e = state.phase === 'over' ? e0 : mods(state).reduce((x, m) => m.viewEvent?.(x, state, seat) ?? x, e0);
  if (e.type === 'stolen' && seat !== e.seat && seat !== e.victim) return { ...e, card: HIDDEN_CARD as Resource };
  // A Knight stands in, so a hidden state still counts one more card in that hand.
  if (e.type === 'devBought' && seat !== e.seat) return { ...e, card: 'knight' };
  return e;
}

/** A logged event as every viewer may see it, given the current state. */
export function publicEvent(event: GameEvent, state: GameState): GameEvent {
  return mods(state).reduce((e, m) => m.hideEvent?.(e, state) ?? e, event);
}

/** Every option the given modules declare, keyed "id.key". */
export function optionSpecs(ms: readonly RulesModule[]): Record<string, NonNullable<RulesModule['options']>[string]> {
  const out: Record<string, NonNullable<RulesModule['options']>[string]> = {};
  for (const [k, o] of Object.entries(BASE_OPTIONS)) out['base.' + k] = o; // advanced base rules are always known
  for (const m of ms) for (const [k, o] of Object.entries(m.options ?? {})) out[`${m.id}.${k}`] = o;
  return out;
}

/**
 * Clean room settings chosen in the lobby (before the game starts): known modules with
 * their requirements, a known scenario, declared options, sane base numbers. Throws a
 * player-readable message if something is wrong.
 */
export function sanitizeRoomRules(input: unknown): Partial<HouseRules> {
  if (!input || typeof input !== 'object') return {};
  const r = input as Partial<HouseRules>;
  const out: Partial<HouseRules> = {};
  const { modules, scenario, options, boardSeeds, anyoneShuffle, botSpeed, botOffers, ...base } = r;
  if (botSpeed === 'slowest' || botSpeed === 'slow' || botSpeed === 'normal' || botSpeed === 'fast' || botSpeed === 'instant') out.botSpeed = botSpeed;
  if (typeof botOffers === 'boolean') out.botOffers = botOffers;
  if (Array.isArray(boardSeeds) && boardSeeds.length === 3 && boardSeeds.every((n) => Number.isInteger(n))) out.boardSeeds = boardSeeds.map((n) => n >>> 0) as [number, number, number];
  if (anyoneShuffle === true) out.anyoneShuffle = true;
  if (Object.keys(base).length) {
    const clean = sanitizeRules(base);
    if (!clean) throw new Error('Bad house rule value');
    Object.assign(out, clean);
    // Rooms have always allowed short games (tests use 2 points); the in-game admin range is narrower.
    if (typeof base.victoryPoints === 'number') out.victoryPoints = Math.min(30, Math.max(2, Math.round(base.victoryPoints)));
  }
  if (modules !== undefined) {
    if (!Array.isArray(modules) || modules.some((m) => !MODULE_IDS.includes(m))) throw new Error('Unknown rule set');
    const on = MODULE_IDS.filter((id) => modules.includes(id));
    for (const id of on) {
      const missing = moduleById(id)!.requires?.find((need) => !on.includes(need));
      if (missing) throw new Error(`${moduleById(id)!.name} needs ${moduleById(missing)!.name} switched on`);
    }
    if (on.length) out.modules = on;
  }
  if (scenario !== undefined && scenario !== null && scenario !== '') {
    const sc = SCENARIOS[String(scenario)];
    if (!sc) throw new Error('Unknown board');
    const missing = sc.requires?.find((need) => !out.modules?.includes(need));
    if (missing) throw new Error(`That board needs ${moduleById(missing)!.name} switched on`);
    out.scenario = String(scenario);
  }
  if (options !== undefined) {
    const known = optionSpecs(activeModules(out));
    if (!options || typeof options !== 'object') throw new Error('Bad option');
    const o: Record<string, boolean | number> = {};
    for (const [k, v] of Object.entries(options)) {
      const spec = known[k];
      if (!spec) continue; // option of a module that is off: drop it quietly
      const bad = optionProblem(spec, v);
      if (bad) throw new Error(bad);
      o[k] = v as boolean | number;
    }
    if (Object.keys(o).length) out.options = o;
  }
  return out;
}
