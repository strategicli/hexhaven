// Open Seas: the random island map (SCN-10..17) and the checks every sea board must pass
// (SCN-6). The same helpers (terrain, numbers, harbors) were used to produce the hand-made
// boards in engine/scenarios/sea-*.json from drawn island shapes.
// All randomness comes from the `rng` passed in.

import { buildGraph, edgeKey, hexagonCoords, hexCornerKeys, hexId, hexNeighbors } from '../../board.ts';
import { shuffle, type Rng } from '../../rng.ts';
import { RESOURCES, type Hex, type Port, type Resource, type Terrain } from '../../types.ts';
import { isLandTerrain, islandsOf, type SeaCfg } from './geometry.ts';

export interface PortSpec {
  q: number;
  r: number;
  side: number;
  kind: Resource | 'any';
}

export interface SeaPlan {
  hexes: Hex[];
  ports: PortSpec[];
  ext: SeaCfg;
  robber: string;
}

const NUMBERS = [2, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 10, 11, 11, 12];
const TERRAIN_WEIGHTS: [Terrain, number][] = [['hills', 3], ['forest', 4], ['pasture', 4], ['fields', 4], ['mountains', 3]];
const TERRAIN_FOR: Record<string, Resource> = { hills: 'brick', forest: 'lumber', pasture: 'wool', fields: 'grain', mountains: 'ore' };

const coordMemo = new Map<string, [number, number]>();
const coords = (id: string): [number, number] => {
  let c = coordMemo.get(id);
  if (!c) coordMemo.set(id, (c = id.split(',').map(Number) as [number, number]));
  return c;
};
const nbrMemo = new Map<string, string[]>();
const nbrs = (id: string): string[] => {
  let out = nbrMemo.get(id);
  if (!out) {
    const [q, r] = coords(id);
    nbrMemo.set(id, (out = hexNeighbors(q, r).map(([a, b]) => hexId(a, b))));
  }
  return out;
};
export const hexDist = (a: string, b: string): number => {
  const [q1, r1] = coords(a);
  const [q2, r2] = coords(b);
  return Math.max(Math.abs(q1 - q2), Math.abs(r1 - r2), Math.abs(q1 - q2 + r1 - r2));
};
const ringOf = (id: string) => hexDist(id, '0,0');

// ---- terrain ----------------------------------------------------------------

/** `n` terrains in the base proportions (hills 3, forest 4, pasture 4, fields 4, mountains 3 of 18), shuffled. */
export function terrainBag(rng: Rng, n: number): Terrain[] {
  const quota = TERRAIN_WEIGHTS.map(([t, w]) => ({ t, k: Math.floor((n * w) / 18), frac: ((n * w) / 18) % 1 + rng() * 1e-6 }));
  let left = n - quota.reduce((a, q) => a + q.k, 0);
  for (const q of [...quota].sort((a, b) => b.frac - a.frac)) if (left-- > 0) q.k++;
  return shuffle(rng, quota.flatMap((q) => Array<Terrain>(q.k).fill(q.t)));
}

export interface TerrainPlan {
  /** Every home island (each must hold all five resources). */
  homes: string[][];
  /** Outer islands. */
  outer: string[][];
  deserts: number;
  golds: number;
  /** Forced gold / desert tiles (hand-made boards). */
  gold?: string[];
  desert?: string[];
}

