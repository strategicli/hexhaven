// Board geometry and generation.
//
// Hexes use axial coordinates (q, r), pointy-top. Vertices live on an exact
// integer lattice: a hex center is (2q + r, 3r), and its six corners are the
// offsets below. Shared corners get identical keys, so no float rounding and no
// duplicate vertices. An edge key is its two vertex keys, sorted, joined by "|".

import type { Board, EdgeInfo, Hex, ModuleId, Port, Resource, Terrain, VertexInfo } from './types.ts';
import { makeRng, shuffle, type Rng } from './rng.ts';

const CORNERS: readonly [number, number][] = [
  [0, -2], [1, -1], [1, 1], [0, 2], [-1, 1], [-1, -1],
];

const AXIAL_NEIGHBORS: readonly [number, number][] = [
  [1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1],
];

export function hexId(q: number, r: number): string {
  return `${q},${r}`;
}

export function hexCenter(q: number, r: number): [number, number] {
  return [2 * q + r, 3 * r];
}

export function hexCornerKeys(q: number, r: number): string[] {
  const [cx, cy] = hexCenter(q, r);
  return CORNERS.map(([dx, dy]) => `${cx + dx},${cy + dy}`);
}

export function edgeKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/** Lattice point -> pixel position for a hex of the given radius (center to corner). */
export function latticeToPixel(key: string, size: number): [number, number] {
  const [x, y] = key.split(',').map(Number);
  return [(x * Math.sqrt(3) * size) / 2, (y * size) / 2];
}

export function hexNeighbors(q: number, r: number): [number, number][] {
  return AXIAL_NEIGHBORS.map(([dq, dr]) => [q + dq, r + dr]);
}

/** All axial coordinates within `radius` of the origin. */
export function hexagonCoords(radius: number): [number, number][] {
  const out: [number, number][] = [];
  for (let q = -radius; q <= radius; q++) {
    for (let r = Math.max(-radius, -q - radius); r <= Math.min(radius, -q + radius); r++) {
      out.push([q, r]);
    }
  }
  return out;
}

const BASE_TERRAIN: Terrain[] = [
  ...Array<Terrain>(4).fill('forest'),
  ...Array<Terrain>(4).fill('pasture'),
  ...Array<Terrain>(4).fill('fields'),
  ...Array<Terrain>(3).fill('hills'),
  ...Array<Terrain>(3).fill('mountains'),
  'desert',
];

const BASE_NUMBERS = [2, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 10, 11, 11, 12];

/** The 30-tile board for 5-6 players: more of every terrain and 2 deserts. */
const BIG_TERRAIN: Terrain[] = [
  ...Array<Terrain>(6).fill('forest'),
  ...Array<Terrain>(6).fill('pasture'),
  ...Array<Terrain>(6).fill('fields'),
  ...Array<Terrain>(5).fill('hills'),
  ...Array<Terrain>(5).fill('mountains'),
  'desert',
  'desert',
];
/** 28 tokens, one per land tile: 2 and 12 twice, every other number (not 7) three times. */
const BIG_NUMBERS = [2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 5, 6, 6, 6, 8, 8, 8, 9, 9, 9, 10, 10, 10, 11, 11, 11, 12, 12];
/** Official 5-6 player harbors (BASE-H56): 5 any-card (3:1) and 6 single-card, wool twice. */
const BIG_PORTS: (Resource | 'any')[] = [...Array<'any'>(5).fill('any'), 'brick', 'lumber', 'wool', 'wool', 'grain', 'ore'];
/** Our old 5-6 player mix (option classicHarbors56): 6 any-card, 5 single-card. */
const BIG_PORTS_CLASSIC: (Resource | 'any')[] = [...Array<'any'>(6).fill('any'), 'brick', 'lumber', 'wool', 'grain', 'ore'];

