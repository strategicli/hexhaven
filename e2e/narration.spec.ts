// What-just-happened polish: one roll sets the turn order, computer moves are narrated in two beats
// ("is rolling…", then "rolled 8"), new pieces pulse, card counts pop, prompts use the card pictures.
// Screenshots go to C:\dev\_scratch\hexhaven-narration-shots (or NARRATION_SHOTS).

import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const OUT = process.env.NARRATION_SHOTS ?? 'C:/dev/_scratch/hexhaven-narration-shots';

test('one-roll turn order, narrated computer turns, pulses, pops and card pictures', async ({ page }, info) => {
  mkdirSync(OUT, { recursive: true });
  const shot = (n: string) => page.screenshot({ path: `${OUT}/${info.project.name}-${n}.png` });
  const status = page.getByTestId('status');
  const seen = new Set<string>();
  const taken = new Set<string>();
  const watch = async () => {
    const t = (await status.textContent().catch(() => '')) ?? '';
    seen.add(t.trim());
    const shoot = async (key: string, ok: boolean) => {
      if (ok && !taken.has(key)) (taken.add(key), await shot(key));
    };
    await shoot('narration-doing', / is (rolling|building a settlement|building a road)…/.test(t));
    await shoot('narration-done', /Compu.* rolled \d+/.test(t));
    await shoot('piece-pulse', (await page.getByTestId('fresh-ring').count()) > 0 && / built a /.test(t));
    await shoot('card-pop', (await page.locator('[data-testid^="delta-"]').count()) > 0);
  };

  await page.goto('/');
  await page.getByTestId('player-name').fill('Tester');
  await page.getByTestId('create-game').click();
  for (let i = 0; i < 4; i++) await page.getByTestId('add-bot-medium').click();
  await expect(page.getByTestId('seat-4')).toBeVisible();
  await page.getByTestId('rule-consolation').check();
  await page.getByTestId('start-game').click();

  // ---- one roll each: my button shows once, never again ----
  const set = page.getByTestId('turn-order').getByText('Order of play is set');
  let myRolls = 0;
  for (let i = 0; i < 200 && !(await set.isVisible()); i++) {
    if (await page.getByTestId('order-roll').isVisible()) {
      myRolls++;
      await page.getByTestId('order-roll').click();
    }
    await watch();
    await page.waitForTimeout(150);
  }
  await expect(set).toBeVisible();
  expect(myRolls).toBe(1);
  await shot('turn-order');

  // ---- setup, then play my turns; narrate what the computers do ----
  let consolationShot = false;
  const deadline = Date.now() + 8 * 60_000;
  while (Date.now() < deadline && !(taken.has('narration-done') && taken.has('card-pop') && taken.has('piece-pulse') && (consolationShot || seen.size > 400))) {
    await watch();
    const pick = page.locator('[data-testid="prompt-consolation.pick"]');
    if (await pick.isVisible()) {
      if (!consolationShot) {
        consolationShot = true;
        await expect(pick.locator('img.res-img')).toHaveCount(5); // the same card pictures as the hand, not emoji
        await shot('consolation-icons');
      }
      await pick.getByTestId('pick-0').click();
      continue;
    }
    if (await page.getByTestId('confirm-bar').isVisible()) {
      await page.getByTestId('confirm-place').click();
      continue;
    }
    const st = (await status.textContent()) ?? '';
    if (/Pick a spot|pick a road/i.test(st)) {
      const target = page.locator(/road/i.test(st) ? '[data-testid^="edge-"]' : '[data-testid^="vertex-"]').first();
      if (await target.count()) await target.dispatchEvent('click');
      continue;
    }
    const primary = page.getByTestId('primary-button');
    if ((await primary.isVisible()) && (await primary.isEnabled())) {
      const label = (await primary.textContent()) ?? '';
      await primary.click();
      if (/End turn/.test(label)) await page.getByTestId('end-confirm').click().catch(() => {});
      continue;
    }
    if (await page.getByTestId('discard-confirm').isVisible()) {
      for (const r of ['brick', 'lumber', 'wool', 'grain', 'ore']) {
        const add = page.getByTestId(`discard-add-${r}`);
        while ((await add.isEnabled()) && !(await page.getByTestId('discard-confirm').isEnabled())) await add.click();
      }
      await page.getByTestId('discard-confirm').click();
      continue;
    }
    const hex = page.locator('[data-testid^="hex-"]').first();
    if (/robber/i.test(st) && (await hex.count())) await hex.dispatchEvent('click');
    await page.waitForTimeout(120);
  }
  const lines = [...seen];
  expect(lines.some((t) => / is rolling…/.test(t)), 'saw "is rolling…"').toBe(true);
  expect(lines.some((t) => / rolled \d+/.test(t)), 'saw "rolled N"').toBe(true);
  expect(taken.has('piece-pulse'), 'a new piece pulsed').toBe(true);
  expect(taken.has('card-pop'), 'a card count popped').toBe(true);
  console.log(`[narration] ${info.project.name}: ${lines.filter((t) => / is |rolled|built|ended|offered|traded/.test(t)).slice(0, 40).join(' | ')}`);
});
