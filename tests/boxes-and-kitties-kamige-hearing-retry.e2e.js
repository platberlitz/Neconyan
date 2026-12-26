/* global window */
// A hearing whose code did not download can be asked for again on the spot. WebKit
// remembers a failed file that another file imports, so both files are blocked in turn.
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, goToChoicesPage, openAccount, openWebKitAccount, press } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, closeStageCard, follow, openKamige, phase, playOne, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';

const FILES = ['views/kamige-testimony.js', 'components/present-picker.js'];

/** Lets a file fail until told otherwise. Returns what was refused. */
async function block(page, file) {
    const refused = [];
    const pattern = `**/scripts/boxes-and-kitties/${file}*`;
    const refuse = route => {
        refused.push(route.request().url());
        return route.abort();
    };
    await page.route(pattern, refuse);
    return { refused, allow: () => page.unroute(pattern, refuse) };
}

for (const engine of ['Chromium', 'WebKit']) {
    test(`a hearing that did not download can be tried again in ${engine}`, async ({ app }) => {
        test.setTimeout(480000);
        const phone = true;
        const { page, browser } = engine === 'WebKit' ? await openWebKitAccount(app, { phone }) : await openAccount(app, { phone });
        try {
            let campaign = '';
            page.on('response', response => { campaign = /\/campaigns\/([a-z2-7]{20})\b/.exec(response.url())?.[1] ?? campaign; });
            const at = selector => page.locator(`${ROOT} .bk-page--choices ${selector}`);
            const again = at('.bk-hearing-again');

            /** The place says what went wrong, and its button brings the question without leaving the page. */
            const tryAgain = async blocked => {
                await goToChoicesPage(page, phone);
                await expect(at('.bk-hearing')).toContainText('The hearing could not load.', { timeout: 20000 });
                expect(blocked.refused.length).toBeGreaterThan(0);
                expect((await again.boundingBox()).height).toBeGreaterThanOrEqual(44);
                await press(page, again, phone);
                await expect.poll(() => blocked.refused.length).toBeGreaterThan(1);
                await expect(again).toBeVisible();

                await blocked.allow();
                await page.evaluate(() => { window.bkSamePage = true; });
                await press(page, again, phone);
                await expect(at('.bk-hearing')).toContainText('Who is the twelfth chair for?', { timeout: 20000 });
                await expect(at('.bk-hearing-present')).toBeEnabled();
                expect(await page.evaluate(() => window.bkSamePage)).toBe(true);
            };

            await openKamige(page);
            await beginStory(page, 'Twelve for Supper', phone);
            const first = await block(page, FILES[0]);
            for (let turn = 0; turn < 60 && !await at('.bk-hearing').count(); turn += 1) {
                expect(await phase(page)).not.toBe('awaiting-advance');
                await closeStageCard(page, phone);
                await goToChoicesPage(page, phone);
                await follow(page, () => playOne(page, phone, turn));
                await settled(page);
            }
            await closeStageCard(page, phone);
            await tryAgain(first);

            // A fresh page has none of the files yet, so the second one can be the one that fails.
            const second = await block(page, FILES[1]);
            await page.goto(new URL(`/?neconyanView=kamige-maker&campaign=${campaign}`, page.url()).href);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
            await settled(page);
            await tryAgain(second);
        } finally {
            await browser?.close();
        }
    });
}
