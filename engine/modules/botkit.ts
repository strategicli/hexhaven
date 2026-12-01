// Small helpers shared by the rule-set computer players (engine/modules/<id>/bot.ts).
// Functions only: nothing here runs at import time (modules are loaded before the engine).

import { legalCommands } from '../game.ts';
import { canAfford, costOf, legalCitySpots, legalSettlementSpots, pieceCount } from '../rules.ts';
import { PIECE_LIMITS, RESOURCES, type Command, type GameState, type ModCommand, type Hand, type Resource } from '../types.ts';
import type { ModuleBot } from './api.ts';
import { short, wantedCost, neededResources, type BotLevel } from '../bots.ts';

/** Every legal command of rule set `id` for this seat right now. */
export const modLegal = (state: GameState, seat: number, id: string): ModCommand[] => legalCommands(state, seat).filter((c): c is ModCommand => c.type.startsWith(`${id}.`));

/** A normal turn: rolled, nothing open, this seat's turn (or its special-build turn). */
export const freeToAct = (state: GameState, seat: number): boolean => state.phase === 'main' && seat === state.current && state.hasRolled && state.pending.length === 0;

/** Would the core plan build a city or a settlement right now? A rule set's own spending waits for that. */
export function coreWouldBuild(state: GameState, seat: number): boolean {
  const hand = state.players[seat].hand;
  const p = pieceCount(state, seat);
  if (canAfford(hand, costOf(state, seat, 'city')) && p.city < PIECE_LIMITS.city && legalCitySpots(state, seat).length) return true;
  return canAfford(hand, costOf(state, seat, 'settlement')) && p.settlement < PIECE_LIMITS.settlement && legalSettlementSpots(state, seat).length > 0;
}

/** After paying `cost`, can this seat still afford a settlement or city it has a spot for? (so a side purchase never blocks a point) */
export function keepsCoreBuild(state: GameState, seat: number, cost: Hand): boolean {
  if (!coreWouldBuild(state, seat)) return true;
  const hand: Hand = { ...state.players[seat].hand };
  for (const [r, n] of Object.entries(cost)) hand[r] = (hand[r] ?? 0) - n;
  return (
    (canAfford(hand, costOf(state, seat, 'city')) && legalCitySpots(state, seat).length > 0) ||
    (canAfford(hand, costOf(state, seat, 'settlement')) && legalSettlementSpots(state, seat).length > 0)
  );
}

/** How many cards the seat still lacks for what it is saving for. */
export const shortOfGoal = (state: GameState, seat: number, level: BotLevel): number => short(state.players[seat].hand, wantedCost(state, seat, level));

/** The resource this seat most wants right now that the bank still has (or null). */
export function mostWanted(state: GameState, seat: number, level: BotLevel, not?: string): Resource | null {
  return neededResources(state, seat, level).find((r) => r !== not && state.bank[r] > 0) ?? null;
}

/** The resource card this seat can best spare (the one it holds the most of beyond its goal), or null. */
export function mostSpare(state: GameState, seat: number, level: BotLevel, min = 1): Resource | null {
  const want = wantedCost(state, seat, level);
  const hand = state.players[seat].hand;
  let best: Resource | null = null;
  let spare = min - 1;
  for (const r of RESOURCES) {
    const s = hand[r] - (want[r] ?? 0);
    if (s > spare) (best = r), (spare = s);
  }
  return best;
}

/** The answer to a "take one free resource" prompt (Fortune Deck, Consolation Prize, Underdog Coin): what we need most, or decline if the bank has none. */
export const pickBot = (id: 'consolation' | 'charity' | 'eventDeck'): ModuleBot => ({
  prompt: (state, seat, _pending, level) => ({ type: `${id}.pick`, resource: mostWanted(state, seat, level) }),
});
