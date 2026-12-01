import { handTotal } from '../../rules.ts';
import type { GameState, ModCommand } from '../../types.ts';
import type { ModuleBot } from '../api.ts';
import { freeToAct, modLegal, mostWanted, mostSpare, shortOfGoal } from '../botkit.ts';
import { robberHex } from '../../bots.ts';
import { hs } from './index.ts';

/** How much a helper is worth keeping (higher is better). Marlow, Juno and Hazel only act when the moment comes. */
const RANK: Record<string, number> = { rosa: 8, ada: 8, tilly: 7, barnaby: 7, pip: 6, finn: 5, otto: 4, marlow: 2, hazel: 3, juno: 3 };

const holds = (state: GameState, seat: number) => hs(state).held[seat];

/**
 * Helping Hands. Use the helper the moment it pays (free cards first), trade a weak helper for a better one in
 * the display, and answer Juno's guard prompt by sending the robber off our tiles.
 */
export const helpersBot: ModuleBot = {
  prompt(state, seat, p, level) {
    if (p.kind !== 'helpers.guard') return null;
    const legal = modLegal(state, seat, 'helpers');
    const hex = p.hex as string | undefined;
    const mine = !!hex && Object.entries(state.buildings).some(([v, b]) => b.owner === seat && state.board.vertices[v].hexes.includes(hex));
    if (!mine) return { type: 'helpers.pass' };
    // Where would the robber hurt the others most (never on us)? Pirate guards just take any other tile.
    const best = p.piece === 'robber' || p.piece === undefined ? robberHex({ ...state, board: { ...state.board, robber: hex! } }, seat, level) : undefined;
    const pick = legal.find((c) => c.type === 'helpers.use' && c.hex === best) ?? legal.find((c) => c.type === 'helpers.use');
    return pick ?? { type: 'helpers.pass' };
  },

  turn(state, seat, level) {
    if (level === 'easy' || state.phase !== 'main') return null;
    const legal = modLegal(state, seat, 'helpers');
    if (!legal.length) return null;
    const mine = holds(state, seat);
    const use = (c: ModCommand) => c.type === 'helpers.use' && c.helper === mine;

    // Hazel: a 7 is about to cost us cards.
    if (state.pending.some((x) => x.kind === 'discard' && x.seat === seat)) return legal.find((c) => use(c) && mine === 'hazel') ?? null;
    if (!freeToAct(state, seat)) return null;

    const hand = state.players[seat].hand;
    const short = shortOfGoal(state, seat, level);
    switch (mine) {
      case 'rosa':
      case 'ada': {
        const want = mostWanted(state, seat, level);
        return legal.find((c) => use(c) && c.resource === want) ?? legal.find(use) ?? null;
      }
      case 'barnaby':
        return legal.find(use) ?? null;
      case 'tilly': {
        const give = mostSpare(state, seat, level, 2);
        const get = give && short > 0 ? mostWanted(state, seat, level, give) : null;
        return legal.find((c) => use(c) && c.give === give && c.resource === get) ?? null;
      }
      case 'pip': {
        if (short !== 1) return null;
        const missing = mostWanted(state, seat, level);
        const c = legal.find((x) => use(x) && x.drop === missing);
        return c ?? null;
      }
      case 'finn':
        return legal.filter(use).sort((a, b) => handTotal(state.players[b.target as number].hand) - handTotal(state.players[a.target as number].hand))[0] ?? null;
      case 'otto':
        return handTotal(hand) >= 4 ? (legal.find(use) ?? null) : null;
      default:
        break;
    }

    // Swap a weak (or missing) helper for the best one on offer.
    const swaps = legal.filter((c) => c.type === 'helpers.swap');
    const rank = (h: string | null | undefined) => (h ? (RANK[h] ?? 0) : 0);
    const best = swaps.sort((a, b) => rank(b.take as string) - rank(a.take as string))[0];
    if (best && rank(best.take as string) >= rank(mine) + 2) return best;
    return null;
  },
};