/** SCN-12, SCN-13: gold on outer islands (at most one on a home island), deserts, then the proportional bag. */
export function assignTerrain(rng: Rng, p: TerrainPlan): Map<string, Terrain> | null {
  const home = p.homes.flat();
  const all = [...home, ...p.outer.flat()];
  const out = new Map<string, Terrain>();
  const gold: string[] = [...(p.gold ?? [])];
  if (!p.gold) {
    const onHome = p.outer.length === 0 || (p.golds >= 2 && rng() < 0.5) ? 1 : 0;
    gold.push(...shuffle(rng, home).slice(0, onHome));
    const islands = shuffle(rng, p.outer).map((isl) => shuffle(rng, isl));
    for (let i = 0; gold.length < p.golds && islands.length; i++) {
      const isl = islands[i % islands.length];
      if (isl.length) gold.push(isl.pop()!);
      if (i > 200) break;
    }
  }
  for (const g of gold) out.set(g, 'gold');
  const desert = [...(p.desert ?? [])];
  if (!p.desert) {
    desert.push(...shuffle(rng, home.filter((id) => !out.has(id))).slice(0, 1));
    const rest = shuffle(rng, all.filter((id) => !out.has(id) && !desert.includes(id)));
    while (desert.length < p.deserts && rest.length) desert.push(rest.pop()!);
  }
  for (const d of desert) out.set(d, 'desert');
  const free = all.filter((id) => !out.has(id));
  for (let attempt = 0; attempt < 200; attempt++) {
    const bag = terrainBag(rng, free.length);
    const t = new Map(out);
    free.forEach((id, i) => t.set(id, bag[i]));
    if (p.homes.every((h) => new Set(h.map((id) => t.get(id)).filter((x) => x && TERRAIN_FOR[x])).size === 5)) return t;
  }
  return null;
}

// ---- numbers ----------------------------------------------------------------

/** SCN-14: one token per tile; no two adjacent 6/8. `ids` are the tiles that take a token. */
export function assignNumbers(rng: Rng, ids: string[]): Map<string, number> | null {
  const tokens: number[] = [];
  for (let c = 0; c < Math.floor(ids.length / 18); c++) tokens.push(...NUMBERS);
  tokens.push(...shuffle(rng, NUMBERS).slice(0, ids.length % 18));
  const set = new Set(ids);
  const red = (n: number) => n === 6 || n === 8;
  const clash = (m: Map<string, number>, id: string) => red(m.get(id)!) && nbrs(id).some((n) => set.has(n) && red(m.get(n)!));
  const bad = (m: Map<string, number>) => ids.filter((id) => clash(m, id));
  let m = new Map<string, number>();
  for (let attempt = 0; attempt < 200; attempt++) {
    const t = shuffle(rng, tokens);
    m = new Map(ids.map((id, i) => [id, t[i]]));
    if (!bad(m).length) return m;
  }
  // Swap fix-ups: trade each clashing red token with a random tile and keep it if that helps.
  for (let i = 0; i < 400 && bad(m).length; i++) {
    const x = bad(m)[0];
    const y = ids[Math.floor(rng() * ids.length)];
    const before = bad(m).length;
    const a = m.get(x)!;
    m.set(x, m.get(y)!);
    m.set(y, a);
    if (bad(m).length > before) {
      m.set(y, m.get(x)!);
      m.set(x, a);
    }
  }
  return bad(m).length ? null : m;
}

// ---- harbors ----------------------------------------------------------------

/**
 * SCN-15 harbors: sides of visible land tiles facing a visible sea tile, at least 2 sides
 * apart, `minHome` of them on `home` tiles (one of those a resource harbor), 5 resource
 * harbors and the rest 3:1.
 */
export function placePorts(rng: Rng, hexes: Hex[], total: number, home: Set<string>, minHome: number): PortSpec[] | null {
  const g = buildGraph(hexes);
  const terrain = new Map(hexes.map((h) => [h.id, h.terrain]));
  interface Cand extends PortSpec { a: string; b: string; onHome: boolean }
  const cands: Cand[] = [];
  for (const h of hexes) {
    if (!isLandTerrain(h.terrain)) continue;
    const c = hexCornerKeys(h.q, h.r);
    for (let side = 0; side < 6; side++) {
      const a = c[side];
      const b = c[(side + 1) % 6];
      const across = g.vertices[a].hexes.find((x) => x !== h.id && g.vertices[b].hexes.includes(x));
      if (across && terrain.get(across) === 'sea') cands.push({ q: h.q, r: h.r, side, kind: 'any', a, b, onHome: home.has(h.id) });
    }
  }
  const chosen: Cand[] = [];
  const blocked = new Set<string>();
  const take = (c: Cand) => {
    if (blocked.has(c.a) || blocked.has(c.b)) return false;
    chosen.push(c);
    for (const v of [c.a, c.b]) {
      blocked.add(v);
      for (const n of g.vertices[v].neighbors) blocked.add(n);
    }
    return true;
  };
  for (const c of shuffle(rng, cands.filter((x) => x.onHome))) if (chosen.length < minHome) take(c);
  if (chosen.length < minHome) return null;
  for (const c of shuffle(rng, cands)) if (chosen.length < total && !chosen.includes(c)) take(c);
  if (chosen.length < total) return null;
  const res = shuffle(rng, RESOURCES).slice(0, total >= 5 ? 5 : Math.floor(total / 2));
  const kinds: (Resource | 'any')[] = [res[0], ...shuffle(rng, [...res.slice(1), ...Array<'any'>(total - res.length).fill('any')])];
  return chosen.map((c, i) => ({ q: c.q, r: c.r, side: c.side, kind: kinds[i] }));
}

