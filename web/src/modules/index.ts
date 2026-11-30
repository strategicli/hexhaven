// Registry of module UIs (same order as engine/modules/index.ts). Builders: do not edit;
// fill in your own web/src/modules/<id>.tsx.

import type { GameState } from '../../../engine/index.ts';
import { ICON, LABEL, RES_COLOR } from '../util.tsx';
import type { WebModule } from './api.ts';
import { sea } from './sea.tsx';
import { eventDeck } from './eventDeck.tsx';
import { knights } from './knights.tsx';
import { fish } from './fish.tsx';
import { oil } from './oil.tsx';
import { river } from './river.tsx';
import { caravan } from './caravan.tsx';
import { harbor } from './harbor.tsx';
import { helpers } from './helpers.tsx';
import { consolation } from './consolation.tsx';
import { charity } from './charity.tsx';

export const WEB_MODULES: readonly WebModule[] = [sea, eventDeck, knights, fish, oil, river, caravan, harbor, helpers, consolation, charity];

// Module cards join the shared card lookups, so hand/trade/discard pickers show them.
for (const m of WEB_MODULES) {
  for (const [k, c] of Object.entries(m.cards ?? {})) {
    ICON[k] = c.icon;
    LABEL[k] = c.label;
    RES_COLOR[k] = c.color;
  }
}

/** UI modules switched on in this game, in registry order. */
export function activeWeb(state: GameState): WebModule[] {
  const on = state.rules.modules;
  return on?.length ? WEB_MODULES.filter((m) => on.includes(m.id)) : [];
}

/** The UI module owning a prefixed type ("sea.goldPick"). */
export function webOwner(state: GameState, type: string): WebModule | undefined {
  const id = type.slice(0, type.indexOf('.'));
  return activeWeb(state).find((m) => m.id === id);
}
