import { legalSettlementSpots, victoryPoints } from '../../rules.ts';
import { RESOURCES, type GameState, type ModCommand, type Resource } from '../../types.ts';
import type { ModuleBot } from '../api.ts';
import { freeToAct, keepsCoreBuild, modLegal } from '../botkit.ts';
import { pipsOf, siteValue, vertexOpen, wantedCost, type BotLevel } from '../../bots.ts';
import { cfgOf, edgeHexes, isLandTerrain, seaOf, terrainAt } from './geometry.ts';
import { shipCost, setupShipSpots, shipSide } from './ships.ts';
import { claimableIsland, pirateVictims } from './index.ts';

/** What reaching a corner is worth (in pips of production): its production, gold under it, and the island bonus it would claim. */
function cornerValue(state: GameState, seat: number, v: string, level: BotLevel): number {
  const info = state.board.vertices[v];
  let val = siteValue(state, seat, v, level);
  for (const h of info.hexes) {
    const hex = state.board.hexes.find((x) => x.id === h);
    if (hex?.terrain === 'gold') val += pipsOf(hex.number) * 1.1; // a gold tile pays any resource
  }
  if (claimableIsland(state, v)) val += (level === 'hard' ? 8 : 6) * (cfgOf(state.board).islandBonus ?? 1);
  return val;
}

/** A corner a new home could go on, but cannot yet (it is not joined to our route). */
const sitesNeedingShips = (state: GameState, seat: number): ((v: string) => boolean) => {
  const now = new Set(legalSettlementSpots(state, seat));
  return (v) => !state.buildings[v] && !now.has(v) && vertexOpen(state, v) && state.board.vertices[v].hexes.some((h) => isLandTerrain(terrainAt(state.board, h)));
};

const STEP_COST = [0, 1, 3.2, 5.6];

/** The best corner reachable by laying a ship on `edge` and up to two more beyond it, with the travel cost taken off. */
function reach(state: GameState, seat: number, level: BotLevel, edge: string, ok: (v: string) => boolean, depth = 1): number {
  let best = -Infinity;
  for (const v of state.board.edges[edge].vertices) {
    if (ok(v)) best = Math.max(best, cornerValue(state, seat, v, level) - STEP_COST[depth]);
    const b = state.buildings[v];
    if (depth < 3 && !(b && b.owner !== seat)) {
      for (const e of state.board.vertices[v].edges) if (e !== edge && shipSide(state, e)) best = Math.max(best, reach(state, seat, level, e, ok, depth + 1));
    }
  }
  return best;
}

/** Where a pirate on `hex` would hurt: rivals' ships beside it (more for the leaders), a steal from a leader; never our own ships. */
function pirateScore(state: GameState, seat: number, hex: string): number {
  const mine = victoryPoints(state, seat);
  let s = 0;
  for (const [e, owner] of Object.entries(seaOf(state).ships)) {
    if (!edgeHexes(state.board, e).includes(hex)) continue;
    s += owner === seat ? -3 : 0.5 + 0.15 * victoryPoints(state, owner);
  }
  if (pirateVictims(state, hex, seat).some((v) => victoryPoints(state, v) >= mine - 1)) s += 2;
  return s;
}

/**
 * Open Seas. Sail where a new home would score: toward open corners with good production, gold, and islands nobody
 * has claimed. Choose a ship for the second starting road when a good corner is that close. Aim the pirate at the
 * leaders' ships. Spend gold picks on what we are missing.
 */
export const seaBot: ModuleBot = {
  prompt(state, seat, p, level) {
    if (p.kind !== 'sea.goldPick') return null;
    const want = wantedCost(state, seat, level);
    const have = { ...state.players[seat].hand };
    const bank = { ...state.bank };
    const picks: Resource[] = [];
    for (let i = 0; i < (p.count as number); i++) {
      const r = RESOURCES.filter((q) => bank[q] > 0).sort((a, b) => (want[b] ?? 0) - have[b] - ((want[a] ?? 0) - have[a]))[0];
      if (!r) break;
      picks.push(r);
      have[r]++;
      bank[r]--;
    }
    return { type: 'sea.goldPick', resources: picks };
  },

  turn(state, seat, level) {
    if (level === 'easy') return null;
    const sea = seaOf(state);

    // ---- setup: a ship instead of a road for the second starting piece ----
    if (state.phase === 'setup') {
      const v = state.setup?.vertex;
      if (!v || seat !== state.current || state.setup!.step < state.players.length) return null;
      const legal = modLegal(state, seat, 'sea');
      const ok = sitesNeedingShips(state, seat);
      const ships = setupShipSpots(state, v)
        .map((e) => [e, reach(state, seat, level, e, ok)] as const)
        .sort((a, b) => b[1] - a[1]);
      if (sea.shipNext) {
        const c = legal.find((x) => x.type === 'sea.buildShip' && x.edge === ships[0]?.[0]);
        return c ?? legal.find((x) => x.type === 'sea.buildShip') ?? null;
      }
      if (ships[0] && ships[0][1] >= 7 && legal.some((x) => x.type === 'sea.chooseShip')) return { type: 'sea.chooseShip', ship: true };
      return null;
    }

    // ---- the pirate: when the robber prompt is ours, take it if it hurts a leader's fleet ----
    const robber = state.pending.find((x) => x.kind === 'moveRobber' && x.seat === seat);
    if (robber && !state.pending.some((x) => x.kind === 'discard')) {
      const moves = modLegal(state, seat, 'sea').filter((c) => c.type === 'sea.movePirate');
      const freeMine = Object.entries(sea.ships).some(([e, o]) => o === seat && edgeHexes(state.board, e).includes(sea.pirate)) ? 1.5 : 0;
      const best = moves.map((c) => [c, pirateScore(state, seat, c.hex as string) + freeMine] as const).sort((a, b) => b[1] - a[1])[0];
      return best && best[1] >= (level === 'hard' ? 2.5 : 3.5) ? best[0] : null;
    }

    if (!freeToAct(state, seat)) return null;
    const legal = modLegal(state, seat, 'sea');
    if (!legal.length) return null;
    const ok = sitesNeedingShips(state, seat);
    const need = level === 'hard' ? 2 : 3;

    // ---- build a ship toward a good open corner (after the usual builds) ----
    const builds = legal.filter((c) => c.type === 'sea.buildShip');
    if (builds.length && keepsCoreBuild(state, seat, shipCost(state))) {
      const best = builds.map((c) => [c, reach(state, seat, level, c.edge as string, ok)] as const).sort((a, b) => b[1] - a[1])[0];
      if (best && best[1] >= need) return best[0];
    }

    // ---- move a ship that goes nowhere to where it can ----
    if (level === 'hard') {
      const moves = legal.filter((c): c is ModCommand => c.type === 'sea.moveShip');
      const best = moves.map((c) => [c, reach(state, seat, level, c.edge as string, ok) - Math.max(0, reach(state, seat, level, c.from as string, ok))] as const).sort((a, b) => b[1] - a[1])[0];
      if (best && best[1] >= 3) return best[0];
    }
    return null;
  },
};
