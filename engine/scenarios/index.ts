// Hand-made boards, stored as JSON data. To add one: drop a .json file here (format:
// Scenario in engine/board.ts) and add one import line below. Workstream A (sea) owns
// the island scenarios; anyone may add boards that need no module.

import type { Scenario } from '../board.ts';
import classic from './classic.json' with { type: 'json' };
import seaFirstVoyage from './sea-first-voyage.json' with { type: 'json' };
import seaTwinShores from './sea-twin-shores.json' with { type: 'json' };
import seaSpiceChain from './sea-spice-chain.json' with { type: 'json' };
import seaHiddenCoast from './sea-hidden-coast.json' with { type: 'json' };
import seaGrandFleet from './sea-grand-fleet.json' with { type: 'json' };

export { boardFromScenario, type Scenario } from '../board.ts';

export const SCENARIOS: Record<string, Scenario> = Object.fromEntries(
  ([classic, seaFirstVoyage, seaTwinShores, seaSpiceChain, seaHiddenCoast, seaGrandFleet] as Scenario[]).map((s) => [s.id, s]),
);
