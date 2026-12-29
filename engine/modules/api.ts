// The rules-module API. Every optional rule set (and the base game itself) is one
// plain object of this shape. The core (engine/game.ts, engine/rules.ts) calls the
// hooks of every module switched on in state.rules.modules, in MODULES order
// (engine/modules/index.ts). See docs/EXPANSIONS.md "Module API" for a walkthrough.
//
// Golden rules for module authors:
//  - Commands, events and prompt kinds you own are prefixed "<id>." (e.g. "sea.buildShip").
//  - decide-time code may use `rng`; apply-time code (apply/after/init) must be pure and
//    deterministic: every random result goes into an event.
//  - Your mutable state lives in state.ext[id]; static board data in state.board.ext[id].
//    The core deep-copies state.ext before each apply, so you may mutate s.ext[id] in place.
//    Base fields (players, hands, bank, buildings, roads, pending) are already copied too.
//    s.board is SHARED between states: replace it (s.board = { ...s.board, ... }) to change it.
//  - Never call engine functions at the top level of a module file (import cycles).

import type { Board, Command, DecideResult, Dice, GameEvent, GameState, Hand, HouseRules, ModuleId, Pending } from '../types.ts';
import type { Rng } from '../rng.ts';

export interface ModuleOption {
  /** Player-facing label for the lobby toggle. */
  label: string;
  default: boolean | number;
  min?: number;
  max?: number;
  /** Advanced rules: the default for 5-6 player games, when different. */
  bigDefault?: number;
  /** Advanced rules: can only change before the game starts (it reshapes the bank, deck or board). */
  lock?: boolean;
  /** Advanced rules: sub-heading in the panel. */
  group?: string;
  /** Official-rules update: what games created before it do when this option was never stored (their old behavior). Absent = same as `default`. */
  legacy?: boolean | number;
  /** Shown in the collapsed "Advanced rules" panel instead of the main lobby list. */
  adv?: boolean;
}

/** Optional computer-player helpers for a rule set. Return null/undefined to let the core bot decide. */
export interface ModuleBot {
  /** A rule-set-specific move to make now on this bot's turn (before the core bot's plan), or null. */
  turn?(state: GameState, seat: number, level: 'easy' | 'medium' | 'hard', rng: Rng): Command | null;
  /** Answer a pending prompt owned by this rule set (its pending.kind starts with the module id). */
  prompt?(state: GameState, seat: number, pending: Pending, level: 'easy' | 'medium' | 'hard', rng: Rng): Command | null;
  /** Extra value of a resource-like card for this seat (commodities, fish, oil, coins), used for trading/discarding. */
  cardValue?(state: GameState, seat: number, card: string): number | undefined;
}

export interface RulesModule {
  id: ModuleId | 'base';
  /** Player-facing name (original wording, never a trademarked game name). */
  name: string;
  /** One-line plain-English description for the lobby. */
  blurb: string;
  /** Lobby grouping. */
  group: 'expansion' | 'addon' | 'catchup';
  /** Other modules that must be on for this one to work. */
  requires?: ModuleId[];
  /** House-rule defaults this module changes (e.g. knights: { victoryPoints: 13 }). Room settings still win. */
  rules?: Partial<HouseRules>;
  /** Module options shown in the lobby, keyed WITHOUT the "id." prefix. Read with opt(state, id, key). */
  options?: Record<string, ModuleOption>;
  /** Extra card kinds held in hands and the bank, with how many exist (e.g. { paper: 12 }). Trade, discard and steal treat them like resources. */
  cards?: Record<string, number>;

  /** Computer-player helpers (engine/modules/<id>/bot.ts). */
  bot?: ModuleBot;

  // ---- setup ----
  /** Called once at game creation, in module order, after the base or scenario board is made. Return the (possibly replaced) board. Put static data in board.ext[id]. Must use only `rng` for randomness, and hiddenShuffle(ctx, ...) for anything players must not see: `rng` follows from the public board seeds. */
  board?(board: Board, ctx: { rules: HouseRules; rng: Rng; players: number; secret?: Rng }): Board;
  /** Called when gameCreated is applied, after the base state exists. Set s.ext[id]. Pure. */
  init?(s: GameState): void;

