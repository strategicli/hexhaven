// Keeps & Raiders (knights). Owner: workstream B. Rules: docs/EXPANSIONS.md "Keeps & Raiders".
// Files: state.ts (shape + helpers), progress.ts (card decks).

import type { Command, DecideResult, GameEvent, GameState, Hand, ModPending } from '../../types.ts';
import { RESOURCES, TERRAIN_RESOURCE } from '../../types.ts';
import { canAfford, costOf, discardLimit, handTotal } from '../../rules.ts';
import { hiddenShuffle } from '../../rng.ts';
import { fail, isOn, needFree, ok, opt, optionValue, type RulesModule } from '../api.ts';
import { CARDS, deckList } from './progress.ts';
import { randInt } from '../../rng.ts';
import { FACES, anyDeck, applyAttack, checkProgressLimit, drawCard, insertPrompt, loseCity, raidable, rollEvents } from './raiders.ts';
import { canPromote, connectedRetreatSpots, knightReach, knightSpots, linkedCorners, promotable, readyKnights, retreatSpots, seaKnights } from './pieces.ts';
import {
  activateCost, knightCost, wallCost, KNIGHTS_PER_LEVEL, knightCount, refreshLongestRoad,
  COMMODITIES, MAX_WALLS, TERRAIN_COMMODITY, TRACKS, TRACK_COMMODITY, TRACK_NAME, ABILITY_NAME,
  HIDDEN, takeCard, citiesOf, hexById, ks, metroEligible, moduleVp, wallSpots, mine, dropPrompt as drop, sample, type KState, type Track,
} from './state.ts';
import { knightsBot } from './bot.ts';
import { CHEAP_CITY, answerApply, answerDecide, cardsDescribe, cardsLegal, playApply, playDecide } from './cards.ts';

const DEV_COMMANDS = new Set(['buyDevCard', 'playKnight', 'playRoadBuilding', 'playYearOfPlenty', 'playMonopoly']);
/** KNT-45: this player's settlements that are really a pillaged city piece on its side. */
const sidewaysOf = (state: GameState, seat: number): string[] => (ks(state).sideways ?? []).filter((v) => state.buildings[v]?.owner === seat && state.buildings[v].kind === 'settlement');
const isTrack = (t: unknown): t is Track => (TRACKS as readonly unknown[]).includes(t);
const isCommodity = (c: unknown) => (COMMODITIES as readonly unknown[]).includes(c);

/** Remove `cost` from a hand into the bank. */
function pay(s: GameState, seat: number, cost: Hand): void {
  for (const [r, n] of Object.entries(cost)) {
    s.players[seat].hand[r] -= n;
    s.bank[r] += n;
  }
}

/** KNT-18 (+ Crane): commodities needed to raise `track` one level. */
export function improveCost(state: GameState, seat: number, track: Track): number {
  const lvl = ks(state).levels[seat][track];
  return Math.max(0, lvl + 1 - (ks(state).turnFx.crane ? 1 : 0));
}

function improveOk(state: GameState, seat: number, track: Track): string | null {
  const k = ks(state);
  if (!citiesOf(state, seat).length) return 'You need a city to improve'; // KNT-17
  if (k.levels[seat][track] >= 5) return 'That track is already at the top';
  const c = TRACK_COMMODITY[track];
  if (state.players[seat].hand[c] < improveCost(state, seat, track)) return `You need ${improveCost(state, seat, track)} ${c}`;
  return null;
}

/** KNT-23/24/25: metropolis claims and take-overs owed right now, as events. Decide time. */
function metroEvents(state: GameState): GameEvent[] {
  const k = ks(state);
  const out: GameEvent[] = [];
  const taken = new Set<string>(); // corners already used by an earlier claim in this pass
  for (const t of TRACKS) {
    const m = k.metro[t];
    const eligible = (seat: number) => metroEligible(state, seat).filter((v) => !taken.has(v));
    const claim = (seat: number, stolenFrom?: number) => {
      const spots = eligible(seat);
      const vertex = spots.length === 1 ? spots[0] : null;
      if (vertex) taken.add(vertex);
      out.push({ type: 'knights.metropolisClaimed', seat, track: t, vertex, ...(stolenFrom !== undefined ? { stolenFrom } : {}) });
    };
    if (m && k.levels[m.seat][t] < 5) {
      const c = k.reached5[t].find((seat) => seat !== m.seat && eligible(seat).length);
      if (c !== undefined) {
        claim(c, m.seat);
        continue;
      }
    }
    if (!m) {
      const c = k.reached4[t].find((seat) => eligible(seat).length);
      if (c !== undefined) claim(c);
      continue;
    }
    // Claimed but unplaced, and nobody is being asked (the host cleared the prompt): place it now.
    if (m.vertex === null && !state.pending.some((p) => p.kind === 'knights.metroPlace' && p.track === t)) {
      const spots = eligible(m.seat);
      if (spots.length) out.push({ type: 'knights.metropolisClaimed', seat: m.seat, track: t, vertex: spots[0] });
      else out.push({ type: 'knights.metropolisLost', track: t });
    }
  }
  return out;
}

