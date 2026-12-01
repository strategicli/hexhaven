# Hexhaven rule sets (v2)

A **rule set** is an optional bundle of extra rules that a host can switch on in the lobby before the game starts. Any mix can be on at once. The base game (19 hexes, 10 VP, roads 15 / settlements 5 / cities 4, bank 19 per resource, robber, development cards, Longest Road, Largest Army) is always the starting point. A rule set only changes what this document says it changes.

**Official rules (v3).** Where a published rule differs from what we first built, the official rule is now the default and our earlier rule is an admin option (a lobby checkbox, or an advanced number). Each such rule below says "Official (default)" and names the option. Games saved before this update carry no rules version (`rules.rv`), so every option added by the update reads its OLD value for them and they replay and play on exactly as before; new rooms are stamped `rv: 1` at game creation (`engine/modules/api.ts`: `optionDefault`, `LEGACY_DEFAULTS`).

Important facts for builders:

- **Computer players (v3).** Computers play every rule set. A module may add `bot` (engine/modules/api.ts `ModuleBot`, file engine/modules/<id>/bot.ts); any prompt without a handler falls back to a random legal command. Every legal action must be listable by the module's `legal(state, seat)` so the random fuzz tester can play it. Where an action has a huge choice space, the table says how to sample (default: list at most 20 sampled commands, always include the cheapest and at least one that is valid in every state where any is valid).
- **Original names only.** Use the player-facing names exactly as written below. Do not add outside product names to code, copy, or tests.
- **Rule ids.** Every rule is numbered with its set's prefix (SEA-1, KNT-12, ...). Tests and code comments should cite them.
- **Ids in tables are suggestions.** Command ids, event ids and prompt ids are prefixed with the module id. Builders may rename them, but must keep the prefix and keep the field names `vertex`, `edge`, `hex`, `from` for board spots so the UI makes those spots tappable automatically.
- **Module order** (hooks run in this order): `sea`, `eventDeck`, `knights`, `fish`, `oil`, `river`, `caravan`, `harbor`, `helpers`, `consolation`, `charity`.
- **Randomness.** Random choices happen at decide time with `rng`, and the result is written into the event, so apply is pure.

## Glossary

- **Tile / hex**: one hexagon on the board. Has a terrain (`hills`, `forest`, `pasture`, `fields`, `mountains`, `desert`, plus `sea`, `gold`, `fog`, `lake` from rule sets) and sometimes a number token.
- **Land tile**: any tile that is not `sea`, `fog` or `lake`. Includes `desert` and `gold`.
- **Corner / vertex**: a point where up to three tiles meet. Homes and knights stand on corners.
- **Side / edge**: the line between two corners. Roads, ships and camels sit on sides.
- **Home**: a settlement or a city.
- **Coastal corner / coastal side**: a corner (side) that touches at least one `sea` tile and at least one land tile.
- **Production**: resources paid out after a roll. A settlement gets 1 card, a city 2 (except Keeps & Raiders cities on forest, pasture and mountains).
- **Public VP**: victory points everyone can see (not hidden VP cards).
- **Bank**: the supply. A rule set's tokens come from its own supply (stated per set).
- **Prompt**: something the game waits for a named player to answer (stored in `state.pending`).
- **Dry roll**: a non-7 roll after which no player received any card.

---

## Open Seas

### Summary
The map gets sea, ships, islands and gold. Players sail to new islands for bonus points. Optional fog hides some tiles until a ship or road reaches them.

### Components and counts
- Sea tiles (terrain `sea`, no number). Count depends on the board.
- Gold tiles (terrain `gold`, with a number token). Count depends on the board.
- Fog tiles (terrain `fog`, only with option `sea.fog`). Hidden terrain waits in a face-down stack (see SEA-30).
- Ships: 15 per player. Ship cost: 1 lumber + 1 wool.
- 1 pirate piece. It stands on a sea tile.
- Island bonus tokens: one per non-home island (worth `islandBonus` VP, default 1).
- Option `sea.fog` (boolean, default false).

### Setup
- SEA-1. Open Seas needs a board with sea. If the room chose the standard board, the game uses a random island map (see "Scenario boards") instead. If a scenario is chosen, it must list `requires: ["sea"]`.
- SEA-2. The board records, in `board.ext.sea`: `homeHexes` (hex ids of the home islands), `islandBonus` (VP per new island, default 1), `pirate` (starting sea tile id), and for fog `fog: { hexes: [...], stack: [{terrain, number}] }`.
- SEA-3. An **island** is a maximal group of land tiles joined edge to edge. Fog tiles are not land until revealed. Compute islands from the board at game start, and again after each reveal.
- SEA-4. A **home island** is an island that contains at least one `homeHexes` tile. Setup homes may only be placed on corners that touch a home-island tile.
- SEA-5. The pirate starts on `board.ext.sea.pirate`, or on the first sea tile (lowest id) that touches no land if none is given, or else the first sea tile.
- SEA-6. Setup placement: in the first round, each player places a settlement and a road, as in the base game. In the second round, the player places a settlement and then **either a road or a ship** touching that settlement. A ship needs a coastal side (SEA-12).

