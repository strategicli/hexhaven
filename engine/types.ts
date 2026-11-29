// Plain-JSON game types. No classes or enums: state must round-trip through
// JSON (save, export, SSE) unchanged.

export type Resource = 'brick' | 'lumber' | 'wool' | 'grain' | 'ore';
export const RESOURCES: readonly Resource[] = ['brick', 'lumber', 'wool', 'grain', 'ore'];

export type Terrain = 'hills' | 'forest' | 'pasture' | 'fields' | 'mountains' | 'desert';

export const TERRAIN_RESOURCE: Record<Terrain, Resource | null> = {
  hills: 'brick',
  forest: 'lumber',
  pasture: 'wool',
  fields: 'grain',
  mountains: 'ore',
  desert: null,
};

/** Keyed by string (not Resource) so expansion commodities fit later. */
export type Hand = Record<string, number>;

export interface Hex {
  id: string; // "q,r"
  q: number;
  r: number;
  terrain: Terrain;
  number: number | null;
}

export interface VertexInfo {
  hexes: string[];
  edges: string[];
  neighbors: string[];
}

export interface EdgeInfo {
  vertices: [string, string];
}

export interface Port {
  edge: string;
  kind: Resource | 'any';
  ratio: number;
}

export interface Board {
  hexes: Hex[];
  vertices: Record<string, VertexInfo>;
  edges: Record<string, EdgeInfo>;
  ports: Port[];
  robber: string; // hex id
}

export interface HouseRules {
  victoryPoints: number;
  discardLimit: number;
  friendlyRobber: boolean;
  balancedSixEight: boolean;
  tradeBetweenNonCurrent: boolean;
  bankRatio: number;
}

export const DEFAULT_RULES: HouseRules = {
  victoryPoints: 10,
  discardLimit: 7,
  friendlyRobber: false,
  balancedSixEight: true,
  tradeBetweenNonCurrent: false,
  bankRatio: 4,
};

export interface Player {
  seat: number;
  name: string;
  color: string;
  hand: Hand;
}

export type BuildingKind = 'settlement' | 'city';

export interface Building {
  kind: BuildingKind;
  owner: number;
}

export type Phase = 'setup' | 'main' | 'over';

export interface GameState {
  phase: Phase;
  rules: HouseRules;
  board: Board;
  players: Player[];
  bank: Hand;
  current: number;
  turn: number;
  dice: Dice | null;
  hasRolled: boolean;
  /** Admin override: the next roll uses these values. */
  forcedDice: [number, number] | null;
  buildings: Record<string, Building>; // vertex id -> building
  roads: Record<string, number>; // edge id -> owner seat
  seq: number; // number of events applied
  /** Seat that won, once someone has (set by the win check in M1). */
  winner?: number | null;
}

export interface Dice {
  white: [number, number];
  total: number;
}

// ---- Commands (requests) ----------------------------------------------------

export type Command =
  | { type: 'roll' }
  | { type: 'endTurn' };

export type AdminCommand =
  | { type: 'admin.forceDice'; dice: [number, number] | null }
  | { type: 'admin.setHand'; seat: number; hand: Hand }
  | { type: 'admin.setRules'; rules: Partial<HouseRules> }
  | { type: 'admin.setCurrent'; seat: number };

// ---- Events (facts) ---------------------------------------------------------
// Every random outcome is stored in the event so replay never re-rolls.

export type GameEvent =
  | {
      type: 'gameCreated';
      board: Board;
      players: { seat: number; name: string; color: string }[];
      rules: HouseRules;
    }
  | { type: 'rolled'; seat: number; dice: Dice; gains: Record<number, Hand> }
  | { type: 'turnEnded'; seat: number; next: number }
  | { type: 'admin.diceForced'; dice: [number, number] | null }
  | { type: 'admin.handSet'; seat: number; hand: Hand }
  | { type: 'admin.rulesSet'; rules: Partial<HouseRules> }
  | { type: 'admin.currentSet'; seat: number };

export type Actor = { kind: 'seat'; seat: number } | { kind: 'admin'; seat: number };

export type DecideResult = { ok: true; events: GameEvent[] } | { ok: false; error: string };
