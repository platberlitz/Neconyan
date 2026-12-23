/* global getComputedStyle, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, openAccount, openMode, openWebKitAccount, settle, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';

// A player reading a story page that scrolls keeps their place, and the page under their finger, when a piece of the
// table arrives late. The roll card is held back and let in by hand, so the order is the same on every run.

const ACTIVE = `${ROOT} .bk-story-pager .bk-page[data-bk-active='true']`;
const LATE = /components\/roll-card\.js/;
const TEXT = 'The lighthouse at Saltmere has been dark for nine nights. Tonight it is lit, and nobody is inside. ';

for (const [device, engine] of [['phone', 'chromium'], ['desktop', 'chromium'], ['phone', 'webkit']]) {
    test(`a story page being read stays put when the roll card arrives late on ${device} in ${engine}`, async ({ app }) => {
        test.setTimeout(240000);
        const phone = device === 'phone';
        let browser = null;
        let page;
        if (engine === 'webkit') ({ browser, page } = await openWebKitAccount(app, { phone }));
        else {
            ({ page } = await openAccount(app, { phone }));
            await openMode(page);
        }
        try {
            await beginCampaign(page, { phone });
            const id = await page.evaluate(async () => (await (await fetch('/api/boxes-and-kitties/overview')).json()).active[0].id);
            // A small window and an opening long enough to scroll in it. The stream is cut so that only this view is drawn.
            await page.setViewportSize(phone ? { width: 393, height: 480 } : { width: 1280, height: 600 });
            await page.route(/\/campaigns\/[^/]+\/(stream|events)/, route => route.abort());
            await page.route(new RegExp(`/api/boxes-and-kitties/campaigns/${id}$`), async route => {
                const response = await route.fetch();
                const view = await response.json();
                if (view.state?.opening) {
                    view.state.opening.lines = [];
                    view.state.opening.text = TEXT.repeat(phone ? 2 : 14).trim();
                    view.state.opening.shortfall = { words: 40, targetWords: 220, exchanges: 0, minExchanges: 2 };
                }
                await route.fulfill({ response, json: view });
            });
            let release;
            let asked = false;
            const gate = new Promise(resolve => { release = resolve; });
            await page.route(LATE, async route => {
                asked = true;
                await gate;
                await route.continue();
            });
            await page.goto(`/boxes-and-kitties?campaign=${id}`, { timeout: 60000 });
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
            await waitForChoices(page);
            await expect.poll(() => asked).toBe(true);
            await page.waitForTimeout(2500);

            const read = () => page.locator(ACTIVE).evaluate(node => ({
                top: Math.round(node.scrollTop), room: node.scrollHeight - node.clientHeight, overflow: getComputedStyle(node).overflowY,
                same: node === window.bkReading, text: node.textContent.slice(0, 40),
            }));
            await page.locator(ACTIVE).evaluate(node => {
                window.bkReading = node;
                node.scrollTop = Math.min(120, node.scrollHeight - node.clientHeight);
            });
            const before = await read();
            expect(before.top, 'the page scrolls').toBeGreaterThan(10);

            const arrived = page.waitForResponse(response => LATE.test(response.url()));
            release();
            await arrived;
            await page.waitForTimeout(1500);
            await settle(page);
            const after = await read();
            if (process.env.BK_FIT_LOG) console.log(device, engine, JSON.stringify({ before, after }));
            expect.soft(after.top, 'the place in the story').toBe(before.top);
            expect(after, 'the page being read').toEqual(before);
        } finally {
            await browser?.close();
        }
    });
}
