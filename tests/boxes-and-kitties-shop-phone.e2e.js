/* global document, getComputedStyle, innerHeight, innerWidth, window */
import path from 'node:path';
import fs from 'node:fs';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, goToChoice, openMode, openWebKitAccount, press, screenshot, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';
import { applyIOSOnlyCss, installIPhoneApp, installIPhoneSafari, IPHONE_APP_CONTEXT, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignsDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';

// The owner's iPhone showed the shop sheet taller than the screen: its title and Close sat under the
// status bar and the cards were tall. These runs emulate an iPhone (inferred for iOS, not measured on
// one) with the status bar and home indicator insets, and a shorter Safari view with its toolbars.
const LONG_TITLE = 'Lamplighters\' Exchange and Locked Archive Annex';
const LONG_ITEMS = [
    { key: 'long-1', name: 'Grandmother\'s extraordinarily well-travelled brass compass', tags: ['tool'], bonus: { skill: 'notice', value: 10 }, uses: null, damaged: false },
    { key: 'long-2', name: 'Waterproof satchel of slightly soggy harbour charts', tags: ['tool'], bonus: { skill: 'lore', value: 5 }, uses: null, damaged: false },
    { key: 'long-3', name: 'Lantern wick', tags: ['tool'], bonus: { skill: 'craft', value: 5 }, uses: null, damaged: false },
];
const VARIANTS = [
    { name: 'app-852', engine: 'chromium', app: true, viewport: { width: 393, height: 852 }, top: 59, bottom: 34 },
    { name: 'safari-660', engine: 'chromium', app: false, viewport: { width: 393, height: 660 }, top: 0, bottom: 0 },
    { name: 'app-667', engine: 'chromium', app: true, viewport: { width: 375, height: 667 }, top: 20, bottom: 0 },
    { name: 'webkit-852', engine: 'webkit', viewport: { width: 393, height: 852 }, top: 59, bottom: 34 },
    { name: 'webkit-660', engine: 'webkit', viewport: { width: 393, height: 660 }, top: 0, bottom: 0 },
];

function campaignRoot(app) {
    return featureRoot(path.join(app.dataRoot, 'default-user'));
}

function campaignId(app) {
    const ids = fs.readdirSync(campaignsDir(campaignRoot(app)), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
    expect(ids).toHaveLength(1);
    return ids[0];
}

async function openPhone(app, variant) {
    if (variant.engine === 'webkit') {
        // Linux WebKit boots slowly enough at the short height that a stray tap opens the drawer, so it
        // starts tall and shrinks to the Safari toolbar height before the table opens again.
        const { browser, page } = await openWebKitAccount(app, { phone: true, standalone: variant.top > 0 });
        return { page, done: () => browser.close() };
    }
    const base = variant.app ? IPHONE_APP_CONTEXT : IPHONE_SAFARI_CONTEXT;
    const account = await app.account({
        phone: true,
        seedConversation: false,
        configureSettings: saved => { saved.oai_settings = { ...(saved.oai_settings || {}), custom_url: '', custom_model: '' }; },
        contextOptions: { ...base, viewport: variant.viewport },
    });
    if (variant.app) await installIPhoneApp(account.context);
    else await installIPhoneSafari(account.context, { standalone: false });
    const page = await account.open({ workspace: false, timeout: 30000 });
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
    const session = await page.context().newCDPSession(page);
    await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: variant.top, right: 0, bottom: variant.bottom, left: 0 } });
    await applyIOSOnlyCss(page);
    await openMode(page);
    await applyIOSOnlyCss(page);
    return { page, done: async () => {} };
}

// WebKit has no inset override, so the shop sheet's own rules are copied with the insets written in.
async function insetShopCss(page, variant) {
    if (variant.engine !== 'webkit') return;
    const css = await page.evaluate(async () => {
        const link = [...document.querySelectorAll('link[rel="stylesheet"]')].find(node => node.href.includes('neconyan-boxes-and-kitties-play.css'));
        return link ? (await fetch(link.href)).text() : '';
    });
    expect(css, 'the play sheet is loaded').not.toBe('');
    const content = css
        .replace(/env\(safe-area-inset-top(?:,[^)]*)?\)/g, `${variant.top}px`)
        .replace(/env\(safe-area-inset-bottom(?:,[^)]*)?\)/g, `${variant.bottom}px`);
    await page.addStyleTag({ content });
}

async function reopenTable(page) {
    await page.evaluate(async () => { await window.NeconyanShell.activateMode('roleplay'); });
    await expect(page.locator(ROOT)).toHaveCount(0);
    await openMode(page);
    await press(page, page.locator(`${ROOT} .bk-hall .bk-card`).first(), true);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
}

