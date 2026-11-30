// Open Seas (sea). Owner: workstream A. Rules: docs/EXPANSIONS.md "Open Seas".
// Stub: fill in using the RulesModule API (engine/modules/api.ts).

import type { RulesModule } from '../api.ts';

export const sea: RulesModule = {
  id: 'sea',
  name: 'Open Seas',
  blurb: 'Ships, sea and gold tiles, and islands to discover.',
  group: 'expansion',
  options: {
    fog: { label: 'Hidden tiles: some sea tiles are face down until a ship or road reaches them', default: false },
  },
};
