# Hexhaven — build plan

A private Settlers-style hex trading game for friends and family, hosted on Vercel's free
(Hobby) plan with a free Neon Postgres database. Designed for trust, not adversaries: light
anti-cheat, strong **room admin** powers,
complete action history, save/export, chat, fast trading, and phone-first UI. Expansions
(Seafarers, Cities & Knights, …) are v2, but the engine is shaped for them from day one.

---

## 1. Goals and non-goals

**Goals**
- Full base-game rules for 3–4 players (2-player variant and 5–6 extension soon after).
- A room admin who can fix anything mid-game: undo, re-roll or set the dice, edit hands,
  move or remove pieces, change house rules, skip turns, replace players. Every admin action
  is logged.
- Games save automatically, survive restarts, and can be exported and imported as JSON.
- A readable running log of every action, plus chat.
- Trades that take one tap to offer, accept, decline or counter.
- Works well on a phone in portrait, and is installable as a home-screen app.
- Light and fast: one runtime dependency (the Neon driver), everything testable from scripts.
- Stays inside Vercel's free tier for regular family use (see §6).

**Non-goals (for now)**
- Strangers on the public internet, ranked play, matchmaking, accounts.
- Strong hidden-information security. Other players' hands are *hidden in the UI*, but the
  server does not try to stop a determined family member reading the network traffic.
- AI opponents (a simple random bot exists for testing only; a smarter bot is a maybe-later).

---

## 2. What we took from the three reviewed repos

