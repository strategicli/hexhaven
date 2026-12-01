# Hexhaven v2 upgrade: handoff

## v3 integration (branch `v3/integrate` = `v3/official` + `v3/bots` + `v3/bots-knights`; not merged to main, not deployed)

**v3/release (final pass; `E2E_PORT=18441 npm run e2e` 30/30 passed):** merged `v3/oil-official` (metropolis, dice disaster track, 12-point win, steal cap). A computer now offers a trade only to people who hold the card it asks for, and asks for that card (`offerToHumans`, test in `engine/bots.test.ts`). Verification: `npm run check` green (379 tests, sim 200/200, sim:mods 150/150, quick botsim 20/20, smoke ok); `sim --mix --wacky` 145/150 reached a winner, 0 invariant failures; `botsim --mix` 60/60 Medium and Hard (also seeds 2-4 clean); `botsim --mix --wacky` 60/60 Medium and Hard, 0 hit the 1000-turn cap (the earlier 4/60 were at a 300-turn cap: slow wacky games with huge targets, no loop or stall found). The "piece limit broken" report after `knights.attack` did not reproduce: the official raider rule (city lying on its side beyond the settlement limit) is already allowed in both invariants and covered by KNT-45 tests in `engine/official.test.ts`.

Done:
- Merged `v3/bots` (official option specs kept, each module gets `bot:`; humans-only gating dropped) and `v3/bots-knights` (duplicate `ModuleBot` removed; the head-to-head knights test now keeps core seats `plain`).
- Bots read configured values: costs (`costOf`), piece limits (`limits`), points to win (`victoryTarget`), fish costs, bridge and coin prices, camel point cap, knight wake and wall costs, ship cost. Advanced numbers no longer make a room humans-only. Piece limits (roads, settlements, cities) can now change mid-game, but never below what a player already has built.
- Official shapes: gold in trade offers (`canPay`, coin value), `river.buyCoin` (poorest or about-to-be-richest buys a coin with spare cards; coin buys never sink a bot to poorest), open caravan bids (bid only the cards that put the trail in front), knight retreat picks a productive corner that blocks a rival road or guards a home, commodities trade at the seat's harbor ratio (and for the one missing card), Paired Players and official Special Building Phase work through the normal plan (decide refuses rolls and player trades).
- Helpers bot uses Marlow (`bestMarlow`: a road move that opens a spot, shortens the road plan or wins Longest Road).
- `scripts/botsim.ts --wacky` (turn cap 1000) and `--paired`. Tests: `engine/bots-official.test.ts`. Pictures: `e2e/integrate-shots.spec.ts` -> `C:\dev\_scratch\hexhaven-v3-shots`.
- Results: `botsim --mix --games 60` 60/60 Medium, 60/60 Hard; `--wacky` 60/60 both; `--paired --players 6` and `--players 5` 30/30 both. `npm test` 366/366.

Left:
- Nothing blocking. Release branch `v3/release` = `v3/integrate` + `v3/oil-official` + computer-offer fix. Not merged to main, not deployed.


## Official rules (branch `v3/official`, built on `v3/custom-rules`)

Brandon's call: the official rule is the default for 10 rules (plus raider city loss) and our earlier rule is an admin option for each. Rule text and ids: `docs/EXPANSIONS.md` (search "Official (default)"). Tests: `engine/official.test.ts` (an official-default test and an option test per item, plus the rules-version tests RV-1, RV-2). Sim: `node scripts/sim.ts --games 150 --mix` and `--mix --wacky` (the sim now also flips `pairedPlayers`, `sbpClassic`, `classicHarbors56` at 5-6 players; module options are flipped a third of the time as before).

**Old saved games.** New rooms are stamped `rules.rv = 1` in `createGameEvent`. A game with no `rv` reads every option added by this update at its OLD value: each such option has `legacy: <old value>` in its spec (`engine/modules/api.ts`: `optionDefault`, `LEGACY_DEFAULTS`, filled in `engine/modules/index.ts`). Options set explicitly in a game always win. New base switches (`pairedPlayers`, `classicHarbors56`, `sbpClassic`) are absent in old games, and an absent `sbpClassic` plus no `rv` means the old limited Special Building Phase. Boards, decks and bank sizes were already stored or derived at creation, so they cannot change for saved games (the oil supply at 5-6 players checks `rv`, see `cardTotals`). Existing module tests keep the old behavior by creating games with `options: { ...LEGACY_DEFAULTS }`.

