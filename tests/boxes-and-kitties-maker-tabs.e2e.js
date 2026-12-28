/* global Node, document, getComputedStyle, requestAnimationFrame */
import path from 'node:path';
import { expect } from '@playwright/test';
import { createBuild } from '../src/boxes-and-kitties/builder/commands.js';
import { bundledKamige } from '../src/boxes-and-kitties/scenarios.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { BUILDER, buildFile, importBuild, openBuild, openTab } from './boxes-and-kitties-builder-e2e-fixture.js';
import { openAccount, openMode } from './boxes-and-kitties-e2e-helpers.js';
import { openKamige } from './boxes-and-kitties-kamige-e2e-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';

// The Maker's tabs stay at the top while its page scrolls. Moving through a page with the keyboard, back or forth,
// never leaves the focused control under them, and a press never makes the page jump.

const TITLE = 'Under the tabs';
const TABS = {
    campaign: ['brief', 'questions', 'premise', 'world', 'cast', 'story', 'opening', 'party'],
    kamige: ['brief', 'questions', 'premise', 'world', 'cast', 'scenes', 'puzzles', 'routes', 'story', 'opening', 'party'],
};

/** What has the focus once the page has come to rest, and how much of its start the tabs cover. */
const focused = page => page.evaluate(async () => {
    await new Promise(done => setTimeout(done, 120));
    const at = document.activeElement;
    const tabs = document.querySelector('#bk-root .bk-bld-tabs');
    if (!at.closest('#bk-root .bk-bld') || tabs.contains(at) || !(tabs.compareDocumentPosition(at) & Node.DOCUMENT_POSITION_FOLLOWING)) return null;
    const [bar, box] = [tabs.getBoundingClientRect(), at.getBoundingClientRect()];
    return { name: (at.getAttribute('aria-label') || at.textContent.trim() || at.id || at.className).slice(0, 40), covered: Math.round(bar.bottom - box.top) };
});

async function walk(page, key, problems, where) {
    let steps = 0;
    for (; steps < 200; steps++) {
        await page.keyboard.press(key);
        const at = await focused(page);
        if (!at) break;
        if (at.covered > 1) problems.push(`${where}, ${key}: ${at.name}, ${at.covered} px under the tabs`);
    }
    return steps;
}

for (const kind of ['campaign', 'kamige']) {
    for (const phone of [true, false]) {
        test(`the Maker's tabs cover nothing the keyboard reaches: ${kind}, ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
            test.setTimeout(270000);
            const { page } = await openAccount(app, { phone });
            if (kind === 'kamige') {
                const { id } = bundledKamige().entries['twelve-for-supper'].scenario;
                await createBuild(featureRoot(path.join(app.dataRoot, 'default-user')), { kind, scenarioId: id, sealed: false, title: TITLE });
            }
            await (kind === 'kamige' ? openKamige : openMode)(page);
            if (kind === 'campaign') await importBuild(page, buildFile(TITLE, { complete: true }));
            await openBuild(page, TITLE, phone);
            await page.setViewportSize(phone ? { width: 393, height: 660 } : { width: 1280, height: 600 });
            const problems = [];
            let steps = 0;
            for (const tab of TABS[kind]) {
                await openTab(page, tab, phone);
                await page.locator(BUILDER).evaluate(node => {
                    const controls = [...node.querySelectorAll('button, input, select, textarea, summary, a[href]')];
                    controls.filter(control => control.getClientRects().length && !control.disabled).at(-1).focus();
                });
                steps += await walk(page, 'Shift+Tab', problems, tab);
                steps += await walk(page, 'Tab', problems, tab);
            }
            expect(problems).toEqual([]);
            expect(steps).toBeGreaterThan(TABS[kind].length * 4);

            // Pressed where it shows below the tabs, a field half under them stays where it is.
            await openTab(page, 'brief', phone);
            const field = page.locator(`${BUILDER} .bk-bld-panel textarea:visible`).last();
            const place = await field.evaluate(async node => {
                const bar = document.querySelector('#bk-root .bk-bld-tabs').getBoundingClientRect().bottom;
                let scroller = node.parentElement;
                while (scroller.scrollHeight <= scroller.clientHeight || getComputedStyle(scroller).overflowY === 'visible') scroller = scroller.parentElement;
                scroller.scrollTop += node.getBoundingClientRect().top - bar + 20;
                await new Promise(requestAnimationFrame);
                const box = node.getBoundingClientRect();
                return { x: box.left + box.width / 2, y: (bar + box.bottom) / 2, top: box.top, covered: bar - box.top };
            });
            expect(place.covered).toBeGreaterThan(10);
            await (phone ? page.touchscreen.tap(place.x, place.y) : page.mouse.click(place.x, place.y));
            await expect(field).toBeFocused();
            await focused(page);
            expect(Math.abs(await field.evaluate(node => node.getBoundingClientRect().top) - place.top)).toBeLessThanOrEqual(1);
        });
    }
}