| Repo | Take | Leave |
|---|---|---|
| **seansegal/tincisnotcatan** (MIT, Java) | One handler per action; "follow-up actions" for multi-step prompts (discard on 7 → move robber → steal; Road Building's two free roads). Its per-action test list is our rules checklist. "Dynamic bank" exchange rates become an optional house rule. | Java 8/Spark/jQuery stack; in-memory-only games. |
| **Viral-Doshi/catan** (MIT, React/Node) | Rules coverage list including the 5–6 player Special Building Phase; per-player views; 6-letter room codes; shuffle-and-preview board before start; tap-for-info popups; its longest-road edge cases ported as test fixtures. | The 2,300-line single rules file; script tests nobody runs; the reconnect hole (player IDs used as credentials). We use secret seat tokens instead. |
| **bergbros/settlers-of-open-source** (ISC, TS) | The "premove" idea (queue a build for when you can afford it) as a v1.x nicety; shared engine between client and server. | Mutable game object, UI modes mixed into game phases, prototype-patching serialization. |

Everything else is written fresh. A clean event-sourced engine is less work than adapting
any of the three.

---

## 3. Architecture

```
web (Preact + SVG)  ── Vercel CDN (static)
        │  POST commands                ┌───────────────────────────────┐
        ├──────────────────────────────►│ Vercel Function /api/*        │
        │  SSE stream (≤280 s, auto-    │  router → Rooms → engine      │──► Neon Postgres
        ◄───── reconnects) ─────────────│  (stateless; cache + version) │    (rooms, seats,
                                        └───────────────────────────────┘     events, chat)
Local dev and tests: the same handler under node:http, with node:sqlite instead of Neon.
```

### 3.1 Engine: pure, event-sourced, deterministic
- `decide(state, actor, command) → events | error`: validates a command against the rules.
- `apply(state, event) → state`: a pure fold. **The game is the event log.**
- Random results (board layout, dice, dev-card draws, stolen cards) are decided once and
  **stored inside the event**. Replay never re-rolls, so an exported game replays identically
  forever, even if the board generator changes.
- The first event (`gameCreated`) carries the whole board, players and house rules.
- **Undo** = mark the last N events reverted, then replay. Because every state is a replay,
  undo is exact: an undone roll also undoes the production it caused.
- No classes or enums. Only plain JSON, so state is trivially saved, exported and diffed.
- Generic where expansions will need it:
  - hands are `Record<string, number>`, so commodities (C&K) fit;
  - pieces are typed records on vertices and edges, so ships and knights fit;
  - the dice event is an object, so a red/white/event die fits;
  - hexes can be `sea` and `gold`, and boards are data, so Seafarers scenarios fit.

### 3.2 Coordinates
Axial hex coordinates `(q, r)`. Vertices and edges use **exact integer keys**: a vertex is
`"X,Y"` on a lattice where hex centers sit at `(2q+r, 3r)`. An edge is its two vertex keys,
sorted. No floating point and no duplicate corners, and adjacency is derived once at board
creation. This is the fiddly part the other repos struggled with.

### 3.3 Server (serverless-safe)
- A Node `(req, res)` handler with a ~100-line router. **No Express, no socket library.** The
  same handler runs as one Vercel Function for all of `/api/*`, and under `node:http` locally.
- **Storage interface** with two backends:
  - **Neon Postgres** (production), via Neon's HTTP driver. Each query is one HTTPS request,
    so there is no connection pool to babysit on serverless.
  - **`node:sqlite`** (local dev and tests), built into Node, so `npm run check` needs no
    database or network.
  - Tables: `rooms` (with a `version` counter), `seats`, `events` (append-only, `reverted`
    flag), `chat`.
- **Stateless instances.** Each Vercel instance caches rooms but re-validates them with one
  cheap `SELECT version` per request. Every write bumps the version.
- **Optimistic concurrency.** An event's `seq` is part of the primary key. If two players act
  at the same instant on different instances, one insert conflicts; that request reloads and
  re-decides. There are no locks.
- **Live updates with SSE.** The stream polls the room version about once a second and pushes
  the new room view and any chat. Streams close at 280 s (Hobby functions are capped at
  300 s), and the browser's EventSource reconnects automatically after 1 s. It's testable with
  `curl`. Commands are plain `POST`s.
- **Identity:** a display name plus a secret **seat token** kept in the browser's
  localStorage. The room creator is **admin** and can promote others. An optional site
  passphrase (`HEXHAVEN_PASSPHRASE` env var) gates the whole API.

### 3.4 Web client
- **Preact** (3 kB) + Vite. The board is a single SVG: crisp at any zoom, easy hit-testing.
  Vertex and edge tap targets are enlarged invisibly for fingers.
- Phone layout (portrait):
  - top: status bar ("Your turn — roll!");
  - middle: the board (pinch-zoom/pan);
  - bottom: your hand plus a big primary action button;
  - a bottom sheet with tabs for Build, Trade, Log, Chat and Players.
- Desktop shows the same tabs as a side panel.
- PWA manifest and icon (installable). Vibrate and flash on "your turn" and on incoming trade
  offers. Screen Wake Lock while in a game.

### 3.5 Dependencies (whole project)
- Runtime (server): **`@neondatabase/serverless`** only.
- Dev: `typescript`, `@types/node`, `vite`, `preact`, `@preact/preset-vite`, `esbuild`.
- Node 24 runs `.ts` directly (type stripping), so there is no build step for local dev, tests
  or scripts. The tsconfig enforces `erasableSyntaxOnly`. For Vercel, esbuild bundles the
  server into a single file (~170 KB).

---

## 4. Features in detail

### 4.1 Rules (base game, v1)
- Board: random (default), the "beginner" fixed layout, or shuffle-and-preview before start.
  Options: no adjacent 6/8, shuffle number tokens separately from terrain, port layout.
- Setup: snake order. The second settlement grants starting resources.
- Turn: roll (or play a Knight first), then produce. Bank shortage rule (if the bank can't pay
  everyone, nobody gets that resource unless only one player is owed). On a 7: discard half
  if over the limit → move the robber → steal.
- Build: road, settlement (distance rule, connected), city, dev card. Piece limits
  (15/5/4).
- Dev cards: Knight, Road Building, Year of Plenty, Monopoly, VP. You can't play a card the
  turn you bought it (except VP), and only one per turn.
- Longest Road (≥5, ties keep the holder, broken by opponents' settlements) and Largest Army
  (≥3). Win checked at any point on your own turn.
- Trades: see 4.3. Bank 4:1, ports 3:1 and 2:1.

### 4.2 Pending prompts ("follow-ups")
Some steps need input from players other than the current one (discards) or several steps
in order (robber → steal). The state holds a `pending` list of prompts, such as
`{kind:'discard', seat, count}` or `{kind:'moveRobber', seat}`. The UI shows the right
picker to the right person, and the turn can't advance until the list is empty. The admin
can resolve any prompt on someone's behalf (for a player who wandered off).

### 4.3 Trading (fast and smooth)
- **Compose with taps.** Tap a resource in your hand to add it to "give"; tap a resource in
  the "want" row to add it there. Long-press to clear.
- **Send to everyone or to chosen players.** The offer appears as a card on each recipient's
  screen with three big buttons: **Accept**, **Decline**, **Counter**. Counter opens the same
  composer, pre-filled.
- The proposer sees live response chips per player and taps **Confirm** on one acceptor to
  complete it. The swap is atomic and re-checked.
- If a resource changes so a player can no longer afford it, their Accept button greys out
  automatically.
- Offers expire at end of turn or when the proposer cancels.
- House rule: allow trades between non-current players (off by default).
- Bank and port trades: one tap, best available ratio shown on each resource.
- Optional quick presets, e.g. "1 for 1 of anything I'm missing".

### 4.4 Running log and chat
- Every event renders to a plain-English line, e.g. "Sam rolled 8 — Alex +2 ore",
  "Mom built a city", "Admin undid: Dad's road". Grouped by turn, with a filter for
  rolls/builds/trades/admin.
- Chat lives in the same panel (toggle to interleave with the log or show it separately),
  with quick reactions and emoji. Chat is never undone.
- Stats at game end: roll histogram (expected vs actual), resources gained, trades made.

### 4.5 Room admin console
Every admin action is an event: it shows in the log and can itself be undone.
- **Undo** the last N events (with a preview of what will be undone), or "undo to start of
  this turn".
- **Dice**: re-roll, set the next roll, or set the current roll and redo production.
- **Edit hands**: +/− any resource or dev card for any player, with the bank adjusted.
- **Pieces**: place, move or remove any road/settlement/city; move the robber freely.
- **Turn control**: end someone's turn, change whose turn it is, pause the game.
- **House rules, live**: change any rule mid-game (VP target, discard limit, friendly robber,
  trade rules, dice mode).
- **Seats**: rename, recolor, swap seat order, kick, re-issue a seat link (lost phone),
  give a seat to a new person, promote or demote admin.
- **Free-edit mode** (sandbox): the admin can do anything with no rule checks, then turn
  rules back on.

### 4.6 House rules (config object, editable before and during a game)
`victoryPoints` (10), `discardLimit` (7), `friendlyRobber` (no stealing from players with
≤ 2 VP), `balancedSixEight`, `diceMode` (random | balanced deck: 36 cards with reshuffle),
`setupResourcesFrom` (second | both | none), `tradeBetweenNonCurrent`, `bankRatio` (4),
`devCardSameTurn`, `robberOnSevenOnly`, `maxHandOnSeven`, `dynamicBank`
(tincisnotcatan's idea), and `customVpBonuses` (admin-defined, e.g. "+1 VP for first city").

### 4.7 Save, export and import
- Autosave: every event is written to Postgres as it happens.
- **Export**: `GET /api/rooms/:code/export` → `hexhaven-game` JSON v1, containing rules,
  seats (no tokens), the full event log including reverted events, and chat.
- **Import**: upload JSON → new room with the same history. The importer becomes admin and
  players re-claim seats by name.
- "Fork from here": the admin can start a new room from any point in the log (great for
  "what if").
- Backups: Neon's built-in point-in-time restore (free tier keeps a short history), plus
  JSON exports as hand-made save files. Optional later: a scheduled job that exports every
  active room to Vercel Blob or a GitHub gist.

---

## 5. Testing (script-driven and fast)
- `npm test`: `node --test` over `*.test.ts`. Engine unit tests: board invariants
  (19 hexes / 54 vertices / 72 edges / 9 ports), the distance rule, production, bank
  shortage, the robber, every dev card, longest-road fixtures (ported scenarios), undo and
  replay equality.
- `npm run sim -- --games 200`: random bots play complete games through `decide/apply`.
  After every event it asserts invariants:
  - conservation (bank + hands = 19 of each resource);
  - no negative hands; piece limits;
  - VP recomputed from scratch equals the tracked VP;
  - replay(events) deep-equals the live state.

  This catches most rules bugs without writing a test for each one.
- Room-service tests run against in-memory SQLite always, and against Postgres too when
  `HEXHAVEN_TEST_PG_URL` points at a throwaway Neon branch. They include a two-instance test:
  separate caches over one database, with simultaneous writes that must both land via the
  conflict-retry path.
- `npm run smoke`: starts a real server on a random port with a temporary database, then
  creates a room, joins 3 players, starts, rolls, chats, opens SSE, exports, imports, and
  checks everything round-trips. `--url https://…` runs the same checks against a live
  deployment.
- `npm run check`: typecheck + test + sim + smoke. **Vercel's build runs it, so a failing
  check blocks the deploy.**

---

## 6. Hosting on Vercel (free Hobby plan)
- **Repo:** public on GitHub (Hobby can't deploy private repos owned by an organization),
  deployed to a Vercel project from the CLI only (`vercel deploy --prod`). The project is
  deliberately not connected to GitHub, so pushes never deploy (Brandon, 2026-11-30).
- **Build:** `vercel.json` → `npm run vercel-build` = `check` → Vite build →
  `scripts/build-vercel.ts`. That writes a Build Output API v3 bundle: static files to the
  CDN, one `nodejs24.x` function for `/api/*` (streaming on, `maxDuration` 300), and SPA
  routing.
- **Database:** Neon Postgres from the Vercel Marketplace (free). It injects `DATABASE_URL`.
  The schema is created automatically on first use. Neon scales to zero when idle and wakes
  in well under a second.
- **Access:** the room code is the invite. Set `HEXHAVEN_PASSPHRASE` in the Vercel env to
  put a family password in front of everything. A custom domain is optional.
- **Health:** `GET /api/health`. Post-deploy check: `node scripts/smoke.ts --url https://…`.

### Free-tier budget (Hobby: 1M function invocations, 4 h Active CPU, 360 GB-hr memory per month)
- A 4-player, 2-hour game costs about 4 streams × 26 reconnects ≈ 100 stream invocations,
  plus ~1,000 command and chat POSTs: about **1.1k invocations**. That's under 0.2% of the
  monthly allowance.
- CPU: each stream spends most of its time waiting on the network, which isn't billed as
  Active CPU. Version checks and replays take milliseconds. A game uses roughly 1–3 CPU
  minutes, so ~100 game nights a month fit.
- Memory-hours are the tightest limit: an instance stays alive while streams are open. One
  instance serves many streams thanks to Fluid compute concurrency, so expect a few GB-hr per
  game night. That's comfortably inside 360 GB-hr.
- If a limit is ever hit, Hobby **pauses** the feature until the 30-day window resets; it
  never bills. Mitigations if needed: lengthen `pollMs`, or close streams for hidden or
  backgrounded tabs.
- Hobby is for personal, non-commercial use, which a family game is.

---

## 7. Milestones
| # | Deliverable | Done when |
|---|---|---|
| **M0** | Repo, tooling, engine skeleton (board, event log, roll/produce, undo), server (rooms, SSE, storage interface with SQLite + Neon, chat, export/import), minimal web view, Vercel deploy | `npm run check` passes; the live smoke test passes against the Vercel URL |
| M1 | Complete base-game engine: setup, building, robber flow, dev cards, longest road, largest army, win (set `state.winner`, which reports to collinsgames.com); random-bot sim | 200 simulated games finish with zero invariant failures |
| M2 | Playable UI: lobby, board interaction, hand, build sheet, prompts, mobile layout, PWA | a 4-person game played on phones |
| M3 | Trading UI (offer/accept/decline/counter, bank/ports), log rendering, chat polish | a trade takes ≤ 3 taps per side |
| M4 | Admin console + live house rules + undo UI + free-edit mode | every item in §4.5 works and is logged |
| M5 | Import UI, fork-from-here, scheduled exports, end-game stats | restore from an export tested |
| M6 | 2-player variant, 5–6 player board + Special Building Phase | sim passes for 2–6 players |
| **v2** | Seafarers (ships, sea/gold hexes, scenarios) → Cities & Knights (commodities, city improvements, knights, barbarians, event die, progress cards) → Traders & Barbarians variants | each expansion as a rules module + scenario boards |

### v2 expansion shape
Rules modules register their pieces, commands, `decide` handlers, `apply` reducers, VP
sources, card decks and phase hooks (`afterRoll`, `beforeEndTurn`). The base game is itself
a module. Scenario boards are JSON (hexes, harbors, pieces set up in advance, victory target),
so Seafarers scenarios are data, not code.