### Rules
**Ships**
- SEA-10. Build a ship on your turn after rolling, cost 1 lumber + 1 wool, if you have a ship left.
- SEA-11. A ship stands on a side, like a road. A side holds one road or one ship, never both.
- SEA-12. A ship may only be built on a side that touches at least one `sea` tile. (A side between a sea tile and a land tile is fine. A side between two land tiles is not.)
- SEA-13. A new ship must connect to your network: one of its corners must hold your ship, or your home on a coastal corner (a corner touching a sea tile), or be reached under the switching rule SEA-14 (a ship continues from an own ship; a road and a ship meet only at an own home).
- SEA-14. **Road and ship meet only at your own home.** Corner X can join a road to a ship only if your own settlement or city stands on X. A road ending at an empty corner cannot be extended by a ship, and the reverse. (A ship may start from a home. A road may start from a home.)
- SEA-15. Opponent homes and knights block passing through a corner exactly as for roads (a ship may not be built beyond an opponent's home or knight on that corner, and the route breaks there).
- SEA-16. A ship may not be built or moved to a side that touches the pirate's tile (SEA-22).
- SEA-17. Ships can connect a settlement site: the settlement distance rule and "must connect to your route" rule count ships as route pieces. (Use the `connects` hook.)
- SEA-18. Ships count toward Longest Road: see SEA-19.

**Longest trade route**
- SEA-19. The Longest Road award counts roads and ships together. A route may switch between road and ship only on a corner where you own a home (SEA-14). Minimum 5 pieces, as in the base game. Use `routeEdges` for the ship sides and `blocksVertex` for opponent pieces.

**Moving ships**
- SEA-20. Once per turn (after rolling, when nothing is pending), you may move one of your ships to another legal ship side. Command `sea.moveShip` with `from` (the ship's side) and `edge` (the new side).
- SEA-21. A ship may be moved only if all are true: (a) it was not built this turn; (b) it is the **last ship of an open route**, meaning one of its two corners has no other piece of yours (no ship, road or home) and the other corner connects to your network, so the ship is the tip; (c) it is not part of a route that is closed between two of your homes (both its corners touch other pieces of yours); (d) its current side does not touch the pirate's tile; (e) the new side is a legal place to build a ship for you right now, **treating the moved ship as already removed**, and not the same side; (f) the new side connects to your network at a corner other than the moved ship's old tip.
- SEA-21a. Moving a ship is free. It cannot be done in the same turn the ship was built, and only one ship move per turn.
- SEA-21b. Moving a ship may reveal fog (SEA-31) at the new side.

**Pirate**
- SEA-22. The pirate stands on a sea tile. It blocks building and moving ships on any side of that tile. It does not cut existing ships.
- SEA-23. Whenever a 7 is rolled (or, with Fisherfolk, when a robber that was sent away must be placed again), the mover chooses **robber or pirate**. A robber must go to a land tile. A pirate must go to a sea tile. Use the existing prompt `moveRobber`; this set adds the command `sea.movePirate` with `hex` as an alternative answer. The base `moveRobber` command must be refused (guard) if its `hex` is a sea, fog or lake tile.
- SEA-24. After moving the pirate, the mover may steal 1 random card from one player with a ship on a side of the pirate's new tile. If several such players, the mover chooses one. Use the existing steal prompt.
- SEA-25. The robber may sit on a gold tile. A robbed gold tile gives nothing (no pick).

**Gold tiles**
- SEA-26. A `gold` tile has a number token like a normal tile. When its number is rolled and the robber is not on it, each home on its corners earns picks: settlement 1, city 2. The player chooses which resource (never a commodity, never oil, never fish). The game creates a prompt `sea.goldPick` for that player with `count` equal to total picks from all gold tiles for this roll.
- SEA-27. The bank shortage rule applies to picks: when the player answers, each chosen resource must be in the bank. If the bank holds fewer cards than `count` in total, `count` is cut to what remains (decided when the prompt is created, in seat order starting with the roller; earlier seats get picks first). If the bank has none, no prompt.
- SEA-28. Gold tiles never give coins. See Combining rule sets.
- SEA-29. Picks are simultaneous prompts for all players (not strictly one at a time), but the roll's other effects wait until all `sea.goldPick` prompts are answered.

**Fog (option `sea.fog`)**
- SEA-30. At game start, `board.ext.sea.fog.hexes` lists fog tile ids. `board.ext.sea.fog.stack` is the face-down stack: an ordered list of `{ terrain, number }`, the same length as `hexes`. The stack order is shuffled at board creation (board hook, `rng`). Stack contents match the real map (land tiles with numbers, sea tiles, optionally gold). Unrevealed fog tiles never produce, cannot hold the robber or pirate, and are not land.
- SEA-31. **Reveal.** When you place a road, ship or settlement (or move a ship) so that a fog tile touches the piece's corner, that tile is revealed. If several fog tiles qualify, reveal them in ascending hex-id order, one by one. Each reveal pops the top of the stack and replaces the fog tile's terrain and number.
- SEA-32. The revealer gets 1 resource of the matching kind from the bank (if the bank has it). If the revealed tile is `gold`, the revealer gets a `sea.goldPick` with count 1. `desert`, `sea` give nothing.
- SEA-33. Revealed land may join islands or merge islands (recompute, SEA-3). Revealed land is never a home island unless a home-island tile already touches it.
- SEA-34. Use `afterCommand` to find newly built or moved pieces next to fog and emit one event `sea.fogRevealed { hex, terrain, number }` per tile (the tile content comes from the stack, popped at decide time, written into the event).

**Island bonus**
- SEA-35. The first time you build a home (settlement) on a **non-home island** that no one has claimed, you take that island's bonus token: +`islandBonus` VP, permanent. One claim per island. Setup homes cannot claim (they are on home islands). Cities do not claim; only the first settlement does. A home built on a corner touching two islands claims the island of the tile with the lowest id among non-home islands that are unclaimed; claim at most one island per build.
- SEA-36. If a fog reveal merges an unclaimed island into a home island, the bonus is gone.
- SEA-37. If a claimed home is later lost (see Keeps & Raiders, Oil Wells), the bonus stays with its owner.

### Scoring
- Island bonus tokens: `islandBonus` VP each (default 1).
- Longest Road counts ships (SEA-19).
- No other new points.

### Commands, events and prompts (suggested ids)
| Kind | Id | Fields | Notes |
|---|---|---|---|
| command | `sea.buildShip` | `edge` | Main phase, nothing pending. Pays 1 lumber + 1 wool. |
| command | `sea.moveShip` | `from`, `edge` | `from` = ship side, `edge` = new side. Sample: list all valid pairs, cap 20. |
| command | `sea.movePirate` | `hex` | Answers the `moveRobber` prompt. |
| command | `sea.goldPick` | `resources` (array, length = `count`) | Answers the gold prompt. Sample: pick uniformly from resources the bank has. |
| setup | `sea.buildShip` | `edge` | Second setup road may be a ship. |
| event | `sea.shipBuilt` | `seat`, `edge` | |
| event | `sea.shipMoved` | `seat`, `from`, `edge` | |
| event | `sea.pirateMoved` | `seat`, `hex`, `victim?`, `card?` | |
| event | `sea.fogRevealed` | `seat`, `hex`, `terrain`, `number`, `gift?` | |
| event | `sea.islandClaimed` | `seat`, `island` (list of hex ids), `vp` | |
| event | `sea.goldPicked` | `seat`, `resources` | |
| prompt | `sea.goldPick` | `seat`, `count` | |

Board spots: `sea.buildShip` and `sea.moveShip` use `edge`/`from`; `sea.movePirate` uses `hex`. All three must be tappable.

### Edge cases
- The pirate must move to a different sea tile. If none exists, the mover must move the robber instead.
- If a player has 0 ships left, `sea.buildShip` is illegal.
- If a ship's removal in `sea.moveShip` would cut the player's route into two pieces: only the tip is ever movable (SEA-21), so no cuts.
- Moving a ship onto a side next to fog reveals it. The revealer gets the gift.
- Two simultaneous fog reveals from one build give both gifts in order.
- A ship cannot be built on a side that touches only fog tiles and land (not sea): a fog tile is not sea. A side touching fog and sea is fine.
- Pirate and robber must never share one tile id (robber on land, pirate on sea; guaranteed).
- Island bonus is checked in `after` of `settlementBuilt`.

### Interactions with other rule sets
See Combining rule sets. Short version: knights stand only on land corners and block ships (KNT-33); fisherfolk grounds are sea tiles; gold tiles never give coins; river, caravan and oil are placed on the home island.

### Test checklist
- Ship cannot be built on a side with no sea tile.
- Ship needs a connection (home on coastal corner or another ship); road+ship cannot join at an empty corner; can join at an own home.
- Longest route counts a ship+road chain through an own home; does not count a chain through an empty corner.
- Move ship: allowed for the tip; refused for a ship built this turn; refused for a closed route; refused next to the pirate; one move per turn.
- Pirate blocks ship build on its tile's sides; robber move onto sea refused; pirate move onto land refused.
- Pirate steal lists only players with a ship on the tile's sides.
- Gold roll: city next to a gold tile gets 2 picks; robber on gold gives none; picks respect bank stock.
- Fog reveal: ships and roads reveal; reveals pop the stack in order; gift given; hex terrain replaced.
- Island bonus claimed once; setup homes never claim; city upgrade does not claim.
- Fuzz: 200 random games on each scenario with `sea` on pass `check()` (ship count, pirate on sea, stack length).

---

## Keeps & Raiders

### Summary
Cities can make trade goods (paper, cloth, coin) that pay for city improvements. Knights defend against raiders who attack on a timer. No development cards. First to 13 points wins.

### Components and counts
- Resources are as base. New cards: **paper** (from forest), **cloth** (from pasture), **coin** (from mountains), 12 of each in the bank (`cards: { paper: 12, cloth: 12, coin: 12 }`). Commodities are cards: they can be traded, stolen, discarded and count toward the hand limit.
- Three improvement tracks, each with levels 1 to 5:
  - **Trade** (yellow, paid with cloth). Level 3 ability: **trading house**.
  - **Politics** (blue, paid with coin). Level 3 ability: **fortress**.
  - **Science** (green, paid with paper). Level 3 ability: **aqueduct**.
- Knights per player: 2 basic (level 1), 2 strong (level 2), 2 mighty (level 3). Six pieces. A knight is **active** or **inactive**.
- City walls: max 3 per player, cost 2 brick each.
- Event die: 6 faces (3 raider faces, 1 Trade gate, 1 Politics gate, 1 Science gate).
- Raider track: 8 positions, 0 to 7. One marker, starts at 0.
- Progress cards: 3 decks (Trade 18, Politics 18, Science 18), listed below.
- 3 metropolis markers (one per track), each worth +2 VP.
- 2 "Defender of the Realm" VP cards are not limited: the card is a token with no limit, one per attack.
- 1 merchant piece (see Trade deck).
- Default victory points: 13 (`rules: { victoryPoints: 13 }`), unless the room or scenario says otherwise (see Combining).

### Setup
- KNT-1. No development cards exist. Remove the deck, Largest Army, and the base command `buyDevCard`. The Build menu must not show a dev card. (Use `guard` to refuse `buyDevCard` and `playDev*` commands. Hide the UI.)
- KNT-2. Shuffle each progress deck at game start. Store the three orders in `state.ext.knights.decks` (shuffled at board time with `rng`, written in `board.ext.knights.deckOrder`). Cards are drawn from the top.
- KNT-3. Each player starts with all improvement levels at 0, no knights, no walls, no progress cards.
- KNT-4. The raider marker starts at 0.
- KNT-5. Setup is as the base game, with one change: the **second settlement of setup** gives the player 1 resource per adjacent producing tile as usual, and it is a settlement (not a city). Cities appear only through upgrading.
- KNT-6. The robber starts on the desert (or its start tile) but is **inactive** until the first raider attack (KNT-40).

### Rules
**Production and commodities**
- KNT-10. Settlements always produce 1 resource card per adjacent tile, as in the base game.
- KNT-11. A **city** next to a forest, pasture or mountains tile produces **1 resource card + 1 commodity** (forest: 1 lumber + 1 paper; pasture: 1 wool + 1 cloth; mountains: 1 ore + 1 coin), not 2 resources. A city next to hills or fields produces 2 resources as usual.
- KNT-12. Commodities use the bank-shortage rule separately for each kind (12 of each). If the bank cannot cover everyone, apply the base rule to that commodity only (if only one player is owed it, they get what is left; otherwise nobody gets it). The resource half of a city's payout is still paid.
- KNT-13. Bank trades: 4:1 on resources as base; commodities trade 4:1 with the bank too. With trading house (KNT-21), 2:1 on commodities. **Official (default):** a 3:1 harbor (any-card) also takes commodities (3 of one commodity for any card); a 2:1 resource harbor never does. **Option `knights.harborCommodities` off:** harbors never help commodities (our first rule).
- KNT-14. Hand limit on a 7: 7 cards, +2 per city wall (`discardLimit`). Commodities count. Progress cards do not count.

**City walls**
- KNT-15. Build a wall on one of your cities for 2 brick. A city holds at most 1 wall. A player may own at most 3 walls total (one per city, up to 3). Command `knights.buildWall` with `vertex`.
- KNT-16. A wall is lost when its city is lost or reduced (by raiders or other rules).

**Improvements**
- KNT-17. You need at least one city to improve. Command `knights.improve` with `track` (`trade`, `politics`, `science`).
- KNT-18. The cost of going from level `L` to `L+1` is `L+1` commodity cards of that track's commodity (level 1 costs 1, level 2 costs 2, ... level 5 costs 5). Max level 5.
- KNT-19. Level 3 gives the track's ability (KNT-20 to KNT-22).
- KNT-20. **Fortress (Politics 3)**: you may promote strong knights to mighty (KNT-31). Without it, mighty promotion is illegal.
- KNT-21. **Trading house (Trade 3)**: you may trade commodities with the bank at 2:1.
- KNT-22. **Aqueduct (Science 3)**: if a non-7 roll gives you no cards at all, take 1 resource of your choice from the bank. Prompt `knights.aqueductPick` (decline allowed if the bank is empty). Counts only for you. If Consolation Prize is on, aqueduct wins and Consolation Prize gives you nothing from that roll.
- KNT-23. **Metropolis.** The first player to reach level 4 in a track claims that track's metropolis: +2 VP, and it sits on one of that player's cities (their choice). That city is protected from raiders (cannot be reduced) and from any other effect that reduces cities. A city holds at most one metropolis. Prompt `knights.metroPlace` with `vertex` if the player has more than one city eligible (a city without a metropolis). If the player has no eligible city, the claim waits: the metropolis stays unclaimed until they have an eligible city, and is checked after every city is built. If two players are at level 4 and both could claim, the first to have reached 4 wins.
- KNT-24. **Stealing a metropolis.** A player who reaches level 5 in a track whose metropolis is held by someone at level 4 or less takes it (the old holder loses the 2 VP and its protection; the new holder places it, KNT-23). If the holder is also level 5, they keep it.
- KNT-25. If a metropolis city is destroyed anyway (cannot happen by raiders), the metropolis returns to its track and is claimable again.

**Knights**
- KNT-30. **Build a knight**: 1 wool + 1 ore, level 1, placed on an empty corner (no home, no knight) that touches at least one land tile and where you own an incident road or ship side. Command `knights.buildKnight` with `vertex`. New knights are **inactive**. You have at most 2 basic knights on the board at a time.
- KNT-31. **Promote**: 1 wool + 1 ore. Basic becomes strong; strong becomes mighty (needs Politics level 3). Command `knights.promote` with `vertex`. You have at most 2 strong and 2 mighty. Promotion keeps the knight's active or inactive state. A knight promoted this turn cannot take an action this turn (KNT-36).
- KNT-32. **Activate**: 1 grain. Command `knights.activate` with `vertex`. An active knight stays active until it acts, or until a raider attack (KNT-45). A knight activated this turn cannot take an action this turn (KNT-36).
- KNT-33. **Blocking.** An opponent's knight on a corner blocks you: you may not build a road or ship through or onto a side that continues past that corner, and your longest route is cut there (`blocksVertex`). A knight does not block you from building a road or ship that *ends* at that corner. A knight stops your settlement being built on its corner. Knights only stand on land corners, but they do block ships (answer to "can knights block ships": yes, same as roads).
- KNT-34. Knights stand only on corners that touch a land tile when **placed**. Knights need a road or ship of yours on an incident side when placed; later road loss does not remove them. **Official (default):** (`knights.seaKnights`) a knight may **move** to a sea corner along a line of your ships, and stands there as if on the ship. A knight must stay joined to a home of its colour: a ship cannot leave (`sea.moveShip`) if that would cut a knight off. **Option `knights.seaKnights` off:** knights stay on land corners and walk only along roads.
- KNT-35. **Actions** need an **active** knight that was not built, activated or promoted this turn. Each action ends with the knight becoming inactive.
- KNT-36. **Move** (`knights.moveKnight`, `from`, `vertex`): move along your own roads (official: and ships, see KNT-34) to any reachable empty corner. The path may not pass through corners with an opponent's home or any knight (yours included). Path length is unlimited.
- KNT-37. **Displace** (`knights.displace`, `from`, `vertex`): move onto a corner held by an opponent's knight of strictly lower level, reachable as in KNT-36. **Official (default):** the displaced knight's **owner chooses** any empty corner joined to its old corner by that owner's roads (and ships, KNT-34), not through an opponent's home (prompt `knights.retreat`, shown only when there is a real choice; with one corner it moves at once). If none exists, it is removed from the board and returned to its owner's supply. Its active state is unchanged. **Option `knights.autoRetreat` on:** the knight steps by itself to the first free land corner next to its old one along its owner's road.
- KNT-38. **Chase the robber** (`knights.chaseRobber`, `from`): needs an active knight on a corner of the tile that holds the robber, and the robber must be active (KNT-40). The knight's owner moves the robber to another land tile (prompt answers via `moveRobber`) and may steal as in a normal 7 move.
- KNT-39. A knight cannot move onto a corner where its owner has a home. No other limits on number of knights per corner (one per corner).

**Event die and raiders**
- KNT-40. The robber is inactive until the first raider attack (KNT-45). While inactive: a rolled 7 still makes players discard, but nobody moves the robber or steals; the robber cannot be chased. The robber (and the pirate if Open Seas is on) becomes active after the first attack resolves.
- KNT-41. Each roll also rolls one **event die**, separately from the two number dice. The red die is the **second number die**. In the UI, show the second die in red.
- KNT-42. The event die is rolled after the number dice (`dice` hook adds the event die to `dice.extra`). Then effects resolve in this order: production, raider move or attack (KNT-43/45), gate card draws (KNT-46), then 7 handling (discards, robber). Prompts for step N+1 wait until step N prompts are answered.
- KNT-43. **Raider face**: move the raider marker 1 step. If it reaches position 7, an attack happens now (KNT-45) and the marker returns to 0.
- KNT-44. **Gate faces** (Trade, Politics, Science): see KNT-46.
- KNT-45. **Attack.** Strength = number of cities on the board (all players, a metropolis city counts as one city). Defense = sum of levels of all **active** knights of all players (basic 1, strong 2, mighty 3).
  - If defense >= strength: the defenders win. The player with the strictly highest active-knight level total gets the **Defender of the Realm** token: +1 VP, permanent. If several players tie for highest total, each tied player instead draws a progress card of their choice of track (prompt `knights.defenderPick`, a track choice). If no active knights exist (defense 0), nobody is rewarded.
  - If defense < strength: the raiders win. Among players who own at least one city that is **not** a metropolis city, the player(s) with the lowest active-knight total (ties: all tied) lose a city: reduced to a settlement, wall removed. The owner chooses which of their non-metropolis cities (prompt `knights.loseCity` with `vertex`). **Official (default):** (`knights.cityRemoved` off) with no settlement piece free, the city piece is turned on its side and counts as a settlement; its owner must upgrade that settlement to a city before upgrading any other. **Option `knights.cityRemoved` on:** with all 5 settlements on the board the city is removed outright (our first rule).
  - After any attack: all knights become inactive; the raider marker returns to 0; the robber becomes active.
- KNT-46. **Gate draw.** When a gate face shows, each player (roller first, then clockwise) whose level in that gate's track is at least 1 **and** at least `redDie - 1` (that is: redDie <= level + 1) draws one progress card of that track. If the deck is empty, no draw. Example: red die 4 needs level 3 or more.
- KNT-47. **Progress hand limit: 4.** A player with more than 4 progress cards after a draw discards down to 4 at once (prompt `knights.progressDiscard` with `card`). Cards discarded go to the bottom of their deck. Victory-point progress cards (Printing Press, Constitution) are played at once when drawn and never count toward the limit.

**Progress cards**
- KNT-50. Play a progress card with `knights.playProgress` (`card`, plus parameters) on your turn, after rolling, with nothing pending. Exception: **Alchemy** is played before rolling. Each play returns the card to the bottom of its deck. Any number of progress cards may be played per turn.
- KNT-51. Cards that place pieces use the same placement rules as normal building (free of cost). If a card cannot be played legally, it cannot be played.

**Merchant**
- KNT-55. The merchant piece sits on a land tile (one that produces a resource: not desert, gold, sea, lake, fog) with a corner where you own a home. Playing "Market Stall" places it, or moves it from elsewhere. While you control it: +1 VP, and you may trade the tile's resource with the bank at 2:1. Whoever last played a Market Stall holds it. The robber may stand on the merchant tile (no effect).

### Progress card decks (54 cards)
Card ids are suggestions. Names are original.

**Trade deck (yellow, 18)**
| Card | Count | Effect |
|---|---|---|
| Market Stall | 4 | Place or move the merchant (KNT-55). |
| Resource Sweep | 3 | Name a resource. Every opponent gives you 1 card of it (if they have it). |
| Goods Sweep | 2 | Name a commodity. Every opponent gives you 1 card of it (if they have it). |
| Silver Tongue | 2 | Pick an opponent with strictly more public VP than you. Take 2 random cards from them (or all they have if fewer). |
| Harvest Order | 3 | Take any 2 resources from the bank (if the bank has them). |
| Commodity Order | 2 | Take any 2 commodities from the bank (if available). |
| Road Crew | 2 | Build 2 roads (or ships) for free, as in the base Road Building. |

**Politics deck (blue, 18)**
| Card | Count | Effect |
|---|---|---|
| Recruit Pair | 4 | Build 2 basic knights for free (legal placement; if only one place exists, build one). |
| Drill Ground | 3 | Promote up to 2 of your knights for free (Fortress rule still applies to mighty). |
| Muster | 2 | Activate all your knights for free (they may not act this turn). |
| Road Inspector | 2 | Remove one road of any player that has an **open end** (one end corner has no other piece of that owner and no knight). If it was your own, you may rebuild it elsewhere for free. |
| Turncoat | 2 | Pick an opponent with strictly more public VP. They remove one of their knights (their choice). You may place a free knight of the same level on a legal corner. |
| Quiet Spy | 4 | Take 1 random progress card from an opponent (you must have fewer than 4 after, else discard first). |
| Constitution | 1 | **Played at once when drawn: +1 VP, permanent.** |

**Science deck (green, 18)**
| Card | Count | Effect |
|---|---|---|
| Irrigation | 3 | Take 2 grain from the bank for each tile of **fields** that touches at least one of your homes. |
| Deep Mining | 3 | Take 2 ore for each **mountains** tile touching at least one of your homes. |
| Alchemy | 2 | Play **before rolling**: choose both number dice values for this roll (the event die is still random). Not usable with Fortune Deck: with Fortune Deck on, remove both Alchemy cards from the deck (16 cards). |
| Inventor | 2 | Swap the number tokens on two land tiles. Neither may be 2, 6, 8 or 12, and neither may hold the robber. Fields: `hex`, `hexB`. |
| Apothecary | 2 | This turn, your next city upgrade costs 2 ore + 1 grain. |
| Crane | 3 | This turn, your next improvement costs 1 fewer commodity (min 0). |
| Engineer | 2 | Build one city wall for free. |
| Printing Press | 1 | **Played at once when drawn: +1 VP, permanent.** |

Deck counts are exactly 18 each (Trade 4+3+2+2+3+2+2; Politics 4+3+2+2+2+4+1; Science 3+3+2+2+2+3+2+1).

### Scoring
- Metropolis: +2 VP each.
- Merchant: +1 VP while held.
- Defender of the Realm tokens: +1 VP each.
- Printing Press, Constitution: +1 VP each.
- Settlements 1, cities 2, Longest Road 2 (counts ships if Open Seas is on).
- No Largest Army. No development card VP.
- Default target 13.

### Commands, events and prompts (suggested ids)
| Kind | Id | Fields | Notes |
|---|---|---|---|
| command | `knights.buildKnight` | `vertex` | 1 wool + 1 ore. |
| command | `knights.promote` | `vertex` | 1 wool + 1 ore. |
| command | `knights.activate` | `vertex` | 1 grain. |
| command | `knights.moveKnight` | `from`, `vertex` | Sample reachable corners (cap 20). |
| command | `knights.displace` | `from`, `vertex` | |
| command | `knights.chaseRobber` | `from` | Followed by the normal `moveRobber` prompt. |
| command | `knights.buildWall` | `vertex` | 2 brick. |
| command | `knights.improve` | `track` | |
| command | `knights.playProgress` | `card`, plus `vertex`/`hex`/`hexB`/`resource`/`resources`/`target`/`track` as the card needs | Sample: for each held card list a few random valid parameter sets (cap 20 total). |
| command | `knights.metroPlace` | `vertex` | Answers prompt. |
| command | `knights.loseCity` | `vertex` | Answers prompt. |
| command | `knights.defenderPick` | `track` | Answers prompt. |
| command | `knights.aqueductPick` | `resource` or `null` | Answers prompt. |
| command | `knights.progressDiscard` | `card` | Answers prompt. |
| event | `knights.knightBuilt/Promoted/Activated/Moved/Displaced` | `seat`, `vertex`, `from?`, `level?` | |
| event | `knights.wallBuilt`, `knights.wallLost` | `seat`, `vertex` | |
| event | `knights.improved` | `seat`, `track`, `level` | |
| event | `knights.metropolisClaimed` | `seat`, `track`, `vertex`, `stolenFrom?` | |
| event | `knights.eventDie` | `face` | `raider`, `trade`, `politics`, `science`. |
| event | `knights.raiderStep` | `position` | |
| event | `knights.attack` | `strength`, `defense`, `result`, `affected` | |
| event | `knights.progressDrawn`, `knights.progressPlayed`, `knights.progressDiscarded` | `seat`, `track`, `card` | |
| event | `knights.defenderAwarded` | `seat` | |
| prompt | `knights.metroPlace`, `knights.loseCity`, `knights.defenderPick`, `knights.aqueductPick`, `knights.progressDiscard` | `seat` | |

Board spots: `vertex`, `from`, `hex`, `hexB` as shown. `from` is a knight's corner.

### Edge cases
- Raider track counts to 7 from 0 with 7 raider faces; the 7th arrives and attacks.
- An attack with strength 0 (no cities): defenders win; no one rewarded unless active knights exist.
- If raiders win but every player owns only metropolis cities or settlements, nobody loses a city.
- A player with the lowest total but no non-metropolis city is skipped; the lowest among eligible players is chosen.
- Gate draws with an empty deck skip silently.
- A knight on a corner whose supporting road was removed (Road Inspector) stays.
- Displaced knight with no empty neighbor is removed.
- Walls: if the hand limit drops after a wall is lost, no immediate discard (only on a 7).
- A tie in defenders gives each tied player a progress card of their chosen track; if the chosen deck is empty, they choose another track; if all empty, nothing.
- Metropolis without eligible city waits; checked after every city built.
- Merchant held by a player who later loses the home: the merchant stays; the +1 VP stays until someone plays another Market Stall.

### Interactions with other rule sets
See Combining rule sets (dev cards, Largest Army, fish, aqueduct vs consolation, sea, helpers, harbor).

### Test checklist
- Production: city on forest gives lumber + paper; on hills gives 2 brick; settlement gives 1.
- Commodity bank shortage handled per kind.
- Improvement costs 1..5; level cap 5; abilities unlock at 3; metropolis at 4; steal at 5 vs 4; one metropolis per city; waiting claim works.
- Build/promote/activate costs; counts limited to 2 per level; mighty needs Politics 3.
- New, activated and promoted knights cannot act this turn.
- Move path blocked by opponent homes and knights; displace needs strictly lower level; displaced knight relocates or is removed.
- Blocking: opponent road/ship cannot pass a knight; longest route cut.
- Event die separate from red die; gate draw rule `redDie <= level + 1` for all levels 1..5 and red die 1..6.
- Raider track: advance, attack at 7, reset; strength/defense math; tie rule; city loss chosen by owner; wall removed; all knights deactivated; robber activated.
- Robber inactive before first attack: a 7 gives discards only.
- Hand limit 7 + 2 per wall; progress limit 4 with discard prompt.
- Each of the 54 progress cards has a unit test for its effect and its count.
- `buyDevCard` refused; no Largest Army in VP.
- Fuzz: 200 games with `knights` on, `check()` verifies piece counts, commodity conservation, deck counts, knight level caps.

---

## Fisherfolk

### Summary
Fishing grounds on the sea and a lake in place of the desert pay out fish tokens. Fish are spent on small favors. Beware the old boot.

### Components and counts
- 6 fishing grounds (sea tiles with number tokens 4, 5, 6, 8, 9, 10, one each).
- 1 lake (replaces the desert): numbers 2, 3, 11, 12 all on this one tile.
- Fish bag: 30 tokens: 11 worth 1 fish, 10 worth 2, 8 worth 3, 1 old boot. (Total fish value 11+20+24 = 55.)
- Optional `fish.cap`: maximum fish a player can hold (0 = no cap, default 0). Add to the module's `options` if wanted.
- Per-player fish count (a number, not tokens).

### Setup
- FSH-1. Fishing grounds go on `sea` tiles that touch at least 2 coastal corners (corners that also touch land). With Open Seas: choose 6 such sea tiles at random, no two adjacent; if fewer qualify, place as many as qualify (min 4; fewer than 4 means Fisherfolk has only the lake). Without Open Seas (standard board): add 6 sea tiles to the outer frame at distance 3 from the centre, one in each wedge of the board, chosen at random among the two non-corner frame tiles of that wedge; each touches 2 or 3 coastal corners. (A board hook rebuilds the vertex and edge graph.) Scenarios may list `board.ext.fish.grounds` ([`hexId`...]) to override.
- FSH-2. Assign numbers 4, 5, 6, 8, 9, 10 to the grounds at random (spread: re-roll up to 50 times so that no two grounds with 6 or 8 share a corner).
- FSH-3. The lake replaces a desert tile. If the board has several deserts, use the desert with the most land neighbours (tie: lowest id); the others stay. If the board has no desert, there is no lake. The lake's terrain is `lake`. The robber starts on the lake (like a desert) if the lake replaced the robber's start tile.
- FSH-4. Shuffle the bag at board time. The bag order is stored in `board.ext.fish.bag` (static). The draw index lives in `state.ext.fish`.

### Rules
- FSH-10. When a ground's number or a lake number (2, 3, 11, 12) is rolled, every home on a corner of that tile earns draws: settlement 1, city 2. If the robber is on that tile, it earns nothing. (A ground is a sea tile; a lake is a lake tile.)
- FSH-11. For each draw the player takes the next token from the bag. Draw order: the roller first, then clockwise. A 1, 2 or 3 token adds that many fish. **Official (default):** (`fish.officialFish`) fish are tokens, see FSH-20 to FSH-23. **Option `fish.officialFish` off:** fish are a plain count and the token goes straight to the discard pile.
- FSH-12. When the bag is empty, reshuffle the discard pile (never the boot) into a new bag. Record the new order in the event.
- FSH-13. If the **old boot** is drawn, the drawer takes the boot (if someone else holds it, they lose it) and draws **again** for that same draw. While you hold the boot, you need 1 more VP to win (`victoryTarget` +1). The boot does not count as fish.
- FSH-14. On your own turn, you may give the boot to a player whose public VP is equal or higher than yours. Command `fish.passBoot` with `target`. Once per turn, not before rolling. The new holder needs +1 VP. A holder cannot give it to themselves. If nobody is eligible, you keep it.
- FSH-15. Fish are not cards. They cannot be traded, stolen, discarded, or counted in hand limit. They are your private count (public number shown to all).
- FSH-16. Spend fish on your turn after rolling (command `fish.spend`, with `option`):
  - 2 fish: **send the robber away** (remove the robber from the board; no tile is blocked; the next time a 7 is rolled, the mover places it on any land tile instead of moving it from a tile).
  - 3 fish: **steal**: choose a player with at least one card; take 1 random card from them.
  - 4 fish: take 1 resource of your choice from the bank.
  - 5 fish: build 1 road (or ship) for free, with the usual legal placement.
  - 7 fish: take a development card from the deck (top card, face down). With Keeps & Raiders on: draw 1 progress card from a track of your choice.
- FSH-17. Optional cap: if `fish.cap` > 0, at the end of your turn you lose fish above the cap.
- FSH-18. Fish can only be spent on your turn after rolling when nothing is pending.
- FSH-20. **Official (default):** A player holds at most **7 fish tokens**. With 7, a draw that is better than your smallest token swaps with it; a draw that is not better goes back. The swapped-out or returned token goes to the discard pile. Tokens held are out of the bag, so the bag runs down.
- FSH-21. **Official (default):** Spending pays in **whole tokens** and no change is given: the engine picks the tokens that waste the fewest fish (then use the fewest tokens), and any extra fish are lost. Spent tokens go to the discard pile.
- FSH-22. **Official (default):** A player who places their **second settlement** (setup) beside a fishing ground receives one fish token in addition to the starting cards.
- FSH-23. **Official (default):** If the face-down supply cannot cover everyone's draws on a roll, **nobody draws** that roll. An empty bag is refilled from the discard pile before drawing.
- **Option `fish.officialFish` off** (FSH-11 to FSH-23): fish are a plain count with no token limit, change is kept, a short bag simply refills from the discard pile, and no fish are drawn in setup (our first rule).

### Scoring
- No points. The boot raises your own target by 1.

### Commands, events and prompts (suggested ids)
| Kind | Id | Fields | Notes |
|---|---|---|---|
| command | `fish.spend` | `option` (`robber`, `steal`, `bank`, `road`, `devcard`), plus `target?`, `resource?`, `edge?`, `track?` | `edge` for road; `target` for steal; sample freely. |
| command | `fish.passBoot` | `target` | |
| event | `fish.drawn` | `seat`, `token` (1, 2, 3, `boot`), `bag?` (new order after reshuffle) | |
| event | `fish.spent` | `seat`, `option`, `cost`, `detail` | |
| event | `fish.bootPassed` | `from`, `to` | |
| event | `fish.robberSent` | `seat` | |
| prompt | `fish.freeRoad` | `seat` | Use the existing `roadBuilding` prompt with `left: 1` if possible. |

Board spots: free road uses `edge`.

### Edge cases
- Robber off the board: no tile is blocked. A knight chase (Keeps & Raiders) needs the robber on the board. If it is off the board the chase is illegal.
- With the robber off the board, a 7 lets the mover place it on any land tile (no steal from "previous tile"). They may steal as usual.
- If the bank has none of a requested resource, option 4 cannot choose it.
- If no development card remains, option 7 is illegal (unless knights is on).
- 5-fish road with no legal edge: option illegal.
- Boot: drawer who already holds the boot just draws again.
- A player who wins by VP while holding the boot needs target+1.
- Fish never go negative; spending requires enough fish.

### Interactions with other rule sets
Open Seas: grounds are sea tiles. Keeps & Raiders: 7 fish gives a progress card; robber off board vs chase. Oil Wells: fish and oil never mix. Gold River: no interaction. See Combining.

### Test checklist
- Ground number roll pays settlement 1 draw / city 2 draws; robber on ground blocks.
- Lake numbers pay; robber on lake blocks.
- Bag size 30 and token mix; reshuffle excludes the boot; boot re-draw.
- Spend each of the 5 options with correct cost; illegal when the target is unavailable.
- Boot raises the target by 1; passing rule (equal or higher VP) enforced; cannot pass twice in a turn.
- Standard board with Fisherfolk adds exactly 6 frame tiles, each with 2 or 3 coastal corners.
- Fuzz: fish counts never negative; total tokens (bag + discard + held boot) = 30 minus fish tokens... (bag + discard + boot-holder) is 30.

---

## Oil Wells

### Summary
Four wells produce oil. Refine it into resources or lock it away for points. Too much refining pollutes and a disaster floods a well.

### Components and counts
- Oil cards: 15 in the bank (`cards: { oil: 15 }`). Oil is a card kind: it counts toward the hand limit and can be traded between players and stolen. It cannot be traded with the bank. It can be discarded on a 7 like any card.
- 4 oil wells (markers on numbered land tiles).
- Reserve tokens: up to 3 per player, 1 VP each (unlimited supply).
- Pollution counter, 0 to 6, shared.

### Setup
- OIL-1. The board hook picks 4 wells (`board.ext.oil.wells`: hex ids). Choose land tiles with a number that is not 6 or 8, and not `desert`, `gold`, `fog`, `lake`. No two wells on tiles of the same terrain unless fewer than 4 terrains exist; no two wells adjacent. With Open Seas: wells only on home-island tiles when possible, otherwise any land tile. If fewer than 4 qualify, place as many as qualify (at least 2; fewer than 2 means the rule set has no wells and refuses to start: lobby warning).
- OIL-2. Pollution starts at 0.

### Rules
- OIL-10. When a well tile's number is rolled and the robber is not on it, each home on its corners earns oil in addition to the normal production: settlement 1 oil, city 2 oil. Oil uses the bank-shortage rule (if short: if one player is owed it they get what is left; otherwise nobody).
- OIL-11. **Refine** (once or twice per turn, max 2): spend 1 oil, take any 2 resources from the bank (they may be the same kind; the bank must have them). Pollution +1. Command `oil.refine` with `resources` (array of 2).
- OIL-12. **Lock away**: spend 2 oil, take a reserve token: +1 VP, permanent. Max 3 per player. Spent oil returns to the bank. Command `oil.lock`.
- OIL-13. **Disaster.** When pollution reaches 6 (right after a refine): reset pollution to 0 and flood one well. Choose uniformly at random (decide time, written to the event) among wells that have at least one **city** on a corner. Every city on that well tile is reduced to a settlement (walls removed). Metropolis cities (Keeps & Raiders) are immune. Settlements are not harmed. If no well has a city, nothing floods.
- OIL-14. A flooded city's owner keeps the settlement piece; the city piece returns to supply.
- OIL-15. Bank trades may not use oil. Player-to-player trades may use oil.
- OIL-16. Oil counts toward the 7-card limit. A 7 discard may include oil.
- OIL-20. **Official (default):** (`oil.officialOil`, following the published Oil Springs scenario where this game can) the numbers and rules below replace OIL-1, OIL-11, OIL-12 and OIL-13 where they differ. **Option `oil.officialOil` off:** our first oil rules, as written in OIL-1 to OIL-16.
- OIL-21. **Wells and supply:** 3 wells (4 with 5-6 players), 15 oil in the bank (21 with 5-6). A hand holds at most 4 oil (6 with 5-6): oil produced beyond that is not taken, and a player trade that would take a hand over the limit is refused. Stealing and Monopoly: see OIL-26.
- OIL-22. **Refine:** 1 oil becomes **2 cards of the same kind** (not any two). Each refine adds 1 pollution; at **5** (not 6) a well floods (OIL-13) and the counter resets. The old 2-refines-a-turn limit is now 5 (the flood counter is the real limit).
- OIL-23. **Sequester** (command `oil.lock`): **1 oil a turn**, only if you used no oil that turn (and refining is closed after you sequester). The oil returns to the bank here (the real game removes it). **Every 3 sequestered oil = 1 point.** The first player to sequester 3 holds the **Champion of the Environment** (+1 point); a player who has sequestered more than the holder takes it.
- OIL-24. **Metropolis** (command `oil.metropolis { vertex }`, official only): upgrade one of your own cities for 1 brick, 1 grain, 1 ore and 2 oil. It is worth 3 points (the city's 2 plus 1 from oil), pays 3 cards instead of 2 (on a well, 3 oil and 3 of the tile's card), and a coastal flood cannot touch it. Needs a free piece (4 in the game, 6 with 5-6 players); the 2 oil count toward pollution, so it is refused if that would pass the disaster limit this turn, and oil cannot be sequestered the same turn. Keeps & Raiders' metropolis is separate (its own points and track); both can sit on one city and both protect it from floods.
- OIL-25. **Disaster** (official): pollution reaching 5 (`oil.disasterAt`) rolls two dice at that moment (the result is stored in the event). A **7** floods the coast: settlements on a coastal corner are removed, cities fall back to settlements, metropolises are safe (a city is also spared if its owner has no free house piece). Any other number hits a tile with that number (one at random if several): an **oil well** loses 3 oil from the supply for good (the well stays in play); any other tile loses its number token for good (it stops producing and the robber may not go there) and goes on the **disaster track**; if no tile has that number nothing happens. The counter resets and no more oil can be used that turn. Choice made: the real game resolves this after the turn; we resolve it the moment the fifth oil is used so the win check sees the result.
- OIL-25b. **Game end:** when the track holds 5 destroyed tiles (8 with 5-6 players) the game ends at once and the **Champion of the Environment wins** (a "pyrrhic victory"). With no Champion we give it to the player with the most points. Off: no tiles are ever destroyed and the old flood (OIL-13, at 6) applies.
- OIL-26. **Hold cap on steals and Monopoly** (official): a robber steal never takes a card the thief may not hold (oil at the cap); it takes another card, or nothing if oil is all the victim has. Monopoly may name oil: it takes oil from the next player first, going clockwise, one player after another until the thief reaches the cap; the rest stays with the victims. (Year of Plenty still cannot name oil.) Off: oil cannot be monopolised and steals are unlimited.
- OIL-27. **12 points** (official default): a new game with Oil Wells needs 12 points unless the room chose a number (Keeps & Raiders' 13 also wins). Games made with the old rules, or before the official-rules update, keep their stored number (10). Sequestered oil still returns to the bank here (so card totals stay conserved); oil lost to a disaster is counted separately and cannot return.

### Scoring
- Reserve tokens: +1 VP each, max 3.

### Commands, events and prompts (suggested ids)
| Kind | Id | Fields | Notes |
|---|---|---|---|
| command | `oil.refine` | `resources` (2) | Sample: any 2 resources the bank has. |
| command | `oil.lock` | none | |
| event | `oil.produced` | per-seat amounts | Part of roll production (the `production` hook). |
| event | `oil.refined` | `seat`, `resources`, `pollution` | |
| event | `oil.locked` | `seat`, `tokens` | |
| event | `oil.disaster` | `hex`, `reduced` (list of vertex), `pollution:0` | |

Board spots: none needed (wells are chosen by the system). The UI shows the wells.

### Edge cases
- Refine when pollution would reach 6 triggers a disaster after paying.
- Disaster after a refine that reduces the refiner's own city: allowed.
- Bank cannot give resources: refine illegal for those resources.
- Max 2 refines per turn.
- If the reserve limit is reached, lock is illegal.
- Settlement count after reduction: respect piece limit (always fine, see OIL-14).

### Interactions with other rule sets
Open Seas: wells on the home island. Keeps & Raiders: metropolis immune; flood reduces a city to a settlement and wall is lost. Fisherfolk, Gold River: none. Consolation Prize: oil counts as cards for "got something".

### Test checklist
- Oil production on well numbers (settlement 1, city 2), robber blocks.
- Bank shortage rule for oil.
- Refine pays 2 resources, pollution +1, max 2 per turn.
- Lock away: 2 oil for +1 VP, cap 3.
- Disaster at 6: only wells with a city; city becomes settlement; counter resets; metropolis immune.
- Bank trade with oil refused.
- Fuzz: oil conservation (bank + hands + nothing else = 15 - nothing locked).

---

## Gold River

### Summary
A golden river runs across the land. Building on or beside it earns gold coins, which buy resources. The richest player gains a point. The poorest loses one.

### Components and counts
- River: a connected line of 7 to 10 sides across the land (`board.ext.river.edges`).
- Gold coins: unlimited. Stored per player via `engine/modules/coins.ts` (`addCoins`, `coins`). Coins are not cards: never stolen, discarded, or counted for a hand limit.
- No pieces to build except bridges (roads on river sides).

### Setup
- RIV-1. The board hook creates the river: a path of sides that starts on a coastal corner, walks inland along land-touching sides, never repeats a corner, and ends on a coastal corner. Length 7 to 10 sides (shorter allowed on small maps, min 4). With Open Seas: the river lies on the largest home island only. If no path of at least 4 sides exists there, use the longest path available (at least 3). If still impossible, the river is empty and the lobby shows a warning. Scenarios may list `board.ext.river.edges`.
- RIV-2. A **river corner** is any corner that is the end of a river side.

### Rules
- RIV-10. **Bridge.** A road built on a river side is a bridge: it costs 2 brick + 1 lumber. It counts as a road in all other respects. **Official (default):** building a bridge pays **3 coins** (`river.bridgeCoins`). **Option `river.bridgeCoins` = 1:** a bridge pays 1 coin like a settlement (our first rule).
- RIV-11. A settlement built on a river corner pays 1 coin. Upgrading a settlement on a river corner to a city pays 1 more coin. Setup settlements pay too (given when placed).
- RIV-12. **Buy a resource.** Spend 2 coins, take 1 resource of your choice from the bank. Up to 2 times per turn. Command `river.buy` with `resource`.
- RIV-13. Coins are never stolen and never discarded. (Official: they can be traded, RIV-18.)
- RIV-14. **Richest.** The player with strictly the most coins (at least 1) gets +1 VP. If tied for most, nobody gets it.
- RIV-15. **Poorest.** The player(s) with the fewest coins lose points, but only when not all players have equal coins, and never below 0 total public VP. Ties for fewest all lose. **Official (default):** they lose **2 points** (`river.poorestPenalty` = 2) **at once**, from the first turn (`river.penaltyLater` off). **Option `river.poorestPenalty` = 1 and `river.penaltyLater` on:** 1 point, and only after the first full round of main turns (our first rule).
- RIV-16. Bonuses are recalculated after every change in coins.
- RIV-18. **Trading coins.** **Official (default):** (`river.coinTrading`) coins ("gold") can be part of a player trade offer in either direction (offers carry a `gold` count; the engine checks the purse). A player may also buy 1 coin from the bank for 4 identical resources (3 at a 3:1 harbor; 2:1 harbors never help): command `river.buyCoin` with `give`. Coins are never stolen and not cards (no hand limit). **Option `river.coinTrading` off:** coins are never traded or bought (our first rule).
- RIV-17. A gold tile (Open Seas) never gives coins; see Combining.

### Scoring
- Richest +1 VP; poorest -1 VP (after the first main round; total VP never below 0). Implemented in the `vp` hook, using only visible values.

### Commands, events and prompts (suggested ids)
| Kind | Id | Fields | Notes |
|---|---|---|---|
| command | `river.buy` | `resource` | Sample: any resource the bank has. |
| setup/build | uses `buildRoad` | `edge` | Bridge cost is applied by a `guard`/cost hook (pay 2 brick + 1 lumber). The base `buildRoad` command needs a module hook to change cost: builders may add a command `river.buildBridge` with `edge` instead and guard plain `buildRoad` on river sides. |
| command | `river.buildBridge` | `edge` | Recommended: separate command. |
| event | `river.coinsGained` | `seat`, `amount`, `reason` | |
| event | `river.bought` | `seat`, `resource` | |

Board spots: `edge` for bridges. The UI highlights river sides.

### Edge cases
- Free roads (Road Building, fish, Road Crew) on river sides cost nothing but still pay 1 coin.
- Coins never below 0.
- If the bank has no resource, `river.buy` is illegal for it.
- Poorest rule does not fire in a 2-player game with equal coins.

### Interactions with other rule sets
Underdog Coin: gives coins to the last-place player (Combining). Open Seas: gold tiles do not produce coins. Desert Caravans, Oil Wells: no direct interaction.

### Test checklist
- Bridge cost and 1 coin; settlement on river corner 1 coin; city upgrade there 1 more.
- Buy: 2 coins for 1 resource, 2 per turn max.
- Richest +1 with strict majority; tie gives none.
- Poorest -1: not when equal; not below 0; not during setup.
- River path: connected, no repeated corners, correct length, ends on coast.
- Fuzz: coin totals non-negative.

---

## Desert Caravans

### Summary
Camel trails creep out of an oasis. Each time anyone builds a home, everyone bids to steer a trail. Homes beside camels score.

### Components and counts
- 22 camels in a shared supply.
- 3 trails, each starting at a different corner of the oasis tile.
- Camel bids: grain and wool cards from players' hands.

### Setup
- CAR-1. The **oasis** is the desert tile (the first desert, lowest id). If there is no desert, the oasis is the land tile (not gold) closest to the board centre (tie: lowest id) and that tile keeps producing. Store in `board.ext.caravan.oasis`.
- CAR-2. The three trails start at the oasis tile's corners 0, 2 and 4. Each trail has an **end** corner (its current tip), starting at its starting corner, and an empty list of camel sides.

### Rules
- CAR-10. After every settlement or city is built (not setup placements), the game asks all players to vote at once. If no trail can be extended (CAR-14), no vote happens.
- CAR-11. Each player answers the prompt `caravan.vote` with a **trail** (0, 1 or 2) and a **bid** of grain and wool cards (a hand with only grain and wool, total 0 or more, cards the player holds now). **One vote per card bid.** **Official (default):** (`caravan.openVote`) bidding is **open and in turn**: it starts with the player who just built and goes round the table in turn order; each bid is visible at once and a seat may bid only when it is first in the order. **Option `caravan.openVote` off:** all players vote at once and votes stay secret until all are in (our first rule).
- CAR-12. The winning trail is the one with the highest total bid. Tie: the builder chooses among the tied trails. If every bid is 0, the builder chooses any trail. Command `caravan.choose` with `trail` for the builder's tiebreak.
- CAR-13. **Official (default):** **every bidder pays** their bid (to the bank), whichever trail they backed. **Option `caravan.openVote` off:** only players who voted for the winning trail pay; the others keep their cards.
- CAR-20. **Official (default):** The camel is laid by the bidder with the most votes for the winning trail (a tie, or no bids, leaves it to the builder; tied trails are still broken by the builder, CAR-12). **Option `caravan.openVote` off:** the builder always lays the camel.
- CAR-14. A camel is placed on a side that starts at the winning trail's end corner, touches at least one land tile and no sea tile, has no camel yet, and whose far corner is not on any trail. Choose it: the builder picks the side (command `caravan.place` with `edge`) from the legal sides. If there is exactly one legal side it is placed automatically. If none, that trail is **stopped** and the vote's winner defaults to another trail; if all trails are stopped or the supply is empty, nothing happens.
- CAR-15. The trail's end moves to the far corner of the new camel side.
- CAR-16. Camel sides are not blocked for roads. A road built under a camel counts 2 in the longest route (`edgeWeight` returns 2 for a side with a camel).
- CAR-17. **Scoring.** Each home (settlement or city) of yours on a corner that is an end of a camel side scores +1 VP. A player scores at most 3 VP this way.

### Scoring
- +1 VP per own home touching a camel side, capped at 3 per player.

### Commands, events and prompts (suggested ids)
| Kind | Id | Fields | Notes |
|---|---|---|---|
| prompt | `caravan.vote` | `seat` | One per player, simultaneous. |
| command | `caravan.vote` | `trail`, `bid` (grain, wool counts) | Sample: random available trail; bid 0 80% of the time, otherwise random up to min(3, grain+wool). |
| prompt | `caravan.choose` | `seat` (builder), `trails` | Tiebreak. |
| command | `caravan.choose` | `trail` | |
| prompt | `caravan.place` | `seat`, `trail` | |
| command | `caravan.place` | `edge` | Sample: any legal side. |
| event | `caravan.voted` | `seat` (public), hidden details until reveal | |
| event | `caravan.revealed` | `votes`, `winner`, `paid` | |
| event | `caravan.camelPlaced` | `trail`, `edge` | |

Board spots: `edge` for camel placement.

### Edge cases
- A bid cannot exceed the cards in hand. If a hand changes before reveal (it cannot, prompts freeze play) the bid is capped.
- Several builds in one command (cannot occur) queue separate votes.
- A camel supply of 0 stops all voting.
- If the builder is the only voter with a non-zero bid for a trail, that trail wins and the builder pays.

### Interactions with other rule sets
Open Seas: oasis on the home island; camel sides never touch sea. Keeps & Raiders: city upgrade triggers a vote. Helping Hands: no interaction.

### Test checklist
- Vote triggers only on non-setup home builds.
- Tie rule and the all-zero rule.
- Winners pay, losers keep cards.
- Camel placement legality; trail end moves; stopped trails.
- Score cap 3; edge weight 2 affects longest road.
- Fuzz: camels never exceed 22; bank conservation.

---

## Harbor Master

### Summary
Homes on harbors earn harbor points. The player with the most holds the Harbor Master title for 2 VP.

### Components and counts
- 1 Harbor Master card, worth 2 VP.
- Harbor points: derived from the board. No tokens.

### Setup
- HBR-1. None. Needs at least 3 harbors on the board or the lobby warns. (The standard board has 9.)

### Rules
- HBR-10. A **harbor corner** is a corner at either end of a harbor's side. Your settlement on a harbor corner scores 1 harbor point, your city 2. A corner counts once even if it touches two harbors.
- HBR-11. The first player to have 3 or more harbor points takes the Harbor Master (+2 VP).
- HBR-12. Another player takes it if they have strictly more points than the holder (and at least 3). Ties keep the holder.
- HBR-13. If the holder drops below 3 points (city or settlement lost), the title goes to the single player with the most points if they have 3 or more; otherwise it becomes unheld. Tied players: unheld.
- HBR-14. Recompute after any build, upgrade or loss (`after` hook), store the holder in `state.ext.harbor.holder`.

### Scoring
- Harbor Master: +2 VP.

### Commands, events and prompts (suggested ids)
No commands. Event `harbor.master` with `seat` (or `null`), `points`.

### Edge cases
- With Open Seas, harbors on islands count identically.
- Fog reveals do not add harbors.
- A player who is the holder and ties with a newcomer keeps it.

### Interactions with other rule sets
Open Seas: island harbors count (the generator must place at least 2 harbors on the home island). Keeps & Raiders: a lost city lowers points. Oil Wells flood: same.

### Test checklist
- Settlement 1, city 2, shared corner counts once.
- First to 3 takes it; tie keeps; strictly more takes it.
- Loss drops the holder below 3: title moves or becomes unheld.

---

## Fortune Deck

### Summary
A deck of 36 cards replaces the dice. Every pair of dice appears exactly once, so rolls stay fair. Ten cards also trigger a small event.

### Components and counts
- 36 cards, one for each ordered pair (white, red), white 1..6, red 1..6. The roll total is the sum.
- Events attached to 10 of the cards (below).

### Setup
- FOR-1. At board time, shuffle the 36 cards and store the order in `board.ext.eventDeck.order` (list of `[w, r]` pairs). Draw index starts at 0.

### Rules
- FOR-10. Rolling draws the next card. Its white value and red value are the two number dice. The red die is the second number die (Keeps & Raiders uses it).
- FOR-11. **Reshuffle.** Before a draw, if 5 or fewer cards remain undrawn, reshuffle all 36 and draw from the new order. The event records the new order (`order`).
- FOR-12. If the admin has forced dice (`state.forcedDice`), use the forced values, draw nothing, and apply no event.
- FOR-13. A 7 total still triggers the robber (discards, move, steal). No card with an event sums to 7.
- FOR-14. Event effects resolve after production, before 7 handling, in this order (they cannot overlap with 7s). Event prompts are simultaneous where they affect everyone.
- FOR-15. The event die of Keeps & Raiders is still rolled separately (not from the deck).

**The ten event cards** (white, red) -> effect:
1. (1,2) **Plentiful Year**: every player takes 1 resource of their choice from the bank (prompt `eventDeck.pick`, may fail if the bank is empty).
2. (2,1) **Tremor**: the active player cannot build roads or ships for the rest of this turn.
3. (1,3) **Helpful Neighbors**: each player tied for fewest public VP takes 1 resource of choice (if everyone is tied, nobody).
4. (3,1) **Harvest Feast**: each player with at least one city takes 1 grain from the bank.
5. (2,2) **Market Day**: this turn, the active player's best bank ratio is 1 lower (minimum 2).
6. (1,4) **Open Road**: the active player builds 1 free road (existing `roadBuilding` prompt, `left: 1`).
7. (4,1) **Lean Winter**: every player with more than 5 cards discards 1 card of their choice (prompt).
8. (2,3) **Wandering Peddler**: the active player may swap 1 card from their hand for 1 resource of choice from the bank (decline allowed).
9. (3,2) **Rich Vein**: every player with a home on a mountains tile takes 1 ore (once per player, not per tile).
10. (5,5) **Great Fair**: every player with fewer than 4 cards takes 1 resource of their choice.

### Scoring
None.

### Commands, events and prompts (suggested ids)
| Kind | Id | Fields | Notes |
|---|---|---|---|
| event | `eventDeck.drawn` | `w`, `r`, `event?`, `order?` | `order` only when reshuffled. |
| prompt | `eventDeck.pick` | `seat`, `kind` | Resource choice. |
| command | `eventDeck.pick` | `resource` | Sample: random bank resource. |
| prompt | `eventDeck.discard` | `seat` | Lean Winter. |
| command | `eventDeck.discard` | `card` | |
| command | `eventDeck.swap` | `give`, `take` or `null` | Peddler. |

Board spots: none.

### Edge cases
- Alchemy (Keeps & Raiders) is removed when Fortune Deck is on.
- Fortune Deck with Consolation or Underdog: "dry roll" and "7" definitions use the card's total.
- Event prompts and gold picks may overlap; order: gold picks, event prompts, consolation, underdog.

### Interactions with other rule sets
See Combining (admin set next roll, Keeps & Raiders event die, Alchemy).

### Test checklist
- Deck has exactly 36 distinct pairs; sum frequencies equal two-dice frequencies.
- Reshuffle when 5 remain, deck back to 36.
- All 10 events behave; none on 7.
- Forced dice do not draw.

---

## Helping Hands

### Summary
Helper cards give a once-per-round power to players who are not far ahead. Swap helpers as scores change.

### Components and counts
- 10 helpers (below). 1 open display of 3. The rest form a stack.
- Each player holds 0 or 1 helper.

### Setup
- HLP-1. At game start (when setup placement ends), each player gets 1 random helper from the shuffled stack (order decided with `rng` at board time, stored in `board.ext.helpers.order`). Then reveal 3 helpers as the open display.

### Rules
- HLP-10. **Eligibility.** A player may use their helper only while their public VP is below 7 **and** they do not lead the best opponent by 2 or more (own VP minus highest opponent VP must be at most 1). Otherwise the helper is dormant (held but unusable).
- HLP-11. **Once per round.** A helper's power can be used once, between the start of its holder's turn and the start of the holder's next turn. The use flag resets when the holder's turn begins.
- HLP-12. **Swap.** On your own turn after rolling with nothing pending, once per turn, you may swap your helper for one in the display (`helpers.swap`) or return it (`helpers.give`). The returned card goes to the bottom of the stack, the display refills from the top to 3. A new helper can only be taken if you are eligible.
- HLP-13. Powers marked "your turn" are used on your turn after rolling with nothing pending. Powers marked "reaction" may be used when their trigger happens, even on another player's turn.

**The ten helpers**
1. **Tilly the Trader** (your turn): trade 2 identical cards for 1 resource of choice from the bank, once.
2. **Barnaby Builder** (your turn): right after building a settlement, build 1 free road or ship (legal placement).
3. **Hazel the Shield** (reaction): when you must discard on a 7, discard up to 3 fewer cards.
4. **Marlow the Mover** (your turn): pick up one of your roads with an open end (a dangling tip) and place it on another legal road spot. Ships count if Open Seas is on (a ship must be legal under SEA-21).
5. **Pip the Planner** (your turn): your next build this turn costs 1 card less (you choose which card of the cost to drop; a cost of one card becomes free).
6. **Rosa the Reaper** (your turn, after a roll): if you got fewer than 2 cards from that roll, take 1 resource of choice.
7. **Finn the Finder** (your turn): take 1 random card from a player who holds strictly more cards than you.
8. **Juno the Guard** (reaction): when the robber or pirate lands on a tile with your home, move it to another legal tile of your choice (not the same).
9. **Otto the Bodyguard** (your turn): until your next turn nobody can steal from you or take cards from you by card effects.
10. **Ada the Archivist** (your turn): take 1 resource of a kind you currently hold none of.

### Scoring
None.

### Commands, events and prompts (suggested ids)
| Kind | Id | Fields | Notes |
|---|---|---|---|
| command | `helpers.use` | `helper`, plus parameters per helper (`resource`, `resources`, `give`, `edge`, `from`, `target`, `hex`) | Sample: list valid parameter sets, cap 20. |
| command | `helpers.swap` | `take` (helper id) | |
| command | `helpers.give` | none | Return without taking. |
| event | `helpers.dealt` | `seat`, `helper` | |
| event | `helpers.used` | `seat`, `helper`, `detail` | |
| event | `helpers.swapped` | `seat`, `give`, `take` | |
| prompt | `helpers.guard` | `seat` | Optional reaction prompt (Hazel, Juno) if the builder prefers a prompt over a free command. |

Board spots: `from` and `edge` (Marlow), `edge` (Barnaby), `hex` (Juno).

### Edge cases
- Dormant helpers can still be swapped away (and returned).
- Display smaller than 3 only if the stack is empty (cannot happen with 10 helpers and at most 4 players).
- Otto's protection blocks the robber steal, Finn, Silver Tongue and similar.
- Pip's discount applies to the next build, which may be a road, settlement, city or knight.

### Interactions with other rule sets
See Combining (consolation, knights, sea).

### Test checklist
- Dealt on setup end; display 3.
- Eligibility boundary: 6 VP yes, 7 no; lead by 1 yes, by 2 no.
- Once-per-round reset on own turn start.
- Each power has a test.
- Swap and give.

---

## Consolation Prize

### Summary
If you are clearly losing and a roll gives you nothing, you may take 1 resource of your choice.

### Components and counts
None.

### Setup
None.

### Rules
- CON-1. After a non-7 roll's production (and after gold picks and event effects), each player who received **no cards at all** from that roll may take 1 resource of their choice from the bank, or decline. Prompt `consolation.pick`, simultaneous.
- CON-2. "Received no cards" counts all production (resources, commodities, oil). A player owed gold picks, or a bank-shortage payout that paid nothing, counts as received if they were owed something and the bank paid at least 1 card; a shortage that paid nothing counts as "none".
- CON-3. Does not apply on a 7.
- CON-4. If Keeps & Raiders aqueduct applies to a player, the aqueduct pick is used and Consolation Prize gives that player nothing from that roll. A player never gets both.
- CON-5. If the bank has no resource, no prompt.
- CON-6. A player with no homes (impossible after setup) gets nothing.
- CON-7. Only a player who is clearly losing qualifies: alone in last place, and under 5 points. Players tied for last are not losing, so nobody qualifies (as after setup, when everyone has 2). For this rule only, the score is the points everyone can see plus half a point for each unplayed development card (a hidden victory-point card counts half too). Rule sets with their own cards (progress cards and so on) add nothing. Brandon, 2026-12-01.

### Scoring
None.

### Commands, events and prompts (suggested ids)
| Kind | Id | Fields | Notes |
|---|---|---|---|
| prompt | `consolation.pick` | `seat` | |
| command | `consolation.pick` | `resource` or `null` | Sample: random bank resource or `null`. |
| event | `consolation.taken` | `seat`, `resource` | |

### Edge cases
- Dry roll: every player gets the prompt.
- Prompts are independent (take or decline) and do not block each other.

### Interactions with other rule sets
Underdog Coin stacks (different trigger). Aqueduct wins. Helpers: Rosa the Reaper may give an extra resource if she says (after the roll, if the player got fewer than 2 cards); they stack.

### Test checklist
- Player with no production gets a prompt; others do not.
- 7 gives none.
- Aqueduct player gets only the aqueduct.
- Decline allowed; empty bank no prompt.

---

## Underdog Coin

### Summary
On a 7, and on a dry roll, the player(s) in last place get a gold coin, or a free resource if Gold River is off.

### Components and counts
None. (Coins come from Gold River's purse.)

### Setup
None.

### Rules
- UND-1. Trigger: any roll that is a 7, or a dry roll (a non-7 roll where no player received any card).
- UND-2. Recipients: every player tied for the fewest public VP. If all players are tied, nobody receives anything.
- UND-3. Reward: with Gold River on, +1 coin each (`addCoins`). Without Gold River, a prompt `charity.pick`: take 1 resource of choice from the bank (decline allowed; none if the bank is empty).
- UND-4. It stacks with Consolation Prize (a dry roll can trigger both).
- UND-5. Resolved after Consolation Prize prompts (or concurrently, simultaneous prompts).

### Scoring
None (coins feed Gold River scoring).

### Commands, events and prompts (suggested ids)
| Kind | Id | Fields | Notes |
|---|---|---|---|
| prompt | `charity.pick` | `seat` | Without Gold River. |
| command | `charity.pick` | `resource` or `null` | |
| event | `charity.granted` | `seats`, `reward` (`coin` or resource) | |

### Edge cases
- Public VP only (no hidden cards). The poorest -1 VP from Gold River counts in "public VP".
- Start of game (all 2 VP): all tied, nothing happens.

### Interactions with other rule sets
Gold River, Consolation Prize, Fortune Deck (a deck card of 7 triggers it), Keeps & Raiders (a 7 still triggers it even while the robber is inactive).

### Test checklist
- 7 roll: lowest VP gets a coin or pick; ties all get it.
- Dry roll triggers; non-dry does not.
- All tied: nothing.
- Without Gold River: prompt, resource.
- Stacks with Consolation Prize.

---

## Combining rule sets

Rule sets are independent unless this section says otherwise. Hooks run in module order. For each interaction, the decision is final.

### Victory points
- COMB-1. **Precedence:** room setting > scenario `victoryPoints` > module default (Keeps & Raiders: 13) > 10. If two module defaults conflict, the highest wins (only Keeps & Raiders sets one).
- COMB-2. **Old boot** adds 1 to its holder's target on top of whichever target applies (`victoryTarget` hook). Holder with 12 VP at target 13 does not win until 14.

### Sea board
- COMB-3. **Ships + knights.** Knights are placed only on land corners (a corner touching at least one land tile) and need an own road or ship on an incident side. Knights block opponent roads and ships the same way (KNT-33). Official (default): knights may then move along ships to sea corners (KNT-34), and a knight beside the pirate may chase it (KNT-38); option `knights.seaKnights` off keeps knights on land. Pirate and robber are both inactive until the first raider attack.
- COMB-5. **Sea + river / caravan / oil.** On island maps these are placed on the home island(s) when possible. River on the largest home island (degrade per RIV-1). Oasis on the home island (a land tile closest to the centre if there is no desert). Oil wells on home-island tiles first. If a scenario gives no desert, caravan degrades per CAR-1. Camels never touch sea.
- COMB-6. **Gold tiles + gold coins.** A gold tile never gives coins. It gives a resource of choice (`sea.goldPick`). Gold River's coins come only from the river, the shop and Underdog Coin.
- COMB-7. **Underdog Coin without Gold River**: a free resource of choice instead of a coin.
- COMB-8. **Fog + other modules.** Unrevealed fog tiles take no oil wells, no fishing ground, no oasis, no river. A revealed tile may not become a well or ground.
- COMB-9. **Sea + harbor master.** Island harbors count. The generator guarantees at least 2 harbors on the home island (see SCN generator).

### Dice and rolls
- COMB-10. **Fortune Deck + Keeps & Raiders.** The card sets both number dice (white = card white, red = card red). The event die is rolled separately with `rng`. Alchemy cards are removed from the Science deck (16 cards).
- COMB-11. **Fortune Deck + admin set next roll.** Forced dice win: use the forced white/red, draw no card, run no card event, leave the deck untouched. The event die is still rolled normally unless the admin also forces it.
- COMB-12. **Roll resolution order** for any mix: dice -> production (resources, commodities, oil) -> gold picks (all at once) -> card event (Fortune Deck) -> raider/gate (Keeps & Raiders) -> fish draws -> 7 handling (discard, move robber/pirate, steal) or non-7 extras: aqueduct, Consolation Prize, Underdog Coin. Prompts at one stage must all clear before the next stage.

### Knights and development cards
- COMB-13. With Keeps & Raiders on, there are no development cards at all. The Build menu has no dev card. Largest Army does not exist. Fisherfolk's 7-fish reward is a progress card of a track of choice. Fish "send the robber away" works as stated; chasing needs the robber on the board.
- COMB-14. **Robber/pirate + fish.** If fish sends the robber off the board, the pirate (Open Seas) is unaffected and stays. The next 7 (or active knight chase when the robber is on board) places the robber.
- COMB-15. **Robber/pirate + knights.** Both inactive until the first raider attack: 7s only cause discards. After the first attack both are active.

### Catch-up
- COMB-16. **Aqueduct vs Consolation Prize.** A player never gets both from one roll; aqueduct wins, only on a non-7 roll with no cards.
- COMB-17. **Helpers + Consolation Prize.** Both may apply on one roll (Rosa gives an extra pick if the holder got fewer than 2 cards).
- COMB-18. **Helpers + knights.** Pip the Planner may discount knight building and promotion; Marlow cannot move roads under knights' blocking (a knight corner stays a barrier) and cannot orphan a knight (knights stay put).
- COMB-19. **Underdog + Consolation.** Both can trigger on a dry roll; both give. Resolved together.
- COMB-20. **Underdog on 7.** Triggers even while the robber is inactive.
- COMB-21. **Poorest penalty (Gold River) and Underdog.** The penalty VP lowers public VP, and thus affects who is tied for fewest.

### Piece and card details
- COMB-22. **Walls + flood.** A flooded city loses its wall. A metropolis city is immune to flood.
- COMB-23. **Commodities and oil in the hand limit.** All cards count: resources, commodities, oil. Fish, coins, progress cards, helpers do not.
- COMB-24. **Bank trades.** Oil cannot be given to the bank; fish cannot be traded at all. Coins (Gold River) can be traded with players and bought from the bank (RIV-18) unless `river.coinTrading` is off. Commodities trade 4:1 (3:1 at a 3:1 harbor, KNT-13; 2:1 with trading house). Gold River's 2 coins -> 1 resource is its own command.
- COMB-25. **Caravan votes + knights.** City upgrades trigger a vote. Knights do not.
- COMB-26. **Largest Army and fish.** Without knights, the 7-fish reward is a normal dev card (it may be a knight card that counts for Largest Army).
- COMB-27. **Hidden VP.** Underdog's "fewest public VP" uses public VP only.

### Not allowed
- COMB-30. Keeps & Raiders on a scenario that lists `players` outside its range: refuse at lobby.
- COMB-31. Open Seas requires `sea`-compatible board: standard board is replaced by a random island map.

---

## Scenario boards

### JSON format
A scenario is one JSON file (type `Scenario` in `engine/board.ts`):
```
{ "id": "sea-first-voyage",
  "name": "First Voyage",
  "blurb": "One big home island and three small islands to discover.",
  "requires": ["sea"],
  "players": [3, 4],
  "victoryPoints": 12,
  "hexes": [ { "q": 0, "r": 0, "terrain": "hills", "number": 5 }, ... ],
  "ports": [ { "q": 2, "r": -3, "side": 0, "kind": "any" }, ... ],
  "robber": "0,0",
  "ext": { "sea": { "homeHexes": ["0,0", ...], "islandBonus": 1, "pirate": "3,3", "fog": {...} } } }
```
- SCN-1. `hexes` lists every tile including sea (`terrain: "sea"`, `number: null`). `terrain` is any of: `hills`, `forest`, `pasture`, `fields`, `mountains`, `desert`, `sea`, `gold`, `fog`.
- SCN-2. `ports`: each on side 0 to 5 of a **land** tile that faces sea. Side `i` joins corner `i` and `i+1`, clockwise from the top corner. `kind` is a resource or `any` (3:1).
- SCN-3. `robber`: tile id `"q,r"`; default is the first desert.
- SCN-4. `ext.sea` holds `homeHexes`, `islandBonus`, `pirate`, and (for fog) `fog: { hexes: [...], stack: [{terrain, number}] }`. The loader shuffles the stack at board time (stored order is the order after shuffle at game creation: the file lists contents, the module shuffles with `rng`).
- SCN-5. Other modules may add data under their id (`ext.fish.grounds`, `ext.river.edges`, `ext.oil.wells`, `ext.caravan.oasis`), but all optional: modules generate theirs if absent.
- SCN-6. **Validation (a unit test for every file):** tile ids are unique; coordinates form valid axial coordinates; numbers only on land tiles (2..12 except 7); no 6 or 8 adjacent to another 6 or 8 (also gold tiles); every home island has all five resources within its tiles (or tiles reachable: counting only home-island tiles); at least 3 harbors on the home island; player counts within `players`; total resource tiles of each kind at least 2; every non-home island is separated from others by at least 1 sea tile; fog stack length equals fog hex count.

### Hand-made Open Seas boards
Each board is JSON authored by the builder from this spec. Counts are approximate (+/- 2 tiles), but all constraints in SCN-6 must hold.

**1. First Voyage** (`sea-first-voyage`)
- Intent: a gentle start. A large home island, three small islands within one sea tile of reach.
- Players 3 to 4. Victory points 12. Island bonus 1.
- About 12 home-island tiles (all five resources, 1 desert), 3 small islands of 2 to 3 tiles each, 1 gold tile on a small island, around 18 sea tiles. 4 to 5 harbors on the home island, 1 harbor on one small island.
- Fog: off (the option may be turned on in the lobby; the board has no fog list, so the option does nothing for this board).

**2. Twin Shores** (`sea-twin-shores`)
- Intent: two big mirror-image home islands separated by a channel, with one rich middle island.
- Players 2 to 4. Victory points 11. Island bonus 2 (`islandBonus` 2, applies to every non-home island).
- Two home islands of 8 to 9 tiles each (all five resources on each), a middle island of 4 tiles including 2 gold tiles, 2 tiny islands of 1 tile each. About 16 sea tiles. 3 harbors on each home island.
- Players 2 or 3 use the first island and the second; 4 players: two start on each island.

**3. Spice Chain** (`sea-spice-chain`)
- Intent: an archipelago race. Small home island, many outer islands, gold far away.
- Players 3 to 4. Victory points 13. Island bonus 2.
- Home island of 9 to 10 tiles, 5 outer islands of 2 to 4 tiles each (total about 14 outer land tiles), 3 gold tiles (all outer). About 24 sea tiles. 3 harbors on the home island, 4 on outer islands.
- Options: works well with Fisherfolk (grounds in the wide channels).

**4. Hidden Coast** (`sea-hidden-coast`)
- Intent: exploration. A home coast on one side, a big region of fog on the other.
- Players 3 to 4. Victory points 12. Island bonus 1.
- Home island of 11 tiles, 14 fog tiles forming the far half of the map (the stack holds 14 tiles: 9 land, 1 desert, 2 gold, 2 sea, matching the fog hex count), 4 small visible islands of 2 tiles, about 14 sea tiles. 4 harbors on the home island.
- This board always plays with fog (it lists fog data). The lobby option `sea.fog` is forced on for this board.

### Random island map generator
Used when Open Seas is on and the room chose no scenario (the `sea` board hook). All randomness from `rng`, retry the whole generation up to 500 times, then fall back to the nearest hand-made board for that player count (First Voyage for 3 to 4, Twin Shores for 2).

- SCN-10. **Grid and sea frame.** Players 2: radius 3 grid (37 positions), 14 land tiles. Players 3: radius 4 (61), 24 land tiles. Players 4: radius 5 (91), 36 land tiles. All positions not land are `sea`; the outer ring is always `sea` (the sea frame).
- SCN-11. **Islands.** Home island: a connected group of at least 40% of the land tiles (2 players: 6, 3 players: 10, 4 players: 14). Minimum islands including home: 2 players 2, 3 players 3, 4 players 4. Each non-home island has 2 to 5 land tiles. Islands are grown by random flood fill from seeds and must be separated by at least one sea tile (no two land tiles of different islands are adjacent).
- SCN-12. **Terrain.** Non-desert non-gold land tiles get terrain in the base proportions (hills 3/18, forest 4/18, pasture 4/18, fields 4/18, mountains 3/18), rounded, drawn from a shuffled bag with proportional repeats. Desert: 1 for 2 to 3 players, 2 for 4 players. Home-island tiles must include all five resources at least once (re-shuffle if not).
- SCN-13. **Gold.** 2 players 1 gold tile; 3 players 2; 4 players 3. At most 1 on the home island; the rest on outer islands (if only one outer island, they may share it). Gold tiles replace land tiles (so land total includes gold and deserts).
- SCN-14. **Numbers.** Build a token list from the base multiset (2, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 10, 11, 11, 12: 18 tokens), repeating whole copies as needed; the remainder (when land minus deserts is not a multiple of 18) is drawn uniformly from a fresh copy. Put one token on every non-desert land tile (gold included). Shuffle, then fix: no two adjacent tiles may both hold 6 or 8; retry the shuffle up to 200 times; then swap fix-ups.
- SCN-15. **Harbors.** Number of harbors: 2 players 6, 3 players 9, 4 players 11. 5 are resource harbors (one per resource), the rest 3:1 (`any`). Placed on land tiles' sides facing sea, with at least 2 sides between any two harbors, at least 2 harbors on the home island, and the 5 resource harbors spread so the home island has at least 1 resource harbor.
- SCN-16. **Pirate and robber.** Pirate on the sea tile that is farthest from the home island (tie: lowest id). Robber on the first desert.
- SCN-17. **Fog option** (`sea.fog`). Choose K tiles to hide, K = 4 (2 players), 6 (3), 8 (4): half land and half sea, taken only from non-home islands and sea tiles within 2 steps of non-home islands (never the home island and never the outer ring). The true contents of those tiles (terrain and number) go into the stack and are shuffled; the tiles show as `fog`. Gold tiles may be hidden. If this breaks SCN-6 rules (e.g. fewer than 1 visible outer island), re-generate.
- SCN-18. **Result checks** (the same as SCN-6) are run in a unit test over 300 seeds per player count.

### Notes on combining boards with other rule sets
- Fisherfolk grounds: chosen after land is final (FSH-1).
- Oil wells, river, oasis: chosen after land is final, on the home island (COMB-5).
- Keeps & Raiders on a scenario: default victory points are the scenario's (COMB-1).

---

## 5–6 players

The game seats 2 to 6. Five or six players use the larger board, a bigger supply and the Special Building Phase. Piece limits per player do not change (roads 15, settlements 5, cities 4, and every rule set's own limits). Code: `isBig(players)` in `engine/rules.ts`; `createGameEvent` sets everything below once, at game creation, so games already saved (2 to 4 players) replay exactly as before.

### Base game
- SIX-1. **Board.** 30 tiles in rows of 3, 4, 5, 6, 5, 4 and 3: forest 6, pasture 6, fields 6, hills 5, mountains 5 and 2 deserts. 28 number tokens: 2 and 12 twice each, every other number except 7 three times. Eleven harbors, spread evenly around the coast. **Official (default):** (BASE-H56) **5 any-resource 3:1 and 6 single-resource 2:1 (wool twice)**. **Option `classicHarbors56`:** 6 any-resource and one 2:1 for each resource (our first mix). The robber starts on the first desert. The no-adjacent-6/8 house rule and the lobby shuffles work as on the small board.
- SIX-2. **Supply.** The bank holds 24 of each resource (19 with fewer players). The development deck has 34 cards: 20 Knights, 5 Victory Points, 3 each of Road Building, Year of Plenty and Monopoly.
- SIX-3. **Seats.** Rooms hold up to 6 people. Computer players still play only the base game, at any count up to 6.
- SIX-4. **Special Building Phase.** Room setting `specialBuild`, on by default for 5 or 6 players, never used with fewer. When a player ends their turn, every other player gets one slot to build or buy, in turn order starting with the player after the one who just played and ending with the player before them. Then the regular turn goes to the next player (the one whose slot came first).
  - **Official (default):** (BASE-SBP2) in a slot a player may: build a road, settlement or city (and, with rule sets, a ship, knight, wall or bridge), buy a development card, **buy a city improvement, and wake or promote knights**, answer any prompt a build raises, or **Pass**. **Option `sbpClassic`:** only build and buy (our first rule; always the case in games saved before the update).
  - In a slot a player may: build a road, settlement or city (and, with rule sets, a ship, knight, wall or bridge), buy a development card, answer any prompt a build raises, or **Pass**.
  - A player may not: roll, trade with the bank, a harbor or other players, play any card, move or use knights, or use a rule set's other powers (refining, fish, helpers, coins and so on).
  - A card bought in a slot can be played from that player's next regular turn. A player who reaches the points needed during their own slot wins at once (BASE-SBP3, tested). A knight woken in a slot can act on its owner's next turn.
  - The slot is a `turnEnded` event with an `sbp` field (who builds after, and who plays next), so per-turn counters of rule sets reset at each slot; state holds `sbp` while the phase runs. Passing is the `endTurn` command. The admin "set current player" command ends the phase.
  - The turn number counts regular turns only.
- SIX-5. **Paired Players** (BASE-PAIR1 to PAIR3). Official 5-6 turn rule, room setting `pairedPlayers` (5-6 players only; it replaces the Special Building Phase). After a player's turn (Catanian 1), the player **three seats on** in turn order (Catanian 2) takes a **paired turn**: they may build, buy, trade with the bank, play one development card (or, with Keeps & Raiders, progress cards, knight actions and city improvements) and use ships; they may **not** roll, and may **not** trade with other players. Then the regular turn goes to the player after Catanian 1. The slot is a `turnEnded` event with `sbp: { paired: true }`. A player who reaches the points needed during their own paired turn wins at once.

### Rule sets at 5–6 players
- SIX-10. **Open Seas.** The random island map has two bigger sizes on a radius-6 grid. 5 players: 44 land tiles, a home island of 18 to 23, 3 gold tiles, 2 deserts, 13 harbors, fog hides 10 tiles. 6 players: 50 land tiles, a home island of 20 to 25, 4 gold tiles, 2 deserts, 15 harbors, fog hides 12 tiles. All other generator rules (SCN-10 to SCN-18) are the same, and the unit test runs 300 seeds for 5 and for 6 players. One hand-made board for 5 or 6 players: **Grand Fleet** (`sea-grand-fleet`, 13 points, island bonus 1; chosen from a generated 6-player map and checked by the same board tests). If the generator ever fails, the nearest hand-made board for the count is used (Grand Fleet at 5 or 6). The older hand-made boards keep their own player ranges; a room whose seat count is outside a chosen board's range is refused at start with a clear message (COMB-30 applies to every board).
- SIX-11. **Keeps & Raiders.** Raider strength is already the number of cities on the board, so it grows with the table: no change. The raider track stays at 7 steps. Each player still has six knights. Commodity supply: paper, cloth and coin 18 each (12 with fewer players). Progress decks: **Official (default):** **the same 54 cards as at 4 players** (18 per deck). **Option `knights.bigDeck`:** every card that has 3 or more copies gets one more, 21 cards per deck (our first rule).
- SIX-12. **Fisherfolk.** 8 fishing grounds instead of 6 (numbers 4, 5, 5, 6, 8, 9, 9, 10). Open Seas: up to 8 qualifying sea tiles. The 30-tile board has no hexagon-shaped frame, so the 8 grounds are frame tiles touching the coast, spread evenly around the board and never sharing a corner. The lake replaces the desert with the most land neighbours (the other desert stays). The fish bag is unchanged (it reshuffles when empty).
- SIX-13. **Oil Wells.** **Official (default):** (OIL-20) 4 wells (3 with fewer players); oil supply 21 (15 with fewer players); a hand holds at most 6 oil (4 with fewer). **Option `oil.officialOil` off:** 6 wells and 23 oil (our first rule).
- SIX-14. **Gold River.** The river is made as before on the largest island (RIV-1). The richest/poorest rule uses all players: the "poorest" penalty still needs a single player with the fewest coins.
- SIX-15. **Desert Caravans.** With 2 deserts, the oasis is the first desert by id (CAR-1). The other desert stays a plain desert.
- SIX-16. **Harbor Master.** 11 harbors: nothing changes.
- SIX-17. **Fortune Deck.** Unchanged. Events that go "everyone, starting with the roller" run through all players.
- SIX-18. **Helping Hands.** The 10 helpers stay. Six players each hold one and 3 are shown, leaving 1 in the stack; five players leave 2. Helpers are not usable in a Special Building slot.
- SIX-19. **Consolation Prize and Underdog Coin.** Unchanged. "Fewest points" with many players can be a tie between several players; they all benefit, and Underdog Coin gives nothing when everyone is tied (option).

---

# Part 2: Building the rule sets

Everything below is for builders. Part 1 says WHAT the rules are; this part says WHERE the
code goes and HOW it plugs in.

## Module API (engine)

The full contract with comments is `engine/modules/api.ts`. A rule set is one plain object
(`RulesModule`) in `engine/modules/<id>/index.ts`. The core (`engine/game.ts`,
`engine/rules.ts`) calls the hooks of every module switched on in `state.rules.modules`, in
registry order (`engine/modules/index.ts`). The base game is the `BASE` module in
`engine/game.ts`.

| Need | Hook | When / purity |
|---|---|---|
| Your own actions | `decide(state, seat, cmd, rng)` for commands typed `"<id>.verb"` | decide time; may use rng |
| Your own facts | `apply(s, event)` for events typed `"<id>.fact"` | pure; mutate the copy `s` |
| React to any event (onBuild, afterRoll bookkeeping, turn start) | `after(s, event)` | pure; runs after every reducer |
| Forbid something (base commands too) | `guard(state, seat, cmd)` returns an error or null; `beforeEndTurn` | also filters legal moves |
| Fuzz-test coverage | `legal(state, seat)` lists every command you would accept | must agree with `decide` |
| Log text | `describe(event, before)` | |
| Dice | `dice(state, dice, rng)` returns Dice (extras in `dice.extra`) | decide time |
| Production | `production(state, total, owed)` mutates owed (seat to hand) | before the bank-shortage rule |
| After a roll / any command | `afterRoll(state, rng)`, `afterCommand(state, events, rng)` return extra events | decide time |
| Scoring | `vp`, `victoryTarget` | pure |
| Map rules | `connects` (settle via ships), `blocksVertex` (knights block roads and route; road/ship switch), `routeEdges` (ships in the trade route), `edgeWeight` (camels count 2) | pure |
| Trade / hand limit | `tradeRatio`, `discardLimit` | pure |
| Game creation | `board(board, {rules, rng, players})` returns a board; `init(s)` | pure except `rng` in board |
| New card kinds | `cards: { paper: 12 }`: they join the bank, hands, trades, discards, steals | static |
| Lobby options | `options: { fog: { label, default } }`; read with `opt(state, 'sea', 'fog')` | static |
| Sim invariants | `check(state)` returns an error or null | sim only |

Rules of the road:
1. **Prefix everything** you own with your module id: commands, events, prompt kinds
   (`state.pending` entries), `state.ext[id]`, `state.board.ext[id]`, option keys.
2. **Board spots** in commands go in fields named `vertex`, `edge`, `hex`; a move adds `from`.
   The UI makes them tappable for free.
3. **Prompts**: push `{ kind: '<id>.x', seat, ... }` onto `s.pending` in a reducer. The turn
   cannot continue while any prompt is open. The fuzz sim always lets `state.pending[0].seat`
   act next, so push prompts in answer order, and make sure that seat always has a legal
   command for it (or clear the prompt).
4. **Randomness only at decide time**, stored in the event. Reducers must be deterministic:
   the sim replays every log and compares.
5. `s.board` is shared between states. To change it (fog reveal), assign a new object:
   `s.board = { ...s.board, hexes: s.board.hexes.map(...) }`. If you add tiles at board time,
   rebuild the graph with `buildGraph` from `engine/board.ts`.
6. Sea basics already live in the core: corners and sides touching only `sea` tiles cannot
   hold homes or roads, and the robber cannot enter `sea`. Everything else sea-specific is yours.
7. Gold coins (Gold River, Underdog Coin) live in `engine/modules/coins.ts` (`coins`,
   `addCoins`, `coinsOn`). Never store coins anywhere else.
8. Never call engine functions at the top level of a module file (import cycles).
9. Helpers in `api.ts`: `isOn`, `opt`, `needFree`, `myPending`, `dropPending`, `ok`, `fail`.
10. Points to win: room setting, then scenario, then module default (`rules`), then 10. The
    core already does this.

## UI API (web)

The contract is `web/src/modules/api.ts`; your file is `web/src/modules/<id>.tsx`
(`WebModule`). Free: tappable spots from legal commands, a fallback prompt box with one
button per non-spot command, and your `cards` in hand/trade/discard once each has a
`CardInfo`. You add:

| Part | Field |
|---|---|
| Card looks | `cards: { paper: { icon, label, color } }` |
| New terrain fill | `terrains: { sea: { fill, word } }`, plus `svgDefs` for patterns |
| Pieces and overlays | `boardUnder` (over tiles), `boardOver` (over buildings); props give `px`, `center`, `size` |
| Build tab entries | `buildItems(state, me)` returns `{ key, label, icon, cost, commands }` (board mode) or `{ command }` (one tap) |
| Hide base parts | `hideBase: ['devCard', 'devCards']` |
| Under the hand | `handExtra` |
| Cards tab section | `panel` |
| Your prompts | `prompt` component, plus `promptText` for the status line |
| Player row badges | `playerBadges` |

Icons: `web/src/icons.tsx` (`IconName`). If one is missing, add a row to
`docs/ART_NEEDED.md` and use the closest existing icon; do not edit icons.tsx (shared).
CSS: put a `<style>` element in your own component, class names prefixed with your module id.

## Workflow every builder follows

- Branch from `v2/expansions` as `v2/<workstream>` (e.g. `v2/sea`). Commit often, push your
  branch, never merge. The lead merges.
- Stay inside your files (lists below). If you truly need a core change (a new hook, a core
  bug), do NOT make it: write it under "Core requests" in `HANDOFF.md` with the exact change,
  work around it if you can, and say so in your report.
- `npm run check` must pass before every push. Also run
  `node scripts/sim.ts --games 150 --modules <your ids>` and paste its summary in your report.
  Its "rule sets:" line must show each of your event types at least once.
- Tests: `engine/modules/<id>/<id>.test.ts` with `node:test` (style:
  `engine/modules/core.test.ts`). Cite rule ids in test names.
- Player-facing text: plain, friendly, original names only (Part 1).
- Every new graphic you need: one row in `docs/ART_NEEDED.md`.
- Add a line to `HANDOFF.md` "Workstreams" when you start and when you finish.
- No computer-player work: do not touch `engine/bots.ts`.
- Clean up: stop any server you start by its process id; temp files go under `C:\dev\_scratch`.

**Shared files only the lead edits:** `engine/game.ts`, `engine/rules.ts`, `engine/types.ts`,
`engine/board.ts`, `engine/index.ts`, `engine/modules/api.ts`, `engine/modules/index.ts`,
`engine/modules/coins.ts`, `engine/modules/core.test.ts`, `web/src/Game.tsx`,
`web/src/Board.tsx`, `web/src/Room.tsx`, `web/src/RoomSettings.tsx`, `web/src/Trade.tsx`,
`web/src/util.tsx`, `web/src/icons.tsx`, `web/src/styles.css`, `web/src/modules/api.ts`,
`web/src/modules/index.ts`, `server/*`, `scripts/*`, `e2e/*`, `package.json`, `PLAN.md`,
and Part 1 of this file. Exception: workstream A may add import lines to
`engine/scenarios/index.ts`.

## Builder briefs

### Brief A: Open Seas (`sea`)
- **Owns:** `engine/modules/sea/**` (split into files if large, e.g. `generator.ts`), new sea
  scenario JSON files in `engine/scenarios/` plus their import lines in
  `engine/scenarios/index.ts`, `web/src/modules/sea.tsx`, tests in `engine/modules/sea/`.
- **Build:** all of "Open Seas" and SCN-1..18. `board` hook: random island generator when no
  scenario is set (with `rules.scenario` set, the core already built the board from JSON; just
  add `board.ext.sea` data). Terrains `sea`, `gold`, `fog`. Ships: build, setup ship, move.
  `routeEdges` and `blocksVertex` for the trade route; `connects` for settling from ships.
  Pirate: `sea.movePirate` answers the base `moveRobber` prompt (drop it, then push the base
  `steal` prompt or your own). Gold prompt. Island bonus (`after` on `settlementBuilt`). Fog
  reveal (`afterCommand`). `check`: 15 ships max, ships only on sides touching sea.
- **UI:** sea/gold/fog fills; ships and pirate in `boardOver`; island bonus badge; gold picker;
  build items "Ship" (`commands: ['sea.buildShip']`) and "Move ship" (`['sea.moveShip']`, two
  taps via `from`).
- **Tests:** ship placement; move-ship rules; route length mixing roads and ships; pirate
  blocks ships; gold prompt with bank shortage; island bonus once per island; fog reveal
  replays identically; generator invariants for 3 and 4 players (all five resources on the
  home island, no 6/8 adjacent); every sea scenario loads and plays setup.
- **Sim:** `--modules sea` and `--modules sea,knights,fish` pass.

### Brief B: Keeps & Raiders (`knights`)
- **Owns:** `engine/modules/knights/**` (suggest `index.ts`, `progress.ts` for the 54 cards,
  `raiders.ts`), `web/src/modules/knights.tsx` (plus `web/src/modules/knights/*.tsx` if
  split), tests in `engine/modules/knights/`.
- **Build:** commodities via `production`; city walls; improvements and metropolises; knights
  (build, activate, promote, move, displace, chase robber) with `blocksVertex` and a guard
  against settling on a knight's corner; event die via `dice` (put `red` and `event` in
  `dice.extra`; with Fortune Deck the white dice come from the card); raiders via
  `afterRoll`; progress decks (draws random at decide time); merchant (`tradeRatio`, `vp`);
  aqueduct; `guard` refusing every base dev-card command; robber and pirate inactive until the
  first attack (`after` on `rolled` drops the `moveRobber` prompt); `discardLimit` (+2 per
  wall); `vp`; `check` (piece limits).
- **UI:** `hideBase: ['devCard','devCards']`; commodity cards; knights and merchant in
  `boardOver`; raider track and improvements `panel`; progress-card hand; build items for
  wall, knight, promote, activate, improvements.
- **Tests:** commodity production; wall and hand limits; improvement costs and level-3
  abilities; metropolis claim and take-over at level 5; every knight action including
  displacement; raider win/lose/tie including city loss and walls; gate draws by red die; each
  progress card covered by a test or a sim coverage stat.
- **Sim:** `--modules knights` and `--modules knights,eventDeck,sea` pass; progress-card
  events appear in the coverage line.

### Brief C: Fisherfolk + Oil Wells (`fish`, `oil`)
- **Owns:** `engine/modules/fish/**`, `engine/modules/oil/**`, `web/src/modules/fish.tsx`,
  `web/src/modules/oil.tsx`, tests in those engine folders.
- **Build (fish):** board hook adding grounds (FSH-1: new frame sea tiles on the base board,
  existing sea tiles on Open Seas maps) and the lake (terrain `lake`); fish are not cards, so
  grant draws in `after` on `rolled`; old boot (`victoryTarget`, give-away command); spends
  (robber away sets `board.robber = ''`, steal, bank card, free road as a prompt, dev card or
  progress card).
- **Build (oil):** wells in `board.ext.oil`; oil card (already declared); oil production;
  refine; lock away (`vp`); pollution counter and disaster (random pick at decide time).
- **UI:** grounds and wells in `boardUnder`; lake fill; fish count and old boot in
  `handExtra`; spend menu in `panel`; oil card look; refine and lock actions; pollution badge.
- **Tests:** grounds on both board kinds; lake numbers; draws per home level and robber
  blocking; each spend; old boot target and passing; oil production; refine limit; disaster
  replays identically.
- **Sim:** `--modules fish,oil` and `--modules fish,sea` pass.

### Brief D: Gold River + Desert Caravans + Harbor Master (`river`, `caravan`, `harbor`)
- **Owns:** `engine/modules/river/**`, `engine/modules/caravan/**`, `engine/modules/harbor/**`,
  `web/src/modules/river.tsx`, `caravan.tsx`, `harbor.tsx`, tests in those folders.
- **Build (river):** river sides in `board.ext.river` (board hook); bridges (a
  `river.buildBridge` command plus a guard refusing plain `placeRoad` on river sides); coin
  awards in `after`; buy-with-coins command; richest/poorest `vp`. Coins via
  `engine/modules/coins.ts` only.
- **Build (caravan):** oasis and trails in `board.ext.caravan`; vote prompts after every
  settlement or city (`after` pushes one prompt per seat, in seat order); resolve when the last
  vote lands; `edgeWeight` 2 for roads under camels; `vp` for homes beside camels.
- **Build (harbor):** harbor points and holder tracking (`after` on builds), `vp` +2.
- **UI:** river and bridges in `boardUnder`; coins in `handExtra` with a buy button; camels
  and oasis on the board; vote prompt; Harbor Master badge in `playerBadges`.
- **Tests:** bridge costs and coin awards; buy limits; richest/poorest ties; vote resolution
  and ties; camel weights in the longest route; harbor holder rules (ties keep the holder).
- **Sim:** `--modules river,caravan,harbor` and `--modules river,charity` pass.

### Brief E: Fortune Deck + Helping Hands + Consolation Prize + Underdog Coin (`eventDeck`, `helpers`, `consolation`, `charity`)
- **Owns:** `engine/modules/eventDeck/**`, `engine/modules/helpers/**`,
  `engine/modules/consolation/**`, `engine/modules/charity/**`, the matching
  `web/src/modules/*.tsx`, tests in those folders.
- **Build (eventDeck):** `dice` hook draws a card (skip when `state.forcedDice` is set); deck
  order in `state.ext.eventDeck`; reshuffle at decide time and store the new order in an event
  (e.g. `eventDeck.shuffled` from `afterRoll`) so replay is exact; card events via `afterRoll`.
- **Build (helpers):** display and ownership in `state.ext.helpers`; eligibility (HLP rules)
  recomputed in `after`; one command per helper power; swap at end of turn.
- **Build (consolation):** `after` on `rolled` pushes a pick prompt for each player who got
  nothing (not when their aqueduct already pays; see COMB rules); pick and decline commands.
- **Build (charity):** on a 7 or a dry roll, last-place players get a coin (`addCoins` when
  `coinsOn`) or a pick prompt.
- **UI:** the drawn card near the dice (a `panel` or `playerBadges` is fine); helper panel;
  pick prompts.
- **Tests:** deck distribution over 36 draws; reshuffle point; forced dice; each event card;
  helper eligibility as scores change; once-per-turn limits; consolation with aqueduct;
  charity with and without Gold River; ties.
- **Sim:** `--modules eventDeck,helpers,consolation,charity` and `--modules eventDeck,knights`
  pass.

## Suggested models

The briefs are well specified, so builders can run on a mid-tier model. Keeps & Raiders (B) is
the largest and most judgment-heavy: give it the strongest builder, or split it (B1
commodities, improvements, knights, raiders; B2 progress cards after B1 lands).
