// Fortune Deck (eventDeck). Owner: workstream E. Rules: docs/EXPANSIONS.md "Fortune Deck".
// Stub: fill in using the RulesModule API (engine/modules/api.ts).

import type { RulesModule } from '../api.ts';

export const eventDeck: RulesModule = {
  id: 'eventDeck',
  name: 'Fortune Deck',
  blurb: 'A 36-card deck replaces the dice, so rolls even out. Some cards bring events.',
  group: 'addon',
};
