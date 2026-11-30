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

export type DevCard = 'knight' | 'vp' | 'roadBuilding' | 'yearOfPlenty' | 'monopoly';
export const DEV_CARDS: readonly DevCard[] = ['knight', 'vp', 'roadBuilding', 'yearOfPlenty', 'monopoly'];
export const DEV_DECK: Readonly<Record<DevCard, number>> = { knight: 14, vp: 5, roadBuilding: 2, yearOfPlenty: 2, monopoly: 2 };
export type DevHand = Record<DevCard, number>;

export type BuildKind = 'road' | 'settlement' | 'city' | 'devCard';
export const COSTS: Readonly<Record<BuildKind, Hand>> = {
  road: { brick: 1, lumber: 1 },
  settlement: { brick: 1, lumber: 1, wool: 1, grain: 1 },
  city: { grain: 2, ore: 3 },
  devCard: { wool: 1, grain: 1, ore: 1 },
};
export const PIECE_LIMITS = { road: 15, settlement: 5, city: 4 } as const;

export interface Player {
  seat: number;
  name: string;
  color: string;
  hand: Hand;
  /** Unplayed dev cards, including ones bought this turn. */
  dev: DevHand;
  /** Dev cards bought this turn (not playable yet). */
  devNew: DevHand;
  /** Dev cards played so far (knights played = played.knight). */
  played: DevHand;
}

export type BuildingKind = 'settlement' | 'city';

export interface Building {
  kind: BuildingKind;
  owner: number;
}

export type Phase = 'setup' | 'main' | 'over';

/** A step the game is waiting on. See PLAN 4.2. */
export type Pending =
  | { kind: 'discard'; seat: number; count: number }
  | { kind: 'moveRobber'; seat: number }
  | { kind: 'steal'; seat: number; victims: number[] }
  | { kind: 'roadBuilding'; seat: number; left: number };

export interface TradeOffer {
  id: number;
  from: number;
  to: number[];
  give: Hand; // what `from` hands over
  want: Hand; // what `from` receives
  responses: Record<number, 'accept' | 'decline'>;
  /** Set when this offer is a counter to another offer. */
  counterOf?: number;
}

export interface GameState {
  phase: Phase;
  rules: HouseRules;
  board: Board;
  players: Player[];
  bank: Hand;
  /** Dev cards still in the deck (composition only; draws are random). */
  devDeck: DevHand;
  current: number;
  turn: number;
  dice: Dice | null;
  hasRolled: boolean;
  /** Admin override: the next roll uses these values. */
  forcedDice: [number, number] | null;
  buildings: Record<string, Building>; // vertex id -> building
  roads: Record<string, number>; // edge id -> owner seat
  seq: number; // number of events applied
  /** Snake-order setup progress; null once the main phase starts. */
  setup: { step: number; vertex: string | null } | null;
  pending: Pending[];
  devPlayedThisTurn: boolean;
  longestRoad: number | null; // holder seat
  largestArmy: number | null; // holder seat
  offers: TradeOffer[];
  nextOffer: number;
  /** Seat that won, once someone has. */
  winner?: number | null;
}

export interface Dice {
  white: [number, number];
  total: number;
}

// ---- Commands (requests) ----------------------------------------------------

export type Command =
  | { type: 'roll' }
  | { type: 'endTurn' }
  | { type: 'placeSettlement'; vertex: string }
  | { type: 'placeRoad'; edge: string }
  | { type: 'placeCity'; vertex: string }
  | { type: 'buyDevCard' }
  | { type: 'playKnight' }
  | { type: 'playRoadBuilding' }
  | { type: 'playYearOfPlenty'; resources: Resource[] }
  | { type: 'playMonopoly'; resource: Resource }
  | { type: 'discard'; cards: Hand }
  | { type: 'moveRobber'; hex: string }
  | { type: 'steal'; victim: number }
  | { type: 'bankTrade'; give: Resource; get: Resource }
  /** `to` omitted = everyone. `counterOf` marks this as a counter to that offer. */
  | { type: 'offerTrade'; give: Hand; want: Hand; to?: number[]; counterOf?: number }
  | { type: 'respondTrade'; offerId: number; response: 'accept' | 'decline' }
  | { type: 'confirmTrade'; offerId: number; with: number }
  | { type: 'cancelTrade'; offerId: number };

export type AdminCommand =
  | { type: 'admin.forceDice'; dice: [number, number] | null }
  | { type: 'admin.setHand'; seat: number; hand: Hand }
  | { type: 'admin.setRules'; rules: Partial<HouseRules> }
  | { type: 'admin.setCurrent'; seat: number }
  /** Drop every pending prompt (for a player who wandered off). */
  | { type: 'admin.clearPending' };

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
  /** `free`: setup or other no-cost placement. `gains`: second-settlement resources. */
  | { type: 'settlementBuilt'; seat: number; vertex: string; free: boolean; gains?: Hand }
  | { type: 'roadBuilt'; seat: number; edge: string; free: boolean }
  | { type: 'cityBuilt'; seat: number; vertex: string }
  | { type: 'devBought'; seat: number; card: DevCard }
  | { type: 'devPlayed'; seat: number; card: DevCard; resources?: Resource[]; resource?: Resource; taken?: Record<number, number> }
  | { type: 'discarded'; seat: number; cards: Hand }
  | { type: 'robberMoved'; seat: number; hex: string; victims: number[] }
  | { type: 'stolen'; seat: number; victim: number; card: Resource }
  | { type: 'promptCleared'; seat: number; kind: Pending['kind'] }
  | { type: 'bankTraded'; seat: number; give: Resource; get: Resource; ratio: number }
  | { type: 'tradeOffered'; offer: TradeOffer; counterOf?: number }
  | { type: 'tradeResponded'; offerId: number; seat: number; response: 'accept' | 'decline' }
  | { type: 'tradeCancelled'; offerId: number }
  | { type: 'tradeCompleted'; offerId: number; from: number; with: number; give: Hand; want: Hand }
  | { type: 'won'; seat: number }
  | { type: 'admin.diceForced'; dice: [number, number] | null }
  | { type: 'admin.handSet'; seat: number; hand: Hand }
  | { type: 'admin.rulesSet'; rules: Partial<HouseRules> }
  | { type: 'admin.currentSet'; seat: number }
  | { type: 'admin.pendingCleared' };

export type Actor = { kind: 'seat'; seat: number } | { kind: 'admin'; seat: number };

export type DecideResult = { ok: true; events: GameEvent[] } | { ok: false; error: string };
