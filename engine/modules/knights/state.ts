// Keeps & Raiders: state shape, constants and read-only helpers shared by the module files.
// Rules: docs/EXPANSIONS.md "Keeps & Raiders" (rule ids KNT-*).

import type { GameState, Hex, ModPending } from '../../types.ts';
import { activeModules } from "../index.ts";
import { opt } from "../api.ts";
import { longestRoadLength } from '../../rules.ts';

/** Stand-in for a progress card the viewer may not see (hands and decks in a per-seat view). */
export const HIDDEN = '?';

/** Remove `card` from a hand, or a hidden stand-in when the viewer cannot see which card it was. */
export function takeCard(hand: string[], card: string): void {
  const i = hand.includes(card) ? hand.indexOf(card) : hand.indexOf(HIDDEN);
  if (i >= 0) hand.splice(i, 1);
}

export type Track = 'trade' | 'politics' | 'science';
export const TRACKS: readonly Track[] = ['trade', 'politics', 'science'];
/** KNT-18: the commodity that pays for each track. */
export const TRACK_COMMODITY: Record<Track, string> = { trade: 'cloth', politics: 'coin', science: 'paper' };
export const COMMODITIES = ['paper', 'cloth', 'coin'] as const;
/** KNT-11: city on these terrains makes 1 resource + 1 commodity. */
export const TERRAIN_COMMODITY: Record<string, string> = { forest: 'paper', pasture: 'cloth', mountains: 'coin' };
export const TRACK_NAME: Record<Track, string> = { trade: 'Trade', politics: 'Politics', science: 'Science' };
export const ABILITY_NAME: Record<Track, string> = { trade: 'trading house', politics: 'fortress', science: 'aqueduct' };

export const KNIGHT_COST = { wool: 1, ore: 1 };
export const ACTIVATE_COST = { grain: 1 };
export const WALL_COST = { brick: 2 };
export const MAX_WALLS = 3;
export const KNIGHTS_PER_LEVEL = 2;
export const PROGRESS_LIMIT = 4;
export const RAIDER_ATTACK_AT = 7;

// Advanced rules: what these cost and count in this game (the constants above are the standard values).
const price = (state: GameState, o: [string, string][]): Record<string, number> => Object.fromEntries(o.map(([r, k]) => [r, opt<number>(state, "knights", k)]).filter(([, n]) => (n as number) > 0));
export const knightCost = (s: GameState) => price(s, [["wool", "knightWool"], ["ore", "knightOre"]]);
export const activateCost = (s: GameState) => price(s, [["grain", "activateGrain"]]);
export const wallCost = (s: GameState) => price(s, [["brick", "wallBrick"]]);
export const raiderAt = (s: GameState): number => opt<number>(s, "knights", "raiderAt");
export const metroVp = (s: GameState): number => opt<number>(s, "knights", "metroVp");

export interface Knight {
  owner: number;
  level: 1 | 2 | 3;
  active: boolean;
  /** Built, activated or promoted this turn: cannot act yet (KNT-35). */
  fresh: boolean;
}

export interface Metro {
  seat: number;
  /** null while the holder is still choosing the city (prompt knights.metroPlace). */
  vertex: string | null;
}

export interface KState {
  levels: Record<Track, number>[];
  /** Seats in the order they reached level 4 / level 5 of each track (KNT-23 tie order, KNT-24). */
  reached4: Record<Track, number[]>;
  reached5: Record<Track, number[]>;
  /** City corner -> wall owner. */
  walls: Record<string, number>;
  metro: Record<Track, Metro | null>;
  /** Corner -> knight. */
  knights: Record<string, Knight>;
  raider: number;
  /** KNT-40: robber (and pirate) asleep until the first attack. */
  robberActive: boolean;
  /** Progress decks, top card first (KNT-2). */
  decks: Record<Track, string[]>;
  /** Progress cards in each hand. */
  hands: string[][];
  /** Victory-point progress cards each player has revealed (KNT-47). */
  vpCards: string[][];
  /** Defender of the Realm tokens (KNT-45). */
  defender: number[];
  merchant: { hex: string; seat: number } | null;
  /** This-turn discounts from Crane / Apothecary. */
  turnFx: { crane?: boolean; apothecary?: boolean };
  /** Settlements that are really a pillaged city piece on its side (KNT-45): the owner upgrades these first. */
  sideways?: string[];
  /** Seats that did not have to discard on this 7 (rechecked if the raiders take a wall). */
  sevenSafe?: number[];
  /** Alchemy: dice values for this turn's roll. */
  alchemy: [number, number] | null;
  /** Seats that got no cards from the last roll (aqueduct, KNT-22). */
  dry: number[];
}