| # | Item | Status | Official default / our option |
|---|---|---|---|
| 1 | KNT-37 displaced knight | done | owner picks any free corner joined by its roads / `knights.autoRetreat` (adjacent corner, automatic) |
| 2 | Knights and ships | done (see below) | knights move along ships to sea corners, chase the pirate / `knights.seaKnights` off |
| 3 | Commodities and harbors | done | 3:1 harbor takes commodities / `knights.harborCommodities` off |
| 4 | 5-6 harbors | done | 5 any-card + 6 single (wool twice) / `classicHarbors56` |
| 5 | 5-6 Keeps & Raiders cards | done | same 54 cards / `knights.bigDeck` |
| 6 | Special Building Phase | done | knight wake/promote and city improvements allowed, win in slot / `sbpClassic`; plus Paired Players (`pairedPlayers`) |
| 7 | Gold River | done (see below) | bridge 3 coins, poorest -2 at once, coins tradeable and buyable / `river.bridgeCoins`, `river.poorestPenalty`, `river.penaltyLater`, `river.coinTrading` |
| 8 | Caravans | done | open bids in turn, every bidder pays, top bidder lays the camel / `caravan.openVote` off |
| 9 | Fisherfolk | done | 7-token cap, whole-token payment, short supply pays nobody, setup fish / `fish.officialFish` off |
| 10 | Oil Wells | **official** (wells sit on numbered land, not the desert) | 3/4 wells, 15/21 oil, hold cap 4/6 incl. steals and Monopoly, same-kind refine, metropolis, dice-rolled flood and disaster track (game ends, Champion wins), sequestering, 12 points / `oil.officialOil` off |
| - | Raider city loss | done | city becomes a settlement even with none left; the settlement must be upgraded first / `knights.cityRemoved` |

Known gaps (small, listed so nothing is a surprise):
- **Oil Springs gaps.** Oil springs are placed on numbered land, not on the desert; the disaster resolves the moment the fifth oil is used (the real game: end of turn); sequestered oil returns to the bank instead of leaving the game; Year of Plenty cannot name oil; with no Champion at the end the points leader wins. See docs/EXPANSIONS.md OIL-24 to OIL-27.
- **Knights and ships:** a ship may not leave if that would cut off a knight; moving it elsewhere is not re-checked. A knight beside the pirate may chase it but the mover may then move the robber instead (no forced choice).
- **Gold River:** a city upgrade on a river corner still pays a coin (the official rule pays none); the 3-bridge limit is not enforced.
- **Caravans:** the official negotiation between bidders is replaced by "highest total wins the trail, top bidder on it lays the camel".
- **Paired Players with computer players:** the slot is an ordinary `turnEnded` with `sbp.paired`; it allows bank trades and development cards, unlike the Special Building Phase.

### Official rules → bots
Another builder owns `engine/bots.ts` and `engine/modules/*/bot.ts`. Shape changes they may need:
- **Paired Players** (`rules.pairedPlayers`, 5-6 players, base game only for computers): after `endTurn`, `state.sbp = { then, left: [], paired: true }` and `state.current` is the player three seats on. In that slot `legalCommands` includes `bankTrade`, `playKnight` / other card plays and all builds, but never `roll` or `offerTrade`/`respondTrade`/`confirmTrade`; `endTurn` passes. Do not treat every `state.sbp` as "build or buy only". Computers must not offer trades in it.
- **Special Building Phase** (official): `knights.improve`, `knights.promote`, `knights.activate` are legal in a slot (humans-only rule sets, so no bot impact today).
- **5-6 harbors** are 5 any-card plus 6 single-card (wool twice): read `state.board.ports`, never assume 6 and 5 (`tradeRatio` already does).
- **Trades with gold** (`river.coinTrading`): `offerTrade` hands may carry a `gold` key. Humans-only today; a bot that handles offers in a Gold River game must not index `hand.gold`.
- **New commands and prompts** (rule sets are humans-only today): `river.buyCoin { give }`; caravan `caravan.vote` is accepted only from the first seat in `state.pending` (open, in-turn bids); `knights.retreat` prompts can offer non-adjacent corners; `oil.lock` now sequesters 1 oil (no argument change) and `oil.refine` needs two equal cards.
- `rules.rv` is a new field on `state.rules` (a number, absent in old games); `rules.sbpClassic`, `rules.pairedPlayers`, `rules.classicHarbors56` are optional booleans.

