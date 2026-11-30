# Hexhaven v2 upgrade: handoff

Running status of the rule-set upgrade (expansions, add-ons, catch-up rules). Keep it current:
every agent updates its line when it starts and when it finishes.

Branch: `v2/expansions` (never merge to `main` without Brandon's yes).
Full rules and builder briefs: `docs/EXPANSIONS.md`. Art list: `docs/ART_NEEDED.md`.

## Phases

| Phase | What | Status |
|---|---|---|
| 0 | Engine/board/web refactor into rules modules; lobby toggles; humans-only gating; rules spec; briefs | **done** (2026-11-30) |
| 1 | Five builders in parallel (workstreams A–E), each on its own branch | not started |
| 2 | Lead merges branches one at a time into `v2/expansions`, runs `npm run check` + e2e after each | not started |
| 3 | Combined-play pass: sim every mix, fix interactions (COMB rules), phone + desktop screenshots | not started |
| 4 | Art pass from `docs/ART_NEEDED.md` | not started |
| 5 | Brandon play-tests; merge to `main` on his yes | not started |

## Workstreams

| Id | Rule sets | Branch | Status |
|---|---|---|---|
| A | Open Seas (`sea`) | `v2/sea` | stub only |
| B | Keeps & Raiders (`knights`) | `v2/knights` | stub only |
| C | Fisherfolk (`fish`), Oil Wells (`oil`) | `v2/fish-oil` | stub only |
| D | Gold River (`river`), Desert Caravans (`caravan`), Harbor Master (`harbor`) | `v2/river-caravan` | engine, tests and UI done (2026-11-30); needs lead review, merge and phone/desktop screenshots; see Core requests |
| E | Fortune Deck (`eventDeck`), Helping Hands (`helpers`), Consolation Prize (`consolation`), Underdog Coin (`charity`) | `v2/deck-catchup` | stub only |

Merge order suggestion: E, D, C, A, B (smallest first; knights last because it touches the most
hooks). Re-run `npm run sim:mods` after each merge: random mixes catch interaction bugs.

## What Phase 0 built

- **Engine:** `engine/modules/api.ts` (the `RulesModule` hook contract), registry
  `engine/modules/index.ts` (order matters), eleven stubs `engine/modules/<id>/index.ts`
  with names, blurbs, declared cards and options. The base game is the `BASE` module in
  `engine/game.ts`; the core dispatches prefixed commands/events (`"sea.*"`) to their module.
  `state.ext` and `board.ext` hold module data. Gold coins: `engine/modules/coins.ts`.
  Sea basics in the core: no homes/roads on all-sea corners/sides, robber stays on land.
- **Boards:** `engine/scenarios/*.json` + `boardFromScenario` (format `Scenario` in
  `engine/board.ts`); `classic.json` is a sample. Module `board` hooks run after, with their own
  random stream, so a seed's base layout never changes.
- **Rules:** `rules.modules`, `rules.scenario`, `rules.options` travel in `gameCreated`. Base
  games have none of these and replay exactly as before (sim numbers identical to before the
  refactor).
- **Server:** `POST /api/rooms/:code/rules` (host, before start). Any rule set on means no
  computer players: refused on add, on enabling, on start; bots never run; imports turn bot
  seats into open seats.
- **Web:** `web/src/modules/api.ts` (`WebModule`) + stubs; Game.tsx/Board.tsx draw every
  module's build items, hand rows, board layers, panels, prompts, badges, terrains. Board taps
  come from legal commands (`vertex`/`edge`/`hex`/`from` fields). Lobby "Game rules" box
  (`web/src/RoomSettings.tsx`).
- **Tests:** `engine/modules/core.test.ts`, `server/modules.test.ts`, `e2e/rules-lobby.spec.ts`;
  `npm run sim:mods` (150 games, random rule-set mixes) is part of `npm run check`.

## Decisions

- Player-facing names: Open Seas, Keeps & Raiders, Fisherfolk, Oil Wells, Gold River,
  Desert Caravans, Harbor Master, Fortune Deck, Helping Hands, Consolation Prize, Underdog Coin.
- Rule sets are fixed once a game starts (admin can still change their options and base rules).
- Points to win: room setting > scenario > module default (Keeps & Raiders 13) > 10.
- Gold coins exist only when Gold River is on; Underdog Coin gives a free resource otherwise.
- Spec-writer decisions to confirm with Brandon (see the report): knights block ships; pirate
  and robber both asleep until the first raider attack; gate draw when red die ≤ level + 1;
  oil max 2 refines a turn; Gold River poorest penalty only after the first full round;
  helpers usable only below 7 VP and not leading by 2+; Underdog Coin gives nothing when
  everyone is tied.

## Open issues

- The base game still lives in `engine/game.ts` (in module shape). Moving it into
  `engine/modules/base/` is optional cleanup, not needed by builders.
- `structuredClone` of `state.ext` per event: fine now; switch to per-module copy-on-write if
  replays of long rule-set games get slow (marked `ponytail:` in game.ts).
- Admin tools (set hand, free edit) only know resource and module cards, not module pieces
  (ships, knights). Add per-module admin hooks in a later phase if wanted.
- Max 4 players everywhere; 5–6 players not in scope.

## Core requests (builders write here; the lead handles them)

- **D / caravan, vote secrecy.** Votes are meant to be secret until all are in, but the whole game state and the `caravan.voted` event (which carries `trail` and `bid`) go to every client. Redact `state.ext.caravan.vote.votes` for other seats, and the `trail`/`bid` of `caravan.voted` events in the live feed, until `caravan.revealed`. Engine and replay need the full values; only the outgoing view must hide them.
- **D / caravan, Longest Road refresh.** A camel placed under an existing road lengthens it and can change the Longest Road holder. `refreshLongestRoad` in `engine/game.ts` is private, so `caravan` has its own copy of the same 6 lines. Please export it from `engine/rules.ts` (or run it after every module event) and delete the copy in `engine/modules/caravan/index.ts`.
- **D / lobby warnings.** Show in `RoomSettings.tsx`: Gold River with an empty river (`board.ext.river.edges` empty after generation) and Harbor Master with fewer than 3 harbors (`board.ports.length < 3`). Boards are made when the game starts, so a lobby check can only warn for scenarios; a post-start notice in the game log is the alternative.
- **D / Harbor Master tie rule.** If two or more rivals tie above the holder, the title becomes unheld (spec only covers a tie with the holder). Confirm with Brandon.