const LEVEL_NAME: Record<number, string> = { 1: 'basic', 2: 'strong', 3: 'mighty' };
/** Prompts raised by the raider and gate steps of a roll (KNT-42). */
const ROLL_STAGE = new Set(['knights.loseCity', 'knights.defenderPick', 'knights.progressDiscard', 'knights.aqueductPick']);
/** Prompts the player may end early with knights.finish. */
const OPTIONAL = new Set(['knights.freeKnight', 'knights.freePromote']);

/** KNT-38: ready knights next to an awake robber. */
function chaseSpots(state: GameState, seat: number): string[] {
  const r = state.board.robber;
  if (!ks(state).robberActive || !r) return [];
  // KNT-38 official (seaKnights): a knight beside the pirate may chase it too (the new mover picks robber or pirate).
  const pirate = seaKnights(state) && isOn(state, 'sea') ? (state.ext.sea as { pirate?: string }).pirate : undefined;
  return readyKnights(state, seat).filter((v) => state.board.vertices[v].hexes.includes(r) || (pirate !== undefined && state.board.vertices[v].hexes.includes(pirate)));
}

/** Count one use of a free-placement prompt; drop it when used up or nothing more is possible (pure). */
function useFree(s: GameState, seat: number, kind: string): void {
  const p = mine(s, seat, kind);
  if (!p) return;
  p.left = (p.left as number) - 1;
  const more = kind === 'knights.freeKnight'
    ? knightCount(s, seat, (p.level as number) ?? 1) < KNIGHTS_PER_LEVEL && knightSpots(s, seat).length > 0
    : promotable(s, seat).length > 0;
  if ((p.left as number) <= 0 || !more) s.pending = s.pending.filter((x) => x !== p);
}

