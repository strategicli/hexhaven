// collinsgames.com family accounts. Hexhaven is one of the games on that hub.
//
// Sign-in: the hub sets a `cg_session` cookie on the parent domain, so this
// game sees it too. It holds `<base64url JSON>.<HMAC-SHA256 with SESSION_SECRET>`;
// we only verify it (the hub makes and renews it). Same format as the hub's
// lib/session.ts: if that changes, change this too.
//
// Results: when a game is won, the server posts it to the hub's /api/results
// with `Authorization: Bearer RESULTS_SECRET`, so family members' wins and
// losses land on the family board. Guests are left out. Undoing the win
// withdraws it. Both are idempotent on matchId.
//
// Everything here is optional: with no secrets set, Hexhaven runs as before.

import { createHmac, timingSafeEqual } from 'node:crypto';
import type { GameState } from '../engine/index.ts';
import type { SeatRow } from './store.ts';

export const HUB_URL = 'https://collinsgames.com';
export const GAME_SLUG = 'hexhaven';

export interface FamilyMember {
  id: number;
  name: string;
}

export function readSession(cookieHeader: string | undefined, secret: string | undefined, now = Date.now()): FamilyMember | null {
  if (!secret || !cookieHeader) return null;
  const raw = /(?:^|;\s*)cg_session=([^;]+)/.exec(cookieHeader)?.[1];
  if (!raw) return null;
  const [body, mac] = decodeURIComponent(raw).split('.');
  if (!body || !mac) return null;
  const want = Buffer.from(createHmac('sha256', secret).update(body).digest('base64url'));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const s = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { p?: unknown; n?: unknown; e?: unknown };
    if (typeof s.p !== 'number' || typeof s.e !== 'number' || s.e * 1000 < now) return null;
    return { id: s.p, name: String(s.n ?? '').slice(0, 24) || 'Player' };
  } catch {
    return null;
  }
}

export interface ResultPlayer {
  personId: number;
  outcome: 'win' | 'loss';
}

/** The hub's result for a finished game, or null if nobody has won or no family member played. */
export function resultFor(state: GameState | null, seats: SeatRow[]): ResultPlayer[] | null {
  if (!state || state.winner === undefined || state.winner === null) return null;
  if (seats.some((s) => s.bot)) return null; // computer games never go on the family board
  const players = seats
    .filter((s) => typeof s.person === 'number')
    .map((s) => ({ personId: s.person as number, outcome: s.seat === state.winner ? ('win' as const) : ('loss' as const) }));
  return players.length ? players : null;
}

export interface ResultsSink {
  record(matchId: string, players: ResultPlayer[], detail: Record<string, unknown>): Promise<void>;
  withdraw(matchId: string): Promise<void>;
}

/** Posts results to the hub. Failures are logged, never thrown: a hub outage must not break a game. */
export class HubResults implements ResultsSink {
  private secret: string;
  private hub: string;
  private fetchImpl: typeof fetch;

  constructor(secret: string, hub = HUB_URL, fetchImpl: typeof fetch = fetch) {
    this.secret = secret;
    this.hub = hub;
    this.fetchImpl = fetchImpl;
  }

  private async send(method: string, path: string, body?: unknown) {
    try {
      const res = await this.fetchImpl(this.hub + path, {
        method,
        headers: { authorization: `Bearer ${this.secret}`, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) console.error(`collinsgames ${method} ${path}: HTTP ${res.status}`);
    } catch (e) {
      console.error(`collinsgames ${method} ${path}:`, (e as Error).message);
    }
  }

  record(matchId: string, players: ResultPlayer[], detail: Record<string, unknown>) {
    return this.send('POST', '/api/results', { matchId, game: GAME_SLUG, playedAt: Date.now(), players, detail });
  }

  withdraw(matchId: string) {
    return this.send('DELETE', `/api/results?matchId=${encodeURIComponent(matchId)}`);
  }
}
