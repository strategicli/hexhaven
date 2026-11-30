# Reusing Hexhaven's parts in another game

For agents starting a new Collins game (or moving one onto this setup). Copy what you need;
there is no shared package yet. When a second game copies the same file, that is the moment
to pull it into a shared kit, not before.

## Game-agnostic: copy as-is

| Part | Files | What it gives you | Change when copying |
|---|---|---|---|
| Seeded randomness | `engine/rng.ts` | `makeRng(seed)`, `randInt`, `shuffle`, `randomSeed`. | Nothing. |
| Storage | `server/store.ts`, `server/store-sqlite.ts`, `server/store-pg.ts` | Rooms, seats (with `bot` level), append-only events with `reverted` flag and `batch` id, chat. SQLite locally (`node:sqlite`, no deps), Neon Postgres in production. Schema auto-created, additive migrations. | Table names if two games share one database. |
| Family sign-in + results | `server/family.ts`, `web/src/family.tsx` | Reads the collinsgames.com session cookie; posts wins to the hub; skips games with bots or `bot:` actors. | `GAME_SLUG`. `resultFor` reads `state.winner` and `state.players`. |
| Vercel bundle | `scripts/build-vercel.ts`, `vercel.json` | Static site + one function for `/api/*`, streaming, 300 s. | Nothing. |
| UI kit | `web/src/icons.tsx`, `web/src/util.tsx` (`useRun`, `Err`), `web/src/styles.css` | Inline Phosphor icons (MIT, no dependency); a per-button "run this, show its error beside it" helper; dark theme, 44 px tap targets. | Add icons as needed. `prettyLog` in util.tsx is game-specific. |
| Browser test harness | `playwright.config.ts`, `e2e/serve.ts` | Builds the web app, starts the real server on a throwaway SQLite db, phone (390) + desktop (1280) projects, 2 workers. | The spec file is game-specific. |

## Game-shaped: copy the pattern, rewrite the rules

| Part | Files | The pattern |
|---|---|---|
| Event-sourced engine | `engine/game.ts`, `engine/types.ts` | `decide(state, actor, command) → events` (validates; all randomness happens here and is stored in the event), `apply(state, event) → state` (pure fold), `replay(events)`. Undo = mark the last N command batches reverted and replay. Plain JSON, no classes. |
| Prompts | `state.pending` in `engine/game.ts` | Steps that need someone other than the current player (discards, choices) are prompts on a list; the turn can't advance until it's empty. |
| Legal moves | `legalCommands(state, seat)` in `engine/game.ts` | One function that lists every legal move. Bots, the sim and the UI's highlighting all use it. Write this first in a new game. |
| Rooms service | `server/rooms.ts` | Loads a room, replays its events, runs `decide`, appends with optimistic concurrency (retry on `seq` conflict), runs bots, reports results. Depends on the engine only through `decide`/`apply`/`replay`/`createGameEvent`, so swapping the engine import is most of the port. |
| HTTP + live updates | `server/app.ts`, `web/src/api.ts`, `web/src/Room.tsx` | ~100-line router, no Express. SSE stream that polls the room version, closes at 280 s, browser reconnects. Seat tokens in localStorage. Room.tsx also replays bot moves on the client with a short delay. |
| Bots | `engine/bots.ts`, `scripts/botsim.ts` | `nextBotMove(state, bots, rng)`; the server loops it inside the request (no timers, capped at 500 moves). Easy = random pick from `legalCommands`, which works for any game for free. |
| Fuzz sim | `scripts/sim.ts` | Random bots play hundreds of games, asserting invariants after every event and `replay(log)` equals live state. Catches most rules bugs. |

## Hex-board only

`engine/board.ts`: axial hex coordinates with exact integer vertex/edge keys (no floats,
no duplicate corners), adjacency built once. `web/src/Board.tsx`: the SVG board and terrain
patterns (ported art, see THIRD_PARTY_NOTICES.md). A square-grid game doesn't need these.
