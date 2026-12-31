/* global document, getComputedStyle, innerHeight, innerWidth, requestAnimationFrame, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect, webkit } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { applyIOSOnlyCss, installIPhoneSafari, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, assertArtBadgeUnclipped, assertArtBadgeUnclippedAtLargeText, beginCampaign, goToChoicesPage, layoutProblems, measureArtBadgeTopbar, openAccount, openMode, openStudioTab, press, screenshot, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';

const PHONE_GAME_PRESETS = [
    'phantom-stage',
    'cinema-dock',
    'standing-stage',
    'casebook-column',
    'pantheon-plaque',
    'classic-adv',
    'nvl-overlay',
    'storybook-folio',
    'tactical-minimal',
];

const HERO_SPRITE_PRESETS = new Set(['phantom-stage', 'standing-stage', 'pantheon-plaque', 'classic-adv', 'cinema-dock', 'storybook-folio', 'tactical-minimal']);
const HEAD_SHARE = { 'gm-beau': 0.141, 'gm-bella': 0.143, 'gm-mecha-kris': 0.323 };
const DESKTOP_SHOWCASE_PRESETS = ['storybook-folio', 'phantom-stage', 'casebook-column', 'pantheon-plaque', 'cinema-dock', 'classic-adv', 'standing-stage'];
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
    return page.evaluate(heads => {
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
            sprites: [...document.querySelectorAll('#bk-root .bk-actor-slot')]
                .filter(slot => !slot.hidden && slot.getClientRects().length && getComputedStyle(slot).display !== 'none')
                .map(slot => {
                    const img = slot.querySelector('img.bk-actor-sprite');
                    const r = img.getBoundingClientRect();
                    const key = Object.keys(heads).find(k => (img.getAttribute('src') || '').includes(`${k}-`));
                    const style = getComputedStyle(slot);
                    return {
                        focus: slot.dataset.bkFocus,
                        fit: slot.dataset.bkFit || '',
                        cutout: slot.dataset.bkCutout || '',
                        opacity: Number(style.opacity),
                        filter: getComputedStyle(img).filter,
                        head: key ? Math.round(r.height * heads[key]) : null,
                    };
                }),
            stripHeight: Math.round(document.querySelector('#bk-root .bk-page[data-bk-active="true"] .bk-roll-strip:not([open])')?.getBoundingClientRect().height || 0),
            actorsOverPlate: Number(getComputedStyle(document.querySelector('#bk-root .bk-stage-actors')).zIndex)
                > Number(getComputedStyle(document.querySelector('#bk-root .bk-stage-plate')).zIndex || 0),
        };
    }, HEAD_SHARE);
}

test('phone zero-scroll layouts, elevated sprites, wireframes, Casebook inline choices and drawers', async ({ app }, info) => {
    test.setTimeout(360000);
    const { page } = await openAccount(app, { phone: true });
    await openMode(page);

    // 1. Default phone preset is Phantom Stage; Table Studio shows 9 live phone miniatures and no old wireframes.
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', 'phantom-stage');
    await press(page, page.locator(`${ROOT} .bk-hall .bk-studio-open`), true);
    await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
    await openStudioTab(page, 'layout', true);
    await expect(page.locator(`${ROOT} .bk-studio-target-btn[data-bk-target='phone']`)).toHaveAttribute('aria-pressed', 'true');
    const miniSize = selector => page.locator(selector).first().evaluate(el => {
        const r = el.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height), sprites: el.querySelectorAll('.bk-mini-sp').length };
    });
    await expect(page.locator(`${ROOT} .bk-studio-presets[data-bk-device='phone'] .bk-studio-mini`)).toHaveCount(9);
    await expect(page.locator(`${ROOT} .bk-studio-wireframe, ${ROOT} [class*='bk-wire']`)).toHaveCount(0);
    const phoneMini = await miniSize(`${ROOT} .bk-studio-mini`);
    expect(phoneMini.h).toBeGreaterThan(phoneMini.w);
    expect(phoneMini.sprites).toBeGreaterThanOrEqual(1);
    await expect(page.locator(`${ROOT} .bk-studio-preset[data-bk-preset='phantom-stage']`)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator(`${ROOT} .bk-studio-preset .bk-studio-chip`).first()).toContainText('Solo');
    const showMinis = () => page.locator(`${ROOT} .bk-studio-presets`).evaluate(el => el.scrollIntoView({ block: 'start' }));
    await showMinis();
    await settleCssTransitions(page);
    await saveScreen(page, info, 'phone-studio-miniatures-phone');
    await press(page, page.locator(`${ROOT} .bk-studio-target-btn[data-bk-target='desktop']`), true);
    await expect(page.locator(`${ROOT} .bk-studio-presets[data-bk-device='desktop'] .bk-studio-mini`)).toHaveCount(9);
    const desktopMini = await miniSize(`${ROOT} .bk-studio-mini`);
    expect(desktopMini.w).toBeGreaterThan(desktopMini.h);
    await expect(page.locator(`${ROOT} .bk-studio-preset[data-bk-preset='storybook-folio']`)).toHaveAttribute('aria-pressed', 'true');
    await showMinis();
    await settleCssTransitions(page);
    await saveScreen(page, info, 'phone-studio-miniatures-desktop');
    await press(page, page.locator(`${ROOT} .bk-studio-target-btn[data-bk-target='phone']`), true);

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
            const gm = geo.sprites.find(s => s.head);
            expect(gm?.fit, `${preset} head-fit placement`).toBe('head');
            expect(gm?.head || 0, `${preset} zoomed-in GM head`).toBeGreaterThanOrEqual(90);
        }
        for (const sprite of geo.sprites) {
            expect(sprite.opacity, `${preset} ${sprite.focus} sprite stays solid`).toBe(1);
            if (sprite.focus === 'listening') expect(sprite.filter, `${preset} greyed listener`).toContain('grayscale');
        }
        expect(geo.actorsOverPlate, `${preset} sprites above the location card`).toBe(true);
        if (geo.stripHeight) expect(geo.stripHeight, `${preset} roll strip height`).toBeLessThanOrEqual(30);

        if (preset === 'casebook-column') {
            expect(geo.pipsVisible, 'casebook party pips visible').toBe(true);
        }

        await saveScreen(page, info, `phone-${preset}`);

        if (preset === 'casebook-column') {
            await goToChoicesPage(page, true);
            const choicePages = page.locator(`${ROOT} .bk-story-pager .bk-page--choices`);
            const pageCount = await choicePages.count();
            expect(pageCount).toBeGreaterThan(0);
            const indices = [];
            let rerollVisible = false;
            let sayVisible = false;
            for (let i = 0; i < pageCount; i += 1) {
                const active = choicePages.nth(i);
                await expect(active).toHaveAttribute('data-bk-active', 'true');
                await expect.poll(() => active.evaluate(slide => Math.abs(
                    slide.getBoundingClientRect().left - slide.parentElement.getBoundingClientRect().left,
                ))).toBeLessThanOrEqual(4);
                await settleCssTransitions(page);
                const choiceGeo = await active.evaluate(slide => {
                    const scroller = document.querySelector('#bk-root .bk-scroll');
                    const mRect = slide.closest('.bk-manuscript')?.getBoundingClientRect();
                    const plaques = [...slide.querySelectorAll('.bk-plaques .bk-plaque')];
                    return {
                        scrollHeight: scroller ? scroller.scrollHeight : 0,
                        clientHeight: scroller ? scroller.clientHeight : 0,
                        indices: plaques.map(p => p.dataset.bkChoiceIndex),
                        insideColumn: plaques.every(p => {
                            const r = p.getBoundingClientRect();
                            return mRect && r.left >= mRect.left - 2 && r.right <= mRect.right + 2;
                        }),
                        rerollVisible: Boolean(slide.querySelector('.bk-reroll')?.getBoundingClientRect().height >= 44),
                        sayVisible: Boolean(slide.querySelector('.bk-say-pill')?.getBoundingClientRect().height >= 44),
                    };
                });
                expect(choiceGeo.scrollHeight).toBeLessThanOrEqual(choiceGeo.clientHeight + 2);
                expect(choiceGeo.insideColumn, `choices page ${i + 1} stays within the column`).toBe(true);
                indices.push(...choiceGeo.indices);
                rerollVisible ||= choiceGeo.rerollVisible;
                sayVisible ||= choiceGeo.sayVisible;
                if (i === 0) await saveScreen(page, info, 'phone-casebook-column-choices');
                if (i + 1 < pageCount) await press(page, page.locator(`${ROOT} .bk-story-pager .bk-pager-next`), true);
            }
            expect(indices.length).toBeGreaterThanOrEqual(2);
            expect(indices[0]).toBe('1');
            expect(rerollVisible).toBe(true);
            expect(sayVisible).toBe(true);
        }
    }

    // Verify distinct preset geometry on phone (stage height & manuscript placement genuinely differ).
    expect(measured['phantom-stage'].stageRect.height).toBeGreaterThan(measured['cinema-dock'].stageRect.height + 120);
    expect(measured['cinema-dock'].stageRect.height).toBeGreaterThan(measured['casebook-column'].stageRect.height + 30);
    const phantom = measured['phantom-stage'];
    const casebook = measured['casebook-column'];
    // Phantom overlays the stage; Casebook starts below it in a separate row.
    expect(phantom.stageRect.bottom - phantom.bubbleRect.top).toBeGreaterThan(80);
    expect(casebook.bubbleRect.top).toBeGreaterThanOrEqual(casebook.stageRect.bottom);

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
    test.setTimeout(360000);
    const { page } = await openAccount(app, { phone: false });
    await openMode(page);
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', 'storybook-folio');
    await beginCampaign(page, { phone: false, tier: 'alley-cat', length: 'short' });

    for (const preset of DESKTOP_SHOWCASE_PRESETS) {
        await pickPresetAndReturn(page, false, preset);
        await goToFirstStoryPage(page, false);
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', preset);
        expect(await layoutProblems(page), `desktop ${preset} problems`).toEqual([]);
        const geo = await measurePhoneGeometry(page);
        const gm = geo.sprites.find(s => s.head);
        expect(gm?.head || 0, `desktop ${preset} zoomed-in GM head`).toBeGreaterThanOrEqual(90);
        expect(geo.sprites.every(s => s.opacity === 1), `desktop ${preset} solid sprites`).toBe(true);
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
        await fillActivePage(page);
        const casebookTrack = await measureCasebookTrack(page);
        expect(casebookTrack.pageGap, JSON.stringify(casebookTrack)).toBeLessThanOrEqual(2);
        expect(casebookTrack.scrollable).toBe(true);
        await saveScreen(page, info, 'webkit-phone-casebook-column');

        await context.close();
    } finally {
        await browser.close();
    }
});

test('images load cleanly without distortion or clipping across Hall, Setup, Table, Studios, Battle, and Medallions', async ({ app }) => {
    test.setTimeout(180000);
    const { page } = await openAccount(app, { phone: true });
    const failedImgResponses = [];
    page.on('response', response => {
        if (response.url().includes('/img/boxes-and-kitties/') && response.status() >= 400) {
            failedImgResponses.push({ status: response.status(), url: response.url() });
        }
    });

    async function assertAllVisibleImagesHealthy(surfaceLabel) {
        await expect.poll(async () => page.evaluate(() => {
            const imgs = [...document.querySelectorAll('#bk-root img')];
            const broken = [];
            const distorted = [];
            for (const img of imgs) {
                const cs = getComputedStyle(img);
                const r = img.getBoundingClientRect();
                if (cs.display === 'none' || cs.visibility === 'hidden' || r.width === 0 || r.height === 0) continue;
                if (!img.complete || img.naturalWidth === 0 || img.naturalHeight === 0) {
                    broken.push({ cls: img.className, src: img.getAttribute('src') });
                    continue;
                }
                const fit = cs.objectFit;
                if (fit === 'fill' || !fit) {
                    const natRatio = img.naturalWidth / img.naturalHeight;
                    const renRatio = r.width / r.height;
                    if (Math.abs(natRatio - renRatio) / Math.max(natRatio, renRatio) > 0.08) {
                        distorted.push({ cls: img.className, nat: [img.naturalWidth, img.naturalHeight], ren: [Math.round(r.width), Math.round(r.height)] });
                    }
                }
            }
            return { broken, distorted };
        }), { timeout: 15000, message: `${surfaceLabel}: all visible images healthy without distortion` }).toEqual({ broken: [], distorted: [] });
    }

    // 1. Hall
    await openMode(page);
    await assertAllVisibleImagesHealthy('Hall');

    // Verify core GM sprites (Beau at his original 803x1205, Bella 512x768) and core backgrounds (1280x720) served live.
    const coreDims = await page.evaluate(async () => {
        const probe = src => new Promise((resolve, reject) => {
            const img = new window.Image();
            img.onload = () => resolve({ src, w: img.naturalWidth, h: img.naturalHeight });
            img.onerror = () => reject(new Error(`failed to load ${src}`));
            img.src = src;
        });
        return Promise.all([
            probe('img/boxes-and-kitties/core/gm-beau-neutral.webp'),
            probe('img/boxes-and-kitties/core/gm-bella-neutral.webp'),
            probe('img/boxes-and-kitties/core/bg-hf-royal-road.webp'),
            probe('img/boxes-and-kitties/core/bg-cm-tea-shop.webp'),
        ]);
    });
    expect(coreDims[0]).toMatchObject({ w: 803, h: 1205 });
    expect(coreDims[1]).toMatchObject({ w: 512, h: 768 });
    expect(coreDims[2]).toMatchObject({ w: 1280, h: 720 });
    expect(coreDims[3]).toMatchObject({ w: 1280, h: 720 });

    // 2 & 3. Setup (including GM picker sprites) -> Table
    await beginCampaign(page, {
        phone: true,
        gm: 'beau',
        beforeBegin: async () => {
            await assertAllVisibleImagesHealthy('Setup');
        },
    });
    await goToFirstStoryPage(page, true);
    await assertAllVisibleImagesHealthy('Table');

    // 4. Face-first bust actor token check: lazy battle CSS frames standing art with object-fit: cover and calibrated focal point.
    const medallionCheck = await page.evaluate(async () => {
        if (!document.getElementById('bk-battle-stylesheet')) {
            const link = document.createElement('link');
            link.id = 'bk-battle-stylesheet';
            link.rel = 'stylesheet';
            link.href = 'css/neconyan-boxes-and-kitties-battle.css';
            await new Promise(resolve => { link.onload = resolve; link.onerror = resolve; document.head.appendChild(link); });
        }
        const { actorToken } = await import('/scripts/boxes-and-kitties/components/actor.js');
        const host = document.createElement('div');
        host.style.cssText = 'position:fixed;left:12px;top:12px;width:156px;z-index:9999;';
        const token = actorToken(
            { id: 'beau', name: 'Beau', kind: 'gm', hp: 10, hpMax: 10 },
            { art: { url: 'img/boxes-and-kitties/core/gm-beau-neutral.webp', focal: { x: 50, y: 20, framing: 'standing' } } },
        );
        host.appendChild(token);
        document.querySelector('#bk-root').appendChild(host);
        const img = token.querySelector('.bk-actor-sprite');
        await new Promise(resolve => { if (img.complete) resolve(); else { img.onload = resolve; img.onerror = resolve; } });
        for (let i = 0; i < 10; i += 1) {
            await new Promise(resolve => requestAnimationFrame(resolve));
        }
        const med = token.querySelector('.bk-medallion').getBoundingClientRect();
        const r = img.getBoundingClientRect();
        const cs = getComputedStyle(img);
        const result = {
            medW: Math.round(med.width),
            medH: Math.round(med.height),
            medInnerH: token.querySelector('.bk-medallion').clientHeight,
            imgW: Math.round(r.width),
            imgH: Math.round(r.height),
            objectFit: cs.objectFit,
            objectPosition: cs.objectPosition,
            fitted: `${token.querySelector('.bk-medallion').style.getPropertyValue('--bk-focal-x')} ${token.querySelector('.bk-medallion').style.getPropertyValue('--bk-focal-y')}`,
            natW: img.naturalWidth,
            natH: img.naturalHeight,
        };
        host.remove();
        return result;
    });
    expect(medallionCheck.medW).toBeGreaterThanOrEqual(120);
    // Wave 2 keeps phone foe medallions compact (72px) so the battle plate leaves room for the move deck.
    expect(medallionCheck.medH).toBeGreaterThanOrEqual(64);
    expect(medallionCheck.imgW).toBeGreaterThanOrEqual(medallionCheck.medW);
    // The sprite fills the medallion's padding box; the bottom rule sits outside it.
    expect(medallionCheck.imgH).toBeGreaterThanOrEqual(medallionCheck.medInnerH);
    expect(medallionCheck.objectFit).toBe('cover');
    // The bust fitter frames the head from the sprite's own pixels, so the crop follows its measured focal point.
    expect(medallionCheck.objectPosition).toBe(medallionCheck.fitted);
    const [fitX, fitY] = medallionCheck.objectPosition.split(' ').map(parseFloat);
    expect(fitX).toBeGreaterThanOrEqual(30);
    expect(fitX).toBeLessThanOrEqual(70);
    expect(fitY).toBeLessThanOrEqual(30);
    expect(medallionCheck.natW).toBe(803);
    expect(medallionCheck.natH).toBe(1205);

    // 5. Table Studio (zero 404 preview sprite!)
    await openStudioFromTable(page, true);
    await assertAllVisibleImagesHealthy('Table Studio');
    const studioSpriteLoaded = await page.evaluate(() => {
        const actorImg = document.querySelector('#bk-root .bk-studio-actor-img');
        return Boolean(actorImg && actorImg.complete && actorImg.naturalWidth === 803 && actorImg.naturalHeight === 1205);
    });
    expect(studioSpriteLoaded).toBe(true);

    // 6. Workshop (upload a real portrait sprite as the Persona base and verify it fits its standing frame!)
    await press(page, page.locator(`${ROOT} .bk-studio-back`), true);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await press(page, page.locator(`${ROOT} .bk-menu-button`), true);
    await press(page, page.locator(`${ROOT} .bk-menu .bk-asset-studio-open`), true);
    await expect(page.locator(`${ROOT} .bk-asset-studio`)).toBeVisible({ timeout: 30000 });
    await press(page, page.locator(`${ROOT} .bk-ws-row[data-bk-key='pc']`), true);
    const spriteFile = new URL('../public/img/boxes-and-kitties/core/gm-beau-neutral.webp', import.meta.url).pathname;
    await page.locator(`${ROOT} .bk-ws-person .bk-as-file-input`).setInputFiles(spriteFile);
    await expect(page.locator(`${ROOT} .bk-ws-face[data-bk-face='neutral']`)).toHaveAttribute('data-bk-state', 'custom', { timeout: 20000 });
    await expect(page.locator(`${ROOT} .bk-ws-stand-img`)).toBeVisible({ timeout: 15000 });
    await assertAllVisibleImagesHealthy('Workshop');
    const thumbFit = await page.evaluate(() => {
        const wrap = document.querySelector('#bk-root .bk-ws-stand');
        const img = wrap?.querySelector('.bk-ws-stand-img');
        const wr = wrap.getBoundingClientRect();
        const ir = img.getBoundingClientRect();
        return {
            wrapW: Math.round(wr.width),
            imgW: Math.round(ir.width),
            imgH: Math.round(ir.height),
            objectFit: getComputedStyle(img).objectFit,
            overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
    });
    expect(thumbFit.imgW).toBeLessThanOrEqual(thumbFit.wrapW + 2);
    expect(thumbFit.imgH).toBeGreaterThan(100);
    expect(thumbFit.objectFit).toBe('contain');
    expect(thumbFit.overflow).toBeLessThanOrEqual(0);

    // 7. Battle stage image health & medallion check via real createBattleView()
    const battleAudit = await page.evaluate(async () => {
        const { createBattleView } = await import('/scripts/boxes-and-kitties/views/battle.js');
        const host = document.createElement('div');
        host.className = 'bk-battle-probe';
        document.querySelector('#bk-root').appendChild(host);
        const bv = createBattleView();
        host.appendChild(bv.stage);
        bv.update({
            art: {
                sceneBg: 'img/boxes-and-kitties/core/bg-hf-royal-road.webp',
                actorSprites: {
                    'enemy:foe-1': 'img/boxes-and-kitties/core/gm-bella-grim.webp',
                    'party:ally-1': 'img/boxes-and-kitties/core/gm-beau-neutral.webp',
                },
            },
            state: {
                battle: {
                    frame: 'fight',
                    name: 'Bridge Skirmish',
                    round: 1,
                    pool: 'health',
                    actors: [
                        { id: 'foe-1', side: 'foe', kind: 'foe', name: 'Thorn Cat', hp: 10, hpMax: 10 },
                        { id: 'ally-1', side: 'party', kind: 'member', role: 'vanguard', name: 'Companion', hp: 12, hpMax: 12 },
                    ],
                    intents: [],
                },
            },
        });
        const imgs = [...host.querySelectorAll('img')];
        await Promise.all(imgs.map(img => new Promise(resolve => {
            if (img.complete) resolve();
            else { img.onload = resolve; img.onerror = resolve; }
        })));
        const broken = imgs.filter(img => !img.complete || img.naturalWidth === 0).map(img => img.getAttribute('src'));
        const medallions = [...host.querySelectorAll('.bk-medallion[data-bk-has-sprite="true"]')].map(med => {
            const img = med.querySelector('.bk-actor-sprite');
            const mr = med.getBoundingClientRect();
            const ir = img.getBoundingClientRect();
            const cs = getComputedStyle(img);
            return {
                medW: Math.round(mr.width),
                medH: med.clientHeight,
                imgW: Math.round(ir.width),
                imgH: Math.round(ir.height),
                objectFit: cs.objectFit,
                objectPosition: cs.objectPosition,
                fitted: `${med.style.getPropertyValue('--bk-focal-x')} ${med.style.getPropertyValue('--bk-focal-y')}`,
            };
        });
        host.remove();
        return { imgCount: imgs.length, broken, medallions };
    });
    expect(battleAudit.imgCount).toBeGreaterThanOrEqual(3);
    expect(battleAudit.broken).toEqual([]);
    for (const m of battleAudit.medallions) {
        expect(m.imgW).toBeGreaterThanOrEqual(m.medW);
        expect(m.imgH).toBeGreaterThanOrEqual(m.medH);
        expect(m.objectFit).toBe('cover');
        expect(m.objectPosition).toBe(m.fitted);
        const [x, y] = m.objectPosition.split(' ').map(parseFloat);
        expect(x).toBeGreaterThanOrEqual(30);
        expect(x).toBeLessThanOrEqual(70);
        expect(y).toBeLessThanOrEqual(30);
    }
    expect(failedImgResponses).toEqual([]);
});

function measureCasebookTrack(page) {
    return page.evaluate(() => {
        const box = selector => document.querySelector(`#bk-root ${selector}`)?.getBoundingClientRect() || null;
        const active = document.querySelector('#bk-root .bk-story-pager .bk-page[data-bk-active="true"]');
        const pages = box('.bk-story-pager .bk-pages');
        const page = active.getBoundingClientRect();
        const bar = box('.bk-story-pager .bk-pager-bar') || box('.bk-pager-bar');
        return {
            pagesBottom: Math.round(pages.bottom),
            pageTop: Math.round(page.top),
            pageBottom: Math.round(page.bottom),
            pageGap: Math.round(pages.bottom - page.bottom),
            barGap: bar ? Math.round(bar.top - page.bottom) : 0,
            scrollable: active.scrollHeight > active.clientHeight + 1,
            overflowY: getComputedStyle(active).overflowY,
        };
    });
}

async function fillActivePage(page) {
    await page.evaluate(() => {
        const active = document.querySelector('#bk-root .bk-story-pager .bk-page[data-bk-active="true"]');
        const extra = document.createElement('p');
        extra.textContent = 'The lantern light pools on wet stone while the harbour bells count the hour. '.repeat(18);
        active.querySelector('.bk-bubble').append(extra);
        // The synthetic paragraph bypasses the fitter. Model its full-content fallback.
        active.classList.add('bk-page--full-content');
    });
    await settleCssTransitions(page);
}

test('desktop Casebook Column shows one page at a time with manual progression', async ({ app }, info) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: false });
    await openMode(page);
    await beginCampaign(page, { phone: false, tier: 'alley-cat', length: 'short' });
    await pickPresetAndReturn(page, false, 'casebook-column');
    await goToFirstStoryPage(page, false);
    const pager = page.locator(`${ROOT} .bk-story-pager`);
    await expect(pager).not.toHaveAttribute('data-bk-tape', 'true');
    await fillActivePage(page);

    const checkSingleOpen = async (expectedActive) => {
        const state = await page.evaluate(() => {
            const pages = [...document.querySelectorAll('#bk-root .bk-story-pager .bk-pages > .bk-page')];
            return {
                active: pages.findIndex(p => p.dataset.bkActive === 'true'),
                open: pages.map(p => !p.inert && p.getAttribute('aria-hidden') === 'false'),
            };
        });
        expect(state.active).toBe(expectedActive);
        expect(state.open.filter(Boolean).length).toBe(1);
        expect(state.open[expectedActive]).toBe(true);
    };

    await checkSingleOpen(0);
    await saveScreen(page, info, 'desktop-casebook-single-page-1');
    const track = await measureCasebookTrack(page);
    expect(track.overflowY).toBe('auto');
    expect(track.scrollable).toBe(true);
    expect(track.barGap).toBeLessThanOrEqual(16);

    // Click Next moves strictly to page 2 while hiding page 1 and later pages.
    await press(page, pager.locator('.bk-pager-next'), false);
    await settleCssTransitions(page);
    await checkSingleOpen(1);
    await saveScreen(page, info, 'desktop-casebook-single-page-2');

    // Click Previous moves back to page 1.
    await press(page, pager.locator('.bk-pager-prev'), false);
    await settleCssTransitions(page);
    await checkSingleOpen(0);

    // Keyboard ArrowRight / ArrowLeft / Space advance or rewind one page without double-skipping.
    await page.keyboard.press('ArrowRight');
    await settleCssTransitions(page);
    await checkSingleOpen(1);
    await page.keyboard.press('ArrowLeft');
    await settleCssTransitions(page);
    await checkSingleOpen(0);
    await page.keyboard.press('Space');
    await settleCssTransitions(page);
    await checkSingleOpen(1);

    // Space/Arrow keys inside a focused text box must not turn pages.
    await page.evaluate(() => {
        const input = document.createElement('input');
        input.id = 'bk-test-focus-input';
        document.querySelector('#bk-root')?.append(input);
        input.focus();
    });
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Space');
    await checkSingleOpen(1);
    await page.evaluate(() => document.querySelector('#bk-test-focus-input')?.remove());

    expect(await layoutProblems(page), 'casebook single page problems').toEqual([]);
});

test('phone Casebook Column active page fills the track down to the pager', async ({ app }, info) => {
    const phone = true;
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone });
    await openMode(page);
    await beginCampaign(page, { phone, tier: 'alley-cat', length: 'short' });
    await pickPresetAndReturn(page, phone, 'casebook-column');
    await goToFirstStoryPage(page, phone);
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', 'casebook-column');
    await expect(page.locator(`${ROOT} .bk-story-pager`)).not.toHaveAttribute('data-bk-tape', 'true');
    const fitted = await measureCasebookTrack(page);
    expect(fitted.overflowY).toBe('clip');
    expect(fitted.scrollable).toBe(false);
    await fillActivePage(page);
    const track = await measureCasebookTrack(page);
    await saveScreen(page, info, 'phone-casebook-track');
    expect(track.pageGap, JSON.stringify(track)).toBeLessThanOrEqual(2);
    expect(track.barGap, JSON.stringify(track)).toBeLessThanOrEqual(16);
    expect(track.scrollable).toBe(true);
    expect(track.overflowY).toBe('auto');
    expect(await layoutProblems(page), 'casebook track problems').toEqual([]);
    const geo = await measurePhoneGeometry(page);
    expect(geo.scrollHeight).toBeLessThanOrEqual(geo.clientHeight + 2);
});

test('phone campaign shows no art badge while nothing is being drawn', async ({ app }) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: true });
    await openMode(page);
    await beginCampaign(page, { phone: true, tier: 'alley-cat', length: 'short' });
    await waitForChoices(page);
    const badge = page.locator(`${ROOT} .bk-topbar [data-bk-art-progress]`);
    await expect(badge).toHaveCount(1);
    await expect(badge).toHaveAttribute('hidden', /.*/);
    await expect(badge).toBeHidden();
});

