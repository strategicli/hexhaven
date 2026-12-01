// Base-game polish: board shuffle, roll for turn order, paced computer setup, confirm step, zoom and pan.
// Screenshots go to C:\dev\_scratch\hexhaven-polish-shots (or POLISH_SHOTS).

import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const OUT = process.env.POLISH_SHOTS ?? 'C:/dev/_scratch/hexhaven-polish-shots';

test('shuffle, turn order, paced computers, confirm and zoom', async ({ page }, info) => {
  mkdirSync(OUT, { recursive: true });
  const shot = (n: string) => page.screenshot({ path: `${OUT}/${info.project.name}-${n}.png` });
  const board = () => page.getByTestId('preview-board').locator('polygon.hex').evaluateAll((hs) => hs.map((h) => h.getAttribute('data-terrain')).join());
  const numbers = () => page.getByTestId('preview-board').locator('.token-num').allTextContents().then((t) => t.join());

  await page.goto('/');
  await page.getByTestId('player-name').fill('Tester');
  await page.getByTestId('create-game').click();
  for (let i = 0; i < 2; i++) await page.getByTestId('add-bot-medium').click();
  await expect(page.getByTestId('seat-2')).toBeVisible();

  // ---- shuffle buttons ----
  await expect(page.getByTestId('preview-board')).toBeVisible();
  const t0 = await board();
  const nums0 = await numbers();
  await page.getByTestId('shuffle-numbers').click();
  await expect.poll(numbers).not.toBe(nums0);
  expect(await board()).toBe(t0); // numbers only: the tiles stay
  const n1 = await numbers();
  await page.getByTestId('shuffle-tiles').click();
  await expect.poll(board).not.toBe(t0);
  expect((await numbers()).split(",").sort().join()).toBe(n1.split(",").sort().join()); // same number set
  await page.getByTestId('shuffle-ports').click();
  await page.getByTestId('shuffle-all').click();
  await expect(page.getByTestId('preview-board')).toHaveAttribute('data-shuffling', '1');
  await shot('shuffle-buttons');
  await page.getByTestId('preview-board').scrollIntoViewIfNeeded();
  await page.getByTestId('rule-orderReroll').check();

  // ---- roll for turn order ----
  await page.getByTestId('start-game').click();
  await expect(page.getByTestId('order-roll')).toBeVisible();
  await shot('turn-order-before');
  const set = page.getByTestId('turn-order').getByText('Order of play is set');
  let seenThinking = false;
  let shotRolls = false;
  for (let i = 0; i < 40 && !(await set.isVisible()); i++) {
    if (await page.getByTestId('order-roll').isVisible()) {
      await page.getByTestId('order-roll').click(); // a tie makes us roll again
      await page.waitForTimeout(400);
    }
    if (await page.getByTestId('thinking-icon').isVisible()) {
      seenThinking = true;
      if (!shotRolls) (shotRolls = true), await shot('computer-thinking');
    }
    await page.waitForTimeout(250);
  }
  await expect(set).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('order-0')).toContainText('=');
  await shot('turn-order');

  // ---- computers (if they go first) are paced: they never finish setup in one blink ----
  const status = page.getByTestId('status');
  const spots = page.locator('[data-testid^="vertex-"]').first();
  for (let i = 0; i < 160 && (await page.locator('[data-testid^="vertex-"]').count()) === 0; i++) {
    if (await page.getByTestId('thinking-icon').isVisible()) seenThinking = true;
    await page.waitForTimeout(250);
  }
  await expect(spots).toBeAttached();
  const built = () => page.locator('[data-testid^="building-"]').count();
  const n0 = await built();

  // ---- confirm step: tapping a spot only previews it ----
  await spots.dispatchEvent('click');
  await expect(page.getByTestId('ghost-piece')).toBeVisible();
  await expect(page.getByTestId('confirm-bar')).toBeVisible();
  expect(await built()).toBe(n0);
  await shot('confirm-preview');
  await page.getByTestId('cancel-place').click();
  await expect(page.getByTestId('ghost-piece')).toHaveCount(0);

  // ---- zoom and pan, taps still work ----
  const svg = page.locator('svg.board').first();
  await page.getByTestId('board-zoom-in').click();
  await page.getByTestId('board-zoom-in').click();
  await expect(svg).not.toHaveAttribute('data-zoom', '1.00');
  const vb0 = await svg.getAttribute('viewBox');
  const box = (await svg.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 40, { steps: 6 });
  await page.mouse.up();
  expect(await svg.getAttribute('viewBox')).not.toBe(vb0);
  await shot('zoomed');
  const zoomedSpot = page.locator('[data-testid^="vertex-"]').first();
  await zoomedSpot.dispatchEvent('click');
  await expect(page.getByTestId('confirm-bar')).toBeVisible();
  await page.getByTestId('confirm-place').click();
  await expect.poll(built, { timeout: 3000 }).toBe(n0 + 1); // shows at once
  await page.getByTestId('board-fit').click();
  await expect(svg).toHaveAttribute('data-zoom', '1.00');
  await expect(status).toBeVisible();
  // the status line sits directly above the board
  const sb = (await status.boundingBox())!;
  const bb = (await page.getByTestId('board-wrap').boundingBox())!;
  expect(sb.y + sb.height).toBeLessThanOrEqual(bb.y + 2);
  expect(bb.y - (sb.y + sb.height)).toBeLessThan(20);
  await shot('after-place');
  // road, then wait for the computers to play visibly (hourglass shows while they act)
  await page.locator('[data-testid^="edge-"]').first().dispatchEvent('click');
  await page.getByTestId('confirm-place').click();
  for (let i = 0; i < 40 && !seenThinking; i++) {
    if (await page.getByTestId('thinking-icon').isVisible()) seenThinking = true;
    await page.waitForTimeout(100);
  }
  expect(seenThinking, 'the hourglass showed while a computer played').toBe(true);
  await shot('computer-turn');
});