/** Convert harbor specs (tile + side) to board ports. */
export function portsToBoard(specs: PortSpec[]): Port[] {
  return specs.map((p) => {
    const c = hexCornerKeys(p.q, p.r);
    return { edge: edgeKey(c[p.side], c[(p.side + 1) % 6]), kind: p.kind, ratio: p.kind === 'any' ? 3 : 2 };
  });
}

/** SCN-16: the visible sea tile farthest from the home islands (tie: lowest id). */
export function farthestSea(hexes: Hex[], home: string[]): string {
  let best = '';
  let bestD = -1;
  for (const h of hexes) {
    if (h.terrain !== 'sea') continue;
    const d = home.length ? Math.min(...home.map((x) => hexDist(x, h.id))) : 0;
    if (d > bestD || (d === bestD && h.id < best)) {
      best = h.id;
      bestD = d;
    }
  }
  return best;
}

/** SCN-17: hide `k` tiles (half outer land, half sea near outer islands); returns their ids. */
export function pickFog(rng: Rng, hexes: Hex[], outer: string[][], k: number): string[] | null {
  const land = outer.flat();
  const hiddenLand = shuffle(rng, land).slice(0, k / 2);
  if (!outer.some((isl) => isl.some((id) => !hiddenLand.includes(id)))) return null;
  const seaNear = hexes.filter((h) => h.terrain === 'sea' && ringOf(h.id) < Math.max(...hexes.map((x) => ringOf(x.id))) && land.some((l) => hexDist(l, h.id) <= 2));
  if (seaNear.length < k / 2) return null;
  return [...hiddenLand, ...shuffle(rng, seaNear).slice(0, k / 2).map((h) => h.id)];
}

// ---- the random island map ---------------------------------------------------

interface Spec {
  R: number;
  land: number;
  home: number;
  islands: number;
  golds: number;
  deserts: number;
  ports: number;
  fog: number;
}
const SPECS: Record<number, Spec> = {
  2: { R: 3, land: 14, home: 6, islands: 2, golds: 1, deserts: 1, ports: 6, fog: 4 },
  3: { R: 4, land: 24, home: 10, islands: 3, golds: 2, deserts: 1, ports: 9, fog: 6 },
  4: { R: 5, land: 36, home: 14, islands: 4, golds: 3, deserts: 2, ports: 11, fog: 8 },
  5: { R: 6, land: 44, home: 18, islands: 4, golds: 3, deserts: 2, ports: 13, fog: 10 },
  6: { R: 6, land: 50, home: 20, islands: 5, golds: 4, deserts: 2, ports: 15, fog: 12 },
};