export const knights: RulesModule = {
  id: 'knights',
  name: 'Keeps & Raiders',
  blurb: 'Commodities, city upgrades, knights and raider attacks. First to 13 points.',
  group: 'expansion',
  options: {
    seaKnights: { label: 'Knights may stand on sea corners and move along your ships (off: knights stay on land and walk only along roads)', default: true, legacy: false },
    harborCommodities: { label: 'A 3-for-1 harbor also takes commodities (off: harbors never help commodities)', default: true, legacy: false },
    bigDeck: { label: 'With 5-6 players, add a copy of every progress card that has 3 or more (off, the official rule: the same cards as 3-4 players)', default: false, legacy: true },
    blockShips: { label: 'Knights block other players’ ships too (not just roads)', default: true },
    sleepyRobber: { label: 'Robber and pirate stay asleep until the first raider attack', default: true },
    autoRetreat: { label: 'A pushed-off knight steps to the first free corner beside it on its own (off, the official rule: its owner picks any free corner joined by its roads)', default: false, legacy: true },
    cityRemoved: { label: 'A city lost to raiders is removed outright when all 5 settlements are on the board (off, the official rule: it becomes a settlement anyway)', default: false, legacy: true },
    // Advanced rules (numbers). Standard values are the defaults.
    'bank.paper': { label: 'Paper in the bank', default: 12, bigDefault: 18, min: 3, max: 99, adv: true, lock: true, group: 'Trade goods and points' },
    'bank.cloth': { label: 'Cloth in the bank', default: 12, bigDefault: 18, min: 3, max: 99, adv: true, lock: true, group: 'Trade goods and points' },
    'bank.coin': { label: 'Coin in the bank', default: 12, bigDefault: 18, min: 3, max: 99, adv: true, lock: true, group: 'Trade goods and points' },
    metroVp: { label: 'Points for a metropolis', default: 2, min: 0, max: 9, adv: true, group: 'Trade goods and points' },
    wallBonus: { label: 'Extra cards kept on a 7 per city wall', default: 2, min: 0, max: 9, adv: true, group: 'Trade goods and points' },
    raiderAt: { label: 'Raider ship steps before an attack', default: 7, min: 3, max: 20, adv: true, lock: true, group: 'Raiders and costs' },
    knightWool: { label: 'Knight (and promotion): wool', default: 1, min: 0, max: 9, adv: true, group: 'Raiders and costs' },
    knightOre: { label: 'Knight (and promotion): ore', default: 1, min: 0, max: 9, adv: true, group: 'Raiders and costs' },
    activateGrain: { label: 'Waking a knight: grain', default: 1, min: 0, max: 9, adv: true, group: 'Raiders and costs' },
    wallBrick: { label: 'City wall: brick', default: 2, min: 0, max: 9, adv: true, group: 'Raiders and costs' },
    ...Object.fromEntries(
      Object.entries(CARDS).map(([id, c]) => [
        `deck.${id}`,
        { label: c.name, default: c.count, min: 0, max: 9, adv: true, lock: true, group: `${TRACK_NAME[c.track]} progress cards` },
      ]),
    ),
  },
  rules: { victoryPoints: 13 },
  bot: knightsBot,
  cards: { paper: 12, cloth: 12, coin: 12 },

  // KNT-2: shuffle the three progress decks at board time.
  board(board, ctx) {
    const { rules, players } = ctx;
    const noAlchemy = rules.modules?.includes('eventDeck') ?? false;
    const deckOrder = Object.fromEntries(TRACKS.map((t) => [t, hiddenShuffle(ctx, deckList(t, noAlchemy, players >= 5 && optionValue(rules, 'knights.bigDeck') === true, rules.options))]));
    return { ...board, ext: { ...board.ext, knights: { deckOrder } } };
  },

  init(s) {
    const n = s.players.length;
    const perTrack = <T>(f: () => T) => Object.fromEntries(TRACKS.map((t) => [t, f()])) as Record<Track, T>;
    const k: KState = {
      levels: s.players.map(() => perTrack(() => 0)),
      reached4: perTrack(() => []),
      reached5: perTrack(() => []),
      walls: {},
      metro: perTrack(() => null),
      knights: {},
      raider: 0,
      robberActive: !opt(s, 'knights', 'sleepyRobber'), // COMB-15 (option)
      decks: structuredClone(s.board.ext!.knights.deckOrder),
      hands: Array.from({ length: n }, () => []),
      vpCards: Array.from({ length: n }, () => []),
      defender: Array(n).fill(0),
      merchant: null,
      turnFx: {},
      alchemy: null,
      dry: [],
    };
    s.ext.knights = k;
  },

  // KNT-1: no development cards.
  guard(state, seat, cmd) {
    if (DEV_COMMANDS.has(cmd.type)) return 'There are no development cards in Keeps & Raiders';
    if (cmd.type === 'placeSettlement' && ks(state).knights[cmd.vertex]) return 'A knight stands there'; // KNT-33
    // KNT-34 official (seaKnights): a ship can't leave if a knight would lose its link to a home of its colour.
    if (cmd.type === 'sea.moveShip' && seaKnights(state)) {
      const before = linkedCorners(state, seat);
      const after = linkedCorners(state, seat, (cmd as { from?: string }).from);
      if (Object.entries(ks(state).knights).some(([v, kn]) => kn.owner === seat && before.has(v) && !after.has(v))) return 'A knight needs that ship to stay joined to your home';
    }
    if (cmd.type === 'placeCity' && sidewaysOf(state, seat).length && !sidewaysOf(state, seat).includes(cmd.vertex)) return 'Upgrade the settlement that was a city first'; // KNT-45
    // KNT-42: raider and gate steps are settled before the robber moves.
    if ((cmd.type === 'moveRobber' || cmd.type === 'steal') && state.pending.some((p) => ROLL_STAGE.has(p.kind))) return 'Wait for the raider and card steps first';
    return null;
  },

  decide(state, seat, cmd, rng): DecideResult {
    const c = cmd as Command & Record<string, any>;
    const k = ks(state);
    const hand = state.players[seat].hand;
    switch (c.type) {
      case 'knights.buildWall': {
        const free = !!mine(state, seat, 'knights.engineer');
        if (!free) {
          const bad = needFree(state, seat);
          if (bad) return fail(bad);
          if (!canAfford(hand, wallCost(state))) return fail("You can't afford a wall");
        }
        if (!wallSpots(state, seat).includes(c.vertex)) return fail('Walls go on your own cities, one each, up to 3');
        return ok({ type: 'knights.wallBuilt', seat, vertex: c.vertex, free });
      }
      case 'knights.playProgress':
        return playDecide(state, seat, c, rng);
      case 'knights.improve': {
        const bad = needFree(state, seat);
        if (bad) return fail(bad);
        if (!isTrack(c.track)) return fail('Pick trade, politics or science');
        const why = improveOk(state, seat, c.track);
        if (why) return fail(why);
        return ok({ type: 'knights.improved', seat, track: c.track, level: k.levels[seat][c.track] + 1, cost: improveCost(state, seat, c.track) });
      }
      case 'knights.buildKnight': {
        const fp = mine(state, seat, 'knights.freeKnight');
        const level = (fp?.level as 1 | 2 | 3 | undefined) ?? 1;
        if (!fp) {
          const bad = needFree(state, seat);
          if (bad) return fail(bad);
          if (!canAfford(hand, costOf(state, seat, 'knights.knight', knightCost(state)))) return fail("You can't afford a knight");
        }
        if (knightCount(state, seat, level) >= KNIGHTS_PER_LEVEL) return fail(`You already have ${KNIGHTS_PER_LEVEL} knights of that level`);
        if (!knightSpots(state, seat).includes(c.vertex)) return fail('Knights go on an empty corner next to your road');
        return ok({ type: 'knights.knightBuilt', seat, vertex: c.vertex, level, free: !!fp });
      }
      case 'knights.promote': {
        const fp = mine(state, seat, 'knights.freePromote');
        if (!fp) {
          const bad = needFree(state, seat);
          if (bad) return fail(bad);
          if (!canAfford(hand, costOf(state, seat, 'knights.promote', knightCost(state)))) return fail("You can't afford to promote");
        }
        if (!canPromote(state, seat, c.vertex)) {
          return fail(k.knights[c.vertex]?.level === 2 && k.levels[seat].politics < 3 ? 'Mighty knights need the fortress (Politics level 3)' : "You can't promote that knight");
        }
        return ok({ type: 'knights.knightPromoted', seat, vertex: c.vertex, level: k.knights[c.vertex].level + 1, free: !!fp });
      }
      case 'knights.activate': {
        const bad = needFree(state, seat);
        if (bad) return fail(bad);
        if (!canAfford(hand, activateCost(state))) return fail("You can't afford to wake a knight");
        const kn = k.knights[c.vertex];
        if (!kn || kn.owner !== seat || kn.active) return fail('Pick one of your resting knights');
        return ok({ type: 'knights.knightActivated', seat, vertex: c.vertex });
      }
      case 'knights.moveKnight':
      case 'knights.displace': {
        const bad = needFree(state, seat);
        if (bad) return fail(bad);
        if (!readyKnights(state, seat).includes(c.from)) return fail('That knight is not ready to act');
        const reach = knightReach(state, c.from);
        if (c.type === 'knights.moveKnight') {
          if (!reach.moves.includes(c.vertex)) return fail("That knight can't get there");
          return ok({ type: 'knights.knightMoved', seat, from: c.from, vertex: c.vertex });
        }
        if (!reach.displaces.includes(c.vertex)) return fail('You can only push off a weaker knight you can reach');
        const victim = k.knights[c.vertex].owner;
        const auto = opt<boolean>(state, 'knights', 'autoRetreat');
        const spots = (auto || !state.rules.rv ? retreatSpots : connectedRetreatSpots)(state, c.vertex, victim, c.from);
        // KNT-37 official (autoRetreat off): with a real choice, the pushed knight's owner picks the corner.
        if (spots.length > 1 && !auto) return ok({ type: 'knights.knightDisplaced', seat, from: c.from, vertex: c.vertex, victim, to: null, spots });
        return ok({ type: 'knights.knightDisplaced', seat, from: c.from, vertex: c.vertex, victim, to: spots[0] ?? null });
      }
      case 'knights.retreat': {
        const p = mine(state, seat, 'knights.retreat') as { spots?: string[] } | undefined;
        if (!p) return fail('No knight to move back');
        if (!p.spots?.includes(c.vertex)) return fail('Pick one of the glowing corners');
        return ok({ type: 'knights.retreated', seat, vertex: c.vertex });
      }
      case 'knights.chaseRobber': {
        const bad = needFree(state, seat);
        if (bad) return fail(bad);
        if (!chaseSpots(state, seat).includes(c.vertex)) return fail(k.robberActive ? 'You need a ready knight next to the robber' : 'The robber is asleep until the first raider attack');
        return ok({ type: 'knights.robberChased', seat, vertex: c.vertex });
      }
      case 'knights.loseCity': {
        if (!mine(state, seat, 'knights.loseCity')) return fail('No city to give up');
        if (!raidable(state, seat).includes(c.vertex)) return fail('Pick one of your cities without a metropolis');
        return ok({ type: 'knights.cityLost', seat, vertex: c.vertex });
      }
      case 'knights.defenderPick': {
        if (!mine(state, seat, 'knights.defenderPick')) return fail('Nothing to pick');
        if (c.track === null && !anyDeck(state)) return ok({ type: 'knights.defenderDrew', seat, track: null });
        if (!isTrack(c.track) || !k.decks[c.track].length) return fail('Pick a deck that still has cards');
        return ok({ type: 'knights.defenderDrew', seat, track: c.track, card: k.decks[c.track][0] });
      }
      case 'knights.aqueductPick': {
        if (!mine(state, seat, 'knights.aqueductPick')) return fail('Nothing to pick');
        if (c.resource !== null && !(RESOURCES as readonly unknown[]).includes(c.resource)) return fail('Pick a resource');
        if (c.resource !== null && state.bank[c.resource] < 1) return fail(`The bank is out of ${c.resource}`);
        return ok({ type: 'knights.aqueductTaken', seat, resource: c.resource });
      }
      case 'knights.progressDiscard': {
        if (!mine(state, seat, 'knights.progressDiscard')) return fail('Nothing to discard');
        if (!k.hands[seat].includes(c.card)) return fail("You don't have that card");
        return ok({ type: 'knights.progressDiscarded', seat, card: c.card, track: CARDS[c.card].track });
      }
      case 'knights.finish': {
        const p = state.pending.find((x) => x.seat === seat && OPTIONAL.has(x.kind));
        if (!p) return fail('Nothing to finish');
        return ok({ type: 'knights.finished', seat, kind: p.kind });
      }
      case 'knights.metroPlace': {
        const p = state.pending.find((x) => x.kind === 'knights.metroPlace' && x.seat === seat) as ModPending | undefined;
        if (!p) return fail('Nothing to place');
        if (!metroEligible(state, seat).includes(c.vertex)) return fail('Pick one of your cities without a metropolis');
        return ok({ type: 'knights.metropolisClaimed', seat, track: p.track as Track, vertex: c.vertex });
      }
    }
    return answerDecide(state, seat, c) ?? fail('Unknown command');
  },

  apply(s, e) {
    const k = ks(s);
    const ev = e as GameEvent & Record<string, any>;
    switch (ev.type) {
      case 'knights.wallBuilt':
        k.walls[ev.vertex] = ev.seat;
        if (!ev.free) pay(s, ev.seat, wallCost(s));
        else drop(s, ev.seat, 'knights.engineer');
        break;
      case 'knights.progressPlayed':
        playApply(s, ev);
        break;
      case 'knights.improved': {
        const t = ev.track as Track;
        pay(s, ev.seat, { [TRACK_COMMODITY[t]]: ev.cost });
        k.levels[ev.seat][t] = ev.level;
        k.turnFx.crane = false;
        if (ev.level === 4) k.reached4[t].push(ev.seat);
        if (ev.level === 5) k.reached5[t].push(ev.seat);
        break;
      }
      case 'knights.metropolisClaimed': {
        const t = ev.track as Track;
        k.metro[t] = { seat: ev.seat, vertex: ev.vertex };
        s.pending = s.pending.filter((p) => !(p.kind === 'knights.metroPlace' && p.track === t));
        if (ev.vertex === null) s.pending.push({ kind: 'knights.metroPlace', seat: ev.seat, track: t });
        break;
      }
      case 'knights.knightBuilt':
        k.knights[ev.vertex] = { owner: ev.seat, level: ev.level, active: false, fresh: true };
        if (!ev.free) pay(s, ev.seat, costOf(s, ev.seat, 'knights.knight', knightCost(s)));
        else useFree(s, ev.seat, 'knights.freeKnight');
        refreshLongestRoad(s);
        break;
      case 'knights.knightPromoted':
        Object.assign(k.knights[ev.vertex], { level: ev.level, fresh: true });
        if (!ev.free) pay(s, ev.seat, costOf(s, ev.seat, 'knights.promote', knightCost(s)));
        else useFree(s, ev.seat, 'knights.freePromote');
        break;
      case 'knights.knightActivated':
        Object.assign(k.knights[ev.vertex], { active: true, fresh: true });
        pay(s, ev.seat, activateCost(s));
        break;
      case 'knights.knightMoved':
      case 'knights.knightDisplaced': {
        const mover = k.knights[ev.from];
        delete k.knights[ev.from];
        const pushed = k.knights[ev.vertex];
        k.knights[ev.vertex] = { ...mover, active: false };
        if (pushed && ev.to) k.knights[ev.to] = pushed;
        if (pushed && ev.spots) s.pending.push({ kind: 'knights.retreat', seat: ev.victim, knight: pushed, spots: ev.spots } as ModPending);
        refreshLongestRoad(s);
        break;
      }
      case 'knights.retreated': {
        const p = mine(s, ev.seat, 'knights.retreat') as { knight?: (typeof k.knights)[string] } | undefined;
        drop(s, ev.seat, 'knights.retreat');
        if (p?.knight) k.knights[ev.vertex] = p.knight;
        refreshLongestRoad(s);
        break;
      }
      case 'knights.robberChased':
        k.knights[ev.vertex].active = false;
        s.pending.push({ kind: 'moveRobber', seat: ev.seat });
        break;
      case 'knights.finished':
        s.pending = s.pending.filter((p) => !(p.seat === ev.seat && p.kind === ev.kind));
        break;
      case 'knights.eventDie':
        break;
      case 'knights.raiderStep':
        k.raider = ev.position;
        break;
      case 'knights.attack':
        applyAttack(s, ev as any);
        break;
      case 'knights.cityLost':
        drop(s, ev.seat, 'knights.loseCity');
        loseCity(s, ev.seat, ev.vertex);
        break;
      case 'knights.defenderDrew':
        drop(s, ev.seat, 'knights.defenderPick');
        if (ev.track) drawCard(s, ev.seat, ev.track, ev.card);
        break;
      case 'knights.progressDrawn':
        drawCard(s, ev.seat, ev.track, ev.card);
        break;
      case 'knights.progressDiscarded': {
        takeCard(k.hands[ev.seat], ev.card);
        k.decks[ev.track as Track].push(ev.card);
        checkProgressLimit(s, ev.seat);
        break;
      }
      case 'knights.aqueduct':
        for (const seat of ev.seats as number[]) insertPrompt(s, { kind: 'knights.aqueductPick', seat });
        break;
      case 'knights.aqueductTaken':
        drop(s, ev.seat, 'knights.aqueductPick');
        if (ev.resource) {
          s.bank[ev.resource]--;
          s.players[ev.seat].hand[ev.resource]++;
        }
        break;
      case 'knights.metropolisLost':
        k.metro[ev.track as Track] = null;
        break;
      default:
        answerApply(s, ev);
    }
  },

  after(s, e) {
    const k = ks(s);
    if (e.type === 'turnEnded' || e.type === 'admin.currentSet') {
      k.turnFx = {};
      for (const kn of Object.values(k.knights)) kn.fresh = false;
    }
    if (e.type === 'cityBuilt' && e.seat === s.current) k.turnFx.apothecary = false; // the discount is used up
    if (e.type === 'cityBuilt' && k.sideways) k.sideways = k.sideways.filter((v) => v !== e.vertex);
    // A 7 that is also a raider attack: a wall lost in the attack lowers that 7's hand limit, so a
    // player who was safe at the roll may now have to discard (COMB-12: raiders before the 7).
    if (e.type === 'rolled') k.sevenSafe = e.dice.total === 7 ? s.players.map((p) => p.seat).filter((seat) => !s.pending.some((x) => x.kind === 'discard' && x.seat === seat)) : [];
    if ((e.type === 'knights.cityLost' || e.type === 'knights.attack') && s.dice?.total === 7 && k.sevenSafe?.length) {
      for (const seat of [...k.sevenSafe]) {
        const total = handTotal(s.players[seat].hand);
        if (total <= discardLimit(s, seat)) continue;
        k.sevenSafe = k.sevenSafe.filter((x) => x !== seat);
        const at = s.pending.findIndex((x) => x.kind === 'moveRobber');
        s.pending.splice(at < 0 ? s.pending.length : at, 0, { kind: 'discard', seat, count: Math.floor(total / 2) });
      }
    }
    if (e.type === 'rolled') {
      k.alchemy = null;
      k.dry = s.players.map((p) => p.seat).filter((seat) => !Object.values(e.gains[seat] ?? {}).some((n) => n > 0));
      // KNT-40: while the robber sleeps a 7 only makes players discard.
      if (!k.robberActive) s.pending = s.pending.filter((p) => !(p.kind === 'moveRobber' && p.seat === e.seat));
    }
    // KNT-16/KNT-25: walls and metropolises follow their city (any rule that removes or reduces it).
    for (const [v, o] of Object.entries(k.walls)) if (!(s.buildings[v]?.kind === 'city' && s.buildings[v].owner === o)) delete k.walls[v];
    for (const t of TRACKS) {
      const m = k.metro[t];
      if (m?.vertex && !(s.buildings[m.vertex]?.kind === 'city' && s.buildings[m.vertex].owner === m.seat)) k.metro[t] = null;
    }
  },

  // Apothecary: the next city this turn costs 2 ore + 1 grain.
  cost: (state, seat, kind, cost) => (kind === 'city' && seat === state.current && ks(state).turnFx.apothecary ? CHEAP_CITY : cost),

  // KNT-41: the red die is the second number die; the event die is rolled with them.
  dice(state, dice, rng) {
    const alc = ks(state).alchemy;
    const white: [number, number] = alc && !state.forcedDice ? alc : dice.white;
    return { ...dice, white, total: white[0] + white[1], extra: { ...dice.extra, red: white[1], event: FACES[randInt(rng, 0, 5)] } };
  },

  afterRoll: (state) => rollEvents(state),

  afterCommand(state) {
    return metroEvents(state);
  },

  legal(state, seat) {
    const out: Command[] = [];
    const k = ks(state);
    const p = state.pending.find((x) => x.seat === seat && x.kind.startsWith('knights.')) as ModPending | undefined;
    if (p?.kind === 'knights.metroPlace') for (const vertex of metroEligible(state, seat)) out.push({ type: 'knights.metroPlace', vertex });
    if (p?.kind === 'knights.freeKnight' && knightCount(state, seat, (p.level as number) ?? 1) < KNIGHTS_PER_LEVEL) for (const vertex of knightSpots(state, seat)) out.push({ type: 'knights.buildKnight', vertex });
    if (p?.kind === 'knights.freePromote') for (const vertex of promotable(state, seat)) out.push({ type: 'knights.promote', vertex });
    if (p && OPTIONAL.has(p.kind)) out.push({ type: 'knights.finish' });
    if (p?.kind === 'knights.retreat') for (const vertex of (p.spots as string[]) ?? []) out.push({ type: 'knights.retreat', vertex });
    if (p?.kind === 'knights.loseCity') for (const vertex of raidable(state, seat)) out.push({ type: 'knights.loseCity', vertex });
    if (p?.kind === 'knights.defenderPick') {
      for (const track of TRACKS) if (k.decks[track].length) out.push({ type: 'knights.defenderPick', track });
      if (!anyDeck(state)) out.push({ type: 'knights.defenderPick', track: null });
    }
    if (p?.kind === 'knights.aqueductPick') {
      for (const resource of RESOURCES) if (state.bank[resource] > 0) out.push({ type: 'knights.aqueductPick', resource });
      out.push({ type: 'knights.aqueductPick', resource: null });
    }
    if (p?.kind === 'knights.progressDiscard') for (const card of new Set(k.hands[seat])) out.push({ type: 'knights.progressDiscard', card });
    if (p?.kind === 'knights.engineer') for (const vertex of wallSpots(state, seat)) out.push({ type: 'knights.buildWall', vertex });
    out.push(...cardsLegal(state, seat));
    if (needFree(state, seat)) return out;
    const hand = state.players[seat].hand;
    if (canAfford(hand, wallCost(state))) for (const vertex of wallSpots(state, seat)) out.push({ type: 'knights.buildWall', vertex });
    for (const track of TRACKS) if (!improveOk(state, seat, track)) out.push({ type: 'knights.improve', track });
    if (canAfford(hand, costOf(state, seat, 'knights.knight', knightCost(state))) && knightCount(state, seat, 1) < KNIGHTS_PER_LEVEL) {
      for (const vertex of knightSpots(state, seat)) out.push({ type: 'knights.buildKnight', vertex });
    }
    if (canAfford(hand, costOf(state, seat, 'knights.promote', knightCost(state)))) for (const vertex of promotable(state, seat)) out.push({ type: 'knights.promote', vertex });
    if (canAfford(hand, activateCost(state))) for (const [vertex, kn] of Object.entries(k.knights)) if (kn.owner === seat && !kn.active) out.push({ type: 'knights.activate', vertex });
    const moves: Command[] = [];
    for (const from of readyKnights(state, seat)) {
      const r = knightReach(state, from);
      for (const vertex of r.moves) moves.push({ type: 'knights.moveKnight', from, vertex });
      for (const vertex of r.displaces) out.push({ type: 'knights.displace', from, vertex });
    }
    out.push(...sample(moves, 20));
    for (const vertex of chaseSpots(state, seat)) out.push({ type: 'knights.chaseRobber', vertex });
    return out;
  },

  // Secrets: other players' progress cards and every deck's order stay hidden (counts only). Played cards
  // are public (the play event names them); a drawn card is named only to its owner, except VP cards.
  viewState(state, seat) {
    const k = state.ext.knights as KState | undefined;
    if (!k) return state;
    const mask = (a: string[]) => a.map(() => HIDDEN);
    const maskDecks = (d: Record<string, string[]>) => Object.fromEntries(Object.entries(d).map(([t, a]) => [t, mask(a)]));
    const order = state.board.ext?.knights?.deckOrder as Record<string, string[]> | undefined;
    const board = order ? { ...state.board, ext: { ...state.board.ext, knights: { ...state.board.ext!.knights, deckOrder: maskDecks(order) } } } : state.board;
    return { ...state, board, ext: { ...state.ext, knights: { ...k, decks: maskDecks(k.decks) as KState['decks'], hands: k.hands.map((h, i) => (i === seat ? h : mask(h))) } } };
  },
  viewEvent(e, _state, seat) {
    const ev = e as GameEvent & Record<string, any>;
    switch (ev.type) {
      case 'knights.progressDrawn':
      case 'knights.defenderDrew':
        return seat === ev.seat || !ev.card || CARDS[ev.card]?.vp ? e : ({ ...ev, card: HIDDEN } as GameEvent);
      case 'knights.progressDiscarded':
        return seat === ev.seat ? e : ({ ...ev, card: HIDDEN } as GameEvent);
      case 'knights.progressPlayed':
        if (seat === ev.seat || seat === ev.target) return e;
        if (ev.card === 'quietSpy') return { ...ev, stolen: HIDDEN } as GameEvent;
        if (ev.card === 'silverTongue' && ev.cards) return { ...ev, cards: { [HIDDEN]: Object.values(ev.cards as Record<string, number>).reduce((a, n) => a + n, 0) } } as GameEvent;
        return e;
    }
    return e;
  },

  describe(e, before) {
    const ev = e as GameEvent & Record<string, any>;
    const name = (seat: number) => before?.players[seat]?.name ?? `Seat ${seat + 1}`;
    switch (ev.type) {
      case 'knights.wallBuilt': return `${name(ev.seat)} built a city wall`;
      case 'knights.improved': {
        const t = ev.track as Track;
        return `${name(ev.seat)} raised ${TRACK_NAME[t]} to level ${ev.level}${ev.level === 3 ? ` and opened the ${ABILITY_NAME[t]}` : ''}`;
      }
      case 'knights.metropolisClaimed':
        return ev.stolenFrom !== undefined
          ? `${name(ev.seat)} took the ${TRACK_NAME[ev.track as Track]} metropolis from ${name(ev.stolenFrom)}`
          : `${name(ev.seat)} ${ev.vertex ? 'placed' : 'won'} the ${TRACK_NAME[ev.track as Track]} metropolis`;
      case 'knights.knightBuilt': return `${name(ev.seat)} built a${ev.free ? ' free' : ''} ${LEVEL_NAME[ev.level]} knight`;
      case 'knights.knightPromoted': return `${name(ev.seat)} promoted a knight to ${LEVEL_NAME[ev.level]}`;
      case 'knights.knightActivated': return `${name(ev.seat)} woke a knight`;
      case 'knights.knightMoved': return `${name(ev.seat)} moved a knight`;
      case 'knights.knightDisplaced': return `${name(ev.seat)}'s knight pushed ${name(ev.victim)}'s knight ${ev.to ? 'aside' : ev.spots ? 'back (they pick where)' : 'off the board'}`;
      case 'knights.retreated': return `${name(ev.seat)} moved their pushed knight back`;
      case 'knights.robberChased': return `${name(ev.seat)}'s knight chased the robber`;
      case 'knights.finished': return `${name(ev.seat)} is done with that card`;
      case 'knights.eventDie': return ev.face === 'raider' ? 'Event die: the raiders sail closer' : `Event die: ${TRACK_NAME[ev.face as Track]} gate (red die ${ev.red})`;
      case 'knights.raiderStep': return `Raiders are ${7 - ev.position} step${7 - ev.position === 1 ? '' : 's'} away`;
      case 'knights.attack': {
        const head = `Raiders attack! ${ev.strength} cities against ${ev.defense} knight strength`;
        const who = (ev.affected as number[]).map(name).join(' and ');
        if (ev.result === 'defended') return `${head}: the realm holds${who ? ` (best defense: ${who})` : ''}`;
        return `${head}: the raiders win${who ? `; ${who} lose${ev.affected.length === 1 ? 's' : ''} a city` : ''}`;
      }
      case 'knights.cityLost': return `${name(ev.seat)} lost a city to the raiders`;
      case 'knights.defenderDrew': return ev.track ? `${name(ev.seat)} took a ${TRACK_NAME[ev.track as Track]} card for defending` : `${name(ev.seat)} found the decks empty`;
      case 'knights.progressDrawn':
        return CARDS[ev.card]?.vp ? `${name(ev.seat)} drew ${CARDS[ev.card].name}: +1 point` : `${name(ev.seat)} drew a ${TRACK_NAME[ev.track as Track]} card`;
      case 'knights.progressDiscarded': return `${name(ev.seat)} put back a ${TRACK_NAME[ev.track as Track]} card`;
      case 'knights.aqueduct': return 'The aqueduct helps players who got nothing';
      case 'knights.aqueductTaken': return ev.resource ? `${name(ev.seat)} took 1 ${ev.resource} from the aqueduct` : `${name(ev.seat)} passed on the aqueduct`;
      case 'knights.metropolisLost': return `The ${TRACK_NAME[ev.track as Track]} metropolis is up for grabs again`;
    }
    return cardsDescribe(ev, name) ?? ev.type;
  },

  // KNT-11: a city on forest, pasture or mountains makes 1 resource + 1 commodity instead of 2 resources.
  production(state, total, owed) {
    if (total === 7) return;
    for (const hex of state.board.hexes) {
      if (hex.number !== total || hex.id === state.board.robber) continue;
      const com = TERRAIN_COMMODITY[hex.terrain];
      const res = TERRAIN_RESOURCE[hex.terrain];
      if (!com || !res) continue;
      for (const v of Object.keys(state.board.vertices)) {
        const b = state.buildings[v];
        if (b?.kind !== 'city' || !state.board.vertices[v].hexes.includes(hex.id)) continue;
        const h = owed[b.owner];
        h[res]--;
        h[com] = (h[com] ?? 0) + 1;
      }
    }
  },

  vp: (state, seat) => moduleVp(state, seat),

  // KNT-13/KNT-21: commodities trade 4:1 (harbors don't help), 2:1 with the trading house.
  tradeRatio(state, seat, card, best) {
    // KNT-13 official (harborCommodities): a 3:1 harbor also takes commodities (2:1 harbors name a resource, so they don't).
    if (isCommodity(card)) {
      const base = opt<boolean>(state, 'knights', 'harborCommodities') ? best : state.rules.bankRatio;
      return ks(state).levels[seat].trade >= 3 ? Math.min(base, 2) : base;
    }
    const m = ks(state).merchant;
    if (m?.seat === seat && TERRAIN_RESOURCE[hexById(state, m.hex)?.terrain ?? ''] === card) return Math.min(best, 2); // KNT-55
    return best;
  },

  // KNT-14: +2 cards per city wall.
  discardLimit: (state, seat, limit) => limit + opt<number>(state, "knights", "wallBonus") * Object.values(ks(state).walls).filter((o) => o === seat).length,

  // KNT-33: an opponent's knight is a barrier for roads, ships and the trade route.
  blocksVertex: (state, seat, v) => {
    const kn = ks(state).knights[v];
    return !!kn && kn.owner !== seat;
  },

  check(state) {
    const k = ks(state);
    if (!k) return 'no knights state';
    for (const p of state.players) {
      const walls = Object.values(k.walls).filter((o) => o === p.seat).length;
      if (walls > MAX_WALLS) return `seat ${p.seat} has ${walls} walls`;
      for (const t of TRACKS) if (k.levels[p.seat][t] < 0 || k.levels[p.seat][t] > 5) return 'bad level';
    }
    for (const [v, o] of Object.entries(k.walls)) if (state.buildings[v]?.kind !== 'city' || state.buildings[v].owner !== o) return `wall on ${v} without its city`;
    const placed = TRACKS.map((t) => k.metro[t]?.vertex).filter(Boolean);
    if (new Set(placed).size !== placed.length) return 'two metropolises on one city';
    for (const t of TRACKS) {
      const m = k.metro[t];
      if (m && k.levels[m.seat][t] < 4) return `${t} metropolis held below level 4`;
    }
    const total = TRACKS.reduce((a, t) => a + k.decks[t].length, 0) + k.hands.flat().length + k.vpCards.flat().length;
    const want = TRACKS.reduce((a, t) => a + deckList(t, isOn(state, "eventDeck"), state.players.length >= 5 && opt<boolean>(state, 'knights', 'bigDeck'), state.rules.options).length, 0);
    if (total !== want) return `progress cards not conserved (${total} != ${want})`;
    void CARDS;
    for (const p of state.players) for (const lvl of [1, 2, 3]) if (knightCount(state, p.seat, lvl) > KNIGHTS_PER_LEVEL) return `seat ${p.seat} has too many level ${lvl} knights`;
    for (const v of Object.keys(k.knights)) if (state.buildings[v]) return `knight on a home at ${v}`;
    return null;
  },
};
