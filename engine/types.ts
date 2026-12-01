// Plain-JSON game types. No classes or enums: state must round-trip through
// JSON (save, export, SSE) unchanged.

export type Resource = 'brick' | 'lumber' | 'wool' | 'grain' | 'ore';
export const RESOURCES: readonly Resource[] = ['brick', 'lumber', 'wool', 'grain', 'ore'];

export type BaseTerrain = 'hills' | 'forest' | 'pasture' | 'fields' | 'mountains' | 'desert';
/** Base terrains plus any a rules module adds ('sea', 'gold', 'lake', 'fog', ...). */
export type Terrain = BaseTerrain | (string & {});

/** Terrain -> the resource it produces. Modules may add entries (see docs/EXPANSIONS.md). */
export const TERRAIN_RESOURCE: Record<string, Resource | null> = {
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
  /** Hex id, or '' when the robber is off the board. */
  robber: string;
  /** Static board data owned by rules modules, keyed by module id (islands, fishing grounds, river edges...). */
  ext?: Record<string, any>;
}

/** Optional rule sets. 'base' is always on and not listed. Ids are internal; player-facing names live in each module. */
export type ModuleId =
  | 'sea' | 'knights' | 'fish' | 'oil' | 'river' | 'caravan' | 'harbor'
  | 'eventDeck' | 'helpers' | 'consolation' | 'charity';

