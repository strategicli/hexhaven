// Gold River (river). Owner: workstream D. Rules: docs/EXPANSIONS.md "Gold River".
// Stub: fill in using the RulesModule API (engine/modules/api.ts).

import type { RulesModule } from '../api.ts';

export const river: RulesModule = {
  id: 'river',
  name: 'Gold River',
  blurb: 'Build along the river for gold coins. Richest player gains a point, poorest loses one.',
  group: 'addon',
};