/** SCN-11: grow islands by random flood fill; no two islands touch. Returns tile id -> island index. */
function growIslands(rng: Rng, R: number, sizes: number[]): Map<string, number> | null {
  const interior = new Set(hexagonCoords(R - 1).map(([q, r]) => hexId(q, r)));
  const owner = new Map<string, number>();
  const clear = (id: string, i: number) => nbrs(id).every((n) => !owner.has(n) || owner.get(n) === i);
  for (let i = 0; i < sizes.length; i++) {
    const seeds = [...interior].filter((id) => !owner.has(id) && clear(id, i));
    if (!seeds.length) return null;
    // Home island near the middle; later islands as far from the others as a few tries find.
    const pool = i === 0 ? seeds.filter((id) => ringOf(id) <= Math.max(1, R - 3)) : shuffle(rng, seeds).slice(0, 4);
    if (!pool.length) return null;
    const far = (id: string) => (owner.size ? Math.min(...[...owner.keys()].map((o) => hexDist(o, id))) : 0);
    const seed = i === 0 ? pool[Math.floor(rng() * pool.length)] : pool.sort((a, b) => far(b) - far(a))[0];
    owner.set(seed, i);
    const tiles = [seed];
    while (tiles.length < sizes[i]) {
      const cand = new Map<string, number>();
      for (const t of tiles) {
        for (const n of nbrs(t)) {
          if (!interior.has(n) || owner.has(n) || !clear(n, i)) continue;
          cand.set(n, nbrs(n).filter((x) => owner.get(x) === i).length);
        }
      }
      if (!cand.size) return null;
      const weights = [...cand].map(([id, k]) => [id, k * k] as const);
      let roll = rng() * weights.reduce((a, [, w]) => a + w, 0);
      let pick = weights[0][0];
      for (const [id, w] of weights) {
        if ((roll -= w) < 0) {
          pick = id;
          break;
        }
      }
      owner.set(pick, i);
      tiles.push(pick);
    }
  }
  return owner;
}

function attempt(players: number, rng: Rng, fogOn: boolean): SeaPlan | null {
  const sp = SPECS[players];
  const homeSize = sp.home + Math.floor(rng() * 6);
  const rest = sp.land - homeSize;
  const kMin = Math.max(sp.islands - 1, Math.ceil(rest / 5));
  const kMax = Math.floor(rest / 2);
  if (kMin > kMax) return null;
  const k = kMin + Math.floor(rng() * (Math.min(kMax, kMin + 1) - kMin + 1));
  const sizes = Array<number>(k).fill(2);
  for (let extra = rest - 2 * k; extra > 0; ) {
    const i = Math.floor(rng() * k);
    if (sizes[i] < 5) {
      sizes[i]++;
      extra--;
    }
  }
  const owner = growIslands(rng, sp.R, [homeSize, ...sizes]);
  if (!owner) return null;
  const groups: string[][] = Array.from({ length: k + 1 }, () => []);
  for (const [id, i] of owner) groups[i].push(id);
  groups.forEach((g) => g.sort());
  const home = groups[0];
  const outer = groups.slice(1);
  const terrain = assignTerrain(rng, { homes: [home], outer, deserts: sp.deserts, golds: sp.golds });
  if (!terrain) return null;
  const numbers = assignNumbers(rng, [...terrain].filter(([, t]) => t !== 'desert').map(([id]) => id));
  if (!numbers) return null;
  let hexes: Hex[] = hexagonCoords(sp.R).map(([q, r]) => {
    const id = hexId(q, r);
    const t = terrain.get(id);
    return { id, q, r, terrain: t ?? 'sea', number: t ? numbers.get(id) ?? null : null };
  });
  const ext: SeaCfg = { homeHexes: [...home], islandBonus: 1, pirate: '' };
  if (fogOn) {
    const hide = pickFog(rng, hexes, outer, sp.fog);
    if (!hide) return null;
    const stack = shuffle(rng, hide.map((id) => hexes.find((h) => h.id === id)!)).map((h) => ({ terrain: h.terrain as string, number: h.number }));
    hexes = hexes.map((h) => (hide.includes(h.id) ? { ...h, terrain: 'fog', number: null } : h));
    ext.fog = { hexes: hide.slice().sort(), stack };
  }
  const ports = placePorts(rng, hexes, sp.ports, new Set(home), 2);
  if (!ports) return null;
  ext.pirate = farthestSea(hexes, home);
  const plan: SeaPlan = { hexes, ports, ext, robber: hexes.find((h) => h.terrain === 'desert')?.id ?? '' };
  return seaBoardError(plan, 2) ? null : plan;
}

/** SCN-10..17: try up to 500 times; null means "use the nearest hand-made board". */
export function generateIslandMap(players: number, rng: Rng, fog: boolean): SeaPlan | null {
  if (!SPECS[players]) return null;
  for (let i = 0; i < 500; i++) {
    const plan = attempt(players, rng, fog);
    if (plan) return plan;
  }
  return null;
}

