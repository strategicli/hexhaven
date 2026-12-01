// Advanced rules for the base game: plain numbers stored in rules.options as "base.<key>".
// A key that is absent means the standard value, so old saved games replay exactly.

import type { ModuleOption } from './api.ts';

const RES = ['brick', 'lumber', 'wool', 'grain', 'ore'] as const;
const STD_COST: Record<string, Record<string, number>> = {
  road: { brick: 1, lumber: 1 },
  settlement: { brick: 1, lumber: 1, wool: 1, grain: 1 },
  city: { grain: 2, ore: 3 },
  devCard: { wool: 1, grain: 1, ore: 1 },
};
const KIND_NAME: Record<string, string> = { road: 'Road', settlement: 'Settlement', city: 'City', devCard: 'Development card' };

const o = (label: string, group: string, def: number, min: number, max: number, extra: Partial<ModuleOption> = {}): ModuleOption => ({ label, default: def, min, max, group, adv: true, ...extra });

export const BASE_OPTIONS: Record<string, ModuleOption> = {
  bank: o('Bank cards per resource', 'Bank and deck', 19, 3, 99, { bigDefault: 24, lock: true }),
  devKnight: o('Knight cards in the deck', 'Bank and deck', 14, 0, 60, { bigDefault: 20, lock: true }),
  devVp: o('Victory point cards in the deck', 'Bank and deck', 5, 0, 60, { lock: true }),
  devRoadBuilding: o('Road Building cards', 'Bank and deck', 2, 0, 60, { bigDefault: 3, lock: true }),
  devYearOfPlenty: o('Year of Plenty cards', 'Bank and deck', 2, 0, 60, { bigDefault: 3, lock: true }),
  devMonopoly: o('Monopoly cards', 'Bank and deck', 2, 0, 60, { bigDefault: 3, lock: true }),
  limitRoad: o('Roads per player', 'Pieces and awards', 15, 2, 60, { lock: true }),
  limitSettlement: o('Settlements per player', 'Pieces and awards', 5, 2, 30, { lock: true }),
  limitCity: o('Cities per player', 'Pieces and awards', 4, 0, 30, { lock: true }),
  longestRoad: o('Longest Road needs at least', 'Pieces and awards', 5, 2, 15, { lock: true }),
  largestArmy: o('Largest Army needs at least', 'Pieces and awards', 3, 1, 15, { lock: true }),
  setupResources: o('Starting cards: 0 none / 1 from the second settlement / 2 from both', 'Pieces and awards', 1, 0, 2, { lock: true }),
  harborAny: o('Any-card harbor trades at', 'Trading', 3, 2, 5),
  harborSpecial: o('Single-card harbor trades at', 'Trading', 2, 1, 4),
};
for (const [kind, cost] of Object.entries(STD_COST)) {
  for (const r of RES) BASE_OPTIONS[`cost.${kind}.${r}`] = o(`${KIND_NAME[kind]}: ${r}`, `Cost of a ${KIND_NAME[kind].toLowerCase()}`, cost[r] ?? 0, 0, 9);
}

/** Plain house-rule numbers that live on rules itself (not in options). Shown in the same panel. */
export const BASE_FIELDS = [
  { key: 'victoryPoints', label: 'Victory points to win', min: 3, max: 30, def: 10, group: 'Winning and the robber' },
  { key: 'discardLimit', label: 'Cards you may keep on a 7', min: 2, max: 30, def: 7, group: 'Winning and the robber' },
  { key: 'bankRatio', label: 'Bank trade ratio (give this many for 1)', min: 2, max: 6, def: 4, group: 'Trading' },
] as const;

/** Standard value of an advanced base option for a game of `players`. */
export function baseDefault(key: string, players: number): number {
  const s = BASE_OPTIONS[key];
  return players >= 5 && s.bigDefault !== undefined ? s.bigDefault : (s.default as number);
}