for (const phone of [true, false]) {
    test(`${phone ? 'phone' : 'desktop'} table stays inside the screen while art is drawing`, async ({ app }, info) => {
        test.setTimeout(phone ? 420000 : 240000);
        const { page } = await openAccount(app, { phone });
        // The mock only changes campaign snapshots, so read them through polling instead of the live stream.
        await page.evaluate(() => { window.EventSource = undefined; });
        let pending = 0;
        await page.route(url => /\/api\/boxes-and-kitties\/campaigns\/[^/]+$/.test(url.pathname), async route => {
            if (route.request().method() !== 'GET') return route.continue();
            const response = await route.fetch();
            const body = await response.json();
            body.artJobs = { ...(body.artJobs || {}), pendingCount: pending };
            await route.fulfill({ response, json: body });
        });
        await openMode(page);
        await beginCampaign(page, { phone, tier: 'alley-cat', length: 'short' });
        await waitForChoices(page);
        const badge = page.locator(`${ROOT} .bk-topbar [data-bk-art-progress]`);
        await expect(badge).toBeHidden({ timeout: 8000 });
        const idleNormal = await measureArtBadgeTopbar(page);
        pending = 2;
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await expect(badge).toBeVisible({ timeout: 8000 });
        await expect(badge).toHaveText('Drawing art (2)');
        const activeFit = await assertArtBadgeUnclipped(page, 'Drawing art (2)');
        if (phone) {
            expect(activeFit.wrapped, JSON.stringify(activeFit)).toBe(true);
            expect(activeFit.ownRow, JSON.stringify(activeFit)).toBe(true);
            expect(await measureArtBadgeTopbar(page), 'active badge keeps the phone topbar layout').toEqual(idleNormal);
        }
        for (const preset of phone ? PHONE_GAME_PRESETS : ['phantom-stage']) {
            await pickPresetAndReturn(page, phone, preset);
            await expect(badge).toBeVisible();
            await expect(badge).toHaveText('Drawing art (2)');
            const fit = await assertArtBadgeUnclipped(page, 'Drawing art (2)');
            const detail = `${preset} ${JSON.stringify(fit)}`;
            expect(fit.docOverflowX, detail).toBeLessThanOrEqual(0);
            expect(fit.viewOverflowX, detail).toBeLessThanOrEqual(0);
            expect(fit.barOverflowX, detail).toBeLessThanOrEqual(0);
            expect(fit.menuRight, detail).toBeLessThanOrEqual(fit.width);
            if (phone) {
                expect(fit.viewWidth, detail).toBe(fit.width);
                expect(fit.wrapped, detail).toBe(true);
                expect(fit.ownRow, detail).toBe(true);
                expect(await measureArtBadgeTopbar(page), `${preset} active badge keeps the phone topbar layout`).toEqual(idleNormal);
            }
        }
        pending = 3;
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await expect(badge).toHaveText('Drawing art (3)', { timeout: 8000 });
        pending = 0;
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await expect(badge).toBeHidden({ timeout: 8000 });
        expect(await measureArtBadgeTopbar(page), 'cleared badge restores the topbar').toEqual(idleNormal);
        await page.evaluate(() => { document.documentElement.style.fontSize = '24px'; });
        try {
            const idleLarge = await measureArtBadgeTopbar(page);
            pending = 3;
            await page.evaluate(() => window.dispatchEvent(new Event('online')));
            await expect(badge).toHaveText('Drawing art (3)', { timeout: 8000 });
            const large = await assertArtBadgeUnclippedAtLargeText(page, 'Drawing art (3)', { expectWrapped: phone, expectOwnRow: phone, keepFont: true });
            expect(parseFloat(large.fontSize)).toBeGreaterThan(14);
            if (phone) expect(await measureArtBadgeTopbar(page), 'large active badge keeps the phone topbar layout').toEqual(idleLarge);
            pending = 0;
            await page.evaluate(() => window.dispatchEvent(new Event('online')));
            await expect(badge).toBeHidden({ timeout: 8000 });
            expect(await measureArtBadgeTopbar(page), 'large cleared badge restores the topbar').toEqual(idleLarge);
        } finally {
            await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
        }
        await saveScreen(page, info, `${phone ? 'phone' : 'desktop'}-art-badge-topbar`);
    });
}