// The app itself draws the long name, so it keeps the shelf's place with the title already at its full height.
// The live stream sends the whole game again with the real name, so it stays cut.
async function longTitle(page) {
    await page.route(/\/campaigns\/[^/]+\/stream/, route => route.abort());
    await page.route(url => /\/boxes-and-kitties\/campaigns\/[^/]+(?:\/trade)?$/.test(url.pathname), async route => {
        const response = await route.fetch();
        if (!(response.headers()['content-type'] || '').includes('json')) return route.fulfill({ response });
        const json = await response.json();
        for (const shop of json.state?.trade?.shops || []) shop.name = LONG_TITLE;
        return route.fulfill({ response, json });
    });
}

// Geometry of the open sheet against the band the system bars leave free.
function measure(page, variant) {
    return page.evaluate(({ top, bottom }) => {
        const sheet = document.querySelector('#bk-root dialog.bk-shop-sheet[open]');
        const free = { top, bottom: innerHeight - bottom };
        const box = node => {
            const rect = node.getBoundingClientRect();
            return { top: Math.round(rect.top), bottom: Math.round(rect.bottom), left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width), height: Math.round(rect.height) };
        };
        const reachable = node => {
            const rect = node.getBoundingClientRect();
            if (rect.top < free.top - 0.5 || rect.bottom > free.bottom + 0.5) return false;
            const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
            return Boolean(hit && (hit === node || node.contains(hit)));
        };
        const head = ['.bk-shop-close', '.bk-shop-title .bk-heading', '.bk-shop-tab'].map(selector => [...sheet.querySelectorAll(selector)])
            .flat().filter(node => !reachable(node)).map(node => `${node.className || node.tagName} ${JSON.stringify(box(node))}`);
        const visible = [...sheet.querySelectorAll('button')].filter(node => node.getClientRects().length);
        const small = visible.map(node => box(node)).filter(rect => rect.height < 44 || rect.width < 44);
        const tiny = [...sheet.querySelectorAll('.bk-shop-body *')]
            .filter(node => node.childElementCount === 0 && node.textContent.trim() && node.getClientRects().length)
            .filter(node => parseFloat(getComputedStyle(node).fontSize) < 12).map(node => node.textContent.trim());
        const wide = [...sheet.querySelectorAll('*')].filter(node => node.getClientRects().length)
            .filter(node => { const rect = node.getBoundingClientRect(); return rect.right > innerWidth + 0.5 || rect.left < -0.5; })
            .map(node => node.className || node.tagName);
        const cards = [...sheet.querySelectorAll('.bk-shop-item')].map(node => {
            const act = node.querySelector('.bk-shop-act');
            return { height: Math.round(node.getBoundingClientRect().height), share: act ? act.getBoundingClientRect().width / node.getBoundingClientRect().width : 0 };
        });
        return {
            view: { width: innerWidth, height: innerHeight },
            sheet: box(sheet),
            head,
            small,
            tiny,
            wide: [...new Set(wide)],
            clipped: sheet.scrollWidth > sheet.clientWidth + 1,
            cards,
        };
    }, { top: variant.top, bottom: variant.bottom });
}

// Scrolls the shop's list, not the page, until its last button shows, then checks a tap lands on it.
function lastReachable(page, variant) {
    return page.evaluate(({ top, bottom }) => {
        const sheet = document.querySelector('#bk-root dialog.bk-shop-sheet[open]');
        const acts = [...sheet.querySelectorAll('.bk-shop-act')];
        const last = acts.at(-1);
        if (!last) return { ok: false, why: 'no buttons' };
        last.scrollIntoView({ block: 'nearest' });
        const rect = last.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        const close = sheet.querySelector('.bk-shop-close').getBoundingClientRect();
        return {
            ok: rect.top >= top - 0.5 && rect.bottom <= innerHeight - bottom + 0.5 && Boolean(hit && (hit === last || last.contains(hit))),
            closeShown: close.top >= top - 0.5 && close.bottom <= innerHeight - bottom + 0.5,
            scrolled: Math.round(sheet.querySelector('.bk-shop-panel')?.scrollTop || 0),
            rect: { top: Math.round(rect.top), bottom: Math.round(rect.bottom) },
        };
    }, { top: variant.top, bottom: variant.bottom });
}

function expectFits(found, variant, step) {
    const label = `${variant.name} ${step}`;
    expect(found.sheet.top, `${label}: the sheet starts below the status bar`).toBeGreaterThanOrEqual(variant.top);
    expect(found.sheet.bottom, `${label}: the sheet ends on screen`).toBeLessThanOrEqual(found.view.height);
    expect(found.head, `${label}: title, Close and tabs are in the free band and tappable`).toEqual([]);
    expect(found.small, `${label}: buttons keep 44 px targets`).toEqual([]);
    expect(found.tiny, `${label}: text stays at 12 px or more`).toEqual([]);
    expect(found.wide, `${label}: nothing spills sideways`).toEqual([]);
    expect(found.clipped, `${label}: no sideways scroll`).toBe(false);
    for (const card of found.cards) {
        expect(card.share, `${label}: the deal button is a compact column, not a full-width bar`).toBeLessThanOrEqual(0.4);
    }
}

