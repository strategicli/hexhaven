// Advanced rules in the lobby: closed by default, steppers change a number (marked as changed),
// only the rule sets that are on show their numbers, and "Reset to standard" puts it all back.
// Screenshots go to C:\dev\_scratch\hexhaven-advanced-shots\ (or ADV_SHOTS).

import { expect, test } from '@playwright/test';

const SHOTS = process.env.ADV_SHOTS ?? 'C:/dev/_scratch/hexhaven-advanced-shots';

test('host changes advanced numbers in the lobby and resets them', async ({ page }, info) => {
  await page.goto('/');
  await page.getByTestId('player-name').fill('Host');
  await page.getByTestId('create-game').click();
  const panel = page.getByTestId('advanced-rules');
  await expect(panel).toBeVisible();
  await expect(panel).not.toHaveAttribute('open', '');
  await panel.locator('summary').click();
  await expect(panel).toHaveAttribute('open', '');

  // Twenty victory point cards: type it in, the row lights up as changed.
  const vp = page.getByTestId('adv-base.devVp');
  await expect(vp).toHaveAttribute('data-changed', '0');
  await vp.getByRole('spinbutton').fill('20');
  await vp.getByRole('spinbutton').blur();
  await expect(vp).toHaveAttribute('data-changed', '1');
  await expect(page.getByTestId('adv-count')).toHaveText('1 changed');

  // Steppers are finger sized.
  const plus = vp.getByRole('button', { name: /More/ });
  const box = (await plus.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
  await plus.click();
  await expect(vp.getByRole('spinbutton')).toHaveValue('21');

  // A rule set's numbers show only while that rule set is on.
  await expect(page.getByTestId('adv-module-knights')).toHaveCount(0);
  await page.getByTestId('rule-knights').check();
  await expect(page.getByTestId('adv-module-knights')).toBeVisible();
  await page.getByTestId('adv-knights.raiderAt').getByRole('button', { name: /Less/ }).click();
  await expect(page.getByTestId('adv-knights.raiderAt')).toHaveAttribute('data-changed', '1');

  // Costs are numbers too.
  await page.getByTestId('adv-base.cost.road.brick').getByRole('button', { name: /More/ }).click();
  await page.waitForTimeout(400);
  await page.getByTestId("adv-base.devVp").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/advanced-${info.project.name}.png` });

  // Reset to standard clears every changed number.
  await page.getByTestId('adv-reset').click();
  await expect(page.getByTestId('adv-count')).toHaveCount(0);
  await expect(vp).toHaveAttribute('data-changed', '0');
  await expect(page.getByTestId('adv-knights.raiderAt')).toHaveAttribute('data-changed', '0');
});

test('an out-of-range number typed by hand is held at the limit', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('player-name').fill('Host');
  await page.getByTestId('create-game').click();
  await page.getByTestId('advanced-rules').locator('summary').click();
  const vp = page.getByTestId('adv-base.devVp');
  await vp.getByRole('spinbutton').fill('500');
  await vp.getByRole('spinbutton').blur();
  await expect(vp.getByRole('spinbutton')).toHaveValue('60');
});
