/* global document, getComputedStyle, innerHeight, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, layoutProblems, openMode, openWebKitAccount, press, screenshot } from './boxes-and-kitties-e2e-helpers.js';
import { IPHONE_SAFARI_CONTEXT, applyIOSOnlyCss, installIPhoneSafari } from './ios-safari-emulation.js';

// The Campaign Builder on a phone (plan 4.3 and 4.6): the bottom bar sits above the home indicator
// and leaves while a field has the keyboard, the tab rail pans sideways without moving the page,
// every target is at least 44 px and nothing overflows. Chromium runs with the iPhone Safari
// emulation; one pass runs in real Linux WebKit. Both are inferred for a real iPhone, not measured on one.

test.describe.configure({ mode: 'serial' });

const GALLERY = `${ROOT} .bk-scn-gallery`;
const BUILDER = `${ROOT} .bk-bld`;

async function startBuild(page) {
    await press(page, page.locator(`${ROOT} .bk-new-game`), true);
    await press(page, page.locator(`${GALLERY} [data-bk-scn-tab='mine']`), true);
    await press(page, page.locator(`${GALLERY} .bk-scn-build`), true);
    await expect(page.locator(BUILDER)).toBeVisible();
    await page.locator(`${BUILDER} [data-bk-bld-field='brief']`).fill('A lighthouse keeper who smuggles light.');
    await expect(page.locator(`${BUILDER} .bk-bld-save`)).toHaveText('Saved', { timeout: 15000 });
    await page.locator(`${BUILDER} [data-bk-bld-field='brief']`).blur();
}

async function openTab(page, id) {
    await press(page, page.locator(`${BUILDER} .bk-bld-tab[data-bk-bld-tab='${id}']`), true);
    await expect(page.locator(`${BUILDER} .bk-bld-panel`)).toHaveAttribute('data-bk-bld-tab', id);
    await expect(page.locator(`${BUILDER} .bk-bld-panel > *`)).toHaveCount(1);
}

async function openCard(page, id) {
    const opener = page.locator(`${BUILDER} [data-bk-bld-card='${id}'] .bk-bld-open`);
    await press(page, opener, true);
    await expect(opener).toHaveAttribute('aria-expanded', 'true');
    // Opening a part focuses its first field; close the keyboard so the bar is measured too.
    await page.evaluate(() => document.activeElement?.blur());
}

test('Campaign Builder on a phone with the iPhone Safari emulation', async ({ app }, info) => {
    test.setTimeout(240000);
    const account = await app.account({
        phone: true,
        seedConversation: false,
        contextOptions: IPHONE_SAFARI_CONTEXT,
        configureSettings: saved => { saved.oai_settings = { ...(saved.oai_settings || {}), custom_url: '', custom_model: '' }; },
    });
    await installIPhoneSafari(account.context, { standalone: true });
    const page = await account.open({ workspace: false, timeout: 30000 });
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
    await applyIOSOnlyCss(page);
    await openMode(page);
    await applyIOSOnlyCss(page);
    await startBuild(page);

    // The bar holds the bottom of the screen and pads itself above the home indicator.
    const bar = page.locator(`${BUILDER} .bk-bld-bar`);
    await expect(bar).toBeVisible();
    const placed = await bar.evaluate(node => ({ bottom: node.getBoundingClientRect().bottom, height: innerHeight, position: getComputedStyle(node).position }));
    expect(placed.position).toBe('sticky');
    expect(Math.abs(placed.bottom - placed.height)).toBeLessThanOrEqual(1);
    const safeArea = await page.evaluate(() => [...document.styleSheets].filter(sheet => sheet.ownerNode?.id === 'bk-builder-stylesheet')
        .flatMap(sheet => [...sheet.cssRules]).some(rule => rule.selectorText === '#bk-root .bk-bld-bar' && /env\(safe-area-inset-bottom/.test(rule.cssText)));
    expect(safeArea).toBe(true);
    expect(await layoutProblems(page)).toEqual([]);
    await screenshot(page, info, 'after-phone-ios-builder-brief');

    // A field with the keyboard up keeps the whole screen: the bar steps aside until it closes.
    await press(page, page.locator(`${BUILDER} [data-bk-bld-field='brief']`), true);
    await expect(bar).toBeHidden();
    await page.locator(`${BUILDER} [data-bk-bld-field='brief']`).blur();
    await expect(bar).toBeVisible();

    // The tab rail pans sideways under a finger and the page stays where it is.
    const rail = page.locator(`${BUILDER} .bk-bld-tabs`);
    expect(await rail.evaluate(node => getComputedStyle(node).touchAction)).toBe('pan-x');
    expect(await rail.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
    const before = await page.evaluate(() => ({ root: document.querySelector('#bk-root').scrollTop, doc: document.scrollingElement.scrollTop }));
    const box = await rail.boundingBox();
    await page.evaluate(() => {
        window.bkRailCancelled = 0;
        window.addEventListener('touchmove', event => { if (event.defaultPrevented) window.bkRailCancelled += 1; });
    });
    const client = await page.context().newCDPSession(page);
    const y = box.y + box.height / 2;
    const point = x => ({ x, y, radiusX: 1, radiusY: 1, force: 1 });
    const start = box.x + box.width - 30;
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(start)] });
    for (let step = 1; step <= 16; step += 1) {
        await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(start - step * 15)] });
        await page.evaluate(() => new Promise(resolve => window.requestAnimationFrame(resolve)));
    }
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    expect(await page.evaluate(() => window.bkRailCancelled)).toBe(0);
    await expect.poll(() => rail.evaluate(node => node.scrollLeft)).toBeGreaterThan(40);
    const after = await page.evaluate(() => ({ root: document.querySelector('#bk-root').scrollTop, doc: document.scrollingElement.scrollTop }));
    expect(after).toEqual(before);
    await screenshot(page, info, 'after-phone-ios-builder-rail');

    // Every part tab keeps 44 px targets and no sideways overflow with an editor open.
    for (const [tab, card] of [['premise', 'premise'], ['world', 'places'], ['story', 'chapters'], ['story', 'encounters'], ['party', 'keepsakes'], ['party', 'table']]) {
        await openTab(page, tab);
        await openCard(page, card);
        expect({ tab, card, problems: await layoutProblems(page) }).toEqual({ tab, card, problems: [] });
    }
    await page.locator(`${BUILDER} [data-bk-bld-card='table']`).evaluate(node => node.scrollIntoView({ block: 'start' }));
    await screenshot(page, info, 'after-phone-ios-builder-table');
    await openTab(page, 'story');
    await openCard(page, 'encounters');
    await press(page, page.locator(`${BUILDER} [data-bk-bld-list='encounters'] .bk-bld-add`), true);
    await page.locator(`${BUILDER} [data-bk-bld-list='encounters'] .bk-bld-item`).first().evaluate(node => node.scrollIntoView({ block: 'center' }));
    expect(await layoutProblems(page)).toEqual([]);
    await screenshot(page, info, 'after-phone-ios-builder-encounters');
});

test('Campaign Builder on a phone in real Linux WebKit', async ({ app }, info) => {
    test.setTimeout(240000);
    const { browser, page } = await openWebKitAccount(app, { phone: true });
    try {
        await startBuild(page);
        await applyIOSOnlyCss(page);
        expect(await page.locator(`${BUILDER} .bk-bld-tabs`).evaluate(node => getComputedStyle(node).touchAction)).toBe('pan-x');
        await expect(page.locator(`${BUILDER} .bk-bld-bar`)).toBeVisible();
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, 'after-webkit-phone-builder-brief');
        await openTab(page, 'world');
        await openCard(page, 'places');
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, 'after-webkit-phone-builder-places');
    } finally {
        await browser.close();
    }
});
