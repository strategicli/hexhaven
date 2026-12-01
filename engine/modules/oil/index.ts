// Oil Wells (oil). Rules: docs/EXPANSIONS.md "Oil Wells" (OIL-1 .. OIL-16).
// Wells are static (board.ext.oil.wells). Oil is a card kind declared below, so it joins the
// bank, hands, trades, steals and the 7-card limit for free. Pollution, this turn's refine
// count and each player's reserve tokens live in state.ext.oil.

import type { RulesModule } from '../api.ts';
import { fail, needFree, ok, opt } from "../api.ts";
import { hexNeighbors, hexId } from '../../board.ts';
import { shuffle } from '../../rng.ts';
import { pieceCount, limits } from '../../rules.ts';
import { RESOURCES } from '../../types.ts';
import type { Command, GameState, ModCommand } from '../../types.ts';

export interface OilState {
  pollution: number;
  /** Refines done this turn (max 2). */
  refined: number;
  /** Reserve tokens by seat (max 3, 1 VP each). */
  reserve: number[];
}

export const MAX_REFINES = 2;
export const MAX_RESERVE = 3;
export const DISASTER_AT = 6;
// Advanced rules: the numbers in this game (the constants above are the standard values).
export const disasterAt = (s: GameState): number => opt<number>(s, "oil", "disasterAt");
export const maxRefines = (s: GameState): number => opt<number>(s, "oil", "maxRefines");
export const maxReserve = (s: GameState): number => opt<number>(s, "oil", "maxReserve");

export const oilState = (s: { ext: Record<string, any> }): OilState => s.ext.oil;
export const wellsOf = (s: { board: { ext?: Record<string, any> } }): string[] => s.board.ext?.oil?.wells ?? [];

const NOT_WELL = new Set(['desert', 'gold', 'fog', 'lake', 'sea']);

/** Does Keeps & Raiders protect the city on `v`? Reads its metropolis list without depending on it. */
const immune = (state: GameState, v: string): boolean =>
  Object.values((state.ext.knights?.metro ?? {}) as Record<string, { vertex?: string } | null>).some((m) => m?.vertex === v);

/** Cities a flood on `hex` would reduce, in vertex order. A city is spared if it is protected, or if its owner has no free house piece to take its place (see HANDOFF). */
function floodable(state: GameState, hex: string): string[] {
  const spare: Record<number, number> = {};
  const out: string[] = [];
  for (const [v, info] of Object.entries(state.board.vertices)) {
    const b = state.buildings[v];
    if (!b || b.kind !== 'city' || !info.hexes.includes(hex) || immune(state, v)) continue;
    spare[b.owner] ??= limits(state).settlement - pieceCount(state, b.owner).settlement;
    if (spare[b.owner] <= 0) continue;
    spare[b.owner]--;
    out.push(v);
  }
  return out;
}

