// Underdog Coin (charity). Owner: workstream E. Rules: docs/EXPANSIONS.md "Underdog Coin".
// Stub: fill in using the RulesModule API (engine/modules/api.ts).

import type { RulesModule } from '../api.ts';

export const charity: RulesModule = {
  id: 'charity',
  name: 'Underdog Coin',
  blurb: 'On a 7 or a roll nobody gains from, the last-place player gets a gold coin or a free resource.',
  group: 'catchup',
};