/** Tiles per row of the 5-6 player board, top to bottom (3+4+5+6+5+4+3 = 30). */
const BIG_ROWS = [3, 4, 5, 6, 5, 4, 3];

/** Axial coordinates of the 5-6 player board. Rows centre on lattice column x = 1. */
export function bigCoords(): [number, number][] {
  const out: [number, number][] = [];
  BIG_ROWS.forEach((len, i) => {
    const r = i - 3;
    for (let k = 0; k < len; k++) out.push([(1 - (len - 1) + 2 * k - r) / 2, r]);
  });
  return out;
}

const BASE_PORTS: (Resource | 'any')[] = ['any', 'any', 'any', 'any', 'brick', 'lumber', 'wool', 'grain', 'ore'];

/** Gaps between ports walking the 30 coastal edges of the 19-hex board. */
const PORT_GAPS = [3, 4, 3, 3, 4, 3, 3, 4, 3];

export interface BoardOptions {
  /** 5-6 players: the 30-tile board (2 deserts, 28 tokens, 11 harbors). */
  big?: boolean;
  /** 5-6 players: our old harbor mix instead of the official one. */
  classicHarbors?: boolean;
  balancedSixEight?: boolean;
  /** Separate seeds for tiles, numbers and harbors (the lobby shuffles each on its own). Absent = one stream from `seed`. */
  seeds?: [number, number, number];
}

/** Build vertex/edge adjacency for a set of hexes. */
export function buildGraph(hexes: Hex[]): { vertices: Record<string, VertexInfo>; edges: Record<string, EdgeInfo> } {
  const vertices: Record<string, VertexInfo> = {};
  const edges: Record<string, EdgeInfo> = {};
  const vertex = (k: string) => (vertices[k] ??= { hexes: [], edges: [], neighbors: [] });

  for (const h of hexes) {
    const corners = hexCornerKeys(h.q, h.r);
    for (let i = 0; i < 6; i++) {
      const a = corners[i];
      const b = corners[(i + 1) % 6];
      vertex(a).hexes.push(h.id);
      const e = edgeKey(a, b);
      if (!edges[e]) {
        edges[e] = { vertices: a < b ? [a, b] : [b, a] };
        vertex(a).edges.push(e);
        vertex(b).edges.push(e);
        vertex(a).neighbors.push(b);
        vertex(b).neighbors.push(a);
      }
    }
  }
  return { vertices, edges };
}

/** Edges touched by exactly one land hex, ordered clockwise around the board. */
export function coastalEdges(hexes: Hex[]): string[] {
  const count = new Map<string, number>();
  for (const h of hexes) {
    const c = hexCornerKeys(h.q, h.r);
    for (let i = 0; i < 6; i++) {
      const e = edgeKey(c[i], c[(i + 1) % 6]);
      count.set(e, (count.get(e) ?? 0) + 1);
    }
  }
  const coast = [...count].filter(([, n]) => n === 1).map(([e]) => e);
  const angle = (e: string) => {
    const [a, b] = e.split('|').map((k) => latticeToPixel(k, 1));
    return Math.atan2((a[1] + b[1]) / 2, (a[0] + b[0]) / 2);
  };
  return coast.sort((x, y) => angle(x) - angle(y));
}

function sixEightAdjacent(hexes: Hex[]): boolean {
  const red = new Set(hexes.filter((h) => h.number === 6 || h.number === 8).map((h) => h.id));
  for (const h of hexes) {
    if (!red.has(h.id)) continue;
    for (const [q, r] of hexNeighbors(h.q, h.r)) {
      if (red.has(hexId(q, r))) return true;
    }
  }
  return false;
}

function placeNumbers(rng: Rng, hexes: Hex[], balanced: boolean, tokens = BASE_NUMBERS): void {
  for (let attempt = 0; attempt < 1000; attempt++) {
    const numbers = shuffle(rng, tokens);
    let i = 0;
    for (const h of hexes) h.number = h.terrain === 'desert' ? null : numbers[i++];
    if (!balanced || !sixEightAdjacent(hexes)) return;
  }
}

