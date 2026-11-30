// UI for Underdog Coin (charity). API: web/src/modules/api.ts. The coin itself is shown by Gold River.

import type { ModPending } from '../../../engine/index.ts';
import { PromptBox } from './eventDeck.tsx';
import type { ViewProps, WebModule } from './api.ts';

const Prompt = (p: ViewProps & { pending: ModPending }) => (
  <PromptBox view={p} pending={p.pending} title="Underdog bonus" hint="You are in last place. Take 1 resource from the bank, or pass." />
);

export const charity: WebModule = {
  id: 'charity',
  prompt: Prompt,
  promptText: (_p, mine, who) => (mine ? 'You are in last place: take a free resource' : `Waiting for ${who} to take their underdog resource`),
};