// ---- validation (SCN-6 / SCN-18) ---------------------------------------------

/** Returns the first rule a sea board breaks, or null. `minHarbors` = harbors required on the home islands. */
export function seaBoardError(plan: SeaPlan, minHarbors = 3): string | null {
  const { hexes, ext } = plan;
  const ids = new Set(hexes.map((h) => h.id));
  if (ids.size !== hexes.length) return 'tile ids are not unique';
  for (const h of hexes) {
    if (!Number.isInteger(h.q) || !Number.isInteger(h.r) || h.id !== hexId(h.q, h.r)) return `bad coordinates ${h.id}`;
    if (h.number !== null) {
      if (!isLandTerrain(h.terrain) || h.terrain === 'desert') return `number on a ${h.terrain} tile ${h.id}`;
      if (h.number < 2 || h.number > 12 || h.number === 7) return `bad number ${h.number}`;
    } else if (isLandTerrain(h.terrain) && h.terrain !== 'desert') return `land tile ${h.id} has no number`;
  }
  const red = new Set(hexes.filter((h) => h.number === 6 || h.number === 8).map((h) => h.id));
  for (const id of red) if (nbrs(id).some((n) => red.has(n))) return `6/8 next to each other at ${id}`;
  const { list, of } = islandsOf(hexes);
  const home = new Set<number>();
  for (const id of ext.homeHexes) {
    if (!of.has(id)) return `home tile ${id} is not land`;
    home.add(of.get(id)!);
  }
  if (!home.size) return 'no home island';
  const kinds = new Map<string, number>();
  for (const h of hexes) if (TERRAIN_FOR[h.terrain]) kinds.set(h.terrain, (kinds.get(h.terrain) ?? 0) + 1);
  for (const s of ext.fog?.stack ?? []) if (TERRAIN_FOR[s.terrain]) kinds.set(s.terrain, (kinds.get(s.terrain) ?? 0) + 1);
  for (const t of Object.keys(TERRAIN_FOR)) if ((kinds.get(t) ?? 0) < 2) return `fewer than 2 ${t} tiles`;
  for (const i of home) {
    const have = new Set(list[i].map((id) => hexes.find((h) => h.id === id)!.terrain).filter((t) => TERRAIN_FOR[t]));
    if (have.size < 5) return 'a home island lacks a resource';
  }
  const fog = hexes.filter((h) => h.terrain === 'fog').map((h) => h.id).sort();
  if ((ext.fog?.stack.length ?? 0) !== fog.length) return 'fog stack length differs from the fog tile count';
  if (ext.fog && JSON.stringify([...ext.fog.hexes].sort()) !== JSON.stringify(fog)) return 'fog list differs from the fog tiles';
  const g = buildGraph(hexes);
  const board = portsToBoard(plan.ports);
  let atHome = 0;
  for (const p of board) {
    const [a, b] = g.edges[p.edge]?.vertices ?? [];
    if (!a) return 'harbor on a missing side';
    const t = g.vertices[a].hexes.filter((x) => g.vertices[b].hexes.includes(x));
    const land = t.filter((x) => isLandTerrain(hexes.find((h) => h.id === x)!.terrain));
    if (land.length !== 1 || t.length !== 2 || hexes.find((h) => h.id === t.find((x) => x !== land[0]))!.terrain !== 'sea') return 'a harbor is not on a land side facing the sea';
    if (home.has(of.get(land[0])!)) atHome++;
  }
  if (atHome < minHarbors) return `only ${atHome} harbors on the home island`;
  if (new Set(board.map((p) => p.edge)).size !== board.length) return 'two harbors share a side';
  if (ext.pirate && hexes.find((h) => h.id === ext.pirate)?.terrain !== 'sea') return 'the pirate does not start on a sea tile';
  if (plan.robber && !isLandTerrain(hexes.find((h) => h.id === plan.robber)?.terrain ?? 'sea')) return 'the robber starts off the land';
  return null;
}
