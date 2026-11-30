// Harbor Master (harbor). Owner: workstream D. Rules: docs/EXPANSIONS.md "Harbor Master".
// Stub: fill in using the RulesModule API (engine/modules/api.ts).

import type { RulesModule } from '../api.ts';

export const harbor: RulesModule = {
  id: 'harbor',
  name: 'Harbor Master',
  blurb: '2 points for the player with the most homes on harbors.',
  group: 'addon',
};