  // ---- commands ----
  /** Validate one of YOUR commands ("id.*") and return events. The core already refused it if the game is over or a guard vetoed it. Check turn/pending yourself (see helpers below). */
  decide?(state: GameState, seat: number, command: Command, rng: Rng): DecideResult;
  /** Reduce one of YOUR events ("id.*") into the copied state `s`. Pure. */
  apply?(s: GameState, event: GameEvent): void;
  /** Runs after EVERY event's reducer (base, yours, other modules'). Use it to react: onBuild (settlementBuilt/cityBuilt/roadBuilt), afterRoll bookkeeping (rolled), turn start (turnEnded). Pure. */
  after?(s: GameState, event: GameEvent): void;
  /** Veto any command, including base ones (return an error message), e.g. knights refuses buyDevCard, sea refuses moving the robber onto sea. Also filters legalCommands. */
  guard?(state: GameState, seat: number, command: Command): string | null;
  /** Sugar for guard on endTurn: return an error to stop the turn ending (e.g. a step you must finish first). */
  beforeEndTurn?(state: GameState, seat: number): string | null;
  /** Every command of YOURS that `seat` could legally issue now. The fuzz sim picks from this, so list everything (sample big spaces, e.g. a few discard splits). Each entry must pass decide(). */
  legal?(state: GameState, seat: number): Command[];
  /** Plain-English log line for one of YOUR events. `before` is the state the event was applied to. */
  describe?(event: GameEvent, before: GameState | null): string;

  // ---- decide-time phase hooks (may use rng; results become events) ----
  /** Change the dice outcome of a roll (event deck replaces white dice; knights adds red/event die in dice.extra). Leave white alone when state.forcedDice is set. */
  dice?(state: GameState, dice: Dice, rng: Rng): Dice;
  /** Adjust resources owed for a roll before the bank-shortage rule (mutate `owed`: seat -> hand). Used by knights (commodities), river, etc. */
  production?(state: GameState, total: number, owed: Record<number, Hand>): void;
  /** Extra events right after a roll. `state` already includes the rolled event. (e.g. barbarian ship, progress-card draws, event-card effects.) */
  afterRoll?(state: GameState, rng: Rng): GameEvent[];
  /** Extra events after any command. `state` includes `events`. Runs after afterRoll. Keep it cheap. (e.g. fog discovery after a road/ship.) */
  afterCommand?(state: GameState, events: GameEvent[], rng: Rng): GameEvent[];

  // ---- rule queries (pure) ----
  /** Scoring: extra victory points for `seat` (may be negative). includeHidden = also count secret cards. */
  vp?(state: GameState, seat: number, opts: { includeHidden?: boolean }): number;
  /** Change the points `seat` needs to win (e.g. old boot: +1). Gets the current target. */
  victoryTarget?(state: GameState, seat: number, target: number): number;
  /** True if `seat` connects to vertex `v` through a non-road piece (e.g. a ship), so it may build a settlement there. */
  connects?(state: GameState, seat: number, v: string): boolean;
  /** True if `seat` may not pass through vertex `v` when building roads or counting the longest route. `from`/`to` are the edges entering and leaving (to is undefined when building). */
  blocksVertex?(state: GameState, seat: number, v: string, from: string, to?: string): boolean;
  /**
   * Change what `seat` pays for `kind` ('road', 'settlement', 'city', 'devCard', or a module piece
   * such as 'sea.ship', 'knights.knight', 'knights.promote'). Gets the cost so far; return a new
   * Hand, never mutate. Runs at decide and at apply time, so read only state, never rng.
   */
  cost?(state: GameState, seat: number, kind: string, cost: Hand): Hand;
  /** True if side `edge` cannot take a road (e.g. a ship stands there, or it touches only fog). Filters every road spot list. */
  blocksEdge?(state: GameState, edge: string): boolean;
  /** Extra edges in `seat`'s trade route besides roads (e.g. ships). */
  routeEdges?(state: GameState, seat: number): string[];
  /** Weight of an edge in the longest route (default 1; the largest weight any module gives wins). */
  edgeWeight?(state: GameState, edge: string): number;
  /**
   * Bank ratio for giving `card`. Gets the best ratio found so far (bank or harbor). Usually return it
   * or a better one; a module may return a worse one for its own cards (Keeps & Raiders commodities
   * ignore 3:1 harbors and trade 4:1, or 2:1 with the trading house). Modules run in registry order.
   */
  tradeRatio?(state: GameState, seat: number, card: string, best: number): number;
  /** Most of module card `card` that `seat` may hold (null = no cap). A robber steal or Monopoly never takes a hand past it; the rest stays with the victim. */
  holdCap?(state: GameState, seat: number, card: string): number | null;
  /** Cards `seat` may hold on a 7 without discarding (knights: +2 per city wall). Gets the current limit. */
  discardLimit?(state: GameState, seat: number, limit: number): number;