export const oil: RulesModule = {
  id: 'oil',
  name: 'Oil Wells',
  blurb: 'Oil to refine or lock away for points, but too much refining brings disasters.',
  group: 'addon',
  cards: { oil: 15 },
  options: {
    "bank.oil": { label: "Oil in the bank", default: 15, bigDefault: 23, min: 3, max: 99, adv: true, lock: true, group: "Oil" },
    disasterAt: { label: "Pollution that floods a well", default: 6, min: 2, max: 20, adv: true, lock: true, group: "Oil" },
    maxRefines: { label: "Refines per turn", default: 2, min: 1, max: 9, adv: true, group: "Oil" },
    maxReserve: { label: "Reserve points a player may lock away", default: 3, min: 0, max: 20, adv: true, lock: true, group: "Oil" },
  },

  // ---- setup (OIL-1) ----
  board(board, { rng, players }) {
    const want = players >= 5 ? 6 : 4; // 5-6 players: six wells on the bigger board
    const home = new Set<string>(board.ext?.sea?.homeHexes ?? []);
    const cands = board.hexes.filter((h) => h.number !== null && h.number !== 6 && h.number !== 8 && !NOT_WELL.has(h.terrain));
    const terrains = new Set(cands.map((h) => h.terrain)).size;
    const pick = (distinct: boolean) => {
      const wells: typeof cands = [];
      // Home island first when there is one; then the rest.
      for (const h of [...shuffle(rng, cands.filter((c) => home.has(c.id))), ...shuffle(rng, cands.filter((c) => !home.has(c.id)))]) {
        if (wells.length === want) break;
        const adj = hexNeighbors(h.q, h.r).map(([q, r]) => hexId(q, r));
        if (wells.some((w) => adj.includes(w.id) || (distinct && wells.length < 4 && w.terrain === h.terrain))) continue;
        wells.push(h);
      }
      return wells;
    };
    let best = pick(terrains >= 4);
    for (let t = 0; t < 30 && best.length < want && terrains >= 4; t++) best = pick(true);
    if (best.length < want) best = pick(false);
    if (best.length < 2) throw new Error('Oil Wells needs at least 2 land tiles with numbers other than 6 and 8');
    return { ...board, ext: { ...board.ext, oil: { wells: best.map((h) => h.id) } } };
  },

  init(s) {
    s.ext.oil = { pollution: 0, refined: 0, reserve: s.players.map(() => 0) } satisfies OilState;
  },

  // ---- production (OIL-10): settlement 1 oil, city 2; the core's bank-shortage rule applies ----
  production(state, total, owed) {
    if (total === 7) return;
    for (const id of wellsOf(state)) {
      if (id === state.board.robber || state.board.hexes.find((h) => h.id === id)!.number !== total) continue;
      for (const [vid, v] of Object.entries(state.board.vertices)) {
        const b = state.buildings[vid];
        if (!b || !v.hexes.includes(id)) continue;
        const hand = (owed[b.owner] ??= {});
        hand.oil = (hand.oil ?? 0) + (b.kind === 'city' ? 2 : 1);
      }
    }
  },

  // OIL-15: oil never goes to or comes from the bank.
  guard: (_state, _seat, c) => (c.type === 'bankTrade' && (c.give === 'oil' || c.get === 'oil') ? 'Oil can only be traded between players' : null),

  vp: (state, seat) => oilState(state).reserve[seat],

  // ---- commands (OIL-11, OIL-12, OIL-13) ----
  decide(state, seat, cmd, rng) {
    const bad = problem(state, seat, cmd);
    if (bad) return fail(bad);
    const x = oilState(state);
    if (cmd.type === 'oil.lock') return ok({ type: 'oil.locked', seat, tokens: x.reserve[seat] + 1 });
    // OIL-13: the flood rides in the same event, so no saved or undone log can stop between the two.
    const pollution = x.pollution + 1;
    let disaster: { hex: string | null; reduced: string[] } | undefined;
    if (pollution >= disasterAt(state)) {
      const hits = wellsOf(state).filter((w) => floodable(state, w).length);
      const hex = hits.length ? hits[Math.floor(rng() * hits.length)] : null;
      disaster = { hex, reduced: hex ? floodable(state, hex) : [] };
    }
    return ok({ type: 'oil.refined', seat, resources: (cmd as ModCommand).resources, pollution: disaster ? 0 : pollution, ...(disaster ? { disaster } : {}) });
  },

  apply(s, e) {
    const x = oilState(s);
    switch (e.type) {
      case 'oil.refined': {
        const p = s.players[e.seat as number];
        p.hand.oil--;
        s.bank.oil++;
        for (const r of e.resources as string[]) {
          p.hand[r]++;
          s.bank[r]--;
        }
        x.pollution = e.pollution as number;
        x.refined++;
        const flood = e.disaster as { reduced: string[] } | undefined;
        for (const v of flood?.reduced ?? []) s.buildings[v] = { kind: 'settlement', owner: s.buildings[v].owner };
        break;
      }
      case 'oil.locked':
        s.players[e.seat as number].hand.oil -= 2;
        s.bank.oil += 2;
        x.reserve[e.seat as number] = e.tokens as number;
        break;
    }
  },

  after(s, e) {
    if (e.type === 'turnEnded' || e.type === 'admin.currentSet') oilState(s).refined = 0;
  },

  legal(state, seat) {
    if (needFree(state, seat)) return [];
    const cands: Command[] = [{ type: 'oil.lock' }];
    for (let i = 0; i < RESOURCES.length; i++) for (let j = i; j < RESOURCES.length; j++) cands.push({ type: 'oil.refine', resources: [RESOURCES[i], RESOURCES[j]] });
    return cands.filter((c) => !problem(state, seat, c));
  },

  describe(e, before) {
    const name = (seat: unknown) => before?.players[seat as number]?.name ?? `Seat ${(seat as number) + 1}`;
    switch (e.type) {
      case 'oil.refined': {
        const text = `${name(e.seat)} refined 1 oil into ${(e.resources as string[]).join(' + ')}`;
        const d = e.disaster as { hex: string | null; reduced: string[] } | undefined;
        if (!d) return `${text} (pollution ${e.pollution} of ${(before ? disasterAt(before) : DISASTER_AT)})`;
        const n = d.reduced.length;
        return d.hex === null
          ? `${text}. Pollution hit its limit, but no well had a city to flood`
          : `${text}. Pollution hit its limit: a well flooded and ${n} ${n === 1 ? 'city fell back to a settlement' : 'cities fell back to settlements'}`;
      }
      case 'oil.locked':
        return `${name(e.seat)} locked away 2 oil for a point (${e.tokens} of ${(before ? maxReserve(before) : MAX_RESERVE)})`;
      default:
        return e.type;
    }
  },

  check(state) {
    const x = oilState(state);
    if (x.pollution < 0 || x.pollution >= disasterAt(state)) return `pollution ${x.pollution}`;
    if (x.refined < 0 || x.refined > maxRefines(state)) return `refined ${x.refined} times in a turn`;
    if (x.reserve.some((r) => r < 0 || r > maxReserve(state))) return 'bad reserve count';
    return null;
  },
};

/** Why `seat` cannot do this oil command now, or null. */
function problem(state: GameState, seat: number, c: Command): string | null {
  const bad = needFree(state, seat);
  if (bad) return bad;
  const x = oilState(state);
  const hand = state.players[seat].hand;
  if (c.type === 'oil.lock') {
    if (hand.oil < 2) return 'Locking away needs 2 oil';
    return x.reserve[seat] >= maxReserve(state) ? `You already have ${maxReserve(state)} reserve tokens` : null;
  }
  if (c.type !== 'oil.refine') return 'Unknown oil command';
  if (x.refined >= maxRefines(state)) return `You can refine only ${maxRefines(state) === 2 ? "twice" : maxRefines(state) + " times"} a turn`;
  if (hand.oil < 1) return 'Refining needs 1 oil';
  const pick = (c as ModCommand).resources as unknown;
  if (!Array.isArray(pick) || pick.length !== 2 || !pick.every((r) => (RESOURCES as readonly unknown[]).includes(r))) return 'Choose 2 resources';
  for (const r of new Set<string>(pick)) if (state.bank[r] < pick.filter((q) => q === r).length) return 'The bank does not have that';
  return null;
}
