// Oil Wells (oil). Owner: workstream C. Rules: docs/EXPANSIONS.md "Oil Wells".
// Stub: fill in using the RulesModule API (engine/modules/api.ts).

import type { RulesModule } from '../api.ts';

export const oil: RulesModule = {
  id: 'oil',
  name: 'Oil Wells',
  blurb: 'Oil to refine or lock away for points, but too much refining brings disasters.',
  group: 'addon',
  cards: { oil: 15 },
};