export const ks = (state: GameState): KState => state.ext.knights as KState;

export const hexById = (state: GameState, id: string): Hex | undefined => state.board.hexes.find((h) => h.id === id);

/** Corners of the given player's cities. */
export function citiesOf(state: GameState, seat: number): string[] {
  return Object.entries(state.buildings).filter(([, b]) => b.owner === seat && b.kind === 'city').map(([v]) => v);
}

export function homesOf(state: GameState, seat: number): string[] {
  return Object.entries(state.buildings).filter(([, b]) => b.owner === seat).map(([v]) => v);
}

/** Corners holding a metropolis (placed). */
export function metroCorners(state: GameState): Set<string> {
  return new Set(TRACKS.map((t) => ks(state).metro[t]?.vertex).filter((v): v is string => !!v));
}

/** KNT-23: the player's cities that could take a metropolis. */
export function metroEligible(state: GameState, seat: number): string[] {
  const used = metroCorners(state);
  return citiesOf(state, seat).filter((v) => !used.has(v));
}

export const isLandHex = (h: Hex | undefined) => !!h && h.terrain !== 'sea' && h.terrain !== 'fog' && h.terrain !== 'lake';
export const landCorner = (state: GameState, v: string) => state.board.vertices[v].hexes.some((h) => isLandHex(hexById(state, h)));

/** Sum of a player's active knight levels (KNT-45). */
export function activeStrength(state: GameState, seat: number): number {
  let n = 0;
  for (const k of Object.values(ks(state).knights)) if (k.owner === seat && k.active) n += k.level;
  return n;
}

export function knightCount(state: GameState, seat: number, level: number): number {
  return Object.values(ks(state).knights).filter((k) => k.owner === seat && k.level === level).length;
}

/** Public points from this module (metropolis, merchant, defender, VP cards). */
export function moduleVp(state: GameState, seat: number): number {
  const k = ks(state);
  let vp = metroVp(state) * TRACKS.filter((t) => k.metro[t]?.seat === seat).length;
  if (k.merchant?.seat === seat) vp += 1;
  vp += k.defender[seat] + k.vpCards[seat].length;
  return vp;
}

export { refreshLongestRoad } from '../../rules.ts';

/** Edges that count as `seat`'s own road or ship (ships come from other modules' routeEdges). */
export function ownRouteEdges(state: GameState, seat: number): Set<string> {
  const out = new Set(Object.entries(state.roads).filter(([, o]) => o === seat).map(([e]) => e));
  for (const m of activeModules(state.rules)) if (m.routeEdges && m.id !== 'knights') for (const e of m.routeEdges(state, seat)) out.add(e);
  return out;
}

/** KNT-15: own cities without a wall, while under the 3-wall cap. */
export function wallSpots(state: GameState, seat: number): string[] {
  const k = ks(state);
  if (Object.values(k.walls).filter((o) => o === seat).length >= MAX_WALLS) return [];
  return citiesOf(state, seat).filter((v) => k.walls[v] === undefined);
}

/** The first prompt of `kind` addressed to `seat`. */
export const mine = (state: GameState, seat: number, kind: string) => state.pending.find((x) => x.kind === kind && x.seat === seat) as ModPending | undefined;

/** Remove the first prompt of `kind` addressed to `seat` (apply time). */
export function dropPrompt(s: GameState, seat: number, kind: string): void {
  const i = s.pending.findIndex((p) => p.kind === kind && p.seat === seat);
  if (i >= 0) s.pending.splice(i, 1);
}

/** Spread-out sample of at most `n` items (keeps first and last). */
export function sample<T>(xs: T[], n: number): T[] {
  if (xs.length <= n) return xs;
  return Array.from({ length: n }, (_, i) => xs[Math.round((i * (xs.length - 1)) / (n - 1))]);
}

export const handSize =(h: Record<string, number>) => Object.values(h).reduce((a, b) => a + b, 0);
