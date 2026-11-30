// Lobby rule-set toggles: the host switches a rule set on, the add-computer box hides,
// and a computer player can't be added. Screenshots go to test-results-shots/<project>/.

import { expect, test } from '@playwright/test';

test('host switches rule sets on in the lobby; computer players hide', async ({ page }, info) => {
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
  await expect(page.getByTestId('add-bot')).toHaveCount(0);
  await page.waitForTimeout(300); // let the last toggle paint before the picture
  await page.screenshot({ path: `${shots}/lobby-rules.png`, fullPage: true });
  await page.getByTestId('rule-sea').uncheck();
  await page.getByTestId('rule-consolation').uncheck();
  await expect(page.getByTestId('add-bot')).toBeVisible();
});
