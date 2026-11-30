// Helping Hands (helpers). Owner: workstream E. Rules: docs/EXPANSIONS.md "Helping Hands".
// Stub: fill in using the RulesModule API (engine/modules/api.ts).

import type { RulesModule } from '../api.ts';

export const helpers: RulesModule = {
  id: 'helpers',
  name: 'Helping Hands',
  blurb: 'Players who are behind get a helper card with a once-per-turn power.',
  group: 'catchup',
};
