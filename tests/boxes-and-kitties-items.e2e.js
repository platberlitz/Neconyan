/* global document, getComputedStyle, innerHeight, innerWidth, window */
import path from 'node:path';
import fs from 'node:fs';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, openAccount, openMode, openStudioTab, press, screenshot, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignsDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';

const PRESETS = ['phantom-stage', 'cinema-dock', 'standing-stage', 'casebook-column', 'pantheon-plaque', 'classic-adv', 'nvl-overlay', 'storybook-folio', 'tactical-minimal'];
const ITEMS = [
    { key: 'tonic-1', name: 'Salt tonic', tags: ['consumable'], uses: 2, consumable: 'heal-8', damaged: false },
    { key: 'rope-1', name: 'Tarred rope', tags: ['tool'], bonus: { skill: 'athletics', value: 5 }, damaged: false },
    { key: 'hook-1', name: 'Iron hook', tags: ['tool'], damaged: false },
    { key: 'tin-1', name: 'Tin of good biscuits', tags: ['consumable', 'gift'], uses: 1, consumable: 'gift', damaged: false },
];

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

// A new hero starts with two kit items; this adds four more the way loot would, then opens the table again.
async function packBag(app, page, phone) {
    await waitForChoices(page);
    const root = campaignRoot(app);
    const id = onlyCampaign(app);
    const loaded = await loadCampaign(root, id);
    expect(loaded.state.adventure, 'new campaigns play with the adventure rules').toBeTruthy();
    await commitEvents(root, id, loaded.state, [{
        type: 'effects.applied',
        data: { effects: [...ITEMS.map(item => ({ type: 'item.add', item })), { type: 'health', value: -12 }] },
    }], { campaign: loaded.campaign });
    await page.evaluate(async () => { await window.NeconyanShell.activateMode('roleplay'); });
    await expect(page.locator(ROOT)).toHaveCount(0);
    await openMode(page);
    await press(page, page.locator(`${ROOT} .bk-hall .bk-card`).first(), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
    await settleCssTransitions(page);
}

async function pickPreset(page, phone, preset) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
    await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
    await openStudioTab(page, 'layout', phone);
    const target = page.locator(`${ROOT} .bk-studio-target-btn[data-bk-target='${phone ? 'phone' : 'desktop'}']`);
    if (await target.getAttribute('aria-pressed') !== 'true') await press(page, target, phone);
    const card = page.locator(`${ROOT} .bk-studio-preset[data-bk-preset='${preset}']`);
    await card.scrollIntoViewIfNeeded();
    await press(page, card, phone);
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', preset);
    await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
    await settleCssTransitions(page);
}

function scrollState(page) {
    return page.evaluate(() => ({
        page: document.documentElement.scrollHeight,
        wide: document.documentElement.scrollWidth > innerWidth + 1,
        scrolled: Math.round(document.scrollingElement?.scrollTop || 0),
    }));
}

// Four tabs in the bar, each a full tap target inside the screen.
async function tabGeometry(page) {
    return page.evaluate(root => [...document.querySelectorAll(`${root} .bk-tabs .bk-tab`)]
        .filter(tab => !tab.hidden && tab.getClientRects().length)
        .map(tab => {
            const box = tab.getBoundingClientRect();
            return { id: tab.dataset.bkTab, width: box.width, height: box.height, left: box.left, right: box.right, bottom: box.bottom, inside: box.left >= 0 && box.right <= innerWidth + 0.5 && box.bottom <= innerHeight + 0.5 };
        }), ROOT);
}

async function expectFourTabs(page) {
    const tabs = await tabGeometry(page);
    expect(tabs.map(tab => tab.id)).toEqual(['story', 'sheet', 'journal', 'items'].filter(id => tabs.some(tab => tab.id === id)));
    expect(tabs.some(tab => tab.id === 'items')).toBe(true);
    for (const tab of tabs) {
        expect(tab.height, `${tab.id} tab height`).toBeGreaterThanOrEqual(44);
        expect(tab.width, `${tab.id} tab width`).toBeGreaterThanOrEqual(44);
        expect(tab.inside, `${tab.id} tab inside the screen`).toBe(true);
    }
}

