// UI for Consolation Prize (consolation). API: web/src/modules/api.ts.

import type { ModPending } from '../../../engine/index.ts';
import { PromptBox } from './eventDeck.tsx';
import type { ViewProps, WebModule } from './api.ts';

const Prompt = (p: ViewProps & { pending: ModPending }) => (
  <PromptBox view={p} pending={p.pending} title="Consolation prize" hint="You are in last place and that roll gave you nothing. Take 1 resource from the bank, or pass." />
);

export const consolation: WebModule = {
  id: 'consolation',
  prompt: Prompt,
  promptText: (_p, mine, who) => (mine ? 'That roll gave you nothing: take a consolation resource' : `Waiting for ${who} to take a consolation resource`),
};