for (const variant of VARIANTS) {
    test(`the phone shop sheet clears the system bars and keeps every control reachable (${variant.name})`, async ({ app }, info) => {
        test.setTimeout(300000);
        const shot = name => screenshot(page, info, `bk-shop-phone-${variant.name}-${name}`);
        const { page, done } = await openPhone(app, variant);
        try {
            const errors = [];
            page.on('pageerror', error => errors.push(String(error?.message || error)));
            await beginCampaign(page, { phone: true, tier: 'housecat' });
            const id = campaignId(app);
            const root = campaignRoot(app);
            const loaded = await loadCampaign(root, id);
            await commitEvents(root, id, loaded.state, [{ type: 'effects.applied', data: { effects: LONG_ITEMS.map(item => ({ type: 'item.add', item })) } }], { campaign: loaded.campaign });
            await page.setViewportSize(variant.viewport);
            await longTitle(page);
            await reopenTable(page);

            const chip = page.locator(`${ROOT} .bk-shop-row .bk-shop-chip`).first();
            await goToChoice(page, chip, true);
            await chip.scrollIntoViewIfNeeded();
            await press(page, chip, true);
            const sheet = page.locator(`${ROOT} dialog.bk-shop-sheet[open]`);
            await expect(sheet).toBeVisible();
            await expect(sheet.locator('.bk-shop-title .bk-heading')).toHaveText(LONG_TITLE);
            await applyIOSOnlyCss(page);
            await insetShopCss(page, variant);
            await settleCssTransitions(page);
            await shot('buy');
            expectFits(await measure(page, variant), variant, 'buy');
            const last = await lastReachable(page, variant);
            expect(last.ok, `${variant.name}: the last Buy button can be scrolled to and tapped ${JSON.stringify(last)}`).toBe(true);
            expect(last.closeShown, `${variant.name}: Close stays on screen while the list scrolls`).toBe(true);
            await shot('buy-end');

            // Buying keeps the list where it was, so the next card is still under the thumb.
            const before = last.scrolled;
            const buy = sheet.locator('.bk-shop-act.menu_button_primary').last();
            const bought = sheet.locator(`.bk-shop-act[data-bk-deal="${await buy.getAttribute('data-bk-deal')}"]`);
            await press(page, buy, true);
            await expect(sheet.locator('.bk-shop-notice')).toContainText('Bought');
            await settleCssTransitions(page);
            // The notice line above the list can shorten it a little, so the list may scroll on by a few pixels to keep the focused card in view, never back to the top.
            const kept = await page.evaluate(() => {
                const panel = document.querySelector('#bk-root .bk-shop-panel');
                const focus = document.activeElement;
                const box = panel.getBoundingClientRect();
                const at = focus && panel.contains(focus) ? focus.getBoundingClientRect() : null;
                return {
                    top: Math.round(panel.scrollTop),
                    focusShown: Boolean(at) && at.top >= box.top - 1 && at.bottom <= box.bottom + 1,
                };
            });
            expect(kept.top, `${variant.name}: the list keeps its place after buying`).toBeGreaterThanOrEqual(before - 4);
            expect(kept.focusShown, `${variant.name}: the next card stays in view after buying`).toBe(true);
            if (await bought.isEnabled()) await expect(bought).toBeFocused();
            expectFits(await measure(page, variant), variant, 'after buying');
            await shot('bought');

            await press(page, sheet.locator('.bk-shop-tab').nth(1), true);
            await expect(sheet.locator('.bk-shop-tab').nth(1)).toHaveAttribute('aria-selected', 'true');
            await expect(sheet.locator('.bk-shop-name', { hasText: LONG_ITEMS[0].name })).toBeVisible();
            await settleCssTransitions(page);
            await shot('sell');
            expectFits(await measure(page, variant), variant, 'sell');
            const lastSell = await lastReachable(page, variant);
            expect(lastSell.ok, `${variant.name}: the last Sell button can be scrolled to and tapped ${JSON.stringify(lastSell)}`).toBe(true);
            await press(page, sheet.locator(`.bk-shop-act[data-bk-deal="${LONG_ITEMS[0].key}"]`), true);
            await expect(sheet.locator('.bk-shop-notice')).toContainText('Sold');
            await settleCssTransitions(page);
            expectFits(await measure(page, variant), variant, 'after selling');
            await shot('sold');

            await press(page, sheet.locator('.bk-shop-close'), true);
            await expect(sheet).toHaveCount(0);
            expect(errors).toEqual([]);
        } finally {
            await done();
        }
    });
}