export interface HouseRules {
  victoryPoints: number;
  discardLimit: number;
  friendlyRobber: boolean;
  balancedSixEight: boolean;
  tradeBetweenNonCurrent: boolean;
  bankRatio: number;
  /** New games only: everyone rolls the dice before setup to decide the turn order (ties re-roll). Absent = seat order. */
  turnOrderRoll?: boolean;
  /** 5-6 players: after each turn every other player may build or buy before the next turn (default on at 5-6). */
  specialBuild?: boolean;
  /** Anyone may ask for the whole turn-order roll again, until the first piece is placed. */
  orderReroll?: boolean;
  /** Gentle start: a 7 is re-rolled automatically until every player has finished 2 turns. */
  gentleStart?: boolean;
  /** Room default for how fast computer moves play out on screen (each player can override it for themselves). */
  botSpeed?: 'slowest' | 'slow' | 'normal' | 'fast' | 'instant';
  /** Medium and Hard computers may offer a trade to a person on their own turn. Absent = on. */
  botOffers?: boolean;
  /** Lobby only: three seeds (tiles, numbers, harbors) that fix the random board, so the preview matches the game. */
  boardSeeds?: [number, number, number];
  /** Lobby only: players other than the host may shuffle the board preview. */
  anyoneShuffle?: boolean;
  /** 5-6 players: after each turn the paired player (three seats on) also builds, trades with the bank and plays a card. Replaces the Special Building Phase. */
  pairedPlayers?: boolean;
  /** 5-6 players: the Special Building Phase keeps our old limit (build and buy only; the official phase also allows knight upgrades and city improvements). */
  sbpClassic?: boolean;
  /** 5-6 players, new boards: use our old harbor mix (6 any-card, 5 single-card) instead of the official 5 and 6. */
  classicHarbors56?: boolean;
  /** Rules version, stamped when a game is created. Absent = created before the official-rules update (options that were never stored keep their old behavior, see `legacy` in ModuleOption). */
  rv?: number;
  /** Rule sets switched on for this game. Fixed once the game starts. Absent = base game only. */
  modules?: ModuleId[];
  /** Fixed board from engine/scenarios (absent = random board). */
  scenario?: string;
  /** Module options, keyed "moduleId.option" (e.g. "sea.fog"). Defaults come from each module. */
  options?: Record<string, boolean | number>;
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
/** The deck for 5-6 players: 6 more knights and one more of each other action card. */
export const DEV_DECK_BIG: Readonly<Record<DevCard, number>> = { knight: 20, vp: 5, roadBuilding: 3, yearOfPlenty: 3, monopoly: 3 };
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
  | { kind: 'roadBuilding'; seat: number; left: number }
  | ModPending;

/** A prompt owned by a rules module. Its kind is prefixed with the module id, e.g. "sea.goldPick". */
export interface ModPending {
  kind: `${ModuleId}.${string}`;
  seat: number;
  [k: string]: unknown;
}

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

/** The roll for turn order that comes before setup (see rules.turnOrderRoll). */
export interface OrderRoll {
  /** Seats that still have to roll in this round, in rolling order. */
  todo: number[];
  /** Each seat's latest roll (in old games a tie made the tied seats roll again, replacing theirs). */
  rolls: Record<number, [number, number]>;
  /** Hidden tie-breakers drawn with each roll: equal totals are settled by these, so one roll each decides the order. */
  tb?: Record<number, number>;
  /** Groups of seats not yet put in order, best first; the first is rolling now. */
  groups: number[][];
  /** Seats already put in order, first to play first. */
  done: number[];
  round: number;
  /** True once the order is known (it stays on the board until the first piece goes down). */
  fin: boolean;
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
  /** Seat order for turns. Absent = seat order. Set by the turn-order roll. */
  order?: number[];
  orderRoll?: OrderRoll;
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
  /** Special Building Phase in progress (5-6 players): `current` is the builder, `left` build after them, then `then` starts a regular turn. */
  sbp?: { then: number; left: number[]; /** Paired Players: this is the paired player's turn (may do everything but roll and trade with players). */ paired?: true };
  devPlayedThisTurn: boolean;
  longestRoad: number | null; // holder seat
  largestArmy: number | null; // holder seat
  offers: TradeOffer[];
  nextOffer: number;
  /** Seat that won, once someone has. */
  winner?: number | null;
  /** How often each total (2-12) has come up this game: white dice, or the Fortune Deck card. The event die is not counted. Absent in old saved games until the next roll (rebuilt on replay). */
  rollCounts?: Record<number, number>;
  /** Mutable state owned by rules modules, keyed by module id. Empty object in a base game. */
  ext: Record<string, any>;
}

export interface Dice {
  white: [number, number];
  total: number;
  /** Extra dice/card data added by modules (knights: red + event die; eventDeck: card drawn). */
  extra?: Record<string, any>;
}

// ---- Commands (requests) ----------------------------------------------------

export type Command = BaseCommand | ModCommand;

/** A command owned by a rules module: type is "moduleId.verb" (e.g. "sea.buildShip"). Board spots go in
 *  fields named `vertex`, `edge` or `hex` (and `from` for a move) so the UI can make them tappable. */
export interface ModCommand {
  type: `${ModuleId}.${string}`;
  [k: string]: unknown;
}

export type BaseCommand =
  | { type: 'roll' }
  | { type: 'rollOrder' }
  | { type: 'rerollOrder' }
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
  | { type: 'bankTrade'; give: string; get: string }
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

export type GameEvent = BaseEvent | ModEvent;

/** An event owned by a rules module: type is "moduleId.fact" (e.g. "sea.shipBuilt"). */
export interface ModEvent {
  type: `${ModuleId}.${string}`;
  [k: string]: unknown;
}

export type BaseEvent =
  | {
      type: 'gameCreated';
      board: Board;
      players: { seat: number; name: string; color: string }[];
      rules: HouseRules;
    }
  | { type: 'orderRolled'; seat: number; dice: [number, number]; /** Tie-breaker drawn with the roll (absent in old games, where ties rolled again). */ tb?: number }
  | { type: 'orderRerolled'; seat: number }
  /** `ignored`: earlier white-dice rolls of 7 that Gentle start threw away, in order. */
  | { type: 'rolled'; seat: number; dice: Dice; gains: Record<number, Hand>; ignored?: [number, number][] }
  /** `sbp`: the Special Building Phase this moves into or along; absent = `next` starts a regular turn. */
  | { type: 'turnEnded'; seat: number; next: number; sbp?: { then: number; left: number[]; paired?: true } }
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
  | { type: 'bankTraded'; seat: number; give: string; get: string; ratio: number }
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
