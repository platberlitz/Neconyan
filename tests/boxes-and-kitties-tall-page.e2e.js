/* global document */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, chooseBest, currentTurnNumber, layoutProblems, openAccount, openMode, openStudioTab, press, screenshot, settle, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';

// A story page taller than its panel on a phone (393x852, touch), reached as a player reaches it: the dice result of a
// told turn is tapped open. The row with Previous, Next, Log and Choices stays above the tabs in the four layouts that lay
// the story over the scene, the opened ruling goes on over further pages without scrolling, and a page that fits sits
// right above the row as before.

const STORY = 'Wren stepped along the slick stone pier, heard the harbour bell ring twice, and spotted the chalk cipher beside the mooring ring.';
const LAYOUTS = ['phantom-stage', 'standing-stage', 'pantheon-plaque', 'classic-adv'];

async function pickLayout(page, layout) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), true);
    await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), true);
    await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
    await openStudioTab(page, 'layout', true);
    const target = page.locator(`${ROOT} .bk-studio-target-btn[data-bk-target='phone']`);
    // eslint-disable-next-line playwright/no-conditional-in-test
    if (await target.getAttribute('aria-pressed') !== 'true') await press(page, target, true);
    const card = page.locator(`${ROOT} .bk-studio-preset[data-bk-preset='${layout}']`);
    await card.scrollIntoViewIfNeeded();
    await press(page, card, true);
    await expect(card).toHaveAttribute('aria-pressed', 'true');
    await press(page, page.locator(`${ROOT} .bk-studio-back`), true);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
}

async function toFirstPage(page) {
    const previous = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
    await expect(async () => {
        // eslint-disable-next-line playwright/no-conditional-in-test
        if (!await previous.isDisabled()) await press(page, previous, true);
        await expect(previous).toBeDisabled({ timeout: 500 });
    }).toPass({ timeout: 20000 });
    await settle(page);
}

const measure = page => page.evaluate(() => {
    const box = selector => document.querySelector(`#bk-root ${selector}`).getBoundingClientRect();
    const active = document.querySelector('#bk-root .bk-story-pager .bk-page[data-bk-active=\'true\']');
    const bar = box('.bk-story-pager .bk-pager-bar');
    return {
        rowPastTabs: Math.max(0, Math.round(bar.bottom - box('.bk-tabs').top)),
        gapAboveRow: Math.round(bar.top - active.lastElementChild.getBoundingClientRect().bottom),
        scrolls: active.scrollHeight > active.clientHeight + 1,
    };
});

test('the row under a tall story page stays clear of the tabs on a phone', async ({ app }, info) => {
    test.setTimeout(300000);
    const { page } = await openAccount(app, { phone: true, activeConnection: true });
    app.provider.mode.reply = () => ({ choices: [{ message: { role: 'assistant', content: STORY } }] });
    await openMode(page);
    await beginCampaign(page, { phone: true });
    const before = await currentTurnNumber(page);
    await chooseBest(page, true);
    await expect.poll(() => currentTurnNumber(page), { timeout: 60000 }).toBeGreaterThan(before);
    await waitForChoices(page);
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', 'phantom-stage');
    for (const layout of LAYOUTS) {
        // The first is the phone's own default; the others are picked in Table Studio.
        // eslint-disable-next-line playwright/no-conditional-in-test
        if (layout !== LAYOUTS[0]) await pickLayout(page, layout);
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', layout);
        await toFirstPage(page);
        const strip = page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active='true'] details.bk-roll-strip`);
        const summary = strip.locator(':scope > summary');
        // eslint-disable-next-line playwright/no-conditional-in-test
        if (await strip.evaluate(node => node.open)) await press(page, summary, true);
        await expect(strip).toHaveJSProperty('open', false);
        await settle(page);
        const short = await measure(page);
        expect(short, `${layout}, closed`).toEqual({ rowPastTabs: 0, gapAboveRow: 5, scrolls: false });
        const closedPages = await page.locator(`${ROOT} .bk-story-pager .bk-page`).count();
        await screenshot(page, info, `after-phone-short-page-${layout}`);
        await press(page, summary, true);
        await expect(strip).toHaveJSProperty('open', true);
        await settle(page);
        await screenshot(page, info, `after-phone-tall-page-${layout}`);
        const tall = await measure(page);
        expect(tall, `${layout}, open`).toMatchObject({ rowPastTabs: 0, scrolls: false });
        expect(tall.gapAboveRow, `${layout}, opened page clear of row`).toBeGreaterThanOrEqual(0);
        expect(await layoutProblems(page), layout).toEqual([]);
        const pages = page.locator(`${ROOT} .bk-story-pager .bk-page`);
        const openedPages = await pages.count();
        expect(openedPages, `${layout}, opened ruling goes on over further pages`).toBeGreaterThan(closedPages);
        const activeIndex = () => pages.evaluateAll(nodes => nodes.findIndex(node => node.dataset.bkActive === 'true'));
        expect(await activeIndex(), `${layout}, opens on the first page`).toBe(0);
        const lastRuling = page.locator(`${ROOT} .bk-story-pager .bk-ruling, ${ROOT} .bk-story-pager .bk-ruling-more`).last();
        const lastRulingPage = await lastRuling.evaluate(node => [...node.closest('.bk-story-pager').querySelectorAll('.bk-page')].indexOf(node.closest('.bk-page')));
        const lastText = await lastRuling.evaluate(node => node.innerText.trim().split(/\n+/).map(line => line.trim()).filter(Boolean).at(-1));
        expect(lastText.length, `${layout}, last ruling text is known`).toBeGreaterThan(0);
        expect(lastRulingPage, `${layout}, last ruling page is in the pager`).toBeGreaterThanOrEqual(0);
        const next = page.locator(`${ROOT} .bk-story-pager .bk-pager-next`);
        const prev = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
        let lastGap = null;
        for (let index = 0; index < openedPages; index += 1) {
            expect(await activeIndex(), `${layout}, page ${index + 1} of ${openedPages}`).toBe(index);
            const current = await measure(page);
            expect(current, `${layout}, page ${index + 1}`).toMatchObject({ rowPastTabs: 0, scrolls: false });
            expect(current.gapAboveRow, `${layout}, page ${index + 1} clear of row`).toBeGreaterThanOrEqual(0);
            expect(await layoutProblems(page), `${layout}, page ${index + 1}`).toEqual([]);
            // eslint-disable-next-line playwright/no-conditional-in-test
            if (index === lastRulingPage) {
                await expect(lastRuling, `${layout}, actual last ruling text is visible`).toBeVisible();
                await expect(page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active='true']`), `${layout}, last ruling text is on the page being read`).toContainText(lastText);
                expect(current.gapAboveRow, `${layout}, last ruling page sits tight above the row`).toBeLessThanOrEqual(short.gapAboveRow + 1);
                lastGap = current.gapAboveRow;
            }
            // eslint-disable-next-line playwright/no-conditional-in-test
            if (index < openedPages - 1) {
                await expect(next, `${layout}, Next before the last page`).toBeEnabled();
                await press(page, next, true);
                await settle(page);
                expect(await activeIndex(), `${layout}, Next moves forward one page`).toBe(index + 1);
            }
        }
        expect(lastGap, `${layout}, last ruling page was read`).not.toBeNull();
        expect(await activeIndex(), `${layout}, last page is open`).toBe(openedPages - 1);
        await expect(next, `${layout}, no page after the last`).toBeDisabled();
        await expect(prev).toBeEnabled();
        await toFirstPage(page);
    }
});