async function bagGeometry(page) {
    return page.evaluate(root => {
        const boxes = selector => [...document.querySelectorAll(`${root} ${selector}`)]
            .filter(node => node.getClientRects().length)
            .map(node => { const box = node.getBoundingClientRect(); return { width: Math.round(box.width * 10) / 10, height: box.height }; });
        const lines = [...document.querySelectorAll(`${root} .bk-bag-deal span`)]
            .filter(node => node.getClientRects().length)
            .map(node => node.getClientRects().length === 1 && node.getBoundingClientRect().height < parseFloat(getComputedStyle(node).fontSize) * 2);
        return { slots: boxes('.bk-bag-slot:not(.bk-bag-empty)'), verbs: boxes('.bk-bag-verb'), deals: boxes('.bk-bag-deal'), lines };
    }, ROOT);
}

async function expectBagTargets(page) {
    const { slots, verbs, deals, lines } = await bagGeometry(page);
    // Drop, and Sell where a shop is open, sit on their own row of equal buttons below the four verbs.
    expect(deals.length).toBeGreaterThanOrEqual(1);
    for (const deal of deals) expect(deal.height).toBeGreaterThanOrEqual(44);
    const dealWidths = deals.map(deal => deal.width);
    expect(Math.max(...dealWidths) - Math.min(...dealWidths), 'deal buttons share their row equally').toBeLessThanOrEqual(1);
    expect(lines.every(Boolean), 'deal labels stay on one line').toBe(true);
    expect(slots.length).toBeGreaterThanOrEqual(ITEMS.length);
    for (const slot of slots) {
        expect(slot.width).toBeGreaterThanOrEqual(44);
        expect(slot.height).toBeGreaterThanOrEqual(44);
    }
    expect(verbs).toHaveLength(4);
    for (const verb of verbs) expect(verb.height).toBeGreaterThanOrEqual(44);
    const widths = verbs.map(verb => verb.width);
    expect(Math.max(...widths) - Math.min(...widths), 'verb buttons share the row equally').toBeLessThanOrEqual(1);
}