test('phone no-model notice leaves names, titles and the story in sight in every layout', async ({ app }, info) => {
    test.setTimeout(480000);
    const { page } = await openAccount(app, {
        phone: true,
        configureSettings: saved => {
            saved.main_api = 'openai';
            saved.oai_settings = { ...saved.oai_settings, chat_completion_source: 'custom', custom_url: '', custom_model: '' };
        },
    });
    await openMode(page);
    await beginCampaign(page, { phone: true, tier: 'alley-cat', length: 'short' });
    await waitForChoices(page);
    await expect(page.locator(`${ROOT} .bk-table-notice [data-bk-notice='no_connection']`)).toBeVisible({ timeout: 15000 });
    for (const preset of PHONE_GAME_PRESETS) {
        await page.setViewportSize({ width: 393, height: 852 });
        await pickPresetAndReturn(page, true, preset);
        await goToFirstStoryPage(page, true);
        for (const height of [852, 660, 560]) {
            await page.setViewportSize({ width: 393, height });
            await settleCssTransitions(page);
            const covered = await page.evaluate(() => [...document.querySelectorAll('#bk-root *')].filter(el => {
                if (el.children.length || !el.textContent.trim() || el.closest('.bk-table-notice')) return false;
                const r = el.getBoundingClientRect();
                if (!r.width || !r.height) return false;
                return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('.bk-table-notice');
            }).map(el => `${el.className}|${el.textContent.trim().slice(0, 24)}`));
            expect(covered, `${preset} at 393x${height}`).toEqual([]);
            // The notice must not push the speaker's name or the story itself out of sight.
            const inSight = await page.evaluate(() => {
                const active = document.querySelector('#bk-root .bk-story-pager .bk-page[data-bk-active="true"]');
                return ['.bk-bubble-name', '.bk-bubble-text'].map(selector => {
                    const el = active?.querySelector(selector);
                    if (!el) return selector === '.bk-bubble-name';
                    const r = el.getBoundingClientRect();
                    return Boolean(active.contains(document.elementFromPoint(r.x + Math.min(24, r.width / 2), r.y + Math.min(8, r.height / 2))));
                });
            });
            expect(inSight, `${preset} speaker name and story text visible at 393x${height}`).toEqual([true, true]);
        }
    }
    await saveScreen(page, info, 'phone-no-model-notice');
});
