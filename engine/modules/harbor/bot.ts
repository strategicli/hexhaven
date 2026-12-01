import type { Command } from '../../types.ts';
import type { ModuleBot } from '../api.ts';
import { freeToAct } from '../botkit.ts';
import { harborPoints, rightHolder } from './index.ts';
import { opt } from '../api.ts';
import { legalCommands } from '../../game.ts';

/** Harbor Master: when a home or city on a harbor corner would win (or keep) the 2-point title, build it before the usual plan. */
export const harborBot: ModuleBot = {
  turn(state, seat, level) {
    if (level === 'easy' || !freeToAct(state, seat)) return null;
    const pts = harborPoints(state);
    const holder = state.ext.harbor.holder as number | null;
    const keepOnTie = !opt(state, 'harbor', 'tieUnheld');
    const corners = new Set(state.board.ports.flatMap((p) => state.board.edges[p.edge].vertices));
    let best: { cmd: Command; gain: number } | null = null;
    for (const cmd of legalCommands(state, seat)) {
      if (cmd.type !== 'placeSettlement' && cmd.type !== 'placeCity') continue;
      const v = cmd.vertex as string;
      if (!corners.has(v)) continue;
      const gain = 1;
      const after = pts.slice();
      after[seat] += gain;
      const wins = rightHolder(after, holder, keepOnTie) === seat && holder !== seat;
      // Defend: a rival is within one harbor point of the title I hold.
      const defends = holder === seat && pts.some((p, s) => s !== seat && p >= pts[seat] - 1);
      if ((wins || defends) && (!best || gain > best.gain)) best = { cmd, gain };
    }
    return best?.cmd ?? null;
  },
};

