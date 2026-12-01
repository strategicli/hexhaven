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
| B | Keeps & Raiders (`knights`) | `v2/knights` | **built** (2026-11-30): engine (all KNT rules, 54 progress cards), UI module, 39 tests. Sims: `knights,eventDeck,sea` 150/150; `knights` alone hangs at game 102 on core bug 7 below (games 0-101 all won). Not done: e2e test. Decisions below. |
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

From workstream B (Keeps & Raiders):

1. **Bug, also on `main`: seat 0's roads count as empty sides.** `engine/rules.ts` `legalRoadSpots`
   uses `!state.roads[e]` (both the setup and main branches). The first player's seat number is 0,
   so their roads look empty: they and their neighbours can "build" on top of them (the owner
   changes, no road is added). Fix: `state.roads[e] === undefined` in both places (and the same
   check in `server/rooms.test.ts:89`). Workaround: the knights test picks empty sides itself.
2. **Cost hook.** Apothecary makes the next city cost 2 ore + 1 grain, but the core has no way to
   change a base cost. Suggested hook: `cost?(state, seat, kind: BuildKind, cost: Hand): Hand`,
   used by `placeCity`/`placeRoad`/`placeSettlement` decide + apply. Workaround now: command
   `knights.cheapCity` emits `knights.apothecaryRebate` (bank gives back 1 ore + 1 grain) then a
   normal `cityBuilt` (marked `ponytail:` in `engine/modules/knights/cards.ts`).
3. **Dice in the status bar.** KNT-41 wants the second number die shown red and the event die
   shown. `Game.tsx` only prints `white`. Suggested: render `state.dice.extra.red`/`.event` (or a
   `WebModule.diceExtra` slot). Workaround: knights `handExtra` shows them under the hand.
4. **Sim speed.** Keeps & Raiders games run long (13 points, raider losses), and the sim replays
   the whole log every 40 events with a `structuredClone` of `state.ext` per event, so
   `npm run sim:mods` went from about 20 s to about 220 s. Options: per-module copy-on-write of
   `state.ext` (the existing `ponytail:` note in `game.ts`), or replay less often in the sim.
5. **Discards on a 7 that is also an attack.** The base `rolled` reducer sets discard counts
   before the attack runs, so a wall lost in that attack does not lower that 7's hand limit.
   Rare; fine to leave.
7. **Bug: the sim (and legal moves) can hang forever after a host hand change.** If
   `admin.setHand` shrinks a hand below an open discard's `count`, `discardOptions` in
   `engine/game.ts` loops forever (it needs `count` cards and never finds them). Seen in
   `node scripts/sim.ts --games 150 --modules knights` at game 102 (seed 1): the run never ends.
   Fix: in `admin.handSet`, lower or drop that seat's discard prompt (count = min(count, cards
   held)), and make `discardOptions` stop when the hand runs out. Not specific to knights; it only
   shows up more because knights games are long.
6. **tradeRatio contract.** The api comment says "return it or a better one", but KNT-13 needs a
   worse ratio for commodities at a 3:1 harbor. Knights returns `bankRatio` (or 2 with the
   trading house) for commodities. Please update the comment, or add a way to opt a card out of
   harbors.

Notes for other builders: Consolation Prize should skip a player whose aqueduct fired (KNT-22):
`state.ext.knights.levels[seat].science >= 3 && state.ext.knights.dry.includes(seat)`. Fisherfolk's
7-fish reward (COMB-13) can push a `knights.defenderPick` prompt for that seat: it draws one
card from the chosen deck (export `drawCard` from `engine/modules/knights/raiders.ts` if a direct
draw is wanted).

Keeps & Raiders decisions taken where the spec was silent (confirm with Brandon):
- A pushed-off knight (KNT-37) goes to the first free neighbouring corner automatically; the owner
  does not choose.
- KNT-45 city loss when all 5 settlements are on the board: the city is removed entirely (the
  sim's piece limit forbids a 6th settlement).
- Card plays that need a board spot (Market Stall, Inventor, Engineer, Road Inspector, free
  knights) open a prompt answered by tapping the board. Recruit Pair / Drill Ground / Turncoat
  free placements can be ended early with "Done".
- Road Inspector on your own road makes you place it again elsewhere (a free road prompt).
- Quiet Spy takes the card first, then asks for a discard if you have more than 4.
