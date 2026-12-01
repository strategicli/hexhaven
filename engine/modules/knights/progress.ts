// Keeps & Raiders progress cards: the three 18-card decks (docs/EXPANSIONS.md "Progress card decks").

import type { Track } from './state.ts';

export interface CardDef {
  track: Track;
  count: number;
  name: string;
  /** Player-facing one-line effect. */
  text: string;
  /** Played at once when drawn (+1 VP, KNT-47). */
  vp?: boolean;
  /** Played before rolling (Alchemy, KNT-50). */
  beforeRoll?: boolean;
}

export const CARDS: Record<string, CardDef> = {
  // Trade (yellow)
  marketStall: { track: 'trade', count: 4, name: 'Market Stall', text: 'Put the merchant next to one of your homes: +1 point and 2:1 trades of that tile.' },
  resourceSweep: { track: 'trade', count: 3, name: 'Resource Sweep', text: 'Name a resource. Every other player gives you 1 of it.' },
  goodsSweep: { track: 'trade', count: 2, name: 'Goods Sweep', text: 'Name a trade good. Every other player gives you 1 of it.' },
  silverTongue: { track: 'trade', count: 2, name: 'Silver Tongue', text: 'Take 2 random cards from a player with more points than you.' },
  harvestOrder: { track: 'trade', count: 3, name: 'Harvest Order', text: 'Take any 2 resources from the bank.' },
  commodityOrder: { track: 'trade', count: 2, name: 'Commodity Order', text: 'Take any 2 trade goods from the bank.' },
  roadCrew: { track: 'trade', count: 2, name: 'Road Crew', text: 'Build 2 roads for free.' },
  // Politics (blue)
  recruitPair: { track: 'politics', count: 4, name: 'Recruit Pair', text: 'Build 2 basic knights for free.' },
  drillGround: { track: 'politics', count: 3, name: 'Drill Ground', text: 'Promote up to 2 of your knights for free.' },
  muster: { track: 'politics', count: 2, name: 'Muster', text: 'Wake all your knights for free (they cannot act this turn).' },
  roadInspector: { track: 'politics', count: 2, name: 'Road Inspector', text: 'Remove a road with an open end.' },
  turncoat: { track: 'politics', count: 2, name: 'Turncoat', text: 'A player with more points removes a knight; you may place one of the same level.' },
  quietSpy: { track: 'politics', count: 4, name: 'Quiet Spy', text: 'Take a random progress card from another player.' },
  constitution: { track: 'politics', count: 1, name: 'Constitution', text: '+1 point, at once.', vp: true },
  // Science (green)
  irrigation: { track: 'science', count: 3, name: 'Irrigation', text: 'Take 2 grain for each fields tile next to your homes.' },
  deepMining: { track: 'science', count: 3, name: 'Deep Mining', text: 'Take 2 ore for each mountains tile next to your homes.' },
  alchemy: { track: 'science', count: 2, name: 'Alchemy', text: 'Before you roll: choose both number dice.', beforeRoll: true },
  inventor: { track: 'science', count: 2, name: 'Inventor', text: 'Swap the numbers on two tiles (not 2, 6, 8 or 12).' },
  apothecary: { track: 'science', count: 2, name: 'Apothecary', text: 'Your next city this turn costs 2 ore + 1 grain.' },
  crane: { track: 'science', count: 3, name: 'Crane', text: 'Your next improvement this turn costs 1 less trade good.' },
  engineer: { track: 'science', count: 2, name: 'Engineer', text: 'Build one city wall for free.' },
  printingPress: { track: 'science', count: 1, name: 'Printing Press', text: '+1 point, at once.', vp: true },
};

/** Every card of a track, unshuffled. KNT-10/COMB-10: Alchemy is removed when Fortune Deck is on. */
/** With `big` (option knights.bigDeck at 5-6 players; our old rule, not the official one) every card that has 3 or more copies gets one more: 21 cards a deck. */
export function deckList(track: Track, noAlchemy: boolean, big = false, options?: Record<string, boolean | number>): string[] {
  const out: string[] = [];
  for (const [id, c] of Object.entries(CARDS)) {
    if (c.track !== track || (noAlchemy && id === 'alchemy')) continue;
    const set = options?.[`knights.deck.${id}`];
    const n = typeof set === "number" ? set : c.count + (big && c.count >= 3 ? 1 : 0);
    for (let i = 0; i < n; i++) out.push(id);
  }
  return out;
}
