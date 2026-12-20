/* global document, innerHeight, innerWidth, window */
import path from 'node:path';
import fs from 'node:fs';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, contrastProblems, goToChoicesPage, layoutProblems, openAccount, openMode, press, screenshot, settle, useAccent, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignsDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';

const ACCENTS = [
    { name: 'default', rgba: null },
    { name: 'Mint Glass', rgba: 'rgba(110,231,183,1)' },
    { name: 'Plum Wine', rgba: 'rgba(126,34,206,1)' },
];
const SHOP_TEXT = ['.bk-shop-sub', '.bk-shop-coins', '.bk-shop-room', '.bk-shop-tab', '.bk-shop-name', '.bk-shop-effect',
    '.bk-shop-meta', '.bk-shop-price', '.bk-shop-act', '.bk-shop-notice', '.bk-shop-foot'];
const TABLE_TEXT = ['.bk-shop-chip', '.bk-bag-alert-text', '.bk-bag-alert-open'];
const BAG_TEXT = ['.bk-bag-coins', '.bk-bag-room', '.bk-bag-full', '.bk-bag-held-text', '.bk-bag-shop', '.bk-bag-deals button'];
const FILLER = Array.from({ length: 7 }, (_, index) => ({
    key: `filler-${index}`, name: `Tide-worn trinket ${index + 1}`, tags: ['tool'], damaged: false,
}));

function errorsOf(page) {
    const errors = [];
    page.on('pageerror', error => errors.push(String(error?.message || error)));
    return errors;
}

function campaignRoot(app) {
    return featureRoot(path.join(app.dataRoot, 'default-user'));
}

