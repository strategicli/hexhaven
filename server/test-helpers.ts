// Shared by the server tests: play out the setup phase so a test can reach the main game.

import { legalCommands } from '../engine/index.ts';
import type { Rooms } from './rooms.ts';

/** Everyone takes the first legal setup move until the main phase begins. `tokens[seat]` is that seat's token. */
export async function finishSetup(rooms: Rooms, code: string, tokens: string[]): Promise<void> {
  for (;;) {
    const { state } = await rooms.view(code);
    if (!state || state.phase !== 'setup') return;
    await rooms.command(code, tokens[state.current], legalCommands(state, state.current)[0]);
  }
}
