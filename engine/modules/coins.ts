// Gold coins: shared by Gold River (river) and Underdog Coin (charity). Coins are not
// cards: they are never stolen, discarded or counted in the hand limit.
// Stored in state.ext.coins as one number per seat. Only exists when river is on.

import type { GameState } from '../types.ts';
import { isOn } from './api.ts';

export const coinsOn = (state: GameState): boolean => isOn(state, 'river');

export function coins(state: GameState, seat: number): number {
  return (state.ext.coins as number[] | undefined)?.[seat] ?? 0;
}

/** Apply-time only (pure). Creates the purse on first use. */
export function addCoins(s: GameState, seat: number, n: number): void {
  const purse = (s.ext.coins ??= s.players.map(() => 0)) as number[];
  purse[seat] = Math.max(0, purse[seat] + n);
}
