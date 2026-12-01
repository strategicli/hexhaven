// v3 integration pictures: the lobby (computer speeds, "Computers offer you trades"), the Advanced rules panel,
// a computer's trade offer arriving, and a Paired Players turn. Pictures go to C:\dev\_scratch\hexhaven-v3-shots
// (or V3_SHOTS), named <project>-<picture>.png.

import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const OUT = process.env.V3_SHOTS ?? 'C:/dev/_scratch/hexhaven-v3-shots';

/** Play my turns with the simplest moves (place the first spot, roll, end turn) until `done` is true or time runs out. */
async function playUntil(page: Page, done: () => Promise<boolean>, ms = 6 * 60_000): Promise<boolean> {
  const deadline = Date.now() + ms;
  const first = async (kind: string) => {
    const spot = page.locator(`[data-testid^="${kind}-"]`).first();
    await spot.dispatchEvent('click').catch(() => {});
    const ok = page.getByTestId('confirm-place');
    if (await ok.waitFor({ timeout: 1500 }).then(() => true, () => false)) await ok.click().catch(() => {});
  };
  while (Date.now() < deadline) {
    if (await done()) return true;
    if (await page.getByTestId('order-roll').isVisible()) await page.getByTestId('order-roll').click().catch(() => {});
    else if (await page.getByTestId('confirm-bar').isVisible()) await page.getByTestId('confirm-place').click().catch(() => {});
    else if (await page.locator('[data-testid^="vertex-"]').count()) await first('vertex');
    else if (await page.locator('[data-testid^="edge-"]').count()) await first('edge');
    else if (await page.getByTestId('end-confirm').isVisible()) await page.getByTestId('end-confirm').click({ timeout: 2000 }).catch(() => {});
    else if (await page.getByTestId('prompt-robber').isVisible()) await page.locator('[data-testid^="hex-"]').first().dispatchEvent('click').catch(() => {});
    else if (await page.locator('[data-testid^="steal-"]').count()) await page.locator('[data-testid^="steal-"]').first().click().catch(() => {});
    else if (await page.getByTestId('sbp-pass').isVisible()) await page.getByTestId('sbp-pass').click().catch(() => {});
    else if ((await page.getByTestId('primary-button').count()) && (await page.getByTestId('primary-button').isEnabled())) {
      const label = (await page.getByTestId('primary-button').textContent()) ?? '';
      if (/Roll|End turn|Discard/.test(label)) await page.getByTestId('primary-button').click().catch(() => {});
    }
    await page.waitForTimeout(250);
  }
  return done();
}

async function lobby(page: Page, bots: number, level: 'medium' | 'hard') {
  await page.goto('/');
  await page.getByTestId('player-name').fill('Tester');
  await page.getByTestId('create-game').click();
  await expect(page.getByTestId('room-rules')).toBeVisible();
  for (let i = 0; i < bots; i++) await page.getByTestId(`add-bot-${level}`).click();
  await expect(page.getByTestId(`seat-${bots}`)).toBeVisible();
}

test('v3 pictures: lobby speeds and trade offers, Advanced rules panel, a computer trade offer', async ({ page }, info) => {
  mkdirSync(OUT, { recursive: true });
  const shot = (n: string) => page.screenshot({ path: `${OUT}/${info.project.name}-${n}.png` });
  await lobby(page, 3, 'hard');
  await expect(page.getByTestId('rule-botSpeed')).toBeVisible();
  await page.getByTestId('rule-botSpeed').selectOption('fast');
  await expect(page.getByTestId('rule-botOffers')).toBeChecked();
  await page.getByTestId('rule-botOffers').scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await shot('lobby-speed-offers');

  await page.getByTestId('advanced-rules').locator('summary').first().click();
  await page.getByTestId('advanced-rules').scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await shot('advanced-rules');
  await page.getByTestId('advanced-rules').locator('summary').first().click();

  await page.getByTestId('start-game').click();
  await expect(page.getByTestId('status')).toBeVisible();
  const got = await playUntil(page, () => page.getByTestId('trade-badge').isVisible());
  expect(got, 'a computer offered me a trade').toBe(true);
  await page.getByTestId('tab-trade').click();
  await expect(page.locator('[data-testid^="offer-accept-"]').first()).toBeVisible();
  await page.waitForTimeout(300);
  await shot('computer-offer');
});

test('v3 pictures: a Paired Players turn with computers', async ({ page }, info) => {
  mkdirSync(OUT, { recursive: true });
  await lobby(page, 4, 'medium');
  await page.getByTestId('rule-botSpeed').selectOption('fast');
  await page.getByTestId('rule-pairedPlayers').check();
  await page.getByTestId('start-game').click();
  const got = await playUntil(page, async () => (await page.getByTestId('sbp-box').isVisible()) && /Paired turn/.test((await page.getByTestId('sbp-box').textContent()) ?? ''));
  expect(got, 'a paired turn came up').toBe(true);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/${info.project.name}-paired-turn.png` });
});