  /** Sim-only invariant check: return an error message if your state is broken (piece limits, conservation...). */
  check?(state: GameState): string | null;
  /**
   * Secrets: what every viewer may see. `hideState` returns a copy of the state with secret parts
   * blanked; `hideEvent` does the same for one logged event (given the current state). The server
   * sends only the hidden versions; the engine and replays keep the full values.
   */
  hideState?(state: GameState): GameState;
  hideEvent?(event: GameEvent, state: GameState): GameEvent;
  /**
   * Per-seat secrets (`seat` null = spectator): like hideState/hideEvent but may keep what that seat owns
   * (its own progress cards). Must be safe to run again on its own output (the browser re-runs it).
   */
  viewState?(state: GameState, seat: number | null): GameState;
  viewEvent?(event: GameEvent, state: GameState, seat: number | null): GameEvent;
}

// ---- helpers for module authors ----------------------------------------------

/** Is module `id` switched on in this game? */
export function isOn(state: { rules: HouseRules }, id: ModuleId): boolean {
  return state.rules.modules?.includes(id) ?? false;
}

/** Read a module option ("id.key") with its default already applied at game creation. */
export function opt<T extends boolean | number>(state: { rules: HouseRules }, id: ModuleId | 'base', key: string): T {
  return optionValue(state.rules, `${id}.${key}`) as T;
}

/** The value of option "id.key" under `rules`: the stored value, else the default for this rules version. */
export function optionValue(rules: HouseRules, k: string): boolean | number {
  return rules.options?.[k] ?? optionDefault(rules, k);
}

/** What option "id.key" means when nobody set it: today's default for new games, the old behavior for games created before the official-rules update (no `rv`). */
export function optionDefault(rules: Pick<HouseRules, 'rv'>, k: string): boolean | number {
  return !rules.rv && k in LEGACY_DEFAULTS ? LEGACY_DEFAULTS[k] : OPTION_DEFAULTS[k];
}

/** Old behavior of options added by the official-rules update (filled by the registry from each option's `legacy`). */
export const LEGACY_DEFAULTS: Record<string, boolean | number> = {};

/** Rules version stamped on new games (HouseRules.rv). */
export const RULES_VERSION = 1;

/** Every declared option's default, filled by the registry (engine/modules/index.ts). Old saved games lack newer options: opt() falls back to these so they replay exactly. */
export const OPTION_DEFAULTS: Record<string, boolean | number> = {};

/** The standard "it's my turn, I've rolled, nothing is pending" check. Returns an error or null. */
export function needFree(state: GameState, seat: number): string | null {
  if (state.phase !== 'main') return 'Finish setup first';
  if (seat !== state.current) return 'Not your turn';
  if (!state.hasRolled) return 'Roll first';
  if (state.pending.length) return 'Finish the current prompt first';
  return null;
}

/** The first prompt of `kind` addressed to `seat`, if any. */
export function myPending<P extends { kind: string; seat: number }>(state: GameState, seat: number, kind: string): P | undefined {
  return state.pending.find((p) => p.kind === kind && p.seat === seat) as P | undefined;
}

/** Remove the first prompt matching `pred`. */
export function dropPending(s: GameState, pred: (p: GameState['pending'][number]) => boolean): void {
  const i = s.pending.findIndex(pred);
  if (i >= 0) s.pending.splice(i, 1);
}

export const fail = (error: string): DecideResult => ({ ok: false, error });
export const ok = (...events: GameEvent[]): DecideResult => ({ ok: true, events });
