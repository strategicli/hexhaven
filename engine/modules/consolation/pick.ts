// Shared by Fortune Deck, Consolation Prize and Underdog Coin: a prompt that offers one
// free resource of choice from the bank, or a decline. `resource: null` always works, so
// the prompt can never get stuck (even if the bank runs dry while prompts are open).

import { RESOURCES, type Command, type DecideResult, type GameState, type ModuleId } from '../../types.ts';
import { fail, myPending, ok } from '../api.ts';

export const bankResources = (state: GameState): string[] => RESOURCES.filter((r) => state.bank[r] > 0);

/** Every answer `seat` could give to its own `${id}.pick` prompt (bank resources, then decline). */
export function pickLegal(state: GameState, seat: number, id: ModuleId): Command[] {
  if (!myPending(state, seat, `${id}.pick`)) return [];
  return [...bankResources(state).map((resource) => ({ type: `${id}.pick` as const, resource })), { type: `${id}.pick` as const, resource: null }];
}

export function pickDecide(state: GameState, seat: number, cmd: Command, id: ModuleId): DecideResult {
  if (!myPending(state, seat, `${id}.pick`)) return fail('Nothing to pick');
  const r = (cmd as Record<string, unknown>).resource;
  if (r !== null && !(typeof r === 'string' && (RESOURCES as readonly string[]).includes(r))) return fail('Pick a resource or decline');
  if (r !== null && state.bank[r as string] < 1) return fail(`The bank is out of ${r}`);
  return ok({ type: `${id}.picked`, seat, resource: r });
}

/** Reducer for `${id}.picked`: take the resource (if any) and close the prompt. */
export function pickApply(s: GameState, id: ModuleId, seat: number, resource: string | null): void {
  const i = s.pending.findIndex((p) => p.kind === `${id}.pick` && p.seat === seat);
  if (i >= 0) s.pending.splice(i, 1);
  if (resource && s.bank[resource] > 0) {
    s.bank[resource]--;
    s.players[seat].hand[resource]++;
  }
}

/**
 * COMB-12: catch-up prompts wait until every earlier-stage prompt (gold picks, card events,
 * raiders...) is answered. On a 7 they sit beside the robber prompts instead.
 */
export function waitsForEarlierStage(state: GameState): boolean {
  return state.dice?.total !== 7 && state.pending.some((p) => !/^(consolation|charity)\./.test(p.kind));
}

/** Cards each seat received from a rolled event. */
export function gotFromRoll(gains: Record<number, Record<string, number>>): Record<number, number> {
  const out: Record<number, number> = {};
  for (const [seat, h] of Object.entries(gains)) out[+seat] = Object.values(h).reduce((a, b) => a + b, 0);
  return out;
}

/** A gold-tile pick still owed to `seat` counts as having received something (CON-2). */
export const owedGold = (state: GameState, seat: number): boolean => state.pending.some((p) => p.seat === seat && /^sea\.gold/.test(p.kind));

export { fail };

/**
 * Keep catch-up picks behind any prompt they wait for (a raider card draw pushed after them,
 * say), so the first open prompt can always be answered. Runs in both modules' `after`.
 */
export function sinkPicks(s: GameState): void {
  if (!waitsForEarlierStage(s)) return;
  const pick = (p: { kind: string }) => /^(consolation|charity)\./.test(p.kind);
  s.pending = [...s.pending.filter((p) => !pick(p)), ...s.pending.filter(pick)];
}
