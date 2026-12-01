// 5-6 players: the lobby, the 30-tile board, the Special Building Phase prompt (with computers passing),
// and a 6-player Open Seas map. Screenshots go to C:\dev\_scratch\hexhaven-six-shots (or SIX_SHOTS).

import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const OUT = process.env.SIX_SHOTS ?? 'C:/dev/_scratch/hexhaven-six-shots';

/** Click the first glowing spot, then Confirm. */
async function placeFirst(page: Page, kind: 'vertex' | 'edge'): Promise<boolean> {
  const spot = page.locator(`[data-testid^="${kind}-"]`).first();
  if (!(await spot.count())) return false;
  await spot.dispatchEvent('click').catch(() => {}); // the board may have changed under us: just try again next round
  const ok = page.getByTestId('confirm-place');
  if (!(await ok.waitFor({ timeout: 1500 }).then(() => true, () => false))) return false;
  await ok.click();
  return true;
}

/** Roll for turn order, then place two settlements and two roads and play on until the phase box shows, bounded by the clock (computers pace their moves). */
async function driveToPhaseBox(page: Page): Promise<void> {
  const deadline = Date.now() + 5 * 60_000;
  while (Date.now() < deadline) {
    if (await page.getByTestId('sbp-box').isVisible()) break;
    if (await page.getByTestId('order-roll').isVisible()) await page.getByTestId('order-roll').click();
    else if (await page.getByTestId('confirm-bar').isVisible()) await page.getByTestId('confirm-place').click();
    else if (await page.locator('[data-testid^="vertex-"]').count()) await placeFirst(page, 'vertex');
    else if (await page.locator('[data-testid^="edge-"]').count()) await placeFirst(page, 'edge');
    else if (await page.getByTestId('end-confirm').isVisible()) await page.getByTestId('end-confirm').click({ timeout: 2000 }).catch(() => {}); // End turn asks "Yes, end turn?"
    else if (await page.getByTestId('prompt-robber').isVisible()) await page.locator('[data-testid^="hex-"]').first().dispatchEvent('click');
    else if (await page.locator('[data-testid^="steal-"]').count()) await page.locator('[data-testid^="steal-"]').first().click();
    else if ((await page.getByTestId('primary-button').count()) && (await page.getByTestId('primary-button').isEnabled())) {
      const label = (await page.getByTestId('primary-button').textContent()) ?? '';
      if (/Roll/.test(label)) await page.getByTestId('primary-button').click();
      else if (/End turn/.test(label)) await page.getByTestId('primary-button').click();
    }
    await page.waitForTimeout(200);
  }
}

test('six players: Paired Players replaces the Special Building Phase (lobby switch, paired turn with computers)', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('player-name').fill('Tester');
  await page.getByTestId('create-game').click();
  for (let i = 0; i < 4; i++) await page.getByTestId('add-bot-medium').click();
  await expect(page.getByTestId('seat-4')).toBeVisible();
  await expect(page.getByTestId('rule-specialBuild')).toBeChecked();
  await expect(page.getByTestId('rule-classicHarbors56')).not.toBeChecked();
  await page.getByTestId('rule-pairedPlayers').check();
  await expect(page.getByTestId('rule-specialBuild')).toBeDisabled();
  await expect(page.getByTestId('rule-specialBuild')).not.toBeChecked();
  await page.getByTestId('start-game').click();
  await driveToPhaseBox(page);
  await expect(page.getByTestId('sbp-box')).toContainText('Paired turn');
  await expect(page.getByTestId('sbp-box')).not.toContainText('Special Building Phase');
});

test('six players: lobby, big board, Special Building Phase with computers', async ({ page }, info) => {
  mkdirSync(OUT, { recursive: true });
  const shot = (n: string) => page.screenshot({ path: `${OUT}/${info.project.name}-${n}.png` });
  await page.goto('/');
  await page.getByTestId('player-name').fill('Tester');
  await page.getByTestId('create-game').click();
  for (let i = 0; i < 5; i++) await page.getByTestId('add-bot-medium').click();
  await expect(page.getByTestId('seat-5')).toBeVisible();
  // Six seats fill the room, and the preview shows the 30-tile board.
  await expect(page.getByTestId('add-bot')).toHaveCount(0);
  await expect(page.getByTestId('preview-board').locator('polygon.hex')).toHaveCount(30);
  await expect(page.getByTestId('rule-specialBuild')).toBeChecked();
  await page.getByTestId('preview-board').scrollIntoViewIfNeeded();
  await shot('lobby-six');

  await page.getByTestId('start-game').click();
  const status = page.getByTestId('status');
  await driveToPhaseBox(page);
  await expect(page.getByTestId('sbp-box')).toBeVisible();
  await expect(page.getByTestId('sbp-box')).toContainText('Special Building Phase');
  await expect(page.getByTestId('players').locator('li')).toHaveCount(6);
  await expect(page.locator('svg.board polygon.hex')).toHaveCount(30);
  await shot('six-board');
  // Wait for my own slot: the box then has a big Pass button.
  await expect(page.getByTestId('sbp-pass')).toBeVisible({ timeout: 180_000 });
  await shot('special-building');
  // No trading during the phase.
  await page.getByTestId('tab-trade').click();
  await expect(page.getByTestId('sbp-box')).toBeVisible();
  await page.getByTestId('sbp-pass').click();
  // My slot is over when the Pass button goes away (the box itself can come back for the next player's phase).
  await expect(page.getByTestId('sbp-pass')).toBeHidden({ timeout: 30_000 });
  await expect(status).toBeVisible();
});

test('six players: an Open Seas map with five or six crews', async ({ page, request }, info) => {
  mkdirSync(OUT, { recursive: true });
  await page.goto('/');
  await page.getByTestId('player-name').fill('Tester');
  await page.getByTestId('create-game').click();
  await page.waitForURL(/\/r\//);
  const code = page.url().split('/r/')[1].split(/[?#]/)[0];
  for (let i = 1; i < 6; i++) {
    const res = await request.post(`/api/rooms/${code}/join`, { data: { playerName: `Crew ${i}` } });
    expect(res.ok()).toBeTruthy();
  }
  await expect(page.getByTestId('seat-5')).toBeVisible();
  await page.getByTestId('rule-sea').check();
  await expect(page.getByTestId('rule-sea')).toBeChecked();
  await expect(page.getByTestId('preview-board').locator('polygon.hex').first()).toBeVisible();
  await page.getByTestId('start-game').click();
  await expect(page.getByTestId('status')).toBeVisible();
  await expect(page.getByTestId('players').locator('li')).toHaveCount(6);
  await page.screenshot({ path: `${OUT}/${info.project.name}-sea-six.png` });
});
