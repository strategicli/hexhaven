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
| C | Fisherfolk (`fish`), Oil Wells (`oil`) | `v2/fish-oil` | **done**: engine, tests, web UI (notes under Core requests) |
| D | Gold River (`river`), Desert Caravans (`caravan`), Harbor Master (`harbor`) | `v2/river-caravan` | stub only |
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

**From workstream C (fish, oil).** One core bug, no core change needed to play. Notes for the lead and the other builders:

0. **CORE BUG (please fix in `engine/game.ts`): the sim can hang forever.** `discardOptions` loops without end when a discard prompt asks for more cards than the player holds. The sim triggers this with `admin.setHand` during a 7's discard prompt (seed 1, `--mix`, game 130 with fish on; random, so any branch can hit it, and it freezes `npm run check`). Fix: in `decideAdmin` refuse `admin.setHand` while that seat has a discard prompt, or make `discardOptions` return `[]` when `handTotal(hand) < count`; better, clamp the prompt in `baseApply` on `admin.handSet`. Until then `fish` carries a small clamp in its `after` hook (`engine/modules/fish/index.ts`, marked "Workaround"); delete it once the core is fixed.

1. **Keeps & Raiders reward (FSH-16, 7 fish).** With `knights` on, the 7-fish option is switched off ("Progress cards are not ready for fish yet"). The knights builder must say how to draw a progress card from a track of choice (an exported helper, or a hook on `fish.spent`). Without knights it draws a normal development card.
2. **Metropolis immunity (OIL-13).** Oil reads `state.ext.knights.metropolis` as an object whose values have a `vertex` field and skips those cities. If knights stores it differently, change `immune()` in `engine/modules/oil/index.ts` (one line).
3. **Walls on a flooded city.** The flood sets the building to a settlement. Knights should drop its own wall on every vertex in `oil.refined` field `disaster.reduced` (in its `after` hook).
4. **House-piece limit versus the spec.** OIL-14 says the flood always works, but a player can hold 5 houses next to a city, and a 6th breaks the core limit the sim checks. Decision: such a city is spared, and a well with no reducible city is never picked. Knights will meet the same snag for raider losses (KNT-45).
5. **The disaster is part of the `oil.refined` event** (field `disaster: { hex, reduced }`), not a separate `oil.disaster` event, so an undo or saved log can never stop between the refine and the flood. The spec's `oil.produced` is not an event: oil production rides in the `rolled` event like any card.
6. **Free road** uses the core `roadBuilding` prompt with `left: 1`; `fish.spend` has no `edge` field.
7. **Robber off the board** (`board.robber = ''`) works with every core path I found (production, `moveRobber`, the UI robber draw). The knights chase must check for `''`.
8. **With Open Seas on,** fishing grounds use existing `sea` tiles and oil prefers `board.ext.sea.homeHexes` (SEA-2). Both fall back to the standard-board behaviour if the data is absent.
9. **Screens not checked.** The web parts compile and bundle, but nobody has looked at them at 390 px or desktop width yet.
