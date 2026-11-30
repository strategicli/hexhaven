// Consolation Prize (consolation). Owner: workstream E. Rules: docs/EXPANSIONS.md "Consolation Prize".
// Stub: fill in using the RulesModule API (engine/modules/api.ts).

import type { RulesModule } from '../api.ts';

export const consolation: RulesModule = {
  id: 'consolation',
  name: 'Consolation Prize',
  blurb: 'If a roll gives you nothing, take one resource of your choice.',
  group: 'catchup',
};
