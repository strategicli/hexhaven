// UI extension points for rules modules. Each module's UI is one object of this shape in
// web/src/modules/<id>.tsx. Game.tsx and Board.tsx draw every active module's parts, so a
// builder adds files here instead of editing those two. See docs/EXPANSIONS.md "UI API".
//
// Free behaviour you get without writing UI:
//  - Any legal command with a `vertex`, `edge` or `hex` field (and optional `from`) becomes a
//    glowing tappable spot while its prompt is yours, or while its build item is selected.
//  - A prompt of yours with no `prompt` component gets a fallback box: one button per legal
//    command that has no board spot. Fine for testing; write a real picker for players.
//  - Cards declared in the engine module (`cards`) show in the hand, trade and discard pickers
//    once you give them a CardInfo here.

import type { ComponentType } from 'preact';
import type { Command, GameState, Hand, ModPending, ModuleId } from '../../../engine/index.ts';
import type { IconName } from '../icons.tsx';

export type Send = (c: Command) => Promise<void>;

export interface CardInfo {
  /** Emoji or short text shown on the card until real art exists (see docs/ART_NEEDED.md). */
  icon: string;
  label: string;
  /** Card color (CSS). */
  color: string;
}

export interface BuildItem {
  /** Unique key, prefixed with the module id (e.g. "sea.ship"). */
  key: string;
  label: string;
  icon: IconName;
  cost?: Hand;
  /** Board item: selecting it makes legal commands of these types tappable on the board. */
  commands?: string[];
  /** One-tap item (no board spot): sent as-is when tapped; enabled when a legal command has this type. */
  command?: Command;
}

export interface ViewProps {
  state: GameState;
  me: number;
  /** Legal commands for me right now (already includes every module's). */
  legal: Command[];
  /** Sends a command; throws with a player-readable message on failure (use useRun + Err). */
  send: Send;
  nameOf: (seat: number) => string;
}

export interface BoardLayerProps {
  state: GameState;
  /** Lattice key ("x,y" vertex) -> SVG pixel position. */
  px: (key: string) => [number, number];
  /** Hex id ("q,r") -> SVG pixel center. */
  center: (hexId: string) => [number, number];
  /** Tile radius in SVG units. */
  size: number;
}

export interface WebModule {
  id: ModuleId;
  /** Looks for the module's extra cards (commodities, oil). Keys = engine module `cards` keys. */
  cards?: Record<string, CardInfo>;
  /** Fill for new terrains: a CSS color or "url(#pattern-id)" defined in `svgDefs`. Plus a word for log/tooltips. */
  terrains?: Record<string, { fill: string; word: string }>;
  /** SVG <pattern>/<symbol> definitions, rendered inside the board's <defs>. */
  svgDefs?: ComponentType;
  /** Drawn over the tiles, under roads and buildings (river lines, fishing grounds, oasis). */
  boardUnder?: ComponentType<BoardLayerProps>;
  /** Drawn over roads and buildings, under tap targets (ships, knights, pirate, camels, merchant). */
  boardOver?: ComponentType<BoardLayerProps>;
  /** Extra entries in the Build tab (ships, knights, city walls, improvements). */
  buildItems?: (state: GameState, me: number) => BuildItem[];
  /** Base UI parts this module removes: the dev-card build button and/or the dev-card list in Cards. */
  hideBase?: ('devCard' | 'devCards')[];
  /** Small row under the hand (fish tokens, coins, progress-card count). */
  handExtra?: ComponentType<ViewProps>;
  /** Text beside the dice in the status bar (e.g. the event die face). Keep it to a few words. */
  diceExtra?: (state: GameState) => string | null;
  /** True when this rule set reads the second number die as a red die (it is drawn red). */
  redDie?: boolean;
  /** Section in the Cards tab (progress cards, improvements, helpers, fish spending). */
  panel?: ComponentType<ViewProps>;
  /** Picker for one of this module's prompts addressed to me. */
  prompt?: ComponentType<ViewProps & { pending: ModPending }>;
  /** Status-line text for this module's prompt. `mine` = it is addressed to me; `who` = the player's name. */
  promptText?: (p: ModPending, mine: boolean, who: string) => string;
  /** Extra badges/stats in a player's row in the players strip. */
  playerBadges?: ComponentType<{ state: GameState; seat: number }>;
}