function onlyCampaign(app) {
    const ids = fs.readdirSync(campaignsDir(campaignRoot(app)), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
    expect(ids).toHaveLength(1);
    return ids[0];
}

function stored(app) {
    return loadCampaign(campaignRoot(app), onlyCampaign(app));
}

async function reopenTable(page, phone) {
    await page.evaluate(async () => { await window.NeconyanShell.activateMode('roleplay'); });
    await expect(page.locator(ROOT)).toHaveCount(0);
    await openMode(page);
    await press(page, page.locator(`${ROOT} .bk-hall .bk-card`).first(), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
}

function sheetBox(page) {
    return page.evaluate(() => {
        const sheet = document.querySelector('#bk-root dialog.bk-shop-sheet[open]');
        if (!sheet) return null;
        const rect = sheet.getBoundingClientRect();
        const small = [...sheet.querySelectorAll('button')]
            .filter(node => node.getClientRects().length)
            .map(node => node.getBoundingClientRect())
            .filter(box => box.height < 44 || box.width < 44).length;
        const clipped = [...sheet.querySelectorAll('button, .bk-shop-name, .bk-shop-price')]
            .filter(node => node.scrollWidth > node.clientWidth + 1).length;
        return {
            left: Math.round(rect.left), right: Math.round(rect.right), top: Math.round(rect.top), bottom: Math.round(rect.bottom),
            width: innerWidth, height: innerHeight, small, clipped,
            wide: sheet.scrollWidth > sheet.clientWidth + 1,
        };
    });
}

async function accentContrast(page, label, text) {
    const found = [];
    for (const accent of ACCENTS) {
        if (accent.rgba) await useAccent(page, accent.rgba);
        await settleCssTransitions(page);
        await settle(page);
        found.push(...(await contrastProblems(page, { text })).map(line => `${label} ${accent.name}: ${line}`));
    }
    await useAccent(page, 'rgba(217,119,6,1)');
    await settleCssTransitions(page);
    return found;
}

for (const phone of [true, false]) {
    const label = phone ? 'phone' : 'desktop';

    test(`a new hero starts with a kit and coins, shops in a real sheet and must make room when the bag is full (${label})`, async ({ app }, info) => {
        test.setTimeout(240000);
        const { page } = await openAccount(app, { phone });
        const errors = errorsOf(page);
        await openMode(page);
        await beginCampaign(page, { phone, tier: 'housecat' });

        // Every new campaign, offline or not, starts with at least two ordinary items and a purse.
        let loaded = await stored(app);
        expect(loaded.state.trade, 'new campaigns trade').toBeTruthy();
        expect(loaded.state.sheet.inventory.length).toBeGreaterThanOrEqual(2);
        expect(loaded.state.trade.coins).toBe(12);
        const startCoins = loaded.state.trade.coins;

        // The first act always has a shop where the story starts.
        await waitForChoices(page);
        await goToChoicesPage(page, phone);
        const chip = page.locator(`${ROOT} .bk-shop-row .bk-shop-chip`).first();
        await expect(chip).toBeVisible();
        await expect(chip).toContainText('Visit');
        await settleCssTransitions(page);
        await screenshot(page, info, `bk-shops-table-${label}`);
        await chip.scrollIntoViewIfNeeded();
        await press(page, chip, phone);

        const sheet = page.locator(`${ROOT} dialog.bk-shop-sheet[open]`);
        await expect(sheet).toBeVisible();
        await expect(sheet.locator('.bk-shop-tab')).toHaveCount(2);
        await expect(sheet.locator('.bk-shop-tab').first()).toHaveAttribute('aria-selected', 'true');
        await expect(sheet.locator('.bk-shop-coins')).toContainText(String(startCoins));
        await settleCssTransitions(page);
        const box = await sheetBox(page);
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(box.width);
        expect(box.bottom).toBeLessThanOrEqual(box.height);
        expect(box.top).toBeGreaterThanOrEqual(0);
        expect(box.wide, 'no sideways scroll in the shop').toBe(false);
        expect(box.clipped, 'no clipped labels').toBe(0);
        if (phone) {
            expect(box.small, 'every shop button is a full touch target').toBe(0);
            expect(box.right - box.left, 'phones get a full-width bottom sheet').toBe(box.width);
            expect(box.bottom, 'the sheet sits on the bottom edge').toBe(box.height);
        }
        await screenshot(page, info, `bk-shops-sheet-buy-${label}`);

        // Buy the first thing the purse can afford.
        const buy = sheet.locator('.bk-shop-act.menu_button_primary').first();
        await expect(buy).toBeEnabled();
        await press(page, buy, phone);
        await expect(sheet.locator('.bk-shop-notice')).toContainText('Bought');
        loaded = await stored(app);
        expect(loaded.state.trade.coins).toBeLessThan(startCoins);
        const afterBuy = loaded.state.trade.coins;
        await expect(sheet.locator('.bk-shop-coins')).toContainText(String(afterBuy));

        // Sell something back at half the shelf price.
        await press(page, sheet.locator('.bk-shop-tab').nth(1), phone);
        await expect(sheet.locator('.bk-shop-tab').nth(1)).toHaveAttribute('aria-selected', 'true');
        await settleCssTransitions(page);
        await screenshot(page, info, `bk-shops-sheet-sell-${label}`);
        const sell = sheet.locator('.bk-shop-act.menu_button_primary').first();
        await press(page, sell, phone);
        await expect(sheet.locator('.bk-shop-notice')).toContainText('Sold');
        loaded = await stored(app);
        expect(loaded.state.trade.coins).toBeGreaterThan(afterBuy);

        expect(await accentContrast(page, 'shop', SHOP_TEXT)).toEqual([]);

        // Closing hands focus back to where the shop was opened.
        await press(page, sheet.locator('.bk-shop-close'), phone);
        await expect(page.locator(`${ROOT} dialog.bk-shop-sheet`)).toHaveCount(0);
        await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[data-bk-shop]')))).toBe(true);

        // Loot arrives into a full bag: the newest find waits and the story waits with it.
        loaded = await stored(app);
        const room = 8 - loaded.state.sheet.inventory.length;
        const items = FILLER.slice(0, room + 1);
        await commitEvents(campaignRoot(app), onlyCampaign(app), loaded.state, [{
            type: 'effects.applied',
            data: { effects: items.map(item => ({ type: 'item.add', item })) },
        }], { campaign: loaded.campaign });
        loaded = await stored(app);
        expect(loaded.state.sheet.inventory).toHaveLength(8);
        expect(loaded.state.trade.held.map(item => item.name)).toEqual([items.at(-1).name]);

        await reopenTable(page, phone);
        const alert = page.locator(`${ROOT} .bk-bag-alert`);
        await goToChoicesPage(page, phone);
        await expect(alert).toBeVisible({ timeout: 30000 });
        await expect(alert).toContainText('Your bag is full.');
        await expect.poll(() => page.evaluate(() => document.querySelectorAll('#bk-root .bk-plaques .bk-plaque:not([disabled]):not(.bk-offer)').length)).toBe(0);
        await expect(page.locator(`${ROOT} .bk-shop-row`)).toHaveCount(0);
        await settleCssTransitions(page);
        await screenshot(page, info, `bk-shops-full-alert-${label}`);
        expect(await accentContrast(page, 'alert', TABLE_TEXT)).toEqual([]);

        await press(page, alert.locator('.bk-bag-alert-open'), phone);
        if (phone) await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveAttribute('data-bk-tab', 'items');
        const full = page.locator(`${ROOT} .bk-bag-full`);
        await expect(full).toBeVisible();
        await expect(full.locator('.bk-bag-held-item')).toContainText(items.at(-1).name);
        await full.scrollIntoViewIfNeeded();
        await settleCssTransitions(page);
        await screenshot(page, info, `bk-shops-full-bag-${label}`);
        expect(await accentContrast(page, 'bag', BAG_TEXT)).toEqual([]);
        if (phone) expect(await layoutProblems(page)).toEqual([]);

        if (phone) {
            // Dropping takes two presses, then the waiting find drops into the free slot.
            const slot = page.locator(`${ROOT} .bk-bag-slot[data-bk-key='${items[0].key}']`);
            await slot.scrollIntoViewIfNeeded();
            await press(page, slot, phone);
            const drop = page.locator(`${ROOT} .bk-bag-deals [data-bk-deal='drop']`);
            await press(page, drop, phone);
            await expect(drop).toHaveText('Drop it');
            const keep = page.locator(`${ROOT} .bk-bag-deals [data-bk-deal='keep']`);
            await expect(keep).toBeVisible();
            const pair = await page.locator(`${ROOT} .bk-bag-deals .bk-bag-deal`).evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()).map(box => ({ width: box.width, height: box.height })));
            expect(pair).toHaveLength(2);
            expect(Math.abs(pair[0].width - pair[1].width)).toBeLessThanOrEqual(1);
            for (const box of pair) expect(box.height).toBeGreaterThanOrEqual(44);
            await screenshot(page, info, `bk-shops-drop-confirm-${label}`);
            // Keep backs out without losing anything.
            await press(page, keep, phone);
            await expect(drop).toHaveText('Drop');
            expect((await stored(app)).state.sheet.inventory.map(item => item.key)).toContain(items[0].key);
            await press(page, drop, phone);
            await expect(drop).toHaveText('Drop it');
            await press(page, drop, phone);
            await expect(page.locator(`${ROOT} .bk-bag-notice`)).toContainText('Dropped');
            loaded = await stored(app);
            expect(loaded.state.trade.held).toEqual([]);
            expect(loaded.state.sheet.inventory.map(item => item.key)).toContain(items.at(-1).key);
            expect(loaded.state.sheet.inventory.map(item => item.key)).not.toContain(items[0].key);
        } else {
            await press(page, full.locator('[data-bk-leave]').first(), phone);
            await expect(page.locator(`${ROOT} .bk-bag-full`)).toHaveCount(0);
            loaded = await stored(app);
            expect(loaded.state.trade.held).toEqual([]);
            expect(loaded.state.adventure.leftBehind.map(item => item.key)).toContain(items.at(-1).key);
        }
        await expect(page.locator(`${ROOT} .bk-bag-alert`)).toHaveCount(0);
        if (phone) await press(page, page.locator(`${ROOT} .bk-tabs .bk-tab[data-bk-tab='story']`), phone);
        await waitForChoices(page);
        expect(errors).toEqual([]);
    });
}
