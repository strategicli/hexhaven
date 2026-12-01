// Release pass: the board fills its area at "Fit" (4 players, 6-player sea map), toasts stay off the player
// strip and status line, and a city is clearly different from a settlement.
// Screenshots go to C:\dev\_scratch\hexhaven-release-shots (or RELEASE_SHOTS).

import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { legalCommands, type Command, type GameState } from '../engine/index.ts';

const OUT = process.env.RELEASE_SHOTS ?? 'C:/dev/_scratch/hexhaven-release-shots';

interface Room {
  code: string;
  tokens: string[];
  view: (seat: number) => Promise<GameState>;
  send: (seat: number, command: Command | Record<string, unknown>) => Promise<void>;
}

async function newRoom(page: Page, players: number, rules: Record<string, unknown> = {}): Promise<Room> {
  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await page.request.fetch(path, { method, headers: { 'content-type': 'application/json', ...(token ? { 'x-seat-token': token } : {}) }, data: body === undefined ? undefined : JSON.stringify(body) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok()) throw new Error(`${method} ${path}: ${json.error ?? res.status()}`);
    return json;
  };
  const host = await call('POST', '/api/rooms', { name: 'Release', playerName: 'P0', rules });
  const tokens = [host.token];
  for (let i = 1; i < players; i++) tokens.push((await call('POST', `/api/rooms/${host.code}/join`, { playerName: `P${i}` })).token);
  await call('POST', `/api/rooms/${host.code}/start`, {}, host.token);
  const room: Room = {
    code: host.code,
    tokens,
    view: async (seat) => (await call('GET', `/api/rooms/${host.code}`, undefined, tokens[seat])).room.state,
    send: async (seat, command) => { await call('POST', `/api/rooms/${host.code}/command`, { command, bots: false }, tokens[seat]); },
  };
  for (let i = 0; i < 80; i++) {
    const s = await room.view(0);
    if (s.phase !== 'setup') break;
    const mine = await room.view(s.current);
    await room.send(s.current, legalCommands(mine, s.current)[0]);
  }
  return room;
}

async function open(page: Page, room: Room, seat: number) {
  await page.addInitScript(([k, v]) => { localStorage.setItem(k, v); localStorage.setItem('hh:mute', '1'); }, [`hh:token:${room.code}`, room.tokens[seat]]);
  await page.goto(`/r/${room.code}`);
  await expect(page.getByTestId('status')).toBeVisible();
}

/** How much of the board area the drawn board fills (hexes' bounding box against the board box). */
async function fillOf(page: Page) {
  return page.evaluate(() => {
    const box = document.querySelector('.board-box')!.getBoundingClientRect();
    const hexes = [...document.querySelectorAll('svg.board polygon.hex, svg.board .port-badge')].map((h) => h.getBoundingClientRect());
    const l = Math.min(...hexes.map((r) => r.left)), r = Math.max(...hexes.map((r) => r.right));
    const t = Math.min(...hexes.map((r) => r.top)), b = Math.max(...hexes.map((r) => r.bottom));
    return { w: (r - l) / box.width, h: (b - t) / box.height, box: [Math.round(box.width), Math.round(box.height)] };
  });
}

test('Fit fills the board area: 4 players and a 6-player sea map', async ({ page }, info) => {
  const dir = `${OUT}/${info.project.name}`;
  mkdirSync(dir, { recursive: true });
  const room = await newRoom(page, 4);
  await open(page, room, 0);
  const four = await fillOf(page);
  console.log(info.project.name, '4-player fill', JSON.stringify(four));
  expect(Math.max(four.w, four.h)).toBeGreaterThan(0.88);
  await page.screenshot({ path: `${dir}/board-4p-fit.png` });

  const sea = await newRoom(page, 6, { modules: ['sea'] });
  await page.goto(`/r/${sea.code}`);
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [`hh:token:${sea.code}`, sea.tokens[0]]);
  await page.goto(`/r/${sea.code}`);
  await expect(page.getByTestId('status')).toBeVisible();
  const six = await fillOf(page);
  console.log(info.project.name, '6-player sea fill', JSON.stringify(six));
  expect(Math.max(six.w, six.h)).toBeGreaterThan(0.88);
  await page.screenshot({ path: `${dir}/board-6p-sea-fit.png` });
});

test('a toast never covers the player strip or the status line; a city stands out', async ({ page, browser }, info) => {
  const dir = `${OUT}/${info.project.name}`;
  mkdirSync(dir, { recursive: true });
  const room = await newRoom(page, 3);
  const s0 = await room.view(0);
  const A = s0.current;
  const B = (s0.order ?? [0, 1, 2])[((s0.order ?? [0, 1, 2]).indexOf(A) + 1) % 3];
  await open(page, room, B); // B watches A play
  await room.send(0, { type: 'admin.forceDice', dice: [1, 2] });
  await room.send(A, { type: 'roll' });
  const sa = await room.view(A);
  if (sa.pending.length) throw new Error('unexpected prompt after a roll');
  await room.send(0, { type: 'admin.setHand', seat: A, hand: { brick: 0, lumber: 0, wool: 0, grain: 2, ore: 3 } });
  const mine = Object.entries(sa.buildings).filter(([, b]) => b.owner === A);
  await room.send(A, { type: 'placeCity', vertex: mine[0][0] });
  await room.send(A, { type: 'endTurn' }); // B sees "ended their turn"
  const toast = page.getByTestId('toast').first();
  await expect(toast).toBeVisible();
  const box = async (id: string) => (await page.getByTestId(id).boundingBox())!;
  const t = (await toast.boundingBox())!;
  for (const id of ['players', 'status']) {
    const o = await box(id);
    expect(t.y >= o.y + o.height - 1 || t.y + t.height <= o.y + 1, `toast overlaps ${id}`).toBeTruthy();
  }
  await page.screenshot({ path: `${dir}/toast.png` });
  await toast.click(); // tapping dismisses it
  await expect(page.getByTestId('toast')).toHaveCount(0);
  // a city next to a settlement, full board and close-up
  const city = page.getByTestId(`building-${mine[0][0]}`);
  const home = page.getByTestId(`building-${mine[1][0]}`);
  await expect(city).toHaveClass(/city/);
  await page.screenshot({ path: `${dir}/city-vs-settlement.png` });
  const a = (await city.boundingBox())!, b = (await home.boundingBox())!;
  const x = Math.min(a.x, b.x) - 24, y = Math.min(a.y, b.y) - 24;
  await page.screenshot({ path: `${dir}/city-close-up.png`, clip: { x: Math.max(0, x), y: Math.max(0, y), width: Math.abs(a.x - b.x) + 90, height: Math.abs(a.y - b.y) + 80 } });
});