async function openItems(page, phone) {
    if (!phone) return;
    await press(page, page.locator(`${ROOT} .bk-tabs .bk-tab[data-bk-tab='items']`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveAttribute('data-bk-tab', 'items');
    await expect(page.locator(`${ROOT} .bk-drawer-title`)).toHaveText('Items');
}

async function closeItems(page, phone) {
    if (!phone) return;
    await press(page, page.locator(`${ROOT} .bk-tabs .bk-tab[data-bk-tab='story']`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveAttribute('data-bk-tab', 'story');
}

test.describe('Boxes & Kitties items any time', () => {
    test('Chromium phone: the Items tab opens the bag and a tonic heals in three taps', async ({ app }, info) => {
        test.setTimeout(240000);
        const { page } = await openAccount(app, { phone: true });
        const errors = errorsOf(page);
        await openMode(page);
        await beginCampaign(page, { phone: true, tier: 'alley-cat', length: 'standard' });
        await packBag(app, page, true);
        await expectFourTabs(page);
        const before = await scrollState(page);
        const health = (await stored(app)).state.sheet.health.now;

        await openItems(page, true);
        const bag = page.locator(`${ROOT} .bk-bag`);
        await expect(bag).toBeVisible();
        await expect(page.locator(`${ROOT} .bk-sheet-carried`)).toBeVisible();
        const hidden = await page.evaluate(root => [...document.querySelectorAll(`${root} .bk-sheet > :not(.bk-sheet-carried), ${root} .bk-journal`)]
            .filter(node => node.getClientRects().length).length, ROOT);
        expect(hidden, 'only the bag shows in the Items drawer').toBe(0);
        await expect(page.locator(`${ROOT} .bk-bag-quick`)).toHaveText('Quick uses left: 1 of 1');
        await expect(bag.locator('input, textarea')).toHaveCount(0);
        await press(page, page.locator(`${ROOT} .bk-bag-slot[data-bk-key='tonic-1']`), true);
        await expect(page.locator(`${ROOT} .bk-bag-detail-name`)).toHaveText('Salt tonic');
        await expectBagTargets(page);
        await screenshot(page, info, 'items-phone-detail');

        await press(page, page.locator(`${ROOT} .bk-bag-verb[data-bk-verb='use']`), true);
        await expect(page.locator(`${ROOT} .bk-bag-notice`)).toContainText('Salt tonic');
        await expect(page.locator(`${ROOT} .bk-bag-quick`)).toHaveText('Quick uses left: 0 of 1', { timeout: 10000 });
        await expect(page.locator(`${ROOT} .bk-announce`)).toContainText('Salt tonic');
        const after = await stored(app);
        expect(after.state.sheet.health.now).toBe(Math.min(after.state.sheet.health.max, health + 8));
        expect(after.state.sheet.inventory.find(item => item.key === 'tonic-1')?.uses).toBe(1);
        expect(after.state.phase, 'using an item takes no turn').toBe('awaiting-choice');

        await press(page, page.locator(`${ROOT} .bk-bag-slot[data-bk-key='tonic-1']`), true);
        await expect(page.locator(`${ROOT} .bk-bag-verb[data-bk-verb='use']`)).toBeDisabled();
        await expect(page.locator(`${ROOT} .bk-bag-reasons`)).toContainText('No quick use left this turn');
        await screenshot(page, info, 'items-phone-used');
        const end = await scrollState(page);
        expect(end.wide).toBe(false);
        expect(end.scrolled).toBe(before.scrolled);
        await closeItems(page, true);
        expect(errors).toEqual([]);
    });

    test('Chromium desktop: the bag sits in the sheet and combines rope and hook', async ({ app }, info) => {
        test.setTimeout(240000);
        const { page } = await openAccount(app, { phone: false });
        const errors = errorsOf(page);
        await openMode(page);
        await beginCampaign(page, { phone: false, tier: 'alley-cat', length: 'standard' });
        await packBag(app, page, false);
        const bag = page.locator(`${ROOT} .bk-sheet-carried .bk-bag`);
        await expect(bag).toBeVisible();
        await expect(page.locator(`${ROOT} .bk-tabs .bk-tab[data-bk-tab='items']`)).toBeHidden();
        await press(page, page.locator(`${ROOT} .bk-bag-slot[data-bk-key='rope-1']`), false);
        await expectBagTargets(page);
        await expect(page.locator(`${ROOT} .bk-bag-reasons`)).toContainText('It helps by itself when a check fits it');
        expect(await page.locator(`${ROOT} .bk-bag-verb`).evaluateAll(nodes => nodes.filter(node => {
            const range = document.createRange();
            range.selectNodeContents(node);
            const text = range.getBoundingClientRect(), box = node.getBoundingClientRect();
            return text.left < box.left + 1 || text.right > box.right - 1;
        }).map(node => node.textContent)), 'words that stick out of their button').toEqual([]);
        await press(page, page.locator(`${ROOT} .bk-bag-verb[data-bk-verb='combine']`), false);
        await expect(page.locator(`${ROOT} .bk-bag-prompt`)).toHaveText('Pick the second item');
        await press(page, page.locator(`${ROOT} .bk-bag-slot[data-bk-key='hook-1']`), false);
        await expect(page.locator(`${ROOT} .bk-bag-notice`)).toHaveText('Made Grappling line');
        await expect(page.locator(`${ROOT} .bk-bag-slot`, { hasText: 'Grappling line' })).toBeVisible({ timeout: 10000 });
        const after = (await stored(app)).state;
        expect(after.sheet.inventory.map(item => item.name)).toEqual(expect.arrayContaining(['Grappling line']));
        expect(after.sheet.inventory.some(item => item.key === 'rope-1' || item.key === 'hook-1')).toBe(false);
        expect(after.adventure.quick.used ?? 0, 'combining is not a quick use').toBe(0);
        await screenshot(page, info, 'items-desktop-combined');
        expect(errors).toEqual([]);
    });

    test('Chromium phone: a use made while the GM writes waits as a queued chip and goes once the table settles', async ({ app }, info) => {
        test.setTimeout(240000);
        const { page } = await openAccount(app, { phone: true });
        const errors = errorsOf(page);
        await openMode(page);
        await beginCampaign(page, { phone: true, tier: 'alley-cat', length: 'standard' });
        await packBag(app, page, true);
        // Offline the template GM is done in milliseconds; this shows the table a turn still being written.
        let writing = true;
        await page.route(url => /\/campaigns\/[^/]+$/.test(url.pathname), async route => {
            if (route.request().method() !== 'GET' || !writing) return route.continue().catch(() => {});
            const response = await route.fetch();
            const body = await response.json();
            body.state.phase = 'narrating';
            await route.fulfill({ response, json: body });
        });
        await page.evaluate(async () => { await window.NeconyanShell.activateMode('roleplay'); });
        await expect(page.locator(ROOT)).toHaveCount(0);
        await page.evaluate(() => {
            const Native = window.EventSource;
            window.EventSource = class extends Native {
                addEventListener(type, listener, options) {
                    if (type === 'state') return undefined;
                    return super.addEventListener(type, listener, options);
                }
            };
        });
        await openMode(page);
        await press(page, page.locator(`${ROOT} .bk-hall .bk-card`).first(), true);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await openItems(page, true);
        await expect(page.locator(`${ROOT} .bk-bag-wait`)).toBeVisible({ timeout: 15000 });
        await press(page, page.locator(`${ROOT} .bk-bag-slot[data-bk-key='tonic-1']`), true);
        const posts = [];
        page.on('request', request => { if (/\/item$/.test(new URL(request.url()).pathname)) posts.push(request.url()); });
        await press(page, page.locator(`${ROOT} .bk-bag-verb[data-bk-verb='use']`), true);
        await expect(page.locator(`${ROOT} .bk-bag-queued`)).toContainText('Queued: Use Salt tonic');
        const cancel = page.locator(`${ROOT} .bk-bag-unqueue`);
        const box = await cancel.boundingBox();
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
        await screenshot(page, info, 'items-phone-queued');
        expect(posts).toEqual([]);
        writing = false;
        await expect(page.locator(`${ROOT} .bk-bag-queued`)).toHaveCount(0, { timeout: 15000 });
        await expect(page.locator(`${ROOT} .bk-bag-notice`)).toContainText('Salt tonic', { timeout: 15000 });
        expect(posts).toHaveLength(1);
        expect((await stored(app)).state.sheet.inventory.find(item => item.key === 'tonic-1')?.uses).toBe(1);
        expect(errors).toEqual([]);
    });

    for (const phone of [true, false]) {
        const device = phone ? 'phone' : 'desktop';
        test(`Chromium ${device}: the bag fits every layout${phone ? ' with four tabs' : ''}`, async ({ app }, info) => {
            test.setTimeout(900000);
            const { page } = await openAccount(app, { phone });
            const errors = errorsOf(page);
            await openMode(page);
            await beginCampaign(page, { phone, tier: 'alley-cat', length: 'standard' });
            await packBag(app, page, phone);
            for (const preset of PRESETS) {
                await pickPreset(page, phone, preset);
                if (phone) await expectFourTabs(page);
                await openItems(page, phone);
                const bag = page.locator(`${ROOT} .bk-bag`);
                if (!phone) await bag.scrollIntoViewIfNeeded();
                await expect(bag).toBeVisible();
                await press(page, page.locator(`${ROOT} .bk-bag-slot[data-bk-key='rope-1']`), phone);
                await expectBagTargets(page);
                expect((await scrollState(page)).wide, `${preset} adds no sideways scroll`).toBe(false);
                await screenshot(page, info, `items-${device}-${preset}`);
                await press(page, page.locator(`${ROOT} .bk-bag-slot[data-bk-key='rope-1']`), phone);
                await closeItems(page, phone);
            }
            expect(errors).toEqual([]);
        });
    }
});
