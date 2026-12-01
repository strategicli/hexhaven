# ⬢ Hexhaven

A private hex trading game (Settlers-style) for friends and family. It's hosted on Vercel's
free plan with a free Neon Postgres database. Every game is saved, exportable and
admin-adjustable.

**Status:** M0 (skeleton) and M1 (complete base-game rules engine) are done. The playable UI is M2. See [PLAN.md](PLAN.md) for the
full plan, architecture and milestones.

Starting another game? [REUSE.md](REUSE.md) lists the parts you can copy.

## Stack
- `engine/`: pure TypeScript, event-sourced rules (`decide` → events → `apply`). Shared by
  server and web.
- `server/`: a plain Node `(req, res)` handler, Server-Sent Events, and a storage interface
  with Neon Postgres (production) and `node:sqlite` (local and tests).
- `web/`: Preact + SVG, built with Vite (about 10 KB gzipped).
- Node 24 runs the `.ts` files directly, so there's no build step for dev or tests.

## Commands
```bash
npm ci
npm run dev          # local server on :8100 with SQLite in ./data (auto-reload)
npm run dev:web      # Vite dev server with /api proxied to :8100
npm run check        # typecheck + unit tests + 200-game simulation + end-to-end smoke
npm run build        # build web/dist
npm run vercel-build # check + build + Vercel Build Output bundle in .vercel/output
```

Scripts:
- `node scripts/sim.ts --games 500 --turns 300`: random-play fuzzing with invariant checks.
- `node scripts/smoke.ts [--url https://your-deployment]`: full HTTP/SSE/export round trip.
- `HEXHAVEN_TEST_PG_URL=postgres://… npm test`: also run the room tests against Postgres.

## Deploying (Vercel Hobby)
1. Import this repo in Vercel; `vercel.json` sets the build.
2. Add **Neon** from the Vercel Marketplace (Storage → Neon). This sets `DATABASE_URL`, and
   the tables are created on first request.
3. Optional: set `HEXHAVEN_PASSPHRASE` to put a family password in front of the site.
4. Deploys are manual: the Vercel project (`hexhaven`, live at https://hexhaven-chi.vercel.app)
   is not connected to GitHub, so pushes do nothing. From a clean checkout of `main` linked
   with `vercel link --project hexhaven`, run `vercel deploy --prod`. A failing
   `npm run check` blocks the deploy.

## Configuration (environment variables)
| Var | Where | Default |
|---|---|---|
| `DATABASE_URL` | Vercel (set by Neon) / local optional | local: SQLite |
| `HEXHAVEN_PASSPHRASE` | both | unset (no gate) |
| `HEXHAVEN_PORT`, `HEXHAVEN_HOST` | local | `8100`, `127.0.0.1` |
| `HEXHAVEN_DB` | local | `data/hexhaven.db` |
| `SESSION_SECRET` | both | unset (everyone plays as a guest) |
| `RESULTS_SECRET` | both | unset (no results reported) |

## Collins Games
Hexhaven is listed on [collinsgames.com](https://collinsgames.com) and served at
catan.collinsgames.com. Both settings are optional; see `server/family.ts`.
- With `SESSION_SECRET` (the hub's), anyone signed in to collinsgames.com plays under their
  family account and gets their seat back on any device. Guests still join with a typed name.
- With `RESULTS_SECRET` (the hub's), a won game is posted to the hub's family board (family
  seats only), and an undo that removes the win takes it back off.

## API (for scripts)
| Method | Path | Notes |
|---|---|---|
| GET | `/api/health` | |
| GET | `/api/family` | `{enabled, hub, person}`: who is signed in to collinsgames.com (`person` is null for guests) |
| POST | `/api/rooms` | `{name, playerName}` → `{code, token, seat}` |
| POST | `/api/rooms/:code/join` | `{playerName, seat?}` → `{token, seat}` |
| GET | `/api/rooms/:code` | room view, plus `me` when `x-seat-token` is sent |
| GET | `/api/rooms/:code/stream` | SSE: `hello`, `room`, `chat` messages; closes after ~280 s and the client reconnects |
| POST | `/api/rooms/:code/start` | admin |
| POST | `/api/rooms/:code/command` | `{command}`, e.g. `{type:'roll'}`, `{type:'admin.forceDice', dice:[3,4]}` |
| POST | `/api/rooms/:code/undo` | admin, `{count}` |
| POST | `/api/rooms/:code/chat` | `{text}` |
| GET | `/api/rooms/:code/export` | `hexhaven-game` v1 JSON |
| POST | `/api/rooms/import` | export file → new room (`?seat=` to claim) |

Authentication is the `x-seat-token` header (or `?token=`), issued at create/join and kept in
the browser's localStorage.
