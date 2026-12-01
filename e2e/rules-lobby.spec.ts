// Lobby rule-set toggles: the host switches rule sets on and can still add computer players
// (they play every rule set). Also the computer speed list and the "Computers offer you trades"
// option. Screenshots go to test-results-shots/<project>/.

import { expect, test } from '@playwright/test';

test('host switches rule sets on in the lobby and can still add computer players', async ({ page }, info) => {
  const shots = `test-results-shots/${info.project.name}`;
  await page.goto('/');
  await page.getByTestId('player-name').fill('Host');
  await page.getByTestId('create-game').click();
  await expect(page.getByTestId('room-rules')).toBeVisible();
  await expect(page.getByTestId('add-bot')).toBeVisible();
  await page.getByTestId('rule-sea').check();
  await expect(page.getByTestId('option-sea.fog')).toBeVisible();
  await page.getByTestId('rule-consolation').check();
  await expect(page.getByTestId('rule-consolation')).toBeChecked();
  await expect(page.getByTestId('rule-sea')).toBeChecked();
  await expect(page.getByTestId('add-bot')).toBeVisible(); // computers play rule-set games too
  await page.getByTestId('add-bot-hard').click();
  await expect(page.getByTestId('rule-sea')).toBeEnabled(); // and rule sets stay switchable with computers seated
  await page.getByTestId('rule-consolation').uncheck();
  await expect(page.getByTestId('rule-consolation')).not.toBeChecked();
  await page.waitForTimeout(300); // let the last toggle paint before the picture
  await page.screenshot({ path: `${shots}/lobby-rules.png`, fullPage: true });
  await page.getByTestId('rule-sea').uncheck();
  await expect(page.getByTestId('add-bot')).toBeVisible();
});

test('computer speed has five settings and trade offers from computers can be switched off', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('player-name').fill('Host');
  await page.getByTestId('create-game').click();
  await expect(page.getByTestId('room-rules')).toBeVisible();
  const speed = page.getByTestId('rule-botSpeed');
  await expect(speed.locator('option')).toHaveText(['Slowest', 'Slow', 'Normal', 'Fast', 'Instant']);
  await expect(speed).toHaveValue('normal');
  await speed.selectOption('slowest');
  await expect(speed).toHaveValue('slowest');
  const offers = page.getByTestId('rule-botOffers');
  await expect(offers).toBeChecked(); // on by default
  await offers.uncheck();
  await expect(offers).not.toBeChecked();
  await page.reload();
  await expect(page.getByTestId('rule-botOffers')).not.toBeChecked(); // saved with the room
  await expect(page.getByTestId('rule-botSpeed')).toHaveValue('slowest');
});
