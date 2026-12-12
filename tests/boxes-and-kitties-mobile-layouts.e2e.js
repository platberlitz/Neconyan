/* global document, getComputedStyle, innerHeight, innerWidth, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect, webkit } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { applyIOSOnlyCss, installIPhoneSafari, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, goToChoicesPage, layoutProblems, openAccount, openMode, openStudioTab, press, screenshot, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';

const PHONE_GAME_PRESETS = [
    'phantom-stage',
    'cinema-dock',
    'standing-stage',
    'casebook-column',
    'pantheon-plaque',
    'classic-adv',
    'nvl-overlay',
];

const HERO_SPRITE_PRESETS = new Set(['phantom-stage', 'standing-stage', 'pantheon-plaque', 'classic-adv']);
const DESKTOP_SHOWCASE_PRESETS = ['phantom-stage', 'casebook-column', 'pantheon-plaque', 'standing-stage'];
const SCREENS_DIR = process.env.NECONYAN_BK_SCREENS_DIR || '';

async function saveScreen(page, info, name) {
    if (SCREENS_DIR) {
        fs.mkdirSync(SCREENS_DIR, { recursive: true });
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: path.join(SCREENS_DIR, `${name}.png`) });
        return;
    }
    await screenshot(page, info, name);
}

async function openStudioFromTable(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
    await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
}

async function pickPresetAndReturn(page, phone, preset) {
    await openStudioFromTable(page, phone);
    await openStudioTab(page, 'layout', phone);
    const targetBtn = page.locator(`${ROOT} .bk-studio-target-btn[data-bk-target='${phone ? 'phone' : 'desktop'}']`);
    if (await targetBtn.getAttribute('aria-pressed') !== 'true') {
        await press(page, targetBtn, phone);
    }
    const card = page.locator(`${ROOT} .bk-studio-preset[data-bk-preset='${preset}']`);
    await card.scrollIntoViewIfNeeded();
    await press(page, card, phone);
    await expect(card).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', preset);
    await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
    await settleCssTransitions(page);
}

async function goToFirstStoryPage(page, phone) {
    const prev = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
    for (let i = 0; i < 12; i += 1) {
        if (await prev.isDisabled()) break;
        await press(page, prev, phone);
    }
    await settleCssTransitions(page);
}

function measurePhoneGeometry(page) {
    return page.evaluate(() => {
        const scroller = document.querySelector('#bk-root .bk-scroll');
        const stage = document.querySelector('#bk-root .bk-stage');
        const manuscript = document.querySelector('#bk-root .bk-manuscript');
        const actorSlot = document.querySelector('#bk-root .bk-actor-primary');
        const actorImg = actorSlot?.querySelector('img.bk-actor-sprite');
        const bubble = document.querySelector('#bk-root .bk-page[data-bk-active="true"] .bk-bubble');
        const pips = document.querySelector('#bk-root .bk-party-pips');
        const rect = el => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return {
                top: Math.round(r.top),
                left: Math.round(r.left),
                width: Math.round(r.width),
                height: Math.round(r.height),
                bottom: Math.round(r.bottom),
            };
        };
        return {
            viewport: { width: innerWidth, height: innerHeight },
            docOverflowX: document.documentElement.scrollWidth - innerWidth,
            scrollHeight: scroller ? scroller.scrollHeight : 0,
            clientHeight: scroller ? scroller.clientHeight : 0,
            stageRect: rect(stage),
            manuscriptRect: rect(manuscript),
            actorRect: rect(actorSlot),
            actorVisible: Boolean(actorSlot && !actorSlot.hidden && getComputedStyle(actorSlot).display !== 'none' && actorSlot.dataset.bkActorState && actorSlot.dataset.bkActorState !== 'empty'),
            actorLoaded: Boolean(actorImg && actorImg.complete && actorImg.naturalWidth > 0),
            actorDimmed: actorSlot?.dataset.bkDimmed || '',
            bubbleRect: rect(bubble),
            pipsVisible: Boolean(pips && getComputedStyle(pips).display !== 'none'),
        };
    });
}

test('phone zero-scroll layouts, elevated sprites, wireframes, Casebook inline choices and drawers', async ({ app }, info) => {
    test.setTimeout(360000);
    const { page } = await openAccount(app, { phone: true });
    await openMode(page);

    // 1. Default phone preset is Phantom Stage; Table Studio shows 9 phone wireframes.
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', 'phantom-stage');
    await press(page, page.locator(`${ROOT} .bk-hall .bk-studio-open`), true);
    await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
    await expect(page.locator(`${ROOT} .bk-studio-target-btn[data-bk-target='phone']`)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator(`${ROOT} .bk-studio-wireframe[data-bk-wire-device='phone']`)).toHaveCount(9);
    const phoneWireSize = await page.locator(`${ROOT} .bk-studio-wireframe`).first().evaluate(el => {
        const r = el.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height) };
    });
    expect(phoneWireSize.h).toBeGreaterThan(phoneWireSize.w);
    await page.locator(`${ROOT} .bk-studio-preset`).nth(5).scrollIntoViewIfNeeded();
    await settleCssTransitions(page);
    await saveScreen(page, info, 'phone-studio-wireframes');

    // Return to Hall and start a campaign.
    await press(page, page.locator(`${ROOT} .bk-studio-back`), true);
    await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible();
    await beginCampaign(page, { phone: true, tier: 'alley-cat', length: 'short' });
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', 'phantom-stage');

    // 2. Measure every game/VN layout on 393x852 phone: zero vertical page scroll, visible sprites, distinct geometry.
    const measured = {};
    for (const preset of PHONE_GAME_PRESETS) {
        if (preset !== 'phantom-stage') {
            await pickPresetAndReturn(page, true, preset);
        }
        await goToFirstStoryPage(page, true);
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', preset);
        const geo = await measurePhoneGeometry(page);
        measured[preset] = geo;

        expect(geo.docOverflowX, `${preset} horizontal overflow`).toBeLessThanOrEqual(1);
        expect(geo.scrollHeight, `${preset} vertical scroll (${geo.scrollHeight} vs ${geo.clientHeight})`).toBeLessThanOrEqual(geo.clientHeight + 2);
        expect(await layoutProblems(page), `${preset} layout problems`).toEqual([]);

        if (HERO_SPRITE_PRESETS.has(preset)) {
            expect(geo.actorVisible, `${preset} sprite visible`).toBe(true);
            expect(geo.actorLoaded, `${preset} sprite loaded`).toBe(true);
            expect(geo.actorRect?.height || 0, `${preset} sprite height`).toBeGreaterThanOrEqual(100);
        }

        if (preset === 'casebook-column') {
            expect(geo.pipsVisible, 'casebook party pips visible').toBe(true);
        }

        await saveScreen(page, info, `phone-${preset}`);

        if (preset === 'casebook-column') {
            await goToChoicesPage(page, true);
            await settleCssTransitions(page);
            const choiceGeo = await page.evaluate(() => {
                const scroller = document.querySelector('#bk-root .bk-scroll');
                const manuscript = document.querySelector('#bk-root .bk-manuscript');
                const mRect = manuscript?.getBoundingClientRect();
                const plaques = [...document.querySelectorAll('#bk-root .bk-plaques .bk-plaque')];
                return {
                    scrollHeight: scroller ? scroller.scrollHeight : 0,
                    clientHeight: scroller ? scroller.clientHeight : 0,
                    indices: plaques.map(p => p.dataset.bkChoiceIndex),
                    insideColumn: plaques.every(p => {
                        const r = p.getBoundingClientRect();
                        return mRect && r.left >= mRect.left - 2 && r.right <= mRect.right + 2;
                    }),
                    rerollVisible: Boolean(document.querySelector('#bk-root .bk-reroll')?.getBoundingClientRect().height >= 44),
                    sayVisible: Boolean(document.querySelector('#bk-root .bk-say-pill')?.getBoundingClientRect().height >= 44),
                };
            });
            expect(choiceGeo.scrollHeight).toBeLessThanOrEqual(choiceGeo.clientHeight + 2);
            expect(choiceGeo.indices.length).toBeGreaterThanOrEqual(2);
            expect(choiceGeo.indices[0]).toBe('1');
            expect(choiceGeo.insideColumn).toBe(true);
            expect(choiceGeo.rerollVisible).toBe(true);
            expect(choiceGeo.sayVisible).toBe(true);
            await saveScreen(page, info, 'phone-casebook-column-choices');
        }
    }

    // Verify distinct preset geometry on phone (stage height & manuscript placement genuinely differ).
    expect(measured['phantom-stage'].stageRect.height).toBeGreaterThan(measured['cinema-dock'].stageRect.height + 120);
    expect(measured['cinema-dock'].stageRect.height).toBeGreaterThan(measured['casebook-column'].stageRect.height + 30);
    expect(measured['phantom-stage'].manuscriptRect.top).toBeGreaterThan(measured['casebook-column'].manuscriptRect.top + 80);

    // 3. Test compact phone viewport (360x780) zero-scroll on Phantom Stage.
    await pickPresetAndReturn(page, true, 'phantom-stage');
    await goToFirstStoryPage(page, true);
    await page.setViewportSize({ width: 360, height: 780 });
    await settleCssTransitions(page);
    const smallGeo = await measurePhoneGeometry(page);
    expect(smallGeo.scrollHeight).toBeLessThanOrEqual(smallGeo.clientHeight + 2);
    expect(smallGeo.docOverflowX).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 393, height: 852 });
    await settleCssTransitions(page);

    // 4. Test phone slide-up overlay drawer for Sheet (without scrolling main stage).
    await press(page, page.locator(`${ROOT} .bk-tab[data-bk-tab='sheet']`), true);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveAttribute('data-bk-drawer', 'sheet');
    const closeBtn = page.locator(`${ROOT} .bk-drawer-close`);
    await expect(closeBtn).toBeVisible();
    const closeBox = await closeBtn.boundingBox();
    expect(closeBox.width).toBeGreaterThanOrEqual(44);
    expect(closeBox.height).toBeGreaterThanOrEqual(44);
    await press(page, closeBtn, true);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveAttribute('data-bk-drawer', 'closed');
});

test('desktop distinct game layouts and independent desktopPreset vs phonePreset', async ({ app }, info) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: false });
    await openMode(page);
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', 'storybook-folio');
    await beginCampaign(page, { phone: false, tier: 'alley-cat', length: 'short' });

    for (const preset of DESKTOP_SHOWCASE_PRESETS) {
        await pickPresetAndReturn(page, false, preset);
        await goToFirstStoryPage(page, false);
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', preset);
        expect(await layoutProblems(page), `desktop ${preset} problems`).toEqual([]);
        await saveScreen(page, info, `desktop-${preset}`);
    }

    // Confirm Desktop preset edits did not overwrite the default Phone preset (phantom-stage).
    const saved = await page.evaluate(async () => {
        const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
        return createApi().settings();
    });
    expect(saved.ui.desktopPreset).toBe('standing-stage');
    expect(saved.ui.phonePreset).toBe('phantom-stage');
});

test('real Linux WebKit phone rendering on Phantom Stage and Casebook Column', async ({ app }, info) => {
    test.setTimeout(240000);
    // Seed default-user settings via the fixture first, then open in real Playwright WebKit with iPhone Safari emulation.
    await app.account({
        phone: true,
        seedConversation: false,
        activeConnection: false,
        configureSettings: saved => {
            saved.oai_settings = { ...(saved.oai_settings || {}), custom_url: '', custom_model: '' };
        },
    });
    const browser = await webkit.launch({ headless: true });
    try {
        const context = await browser.newContext({
            ...IPHONE_SAFARI_CONTEXT,
            baseURL: app.url,
            viewport: { width: 393, height: 852 },
            serviceWorkers: 'block',
            reducedMotion: 'reduce',
        });
        const csrf = await (await context.request.get('/csrf-token', { headers: { Connection: 'close' } })).json();
        await context.request.post('/api/users/login', {
            headers: { 'X-CSRF-Token': csrf.token, Connection: 'close' },
            data: { handle: 'default-user', password: '' },
        });
        await installIPhoneSafari(context, { standalone: false });
        const page = await context.newPage();
        await page.route('**/api/server-admin/status', route => route.fulfill({ json: { repository: { isRepo: false } } }));
        await page.addInitScript(() => window.addEventListener('neconyan:ready', () => { window.durableFixtureAppReady = true; }, { once: true }));
        await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 60000 });
        await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 60000 });
        const skip = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
        if (await skip.isVisible().catch(() => false)) {
            await skip.click();
            await expect(page.locator('#neconyan-tour-coachmark')).toHaveCount(0);
        }
        await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
        await applyIOSOnlyCss(page);

        await openMode(page);
        await applyIOSOnlyCss(page);
        await beginCampaign(page, { phone: true, tier: 'alley-cat', length: 'short' });
        await goToFirstStoryPage(page, true);
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', 'phantom-stage');

        const phantomGeo = await measurePhoneGeometry(page);
        expect(phantomGeo.scrollHeight).toBeLessThanOrEqual(phantomGeo.clientHeight + 2);
        expect(phantomGeo.docOverflowX).toBeLessThanOrEqual(1);
        expect(phantomGeo.actorVisible).toBe(true);
        expect(phantomGeo.actorLoaded).toBe(true);
        await saveScreen(page, info, 'webkit-phone-phantom-stage');

        await pickPresetAndReturn(page, true, 'casebook-column');
        await goToFirstStoryPage(page, true);
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', 'casebook-column');
        const casebookGeo = await measurePhoneGeometry(page);
        expect(casebookGeo.scrollHeight).toBeLessThanOrEqual(casebookGeo.clientHeight + 2);
        expect(casebookGeo.docOverflowX).toBeLessThanOrEqual(1);
        expect(casebookGeo.pipsVisible).toBe(true);
        await saveScreen(page, info, 'webkit-phone-casebook-column');

        await context.close();
    } finally {
        await browser.close();
    }
});
