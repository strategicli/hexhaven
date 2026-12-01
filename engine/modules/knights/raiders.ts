// Keeps & Raiders: event die, raider attacks, gate draws, aqueduct (KNT-40..KNT-47, KNT-22).

import type { GameEvent, GameState, ModPending, Pending } from '../../types.ts';
import { RESOURCES } from '../../types.ts';
import { pieceCount, limits } from '../../rules.ts';
import { opt } from '../api.ts';
import { CARDS } from './progress.ts';
import { HIDDEN, PROGRESS_LIMIT, raiderAt, TRACKS, activeStrength, citiesOf, ks, metroCorners, refreshLongestRoad, type Track } from './state.ts';

export type Face = 'raider' | Track;
/** KNT-41: 3 raider faces, one gate per track. */
export const FACES: readonly Face[] = ['raider', 'raider', 'raider', 'trade', 'politics', 'science'];

/** Prompts the base game raises on a roll; prompts of earlier roll stages go in front of them (KNT-42). */
const BASE_ROLL_PROMPTS = new Set(['discard', 'moveRobber', 'steal']);
export function insertPrompt(s: GameState, p: ModPending): void {
  const i = s.pending.findIndex((x) => BASE_ROLL_PROMPTS.has(x.kind));
  if (i < 0) s.pending.push(p);
  else s.pending.splice(i, 0, p);
}

/** KNT-45: a player's cities the raiders may take (not a placed metropolis). */
export function raidable(state: GameState, seat: number): string[] {
  const metro = metroCorners(state);
  return citiesOf(state, seat).filter((v) => !metro.has(v));
}

/** KNT-45: work out an attack. Decide time; the result is stored in the event. */
export function attackEvent(state: GameState): GameEvent {
  const strength = Object.values(state.buildings).filter((b) => b.kind === 'city').length;
  const totals = state.players.map((p) => activeStrength(state, p.seat));
  const defense = totals.reduce((a, b) => a + b, 0);
  if (defense >= strength) {
    const max = Math.max(...totals);
    const top = max > 0 ? totals.flatMap((t, seat) => (t === max ? [seat] : [])) : [];
    return { type: 'knights.attack', strength, defense, result: 'defended', affected: top };
  }
  const eligible = state.players.map((p) => p.seat).filter((seat) => raidable(state, seat).length);
  const min = Math.min(...eligible.map((seat) => totals[seat]));
  const affected = eligible.filter((seat) => totals[seat] === min);
  return { type: 'knights.attack', strength, defense, result: 'raided', affected };
}

/** KNT-45: reduce a city (or remove it when no settlement piece is free). Pure. */
export function loseCity(s: GameState, seat: number, v: string): void {
  if (pieceCount(s, seat).settlement >= limits(s).settlement) {
    // Games saved before rules version 1: off meant "the city is spared" (the option was reused with a new meaning).
    if (!s.rules.rv && !opt(s, 'knights', 'cityRemoved')) return;
    // KNT-45 official (cityRemoved off): the city piece lies on its side and counts as a settlement; it must be upgraded before any other settlement.
    if (!opt(s, 'knights', 'cityRemoved')) {
      s.buildings[v] = { kind: 'settlement', owner: seat };
      (ks(s).sideways ??= []).push(v);
    } else delete s.buildings[v]; // option on (our old rule): the city is removed outright
  } else s.buildings[v] = { kind: 'settlement', owner: seat };
  delete ks(s).walls[v];
  refreshLongestRoad(s);
}

export const anyDeck = (state: GameState) => TRACKS.some((t) => ks(state).decks[t].length > 0);

export function applyAttack(s: GameState, ev: { result: string; affected: number[] }): void {
  const k = ks(s);
  if (ev.result === 'defended') {
    if (ev.affected.length === 1) k.defender[ev.affected[0]]++;
    else if (anyDeck(s)) for (const seat of ev.affected) insertPrompt(s, { kind: 'knights.defenderPick', seat });
  } else {
    for (const seat of ev.affected) {
      const spots = raidable(s, seat);
      if (spots.length === 1) loseCity(s, seat, spots[0]);
      else if (spots.length > 1) insertPrompt(s, { kind: 'knights.loseCity', seat });
    }
  }
  for (const kn of Object.values(k.knights)) kn.active = false;
  k.raider = 0;
  const wasAsleep = !k.robberActive;
  k.robberActive = true;
  // KNT-42: 7 handling comes after the attack, so the first attack wakes the robber for this 7.
  if (wasAsleep && s.dice?.total === 7 && s.phase === 'main' && !s.pending.some((p) => p.kind === 'moveRobber')) {
    s.pending.push({ kind: 'moveRobber', seat: s.current } as Pending);
  }
}

/** Take the top card of a track's deck into a hand (VP cards are revealed at once). Pure. */
export function drawCard(s: GameState, seat: number, track: Track, seen?: string): void {
  const k = ks(s);
  const top = k.decks[track].shift();
  if (!top) return;
  // In a hidden view the deck holds HIDDEN stand-ins; the event names the card only when it is public (a VP card) or mine.
  const card = top === HIDDEN && seen ? seen : top;
  if (CARDS[card]?.vp) k.vpCards[seat].push(card);
  else k.hands[seat].push(card);
  checkProgressLimit(s, seat);
}

/** KNT-47: more than 4 progress cards means a discard prompt. */
export function checkProgressLimit(s: GameState, seat: number): void {
  const has = s.pending.some((p) => p.kind === 'knights.progressDiscard' && p.seat === seat);
  const over = ks(s).hands[seat].length > PROGRESS_LIMIT;
  if (over && !has) insertPrompt(s, { kind: 'knights.progressDiscard', seat });
  if (!over && has) s.pending = s.pending.filter((p) => !(p.kind === 'knights.progressDiscard' && p.seat === seat));
}

/** Events after a roll: event die, raider step or attack, gate draws, aqueduct. Decide time. */
export function rollEvents(state: GameState): GameEvent[] {
  const k = ks(state);
  const face = state.dice?.extra?.event as Face | undefined;
  const red = state.dice?.extra?.red as number;
  if (!face) return [];
  const out: GameEvent[] = [{ type: 'knights.eventDie', face, red }];
  if (face === 'raider') {
    const position = k.raider + 1;
    out.push(position >= raiderAt(state) ? attackEvent(state) : { type: 'knights.raiderStep', position });
  } else {
    // KNT-46: roller first, then clockwise; level >= 1 and red die <= level + 1.
    const n = state.players.length;
    let left = k.decks[face].length;
    for (let i = 0; i < n && left > 0; i++) {
      const seat = (state.current + i) % n;
      const lvl = k.levels[seat][face];
      if (lvl >= 1 && red <= lvl + 1) {
        out.push({ type: 'knights.progressDrawn', seat, track: face, card: k.decks[face][k.decks[face].length - left] });
        left--;
      }
    }
  }
  // KNT-22: aqueduct on a non-7 roll that gave you nothing.
  if (state.dice!.total !== 7 && RESOURCES.some((r) => state.bank[r] > 0)) {
    const seats = state.players.map((p) => p.seat).filter((seat) => k.levels[seat].science >= 3 && k.dry.includes(seat));
    if (seats.length) out.push({ type: 'knights.aqueduct', seats });
  }
  return out;
}
