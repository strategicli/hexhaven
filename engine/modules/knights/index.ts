// Keeps & Raiders (knights). Owner: workstream B. Rules: docs/EXPANSIONS.md "Keeps & Raiders".
// Stub: fill in using the RulesModule API (engine/modules/api.ts).

import type { RulesModule } from '../api.ts';

export const knights: RulesModule = {
  id: 'knights',
  name: 'Keeps & Raiders',
  blurb: 'Commodities, city upgrades, knights and raider attacks. First to 13 points.',
  group: 'expansion',
  rules: { victoryPoints: 13 },
  cards: { paper: 12, cloth: 12, coin: 12 },
};
