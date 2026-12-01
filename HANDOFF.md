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
| A | Open Seas (`sea`) | `v2/sea` | engine + tests + web UI + 4 boards done; see "Workstream A notes" below (final review and screenshots pending) |
| B | Keeps & Raiders (`knights`) | `v2/knights` | stub only |
| C | Fisherfolk (`fish`), Oil Wells (`oil`) | `v2/fish-oil` | stub only |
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

### Workstream A (Open Seas, `sea`)

1. **Road Building prompt can be stuck by ships.** `finalize()` in `engine/game.ts` closes a free-roads prompt only when `legalRoadSpots()` is empty, but that function does not know a side may hold a ship. The sea module works around it (its `afterCommand` emits `promptCleared` when the only free sides carry ships). Clean fix: let `legalRoadSpots` ask modules (new hook, e.g. `blocksEdge(state, seat, edge)`), or have `finalize` filter `legalRoadSpots` through `guardError`.
2. **`refreshLongestRoad` is private to `engine/game.ts`.** `sea` needs the same refresh after a ship is built or moved, so it holds a copy (`refreshLongestRoad` in `engine/modules/sea/index.ts`). Please export one version from `rules.ts` and delete the copy.
3. **Setup advance is duplicated.** The second setup road may be a ship; `sea.shipBuilt` replays the core's `roadBuilt` setup bookkeeping (step, current seat, phase main). Exporting `advanceSetup(s)` from `game.ts` would remove that copy.
4. **The fuzz sim never sets module options.** `scripts/sim.ts` should randomly set declared options (for example `sea.fog`) so the random fog map is fuzzed. Today fog is only played on the Hidden Coast board (it forces fog on), reached 50% of the time a sea game uses a board.
5. **Sim cost with ships.** Long ship routes make the core's longest-trail search (`longestRoadLength`) and the per-event deep copy of `state.ext` the main cost: `--modules sea` runs about 1 s a game (base game about 0.03 s). Per-module copy-on-write for `ext` (the `ponytail:` note in `apply`) would help most.
6. **Endless loop in the core when a hand is smaller than its discard prompt.** `discardOptions` in `engine/game.ts` loops forever if the hand holds fewer cards than `count`. The sim reaches this because it runs `admin.setHand` while a 7 is waiting (`node scripts/sim.ts --games 150 --modules sea` hangs at game 107, seed 1; not sea specific). Fix: clamp `count` to the hand total in `discardOptions` (and in the sim, do not set hands while a discard prompt is open).

### Workstream A notes (for the lead and the combined-play pass)

- **Files:** `engine/modules/sea/{index,geometry,ships,generator}.ts`, tests `engine/modules/sea/sea.test.ts`, boards `engine/scenarios/sea-{first-voyage,twin-shores,spice-chain,hidden-coast}.json` (import lines added to `engine/scenarios/index.ts`), UI `web/src/modules/sea.tsx`.
- **Decisions where the spec was open:** (a) setup round 2: a small "Road / Ship" switch (command `sea.chooseShip`) decides which spots the board offers, because a coastal side is valid for both; (b) no gold pick is offered for a gold tile revealed during setup (nothing can wait there); a gift resource is still given; (c) a road or house may not go on a side or corner that touches only fog and sea (so a reveal can never put it on open sea); (d) `legal()` lists at most 20 `sea.moveShip` commands (spec), the UI move picker therefore shows at most those; (e) hand-made boards have a one-tile sea margin, so sea counts are higher than the spec's approximate figures (35 to 55 sea tiles); (f) generated fog boards shuffle the stack across the hidden tiles (SEA-30), so revealed land may touch other islands (it simply merges them, SEA-33).
- **Knights (COMB-3):** when a ship is built or moved, `sea` asks the other modules' `blocksVertex` for each corner, so a knight (or any later blocker) on a corner stops a ship joining there. The knights module must make its own knights refuse to stand where it needs to (ships never block a knight spot).
- **Fisherfolk (COMB-4):** the pirate may stand on a numbered fishing-ground sea tile; nothing in `sea` forbids it.
- **Not done:** phone/desktop screenshots of the UI (see the final report), 5-6 player boards (out of scope).

