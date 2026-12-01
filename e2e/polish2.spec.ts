// Polish round 2: hidden information, stolen-card alerts, end-turn confirm, off-turn offers, city icon,
// robber on a number, hidden points and the victory chart. Three people play through the real server.
// Screenshots go to C:\dev\_scratch\hexhaven-polish2-shots (or POLISH2_SHOTS).

import { expect, test, type Browser, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { legalCommands, victoryPoints, type Command, type GameState } from '../engine/index.ts';

const OUT = process.env.POLISH2_SHOTS ?? 'C:/dev/_scratch/hexhaven-polish2-shots';

interface Room {
  code: string;
  tokens: string[];
  view: (seat: number) => Promise<GameState>;
  send: (seat: number, command: Command | Record<string, unknown>) => Promise<void>;
}

async function newRoom(page: Page, rules: Record<string, unknown> = {}): Promise<Room> {
  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await page.request.fetch(path, { method, headers: { 'content-type': 'application/json', ...(token ? { 'x-seat-token': token } : {}) }, data: body === undefined ? undefined : JSON.stringify(body) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok()) throw new Error(`${method} ${path}: ${json.error ?? res.status()}`);
    return json;
  };
  const host = await call('POST', '/api/rooms', { name: 'Polish', playerName: 'Ann', rules });
  const ben = await call('POST', `/api/rooms/${host.code}/join`, { playerName: 'Ben' });
  const cat = await call('POST', `/api/rooms/${host.code}/join`, { playerName: 'Cat' });
  const tokens = [host.token, ben.token, cat.token];
  await call('POST', `/api/rooms/${host.code}/start`, {}, host.token);
  const room: Room = {
    code: host.code,
    tokens,
    view: async (seat) => (await call('GET', `/api/rooms/${host.code}`, undefined, tokens[seat])).room.state,
    send: async (seat, command) => { await call('POST', `/api/rooms/${host.code}/command`, { command, bots: false }, tokens[seat]); },
  };
  // setup: everyone takes the first legal move
  for (let i = 0; i < 40; i++) {
    const s = await room.view(0);
    if (s.phase !== 'setup') break;
    const mine = await room.view(s.current);
    await room.send(s.current, legalCommands(mine, s.current)[0]);
  }
  return room;
}

async function openPlayer(page: Page, browser: Browser, room: Room, seat: number): Promise<Page> {
  const use = test.info().project.use;
  const ctx = await browser.newContext({ viewport: page.viewportSize()!, isMobile: use.isMobile, hasTouch: use.hasTouch, baseURL: use.baseURL });
  await ctx.addInitScript(([k, v]) => { localStorage.setItem(k, v); localStorage.setItem('hh:mute', '1'); }, [`hh:token:${room.code}`, room.tokens[seat]]);
  const p = await ctx.newPage();
  await p.goto(`/r/${room.code}`);
  await expect(p.getByTestId('status')).toBeVisible();
  return p;
}

const hand = (cards: Record<string, number>) => ({ brick: 0, lumber: 0, wool: 0, grain: 0, ore: 0, ...cards });

test('hidden cards, stolen-card alerts, end-turn confirm, off-turn offer, city, robber, hidden points', async ({ page, browser }, info) => {
  const dir = `${OUT}/${info.project.name}`;
  mkdirSync(dir, { recursive: true });
  const room = await newRoom(page);
  const s0 = await room.view(0);
  const A = s0.current; // plays first
  const order = s0.order ?? [0, 1, 2];
  const B = order[(order.indexOf(A) + 1) % 3]; // next to play
  const C = order[(order.indexOf(A) + 2) % 3];
  const nameB = ['Ann', 'Ben', 'Cat'][B];
  const admin = (command: Record<string, unknown>) => room.send(0, command); // Ann is the host
  const pa = await openPlayer(page, browser, room, A);
  const pb = await openPlayer(page, browser, room, B);
  const pc = await openPlayer(page, browser, room, C);
  const shot = (p: Page, name: string) => p.screenshot({ path: `${dir}/${name}.png` });
  // phones: put the drawer back to its low resting height so the board is in view
  const lower = async (p: Page) => {
    for (let i = 0; i < 3 && (await p.getByTestId('sheet-handle').isVisible()) && !(await p.locator('aside.side.snap-peek').count()); i++) await p.getByTestId('sheet-handle').click();
  };

  // ---- other hands are only counts, in what the server sends ----
  await admin({ type: 'admin.setHand', seat: B, hand: hand({ brick: 2, grain: 1 }) });
  const seenByA = await room.view(A);
  expect(seenByA.players[B].hand['?']).toBe(3);
  expect(seenByA.players[B].hand.brick).toBe(0);
  expect(Object.values(seenByA.devDeck).reduce((a, b) => a + b, 0)).toBe(25);
  expect((await room.view(B)).players[B].hand.brick).toBe(2);

  // ---- a 7, the robber on a number, and a steal ----
  await admin({ type: 'admin.forceDice', dice: [3, 4] });
  await room.send(A, { type: 'roll' });
  const st = await room.view(A);
  expect(st.pending.map((p) => p.kind)).toEqual(['moveRobber']);
  const bVertex = Object.entries(st.buildings).find(([, b]) => b.owner === B)![0];
  const hex = st.board.vertices[bVertex].hexes.find((h) => h !== st.board.robber && st.board.hexes.find((x) => x.id === h)!.number !== null)!;
  await room.send(A, { type: 'moveRobber', hex });
  await expect(pa.getByTestId('blocked-number')).toBeVisible();
  await expect(pa.getByTestId('robber')).toBeVisible();
  await lower(pa);
  await shot(pa, 'robber-on-number');
  await expect(pa.getByTestId(`steal-${B}`)).toBeVisible();
  await pa.getByTestId(`steal-${B}`).click();
  // the thief and the victim are told the card; the bystander only sees that a card moved
  await expect(pb.getByTestId('toast').filter({ hasText: 'took your' })).toBeVisible();
  await expect(pa.getByTestId('toast').filter({ hasText: new RegExp(`You took a \\w+ from ${nameB}`) })).toBeVisible();
  await expect(pc.getByTestId('toast').filter({ hasText: 'took a card from' })).toBeVisible();
  await shot(pb, 'stolen-card-victim');
  await shot(pa, 'stolen-card-thief');
  await shot(pc, 'stolen-card-bystander');
  const logFor = async (seat: number) => (await (await page.request.get(`/api/rooms/${room.code}`, { headers: { 'x-seat-token': room.tokens[seat] } })).json()).room.log;
  const card = async (seat: number) => (await logFor(seat)).find((l: { ev?: { type: string } }) => l.ev?.type === 'stolen').ev.card;
  expect(await card(A)).not.toBe('?');
  expect(await card(B)).toBe(await card(A));
  expect(await card(C)).toBe('?');

  // ---- a city looks different from a settlement ----
  await admin({ type: 'admin.setHand', seat: A, hand: hand({ grain: 2, ore: 3 }) });
  const sa = await room.view(A);
  const mine = Object.entries(sa.buildings).filter(([, b]) => b.owner === A);
  await room.send(A, { type: 'placeCity', vertex: mine[0][0] });
  const bld = pa.getByTestId(`building-${mine[0][0]}`);
  await expect(bld).toHaveClass(/city/);
  expect(await pa.getByTestId(`building-${mine[1][0]}`).getAttribute('points')).not.toBe(await bld.getAttribute('points'));
  await lower(pa);
  await shot(pa, 'city-vs-settlement');
  for (const [name, at] of [['city-close-up', mine[0][0]], ['settlement-close-up', mine[1][0]]]) {
    const b = (await pa.getByTestId(`building-${at}`).boundingBox())!;
    await pa.screenshot({ path: `${dir}/${name}.png`, clip: { x: Math.max(0, b.x - 40), y: Math.max(0, b.y - 30), width: 120, height: 100 } });
  }

  // ---- ending the turn asks first ----
  await expect(pa.getByTestId('primary-button')).toContainText('End turn');
  await pa.getByTestId('primary-button').click();
  await expect(pa.getByTestId('end-confirm-bar')).toBeVisible();
  await shot(pa, 'end-turn-confirm');
  await pa.getByTestId('end-cancel').click();
  await expect(pa.getByTestId('end-confirm-bar')).toBeHidden();
  expect((await room.view(A)).current).toBe(A);
  // the small button must not push the page: a tap target of at least 40 px, and it stays on screen
  const box = (await pa.getByTestId('primary-button').boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(40);
  expect(box.height).toBeLessThan(56);
  await pa.getByTestId('primary-button').click();
  await pa.getByTestId('end-confirm').click();
  await expect.poll(async () => (await room.view(A)).current).toBe(B);

  // ---- hidden points: Ben buys development cards until one is a victory point ----
  await admin({ type: 'admin.forceDice', dice: [1, 2] });
  await room.send(B, { type: 'roll' });
  for (let i = 0; i < 25 && (await room.view(B)).players[B].dev.vp === 0; i++) {
    await admin({ type: 'admin.setHand', seat: B, hand: hand({ wool: 1, grain: 1, ore: 1 }) });
    await room.send(B, { type: 'buyDevCard' });
  }
  const sb = await room.view(B);
  expect(sb.players[B].dev.vp).toBeGreaterThan(0);
  const seenByAfter = await room.view(A);
  expect(seenByAfter.players[B].dev.vp).toBe(0);
  const devs = Object.values(sb.players[B].dev).reduce((a, b) => a + b, 0);
  await expect(pa.getByTestId(`devs-${B}`)).toContainText(`dev ${devs}`);
  const publicPoints = victoryPoints(seenByAfter, B);
  await expect(pa.getByTestId(`vp-${B}`)).toHaveText(String(publicPoints)); // others: what anyone can count
  await expect(pb.getByTestId(`vp-${B}`)).toHaveText(String(publicPoints + sb.players[B].dev.vp)); // me: the true total
  for (const p of [pa, pb]) await expect(p.getByTestId('toasts')).toBeHidden({ timeout: 10_000 }); // let the pop-ups clear so the strip shows
  await shot(pa, 'player-strip-others');
  await shot(pb, 'player-strip-own');

  // ---- an off-turn offer to the current player, with the Trade tab lit up ----
  await admin({ type: 'admin.setHand', seat: A, hand: hand({ brick: 1, wool: 2 }) });
  await admin({ type: 'admin.setHand', seat: B, hand: hand({ grain: 2 }) });
  await pa.getByTestId('tab-trade').click();
  await expect(pa.getByText(`Make an offer to ${nameB}`)).toBeVisible();
  await pa.getByTestId('trade-give-brick').click();
  await pa.getByTestId('trade-want-grain').click();
  await shot(pa, 'offtrade-compose');
  await expect(pb.getByTestId('trade-badge')).toHaveCount(0);
  await pa.getByTestId('trade-send').click();
  await expect(pb.getByTestId('trade-badge')).toHaveText('1');
  await expect(pb.getByTestId('tab-trade')).toHaveClass(/alert/);
  await expect(pb.getByTestId('toast').filter({ hasText: 'offered you a trade' })).toBeVisible();
  await shot(pb, 'offer-arrives-trade-highlight');
  // a third player cannot make an offer to anyone but the current player
  await admin({ type: 'admin.setHand', seat: C, hand: hand({ brick: 1 }) });
  const offerFromC = room.send(C, { type: 'offerTrade', give: { brick: 1 }, want: { ore: 1 }, to: [A] });
  await expect(offerFromC).rejects.toThrow(/Only the current player/);
  // the pinned offer is fully usable without scrolling (the drawer lifts itself on a phone)
  await expect(pb.getByTestId('offer-accept-1')).toBeInViewport({ ratio: 1 });
  await expect(pb.getByTestId('offer-counter-1')).toBeInViewport({ ratio: 1 });
  await pb.getByTestId('offer-accept-1').first().click();
  await pa.getByText(`Confirm with ${nameB}`).click();
  await expect.poll(async () => (await room.view(A)).players[A].hand.grain).toBe(1);
  for (const p of [pa, pb, pc]) await p.context().close();
});

test('victory screen: bell curve of expected and actual rolls, hidden points revealed', async ({ page, browser }, info) => {
  const dir = `${OUT}/${info.project.name}`;
  mkdirSync(dir, { recursive: true });
  const room = await newRoom(page, { victoryPoints: 3 });
  const admin = (command: Record<string, unknown>) => room.send(0, command);
  // a dozen turns of real dice: nobody holds more than 7 cards, so a 7 only moves the robber
  for (let i = 0; i < 12; i++) {
    const s = await room.view(0);
    for (const seat of [0, 1, 2]) await admin({ type: 'admin.setHand', seat, hand: hand({}) });
    const a = 1 + Math.floor(Math.random() * 6), b = 1 + Math.floor(Math.random() * 6);
    await admin({ type: 'admin.forceDice', dice: [a, b] });
    await room.send(s.current, { type: 'roll' });
    for (let k = 0; k < 3; k++) {
      const now = await room.view(s.current);
      if (!now.pending.length) break;
      await room.send(s.current, legalCommands(now, s.current)[0]);
    }
    await room.send(s.current, { type: 'endTurn' });
  }
  const s = await room.view(0);
  await admin({ type: 'admin.forceDice', dice: [2, 3] });
  await room.send(s.current, { type: 'roll' });
  await admin({ type: 'admin.setHand', seat: s.current, hand: hand({ grain: 2, ore: 3 }) });
  const now = await room.view(s.current);
  await room.send(s.current, legalCommands(now, s.current).find((c) => c.type === 'placeCity')!);
  const p = await openPlayer(page, browser, room, 1);
  await expect(p.getByTestId('win-screen')).toBeVisible();
  const chart = p.getByTestId('roll-chart');
  await expect(chart).toBeVisible();
  await expect(chart).toContainText('13 rolls');
  await expect(chart.locator('rect.bar')).toHaveCount(11);
  await expect(chart.locator('polyline.curve')).toHaveCount(1);
  await shot(p, 'victory-chart');
  await p.context().close();
});

function shot(p: Page, name: string) {
  return p.screenshot({ path: `${OUT}/${test.info().project.name}/${name}.png` });
}
