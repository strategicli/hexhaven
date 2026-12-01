import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const RES = ['brick', 'lumber', 'wool', 'grain', 'ore'];
const HANG_MS = 60_000;

interface Snap {
  ids: string[];
  status: string;
  primary: { text: string; disabled: boolean } | null;
  hand: Record<string, number>;
  enabled: string[]; // data-testids of enabled buttons
  sig: string;
}

const snap = (page: Page): Promise<Snap> =>
  page.evaluate(() => {
    const t = (id: string) => document.querySelector(`[data-testid="${id}"]`);
    const ids = [...document.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid')!);
    const p = t('primary-button') as HTMLButtonElement | null;
    const hand: Record<string, number> = {};
    for (const r of ['brick', 'lumber', 'wool', 'grain', 'ore']) hand[r] = Number(t(`hand-${r}`)?.querySelector('b')?.textContent ?? 0);
    const enabled = [...document.querySelectorAll('button[data-testid]')].filter((b) => !(b as HTMLButtonElement).disabled).map((b) => b.getAttribute('data-testid')!);
    const status = t('status')?.textContent ?? '';
    const players = t('players')?.textContent ?? '';
    return { ids, status, primary: p ? { text: p.textContent!.trim(), disabled: p.disabled } : null, hand, enabled, sig: status + '|' + players + '|' + (p?.textContent ?? '') };
  });

test('one human plus three Hard bots, played through the UI to a winner', async ({ page }, info) => {
  const shots = `test-results-shots/${info.project.name}`;
  mkdirSync(shots, { recursive: true });
  const shot = (name: string) => page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
  const taken = new Set<string>();
  const once = async (name: string) => {
    if (taken.has(name)) return;
    taken.add(name);
    await shot(name);
  };

  // ---- lobby ----
  await page.goto('/');
  await page.getByTestId('player-name').fill('Tester');
  await page.getByTestId('create-game').click();
  for (let i = 0; i < 3; i++) {
    await page.getByTestId('add-bot-hard').click();
    await expect(page.getByTestId(`seat-${i + 1}`)).toBeVisible();
  }
  await page.getByTestId('start-game').click();
  await expect(page.getByTestId('status')).toBeVisible();
  // number discs can be switched off and back on
  await page.getByTestId('toggle-discs').click();
  await expect(page.getByTestId('toggle-discs')).toHaveAttribute('aria-pressed', 'false');
  await shot('no-discs');
  await page.getByTestId('toggle-discs').click();
  await expect(page.getByTestId('toggle-discs')).toHaveAttribute('aria-pressed', 'true');

  const click = (id: string) => page.getByTestId(id).first().click({ timeout: 5000 });
  const tap = (id: string) => page.getByTestId(id).first().dispatchEvent('click'); // SVG board spots
  const firstId = async (s: Snap, prefix: string) => s.ids.find((i) => i.startsWith(prefix));

  let forced = false;
  let acted = false;
  let bankTrades = 0;
  let offerSent = false;
  let lastSig = '';
  let lastChange = Date.now();

  // Build one thing if its button is enabled. Returns true if something was built.
  const build = async (kind: string): Promise<boolean> => {
    const s = await snap(page);
    if (!s.enabled.includes(`build-${kind}`)) return false;
    await click('tab-build');
    await click(`build-${kind}`);
    if (kind === 'devCard') {
      await click('confirm-place');
      await page.waitForTimeout(800);
      return true;
    }
    const prefix = kind === 'road' ? 'edge-' : 'vertex-';
    await expect.poll(async () => (await snap(page)).ids.some((i) => i.startsWith(prefix)), { timeout: 5000 }).toBe(true);
    const id = (await firstId(await snap(page), prefix))!;
    await tap(id);
    await click('confirm-place'); // houses, cities and roads wait for a Confirm
    await expect.poll(async () => (await snap(page)).ids.some((i) => i.startsWith(prefix)), { timeout: 10_000 }).toBe(false);
    return true;
  };

  const bankTrade = async (): Promise<boolean> => {
    const s = await snap(page);
    const give = RES.find((r) => s.enabled.includes(`bank-give-${r}`));
    if (!give) return false;
    await click(`bank-give-${give}`);
    const get = RES.find((r) => r !== give && (s.hand[r] ?? 0) === 0) ?? RES.find((r) => r !== give)!;
    await click(`bank-get-${get}`);
    await page.waitForTimeout(500);
    return true;
  };

  const playerOffer = async () => {
    const s = await snap(page);
    const give = RES.reduce((a, b) => (s.hand[b] > s.hand[a] ? b : a));
    if (s.hand[give] < 1) return;
    const want = RES.find((r) => r !== give && s.hand[r] === 0) ?? RES.find((r) => r !== give)!;
    await click('trade-give-' + give);
    await click('trade-want-' + want);
    await click('trade-to-everyone');
    await click('trade-send');
    offerSent = true;
    // let the bots answer, then show the result
    await expect
      .poll(async () => (await snap(page)).ids.some((i) => i.startsWith('offer-confirm-') || i.startsWith('offer-chip-')), { timeout: 15_000 })
      .toBe(true)
      .catch(() => {});
    await page.waitForTimeout(1500);
    const offers = page.getByTestId('offers');
    console.log('offers visible after send:', await offers.count());
    if (await offers.count()) await offers.first().scrollIntoViewIfNeeded();
    await once('trade');
    const s2 = await snap(page);
    const confirm = s2.ids.find((i) => i.startsWith('offer-confirm-'));
    if (confirm) await click(confirm);
    else {
      const cancel = s2.ids.find((i) => i.startsWith('offer-cancel-'));
      if (cancel) await click(cancel);
    }
    await page.waitForTimeout(500);
  };

  const myTurnActions = async () => {
    for (let i = 0; i < 6; i++) if (!(await build('city'))) break;
    for (let i = 0; i < 6; i++) if (!(await build('settlement'))) break;
    if (await build('devCard')) {
      await build('devCard');
      await click('tab-cards');
      await once('cards');
    }
    if (bankTrades < 3) {
      await click('tab-trade');
      if (await bankTrade()) bankTrades++;
    }
    if (!offerSent) await playerOffer();
    for (let i = 0; i < 3; i++) if (!(await build('road'))) break;
  };

  // ---- play ----
  const deadline = Date.now() + 14 * 60_000;
  while (Date.now() < deadline) {
    if (await page.getByTestId('win-screen').isVisible()) break;
    let s: Snap;
    try {
      s = await snap(page);
    } catch {
      await page.waitForTimeout(300);
      continue;
    }
    if (s.sig !== lastSig) {
      lastSig = s.sig;
      lastChange = Date.now();
    } else if (Date.now() - lastChange > HANG_MS) {
      await shot('hang');
      throw new Error(`Game stuck for ${HANG_MS / 1000}s. Status: "${s.status}"`);
    }

    try {
      const has = (p: string) => s.ids.some((i) => i.startsWith(p));
      if (has('confirm-place')) {
        await click('confirm-place');
      } else if (has('order-roll')) {
        await once('turn-order');
        await click('order-roll');
        await page.waitForTimeout(500);
      } else if (has('prompt-discard')) {
                for (let g = 0; g < 20 && !(await page.getByTestId('discard-confirm').isEnabled()); g++) {
          const cur = await snap(page);
          const r = RES.filter((x) => cur.enabled.includes(`discard-add-${x}`)).sort((a, b) => cur.hand[b] - cur.hand[a])[0];
          if (!r) break;
          await click(`discard-add-${r}`);
        }
        await click('discard-confirm');
      } else if (has('prompt-robber') && has('hex-')) {
        await once('robber');
        await tap((await firstId(s, 'hex-'))!);
      } else if (has('prompt-steal')) {
        await click((await firstId(s, 'steal-'))!);
      } else if (has('prompt-roads') && has('edge-')) {
        await tap((await firstId(s, 'edge-'))!);
      } else if (has('vertex-') || has('edge-')) {
        // setup placement (or a leftover build mode)
        await once('setup');
        const v = await firstId(s, 'vertex-');
        await tap(v ?? (await firstId(s, 'edge-'))!);
      } else if (has('offer-accept-') || has('offer-decline-')) {
        const acc = s.enabled.find((i) => i.startsWith('offer-accept-'));
        const dec = s.enabled.find((i) => i.startsWith('offer-decline-'));
        if (acc && Math.random() < 0.5) await click(acc);
        else if (dec) await click(dec);
        await page.waitForTimeout(400);
      } else if (has('end-confirm')) {
        await click('end-confirm'); // the "End your turn?" bar is open (a click above may have been interrupted)
        await page.waitForTimeout(300);
      } else if (s.primary && !s.primary.disabled && s.primary.text.includes('Roll')) {
        acted = false;
        if (!forced) {
          // force one 7 so the human gets the robber prompt (admin seat token from localStorage)
          forced = true;
          const r = await page.evaluate(async () => {
            const code = location.pathname.split('/').pop()!;
            const token = localStorage.getItem(`hh:token:${code}`);
            const res = await fetch(`/api/rooms/${code}/command`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-seat-token': token! },
              body: JSON.stringify({ command: { type: 'admin.forceDice', dice: [3, 4] } }),
            });
            return res.status;
          });
          console.log(`forceDice -> HTTP ${r}`);
        }
        await click('primary-button');
      } else if (s.primary && !s.primary.disabled && s.primary.text.includes('End')) {
        if (!acted) {
          acted = true;
          await myTurnActions();
        }
        await click('primary-button');
        await click('end-confirm'); // ending the turn asks "Yes, end turn?"
        await page.waitForTimeout(300);
      } else {
        await page.waitForTimeout(300);
      }
    } catch (e) {
      console.log('step retry:', (e as Error).message.split('\n').slice(0, 14).join(' / '));
      await page.waitForTimeout(300);
    }
  }

  await expect(page.getByTestId('win-screen')).toBeVisible({ timeout: 5000 });
  await shot('win');
  const title = await page.getByTestId('win-title').textContent();
  console.log(`[${info.project.name}] WINNER: ${title}`);
  info.annotations.push({ type: 'winner', description: title ?? '' });
  for (const n of ['setup', 'trade', 'robber', 'win', 'turn-order']) expect(taken.has(n) || n === 'win', `${n} screenshot`).toBe(true);
});