## Advanced rules (branch `v3/custom-rules`)

Done: base numbers (bank, deck per card, costs, piece limits, award minimums, setup cards, harbor ratios, VP, discard, bank ratio, friendly robber, off-turn trades) as `base.*` options (`engine/modules/baseOptions.ts`); every rule set's numbers as options marked `adv: true` (stored only when changed; `opt()` falls back to defaults so old games replay). Panel: `web/src/AdvancedRules.tsx` (lobby and Admin tab). Numbers marked `lock` change only before the game starts. Any advanced number makes the room humans-only (computers use the standard constants). `node scripts/sim.ts --games 150 --mix --wacky` exercises it.
Not done: Consolation Prize has no numbers; "helper count" is the number of helpers face up; `engine/bots.ts` still reads the standard COSTS/PIECE_LIMITS.

Running status of the rule-set upgrade (expansions, add-ons, catch-up rules). Keep it current:
every agent updates its line when it starts and when it finishes.

Branch: `v2/expansions` (never merge to `main` without Brandon's yes).
Full rules and builder briefs: `docs/EXPANSIONS.md`. Art list: `docs/ART_NEEDED.md`.

## Phases

| Phase | What | Status |
|---|---|---|
| 0 | Engine/board/web refactor into rules modules; lobby toggles; humans-only gating; rules spec; briefs | **done** (2026-11-30) |
| 1 | Five builders in parallel (workstreams A–E), each on its own branch | **done** |
| 2 | Integrator merges every branch into `v2/integrate` (see Integration below) | **done** (2026-11-30), waiting for the lead's review before `v2/expansions` |
| 3 | Combined-play pass: sim every mix, fix interactions (COMB rules), phone + desktop screenshots | sims green; screenshots of rule-set screens still to take |
| 4 | Art pass from `docs/ART_NEEDED.md` | not started |
| 5 | Brandon play-tests; merge to `main` on his yes | not started |

## Workstreams

| Id | Rule sets | Branch | Status |
|---|---|---|---|
| A | Open Seas (`sea`) | `v2/sea` | built, merged in `v2/integrate` |
| B | Keeps & Raiders (`knights`) | `v2/knights` | built, merged in `v2/integrate` |
| C | Fisherfolk (`fish`), Oil Wells (`oil`) | `v2/fish-oil` | built, merged in `v2/integrate` |
| D | Gold River (`river`), Desert Caravans (`caravan`), Harbor Master (`harbor`) | `v2/river-caravan` | built, merged in `v2/integrate` |
| E | Fortune Deck (`eventDeck`), Helping Hands (`helpers`), Consolation Prize (`consolation`), Underdog Coin (`charity`) | `v2/deck-catchup` | built, merged in `v2/integrate` |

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

## Polish (branch `v2/polish`, base-game improvements)

Done: roll for turn order (`rules.turnOrderRoll`, `state.orderRoll`, `state.order`; old games replay unchanged), paced computer
turns (client replays each event; server returns the human move at once and the page wakes computers with `/bots/run`),
optimistic placements, Confirm step, zoom/pan with Fit, lobby board shuffle (`rules.boardSeeds`, `/shuffle`), dice tumble and
sound, alert tones and vibration with mute, sea background fix, Gentle start (`rules.gentleStart`), Computer speed
(`rules.botSpeed` + local override), status line above the board, thinking hourglass and glow, odds dots, harbor badges.
Known: `node scripts/sim.ts --games 150 --mix` seed 1 game 106 (knights+river+caravan+harbor+helpers): legalCommands offers a
discard that decide refuses (module discard-limit mismatch). The old infinite loop in `discardOptions` is fixed (it now stops when
nothing is left to take). Core requests for the lead: none.

## Open issues

- The base game still lives in `engine/game.ts` (in module shape). Moving it into
  `engine/modules/base/` is optional cleanup, not needed by builders.
- Module state is deep-copied per event (a plain-JSON copy, about 5 times faster than
  `structuredClone`). Per-module copy-on-write only if long replays get slow again (`ponytail:` in game.ts).
- Admin tools (set hand, free edit) only know resource and module cards, not module pieces
  (ships, knights). Add per-module admin hooks in a later phase if wanted.
- Players: 2 to 6 (see "5–6 players" below).

## Core requests (builders write here; the lead handles them)

All builder requests are resolved in `v2/integrate` (2026-11-30):

- **Shared helpers in `engine/rules.ts`:** `refreshLongestRoad`, `advanceSetup`, `useFreeRoad`. The copies in sea,
  caravan, helpers and knights are gone. (The old sea copy ignored the rolled turn order in setup: fixed by this.)
- **`cost` hook** (`RulesModule.cost`, read through `costOf`): Pip the Planner and Apothecary discount at
  decide and apply time. The refund workarounds and the `knights.cheapCity` command are removed.
- **`blocksEdge` hook:** sea marks ship sides and fog-only sides; every road-spot list (Road Building, Barnaby,
  Marlow, bridges) honours it. A free-roads prompt ends when no legal command with an `edge` is left.
- **Ships:** a free-roads prompt (Road Building, Road Crew, Barnaby, fish) may place a ship; Marlow may move a ship.
- **Pirate:** Otto and Juno cover the pirate (`sea.pirateMoved`); Juno sends it to another sea tile.
- **Core hang:** a host hand edit below an open discard lowers (or closes) that discard. Fish's clamp removed.
- **Catch-up picks** (consolation, charity) always sit behind the prompts they wait for (was the mixed-sim stall).
- **Robber on the lake** (FSH-3) is allowed with Open Seas.
- **Seat 0:** roads of seat 0 counted as empty in `legalRoadSpots`; fixed here too (same fix as the hotfix).
  Module code audited: no other "seat 0 = nobody" checks found.
- **Status bar:** red second die and the event-die face (`WebModule.redDie`, `diceExtra`).
- **7 plus raider attack:** a wall lost in the attack makes a player who was safe at the roll discard.
- **`tradeRatio` comment** now allows a worse ratio for a module's own cards.
- **Caravan votes:** hidden from every viewer until the last vote is in (`hideState`/`hideEvent` hooks; the
  server sends `publicState`/`publicEvent`). Note: a seated player's game export still holds the raw events.
- **Lobby warnings:** Harbor Master on a board with fewer than 3 harbors; Gold River on an island map.
- **Knights and oil:** metropolis cities are immune to the flood (oil now reads `knights.metro`); walls already
  drop when their city shrinks; the 7-fish reward with knights opens a progress-card pick.
- **Sim:** sets module options at random, `--only N` replays one game (writes `_sim-fail.json`),
  `--max-failures`; replays at doubling lengths and restarts undos from checkpoints (knights games about 20x faster).

## Integration (branch `v2/integrate`, 2026-11-30)

Merged in order: v2/polish, v2/sea, v2/knights, v2/fish-oil, v2/river-caravan, v2/fortune-helpers,
origin/hotfix/seat-zero (main's storybook art, number-disc switch, "settlement" wording, two live fixes), v2/drawer.
Main's harbor badges are drawn off the coast along the edge normal (works on island maps); odds dots stay under
the numbers with discs on or off; rule-set cards keep their emoji where no art exists (`HAS_ART` in util.tsx).

**Rules toggles** (Brandon: spec default plus an admin switch). Each is a module option, shown in the lobby:
`knights.blockShips`, `knights.sleepyRobber`, `knights.autoRetreat` (off: the pushed knight's owner picks),
`knights.cityRemoved` (off: the city is spared), `helpers.onlyBehind`, `charity.tieNothing`, `river.penaltyLater`,
`harbor.tieUnheld` (off: the holder keeps it), `sea.setupShip`, `sea.setupGold`. Non-default tests:
`engine/modules/toggles.test.ts`.

**Deploys are manual** (Vercel CLI), not on push.

**Left to do:**
- Phone and desktop screenshots of the rule-set screens (lobby toggles, red die, retreat prompt) were not taken.
- The web Build tab shows base costs; with Pip or Apothecary active the button works but shows the full price.
- `npm run sim:mods` takes about 65 s (sea and knights games are long); fine inside `npm run check`.

## Lead decisions from Brandon (2026-11-30)
- Every open rules decision uses the spec's default, AND each one gets an admin toggle in room settings so the admin can change it (knights block ships, robber/pirate asleep until first raider attack, helper eligibility, Underdog Coin tie, Gold River penalty start, Harbor Master tie). Integration step adds these toggles.
- Mobile layout: Option 1 (bottom sheet drawer with peek/half/full) approved. Mockup: C:\dev\_scratch\hexhaven-mobile-layouts.html. Build it after v2/polish lands, by a builder agent.
- Polish items 10-12 added: bigger dice/result, probability dots under numbers (work without number discs), harbor badges pushed off the coast.
## Drawer

Phone layout (under 900 px) is a bottom sheet: handle + hand + primary button + tabs; peek / half / full; tapping the handle cycles, dragging snaps; tapping a tab opens half; choosing a build item drops back to peek. Desktop unchanged. Zoom controls moved to the top of the board on phones. Code: Game.tsx (snap state) and the end of styles.css. Nothing left.

## Polish 2 (branch `v2/polish2`, from `v2/integrate`)

Done: city icon (two roofs); robber 44 px beside the number, number under it faded and struck; toasts and log highlights for stolen card, robber moved, turn ended (`Toasts.tsx`, `useAlerts` in Room.tsx); End turn asks first (`end-confirm`); End turn small, in the points row; off-turn "Make an offer to <current player>" (Composer `offTurn`), Trade tab badge and pulse; victory-screen dice chart (`state.rollCounts`, counted in the `rolled` reducer, so old games rebuild it on replay); hidden points and card counts in the player strip; Build tab shows discounted prices (`costOf`); the phone drawer lifts itself from peek to half when an offer or card pick for me arrives.

**Hidden information is now per seat on the server.** `viewState(state, seat)` / `viewEvent(event, state, seat)` (engine/game.ts) are what `Rooms.viewFor(code, token)` sends: other hands become one count under the key `?`, other players dev cards a plain count (hidden victory-point cards stay hidden until the game is over), the dev deck a count, a stolen card is named only for thief and victim, a bought dev card only for the buyer (others get a Knight stand-in so counts still add up). The browser re-runs `viewState` after replaying an event, so the hidden state stays consistent. The SSE stream takes `?token=`. `Rooms.view(code)` is the unhidden server/test view; never send it to a person.

Limits: game export keeps stolen-card and bought-card identities (a file must replay), but now blanks an unrevealed caravan vote (`publicEvent`); importing a file saved mid-vote loses that vote. Keeps and Raiders progress cards and the Fortune Deck order are now hidden too (see Release). A game over shows every dev card. The Gentle start skipped 7s are not counted in the dice chart.

Tests: `engine/secrets.test.ts`, `server/secrets.test.ts`, `e2e/polish2.spec.ts` (writes screenshots to `C:/dev/_scratch/hexhaven-polish2-shots`; set `E2E_PORT` if another run holds 18321).

## 5–6 players (branch `v2/six`)

Done: 30-tile board (2 deserts, 28 tokens, 11 harbors), bank 24 and a 34-card dev deck at 5 or 6 players, seats up to 6 (lobby, colors, player strip scrolls and keeps the current player in view), Special Building Phase (room toggle `specialBuild`, on by default at 5-6; state `sbp`; a `turnEnded` event carries `sbp`; a Pass prompt in the side panel), every rule set scaled (rules in docs/EXPANSIONS.md Part 1, "5–6 players", SIX-1 to SIX-19): Open Seas 5/6-player island maps plus the Grand Fleet board, Keeps & Raiders commodities and decks, Fisherfolk 8 grounds, Oil Wells 6 wells. Computers still base-game only and pass in the phase. Sim: `scripts/sim.ts --players 2-6` (default), `scripts/botsim.ts --players 6`. Boards with a player range refuse other counts at start (room shows a warning). Old games replay unchanged (the new fields only exist in 5-6 player games).
Left: nothing known. Phone: the 6-player sea map is small until zoomed (pinch or the + button).

## Release (branch `v2/release`, from `v2/integrate` + `v2/polish2` + `v2/six`)

**READY FOR FINAL REVIEW** (not merged to `main`, not deployed). `v2/polish2` merged clean; `v2/six` conflicted in `Game.tsx` only (kept both: the End turn confirm, off-turn offers and the compact primary button, plus the Special Building Phase box; trading, offers and End turn are off during the phase; the player strip scrolls to the current player).

Fixes from the screenshot review:
- **Fit** now frames the board tightly (corners plus harbor badges, 6 units margin) instead of a fixed 70-unit pad, so the board fills the board area on phone and desktop (4-player about 90% x 94%, 6-player sea about 99% x 89% at 390 px; the rest is the shape of the map).
- **Toasts** sit under the status line (measured), left of the zoom buttons, never over the player strip; tap one to dismiss it (they also fade after 4.5 s).
- **City** is a tall pointed tower plus a low gabled hall, about 1.4x the house, same colours and outline.
- **Hidden info:** new per-seat module hooks `viewState` / `viewEvent` (`engine/modules/api.ts`, called from `viewState` / `viewEvent` in game.ts). Keeps and Raiders: other players' progress cards and all three deck orders (also the copy in `board.ext`) show as `?` stand-ins; a drawn or discarded card is named only to its owner (victory-point cards are public), a played card is public, a Quiet Spy theft is named only to thief and victim. `knights.defenderDrew` events now carry the drawn `card` (old logs replay the same). Fortune Deck: only already-drawn cards and the count left show (`-1` stand-ins, also in `board.ext` and the roll event after a reshuffle). Tests: `engine/modules/secrets-modules.test.ts` (includes hidden replays staying equal to the server view in 6-player Special Building Phase games), `e2e/release.spec.ts` (fit fill, toast placement, dismiss, city; shots in `C:\dev\_scratch\hexhaven-release-shots`).

Left / known:
- A game export still holds the raw progress-card and deck data (a file must replay); importing is unchanged. Silver Tongue and sweep events still name the resource taken (resources, not progress cards).
- Game over shows everything (hands, decks).
- 6-player sea map at Fit is still small on a phone (the map is wide); pinch or + to zoom.
- Pre-existing design-lint notes in `styles.css` (a side accent border, a layout transition) were left alone.

## Bots v3 (branch `v3/bots`, from `main`; not merged, not deployed)

Done: computers now play every rule set (humans-only gating removed in `server/rooms.ts`, lobby UI, tests). `ModuleBot` (`turn`, `prompt`, `cardValue`) in `engine/modules/api.ts`; `engine/bots.ts` calls each module's `turn` before the core plan (also at setup, on a discard and on the robber prompt), sends a module prompt to its module's `prompt` (random legal command when there is no handler, so a computer never stalls; Easy stays random everywhere), and values rule-set cards with `cardValue` when discarding and answering trades. Shared helpers: `engine/modules/botkit.ts`. Bots: sea (ships toward open corners, gold and unclaimed islands; ship as second setup piece; pirate; gold picks; ship moves on Hard), fish (pass the boot to the leader, spend fish), oil (lock for points, refine when short, avoid a flood), river (bridges when the road plan needs the river, coin buys that keep the richest point), caravan (votes, bids, tiebreak and camel side), harbor (build for the title), eventDeck (picks, discard, swap), helpers (use, swap, Juno reaction; Marlow is not used), consolation and charity (pick what is needed). Knights is the other builder's branch `v3/bots-knights` (merges cleanly except one comment in api.ts).
Speeds: Slowest 2.5 s / Slow 1.5 s / Normal / Fast / Instant (`web/src/Room.tsx`, `RoomSettings.tsx`, `botSpeed` in rules).
"Computers offer you trades" (`botOffers`, default on): Medium and Hard ask people for 1 card for 1 card when one or two short of the next build, once per turn (`offerToHumans`). The server (`offerBook` in rooms.ts) reads the log: no second offer in a turn, and an offer unanswered for 30 s (`OFFER_TIMEOUT_MS`) is withdrawn. A person's counter to a computer is answered and the computer waits for the confirm. The page's wake-up timer keeps nudging while a computer waits, so the timeout fires.
Sim: `node scripts/botsim.ts --mix --games 60` (random rule sets; all-Medium, all-Hard, 1 Hard vs Easy), `--modules a,b`, `--ab` (Hard with module helpers vs Medium without), `--humans 1` (stand-in people who get offers). `npm run sim:bots:quick` now mixes rule sets.
Left: Marlow (road mover) and Barnaby free-road placement use the core plan; fish free roads and 7-fish card are not tuned; no bot does anything with the Special Building Phase beyond the core plan.
