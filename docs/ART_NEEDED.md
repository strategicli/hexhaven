# Art needed for the v2 rule sets

A running list of new graphics. Builders: add one row whenever your UI uses a stand-in (emoji,
plain color, borrowed icon). The art pass (see `docs/ART_PROMPT.md` for style and hard rules:
original art, no text in images, readable at about 60 px on a phone, no published game's look)
works from this list.

Columns: **What** (one thing), **Shows** (what the picture should make obvious), **Where** (file
or screen), **Rule set**, **Stand-in now**, **Status** (needed / in progress / done).

## Tiles (tileable, top-down, same style as the six land tiles)

| What | Shows | Where | Rule set | Stand-in now | Status |
|---|---|---|---|---|---|
| Sea tile | Open water, a bit deeper than the frame water so tiles read as tiles | Board | Open Seas, Fisherfolk | drawn wave pattern in sea.tsx | needed |
| Gold tile | Rocky hill with gold veins or a small gold field; must differ from mountains and fields by color | Board | Open Seas | drawn rock-and-vein pattern in sea.tsx | needed |
| Fog tile (face down) | Mist or cloud over water, clearly "unknown" | Board | Open Seas | drawn mist pattern with a ? in sea.tsx | needed |
| Lake tile | Calm round lake with reeds, replaces the desert | Board | Fisherfolk | none yet | needed |
| Fishing ground overlay | Small boats or a fish shoal on sea, with room for a number token | Board | Fisherfolk | none yet | needed |
| River overlay | A winding river drawn along tile sides | Board | Gold River | blue and gold dashed lines on river sides | needed |
| Oasis | Palm-ringed pool on the desert | Board | Desert Caravans | green dashed ring on the desert tile | needed |

## Pieces (in player color; must read at about 20 px)

| What | Shows | Where | Rule set | Stand-in now | Status |
|---|---|---|---|---|---|
| Ship | Small sailing boat seen from above, distinct from a road | Board sides | Open Seas | drawn boat shape in sea.tsx | needed |
| Pirate ship | Dark ship with a flag, neutral color | Board, sea tile | Open Seas | dark drawn boat in sea.tsx | needed |
| Knight, 3 levels | Shield or helmet with 1, 2, 3 marks; active vs resting look (e.g. upright vs lying) | Board corners | Keeps & Raiders | shield shape in player color with I/II/III; gold rim awake, faded resting | needed |
| City wall | Ring of stone around a city | Board | Keeps & Raiders | dashed gray ring | needed |
| Metropolis (3 kinds) | Tall tower in the track color (yellow trade, blue politics, green science) | Board | Keeps & Raiders | small block in track color | needed |
| Merchant | Trader figure with a pack | Board tile | Keeps & Raiders | basket emoji on a player-color disc | needed |
| Raider ship + track | Longship moving along 7 steps toward the island | Panel | Keeps & Raiders | boat emoji in 7 squares | needed |
| Bridge | Small wooden bridge on a river side | Board | Gold River | road line in river blue (Build tab uses the road icon) | needed |
| Camel | Camel seen from the side, neutral color | Board sides | Desert Caravans | colored dashed line with a dot, one color per trail | needed |
| Pollution meter | Six drops or smoke puffs that fill up toward the flood | Hand row | Oil Wells | text dots (●○) | needed |
| Reserve token | Small vault chip, worth 1 point | Hand row, player row | Oil Wells | 🔒 and a number | needed |
| Oil well | Small derrick or spring marker on a tile corner of a land tile | Board | Oil Wells | none yet | needed |
| Island bonus token | Little flag or star marking a claimed island | Board / player row | Open Seas | drawn pennant flag in sea.tsx | needed |
| Camel trail end marker (3) | Numbered tip in three trail colors (1, 2, 3) showing where each trail grows next | Board corners | Desert Caravans | dark circle with a number, colored ring | needed |
| Harbor points marker | Small anchor with a number, shown on a player's row | Player row | Harbor Master | `flag` icon + number | needed |

## Cards and tokens (portrait about 2:3, same family as the resource cards)

| What | Shows | Where | Rule set | Stand-in now | Status |
|---|---|---|---|---|---|
| Paper commodity | Scroll or stack of paper | Hand, trade | Keeps & Raiders | 📜 | needed |
| Cloth commodity | Folded bolt of cloth | Hand, trade | Keeps & Raiders | 🧵 | needed |
| Coin commodity | Pile of coins (must differ from gold coin token) | Hand, trade | Keeps & Raiders | 🪙 | needed |
| Oil card | Barrel or dark drop | Hand, trade | Oil Wells | none yet | needed |
| Progress card backs (3) | One back per track in its color | Cards tab | Keeps & Raiders | colored dot | needed |
| Event die faces | Raider ship face and three gate faces (yellow, blue, green) | Status bar | Keeps & Raiders | emoji text in hand row (no status-bar slot yet) | needed |
| Fish counter | A fish, used with a number | Hand row | Fisherfolk | none yet | needed |
| Old boot | A worn boot | Hand row, player row | Fisherfolk | none yet | needed |
| Gold coin token | A single gold coin | Hand row | Gold River, Underdog Coin | `hand-coins` icon | needed |
| Fortune Deck card face | Two dice values plus room for an event picture | Status bar | Fortune Deck | none yet | needed |
| Fortune Deck event pictures (~10) | One small scene per event card (see Part 1, Fortune Deck) | Status bar | Fortune Deck | none yet | needed |
| Helper portraits (10) | One friendly character per helper (see Part 1, Helping Hands) | Cards tab | Helping Hands | none yet | needed |
| Harbor Master badge | Anchor with a ribbon | Player row | Harbor Master | `crown` icon + text | needed |
| Defender badge | Shield with a star | Player row | Keeps & Raiders | 🛡️ | needed |
| Progress card pictures (21) | One small scene per card (Market Stall, Road Crew, Recruit Pair, Inventor, ...; see Part 1 deck tables) | Cards tab | Keeps & Raiders | name + colored dot | needed |
| Metropolis badge | Small tower, tinted per track | Player row, improvements table | Keeps & Raiders | 🏛️ | needed |

## Icons (Phosphor-style line icons, see `web/src/icons.tsx`)

| What | Shows | Where | Rule set | Stand-in now | Status |
|---|---|---|---|---|---|
| Ship icon | Sailboat | Build tab | Open Seas | `path` (also used for the Ship badge) | needed |
| Knight icon | Shield | Build tab | Keeps & Raiders | `sword` | needed |
| Wall icon | Castle wall | Build tab | Keeps & Raiders | `buildings` | needed |
| Improvement icon | Up-arrow on a building | Build tab | Keeps & Raiders | `storefront` | needed |
| Camel icon | Camel | Vote prompt | Desert Caravans | `path` icon | needed |
| Rule-set icons (11) | One small mark per rule set for the lobby list | Lobby | all | `cards` | needed |

## Base-game polish (stand-ins)

| What | Shows | Where | Rule set | Stand-in now | Status |
|---|---|---|---|---|---|
| Dice faces 1 to 6 | Two cream six-sided dice with pips, readable at 40 px, plus a tumbling frame or two; also a red die (Keeps & Raiders second die) | Status bar, turn-order roll | base | plain SVG squares with circles (`web/src/Dice.tsx`) | needed |
| Harbor badge | A small ship or dock sign with the trade ratio and resource, sitting out in the sea | Board | base | cream disc with the resource picture and a gold stem (from main), pushed off the coast | partly done |
| Sound and bell icons | Speaker on/off and a speed (clock) mark for the header | Room header | base | emoji bell and clock | needed |
| Hourglass for computer turns | A sand timer that can flip, one color | Status bar | base | Phosphor `hourglass` icon | needed |
| City building | A proper city: tall town hall or walled block with one big roof and one small, readable at 30 px in every player colour (must not look like the house) | Board, confirm preview | base | two-peaked outline polygon in `Board.tsx` (`CITY`) | needed |
| Robber (bigger) | Redo the robber so it reads at about 44 px beside a number disc, light edge so it shows on dark tiles | Board | base | the old robber picture drawn larger | needed |
| Struck-out number | A cross or chain mark for the number under the robber (now a faded disc with a red line through it) | Board | base | red line in `Board.tsx` (`.strike`) | needed |
| Alert pop-ups | Small card-steal, robber and turn-change icons for the toast pop-ups | Top of screen | base | text only | needed |
| Trade badge | A small coin or envelope badge on the Trade tab when an offer arrives | Tab bar | base | red count dot with a pulse | needed |
| Dice chart | A bell-curve illustration frame for the victory screen | Victory screen | base | plain SVG bars and a dashed line (`RollChart` in `Game.tsx`) | needed |