/** Standard 19-hex board for 3-4 players. */
export function generateBaseBoard(seed: number, options: BoardOptions = {}): Board {
  let rng = makeRng(options.seeds ? options.seeds[0] : seed);
  const terrain = shuffle(rng, options.big ? BIG_TERRAIN : BASE_TERRAIN);
  const hexes: Hex[] = (options.big ? bigCoords() : hexagonCoords(2)).map(([q, r], i) => ({
    id: hexId(q, r),
    q,
    r,
    terrain: terrain[i],
    number: null,
  }));
  if (options.seeds) rng = makeRng(options.seeds[1]);
  placeNumbers(rng, hexes, options.balancedSixEight ?? true, options.big ? BIG_NUMBERS : BASE_NUMBERS);
  if (options.seeds) rng = makeRng(options.seeds[2]);

  const { vertices, edges } = buildGraph(hexes);
  const coast = coastalEdges(hexes);
  const offset = Math.floor(rng() * coast.length);
  const kinds = shuffle(rng, options.big ? (options.classicHarbors ? BIG_PORTS_CLASSIC : BIG_PORTS) : BASE_PORTS);
  const ports: Port[] = [];
  let at = offset;
  for (let i = 0; i < kinds.length; i++) {
    const kind = kinds[i];
    ports.push({ edge: coast[at % coast.length], kind, ratio: kind === 'any' ? 3 : 2 });
    // The big board spaces its 11 harbors as evenly as the coast allows.
    at += options.big ? Math.floor(((i + 1) * coast.length) / kinds.length) - Math.floor((i * coast.length) / kinds.length) : PORT_GAPS[i];
  }

  const desert = hexes.find((h) => h.terrain === 'desert')!;
  return { hexes, vertices, edges, ports, robber: desert.id };
}

// ---- fixed boards (scenarios) -------------------------------------------------

/** A hand-made board stored as JSON in engine/scenarios. See docs/EXPANSIONS.md "Scenario boards". */
export interface Scenario {
  id: string;
  /** Player-facing name. */
  name: string;
  blurb?: string;
  /** Rule sets that must be on to use this board (e.g. ["sea"]). */
  requires?: ModuleId[];
  /** Allowed player counts, inclusive. */
  players?: [number, number];
  /** Points to win on this board, unless the room set its own. */
  victoryPoints?: number;
  /** Every tile, sea included. terrain is any terrain id; number null/absent for none. */
  hexes: { q: number; r: number; terrain: Terrain; number?: number | null }[];
  /** Harbors: on side 0-5 of a tile (side i joins corner i and i+1, clockwise from the top corner). */
  ports: { q: number; r: number; side: number; kind: Resource | 'any' }[];
  /** Starting robber tile "q,r"; default the first desert, else off the board. */
  robber?: string;
  /** Module data copied into board.ext (e.g. { sea: { pirate: "3,-1", fog: [...] } }). */
  ext?: Record<string, unknown>;
}

export function boardFromScenario(sc: Scenario): Board {
  const hexes: Hex[] = sc.hexes.map((h) => ({ id: hexId(h.q, h.r), q: h.q, r: h.r, terrain: h.terrain, number: h.number ?? null }));
  const { vertices, edges } = buildGraph(hexes);
  const ports: Port[] = sc.ports.map((p) => {
    const c = hexCornerKeys(p.q, p.r);
    return { edge: edgeKey(c[p.side], c[(p.side + 1) % 6]), kind: p.kind, ratio: p.kind === 'any' ? 3 : 2 };
  });
  const robber = sc.robber ?? hexes.find((h) => h.terrain === 'desert')?.id ?? '';
  return { hexes, vertices, edges, ports, robber, ...(sc.ext ? { ext: structuredClone(sc.ext) } : {}) };
}
