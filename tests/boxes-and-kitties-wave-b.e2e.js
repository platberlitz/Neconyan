/* global document, getComputedStyle, innerWidth, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { MODEL, test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT,
    beginCampaign,
    chooseBest,
    findEncounter,
    goToChoicesPage,
    goToSetupStep,
    openAccount,
    openMode,
    openStudioTab,
    press,
    showStudioPreview,
    waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';

test.describe.configure({ mode: 'serial' });

const SCREENS_DIR = process.env.NECONYAN_BK_SCREENS_DIR || '/tmp/opencode/bk-wave-b-screens';
const CAMPAIGN_URL = /\/api\/boxes-and-kitties\/campaigns\/[^/?]+(?:\?.*)?$/;
const STREAM_URL = /\/api\/boxes-and-kitties\/campaigns\/[^/?]+\/stream/;

function saveShot(page, name) {
    fs.mkdirSync(SCREENS_DIR, { recursive: true });
    return page.evaluate(() => document.fonts?.ready).then(() =>
        page.screenshot({ path: path.join(SCREENS_DIR, name) }),
    );
}

function relativeLuminance(r, g, b) {
    const ch = (v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}

function contrastRatio(a, b) {
    const l1 = relativeLuminance(a[0], a[1], a[2]);
    const l2 = relativeLuminance(b[0], b[1], b[2]);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function rectsOverlap(a, b, tol = 2) {
    if (!a || !b) return false;
    return a.left < b.right - tol && a.right > b.left + tol && a.top < b.bottom - tol && a.bottom > b.top + tol;
}

async function samplePillColors(page, selector) {
    return page.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const parse = (cssColor) => {
            const canvas = document.createElement('canvas');
            canvas.width = 1;
            canvas.height = 1;
            const ctx = canvas.getContext('2d');
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = cssColor;
            ctx.fillRect(0, 0, 1, 1);
            const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
            return [r, g, b, a];
        };
        const style = getComputedStyle(el);
        const probe = document.createElement('span');
        probe.style.cssText = 'position:fixed;visibility:hidden;background:var(--neco-ginger);color:var(--neco-on-accent);';
        el.parentElement.appendChild(probe);
        const probeStyle = getComputedStyle(probe);
        const gingerCss = probeStyle.backgroundColor;
        const onAccentCss = probeStyle.color;
        probe.remove();
        return {
            bg: parse(style.backgroundColor),
            fg: parse(style.color),
            ginger: parse(gingerCss),
            onAccent: parse(onAccentCss),
        };
    }, selector);
}

async function openStudioFromTable(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await expect(page.locator(`${ROOT} .bk-menu .bk-studio-open`)).toBeVisible({ timeout: 10000 });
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

function closeRgb(a, b, maxDiff = 18) {
    return Math.abs(a[0] - b[0]) <= maxDiff && Math.abs(a[1] - b[1]) <= maxDiff && Math.abs(a[2] - b[2]) <= maxDiff;
}

test('Wave B phone: B1 active pills, B2 two-line nametag, B3 bottom dock, B4/B5 sprites & Phantom, B7 studio preview, B9 working page, B10 left menu', async ({ app }) => {
    test.setTimeout(300000);
    const { page } = await openAccount(app, { phone: true });
    await openMode(page);

    // B1: Active Setup step 2 pill uses --neco-ginger + --neco-on-accent across Calico & non-Calico shells + Mint Glass / Plum Wine accents.
    await press(page, page.locator(`${ROOT} .bk-new-game`), true);
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
    await goToSetupStep(page, 'gm', true);
    await settleCssTransitions(page);

    const activeStepSel = `${ROOT} .bk-wizard-step[aria-current='step']`;
    const calicoColors = await samplePillColors(page, activeStepSel);
    expect(calicoColors).not.toBeNull();
    expect(closeRgb(calicoColors.bg, calicoColors.ginger)).toBe(true);
    expect(contrastRatio(calicoColors.bg, calicoColors.fg)).toBeGreaterThanOrEqual(4.5);
    await saveShot(page, 'phone-setup-active-pill.png');

    const initialAccentRgba = await page.evaluate(() => {
        const probe = document.createElement('span');
        probe.style.cssText = 'position:fixed;visibility:hidden;background:var(--neco-ginger);';
        document.body.appendChild(probe);
        const bg = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return bg;
    });

    // Verify non-Calico shell styles and pale/dark Accent Profiles keep active pill ginger contrast.
    try {
        for (const style of ['windows-98', 'clean-minimal', 'slate-flat']) {
            await page.evaluate((s) => {
                window.NeconyanShell?.setShellTheme?.(s);
            }, style);
            await settleCssTransitions(page);
            const c = await samplePillColors(page, activeStepSel);
            expect(closeRgb(c.bg, c.ginger), `${style} active pill bg matches ginger`).toBe(true);
            expect(contrastRatio(c.bg, c.fg), `${style} active pill contrast`).toBeGreaterThanOrEqual(4.5);
        }
        await page.evaluate(() => window.NeconyanShell?.setShellTheme?.('calico'));
        await settleCssTransitions(page);

        for (const rgba of ['rgba(110, 231, 183, 1)', 'rgba(126, 34, 206, 1)']) {
            await page.evaluate((color) => {
                const picker = document.querySelector('#sb-accent-primary-picker');
                if (picker) picker.dispatchEvent(new CustomEvent('change', { detail: { rgba: color } }));
            }, rgba);
            await settleCssTransitions(page);
            const c = await samplePillColors(page, activeStepSel);
            expect(closeRgb(c.bg, c.ginger), `accent ${rgba} active pill bg`).toBe(true);
            expect(contrastRatio(c.bg, c.fg), `accent ${rgba} active pill contrast`).toBeGreaterThanOrEqual(4.5);
        }
    } finally {
        await page.evaluate((rgba) => {
            window.NeconyanShell?.setShellTheme?.('calico');
            const picker = document.querySelector('#sb-accent-primary-picker');
            if (picker && rgba) picker.dispatchEvent(new CustomEvent('change', { detail: { rgba } }));
        }, initialAccentRgba);
        await settleCssTransitions(page);
    }

    // Complete setup to reach the Table on Phantom Stage.
    await goToSetupStep(page, 'character', true);
    await page.locator('#bk-setup-name').fill('Wren Ashdown');
    await goToSetupStep(page, 'rules', true);
    await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='tier'][data-bk-option='alley-cat']`), true);
    await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='length'][data-bk-option='short']`), true);
    await goToSetupStep(page, 'terms', true);
    await press(page, page.locator('#bk-setup-accept'), true);
    await press(page, page.locator(`${ROOT} .bk-begin`), true);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
    await waitForChoices(page);
    await settleCssTransitions(page);

    // B10: More menu items are left-justified.
    await press(page, page.locator(`${ROOT} .bk-menu-button`), true);
    await expect(page.locator(`${ROOT} .bk-menu .bk-menu-item`).first()).toBeVisible();
    const menuAlign = await page.evaluate(() =>
        [...document.querySelectorAll('#bk-root .bk-menu .bk-menu-item')].map((el) => {
            const s = getComputedStyle(el);
            return { text: el.textContent.trim(), justify: s.justifyContent, align: s.textAlign };
        }),
    );
    expect(menuAlign.length).toBeGreaterThan(2);
    for (const item of menuAlign) {
        expect(item.justify, `menu item ${item.text}`).toMatch(/^(flex-start|flow-start)$/);
        expect(item.align, `menu item ${item.text}`).toBe('left');
    }
    await saveShot(page, 'phone-more-menu-left.png');

    // B7: Open Table Studio from menu and verify phone preview shows backdrop, Beau sprite, and speaker nameplate at scrollTop=0.
    await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), true);
    await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
    await settleCssTransitions(page);

    // Verify B1 on active Table Studio segment too.
    const segColors = await samplePillColors(page, `${ROOT} .bk-studio-segment[aria-pressed='true']`);
    expect(segColors).not.toBeNull();
    expect(closeRgb(segColors.bg, segColors.ginger)).toBe(true);
    expect(contrastRatio(segColors.bg, segColors.fg)).toBeGreaterThanOrEqual(4.5);

    await showStudioPreview(page, true);
    const studioPreview = await page.evaluate(() => {
        const preview = document.querySelector('#bk-root .bk-studio-preview');
        const frame = document.querySelector('#bk-root .bk-studio-stage-frame');
        const backdrop = frame?.querySelector('.bk-stage-tint');
        const sprite = frame?.querySelector('img.bk-studio-actor-img');
        const speaker = frame?.querySelector('.bk-studio-bubble .bk-bubble-name');
        const rect = (el) => (el ? el.getBoundingClientRect() : null);
        const pRect = rect(preview);
        const visibleInPreview = (el) => {
            const r = rect(el);
            if (!r || !pRect || r.width <= 0 || r.height <= 0) return false;
            const visTop = Math.max(r.top, pRect.top);
            const visBot = Math.min(r.bottom, pRect.bottom);
            return visBot - visTop >= Math.min(14, r.height * 0.5);
        };
        return {
            scrollTop: preview?.scrollTop ?? -1,
            scrollable: Boolean(preview && preview.scrollHeight > preview.clientHeight + 20),
            frameVisible: visibleInPreview(frame),
            backdropVisible: visibleInPreview(backdrop),
            spriteLoaded: Boolean(sprite && sprite.complete && sprite.naturalWidth > 0),
            spriteVisible: visibleInPreview(sprite),
            spriteHeight: sprite ? Math.round(sprite.getBoundingClientRect().height) : 0,
            speakerVisible: visibleInPreview(speaker),
        };
    });
    expect(studioPreview.scrollTop).toBe(0);
    expect(studioPreview.scrollable).toBe(true);
    expect(studioPreview.frameVisible).toBe(true);
    expect(studioPreview.backdropVisible).toBe(true);
    expect(studioPreview.spriteLoaded && studioPreview.spriteVisible).toBe(true);
    expect(studioPreview.spriteHeight).toBeGreaterThanOrEqual(90);
    expect(studioPreview.speakerVisible).toBe(true);
    await saveShot(page, 'phone-table-studio-preview.png');

    await press(page, page.locator(`${ROOT} .bk-studio-back`), true);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
    await settleCssTransitions(page);

    // Inject opening lines (short beat with long two-line speaker name + long beat) AND a stage prop.
    const injectedProp = {
        schema: 'bk.prop/1',
        id: 'prop-belltower-wanted',
        kind: 'poster',
        skin: 'paper',
        anchor: 'stage',
        title: 'Wanted: Belltower Moth',
        blocks: [
            { tag: 'p', text: '<strong>Reward:</strong> 40 silver crowns.' },
            { tag: 'p', text: '<em>Curfew begins at dusk along the lower quay.</em>' },
        ],
    };
    // Give the Vicar his own uploaded sprite through the campaign asset API. An unpictured NPC keeps
    // their initials crest on stage, and using Beau's core art here would hide a wrong-actor bug.
    const vicarArt = await page.evaluate(async (data) => {
        const api = (await import('/scripts/boxes-and-kitties/api.js')).createApi();
        const overview = await api.overview();
        const id = overview?.active?.[0]?.id || overview?.campaigns?.[0]?.id;
        const made = await api.uploadCampaignAsset(id, {
            kind: 'sprite',
            slot: 'party:vicar-ambrose',
            label: 'party:vicar-ambrose',
            mime: 'image/webp',
            data,
            cutout: false,
        });
        return { id: made.asset?.id || '', url: made.asset?.url || '' };
    }, `data:image/webp;base64,${fs.readFileSync(new URL('./fixtures/bk-stage/tamsin-duarte-neutral.webp', import.meta.url)).toString('base64')}`);
    expect(vicarArt.id).toMatch(/^upl-/);
    expect(vicarArt.url).toContain(`/assets/${vicarArt.id}`);

    await page.route(STREAM_URL, (route) => route.abort());
    await page.route(CAMPAIGN_URL, async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const response = await route.fetch();
        const body = await response.json();
        if (!body?.state) return route.fulfill({ response, json: body });
        const npcs = Array.isArray(body.state.npcs) ? [...body.state.npcs] : [];
        if (!npcs.some((n) => n?.id === 'vicar-ambrose')) {
            npcs.push({
                id: 'vicar-ambrose',
                name: 'Father Ambrose Bellamy, Vicar of Fenwick',
                role: 'Vicar of Fenwick',
            });
        }
        body.state.npcs = npcs;
        if (body.state.opening) {
            body.state.opening.lines = [
                {
                    tag: 'say',
                    speaker: 'vicar-ambrose',
                    text: 'Hold your lantern steady.',
                },
                {
                    tag: 'narrate',
                    text: 'The rain has washed the chalk marks off the archway, and every shutter along the canal is bolted from the inside. Whoever rang the curfew bell wanted the lane empty before the barge tied up at the lower quay.',
                },
            ];
            body.state.opening.prop = injectedProp;
        }
        return route.fulfill({ response, json: body });
    });

    // Reload campaign via Table Studio back to pick up our opening lines + stage prop.
    await openStudioFromTable(page, true);
    await press(page, page.locator(`${ROOT} .bk-studio-back`), true);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await settleCssTransitions(page);

    // Go to page 1 (short beat) and page 2 (long beat) on Phantom Stage to verify B3, B4, B5, B6 (phone prop dock).
    const prevBtn = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
    for (let i = 0; i < 6; i += 1) {
        if (await prevBtn.isDisabled()) break;
        await press(page, prevBtn, true);
    }
    await settleCssTransitions(page);

    const measureStoryPage = () => page.evaluate(() => {
        const rect = (el) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { top: r.top, left: r.left, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        };
        const stage = document.querySelector('#bk-root .bk-stage');
        const plate = document.querySelector('#bk-root .bk-stage-plate');
        const propDock = document.querySelector('#bk-root .bk-prop-dock');
        const sprite = document.querySelector('#bk-root .bk-actor-primary img.bk-actor-sprite');
        const manuscript = document.querySelector('#bk-root .bk-manuscript');
        const bubble = document.querySelector('#bk-root .bk-page[data-bk-active="true"] .bk-bubble');
        const head = bubble?.querySelector('.bk-bubble-head');
        const text = bubble?.querySelector('.bk-bubble-text');
        const pager = document.querySelector('#bk-root .bk-pager-bar');
        return {
            stage: rect(stage),
            plate: rect(plate),
            propDock: rect(propDock),
            sprite: rect(sprite),
            manuscript: rect(manuscript),
            bubble: rect(bubble),
            head: rect(head),
            text: rect(text),
            pager: rect(pager),
        };
    });

    const shortM = await measureStoryPage();
    expect(shortM.stage).not.toBeNull();
    expect(shortM.sprite).not.toBeNull();
    expect(shortM.bubble).not.toBeNull();
    expect(shortM.propDock).not.toBeNull();
    // The sprite must belong to the speaking Vicar: his own uploaded asset, not Beau's placeholder.
    const primary = page.locator(`${ROOT} .bk-actor-primary`);
    await expect(primary).toHaveAttribute('data-bk-actor-id', 'vicar-ambrose');
    const spriteSrc = await primary.locator('img.bk-actor-sprite').getAttribute('src');
    expect(spriteSrc).toContain(vicarArt.id);
    expect(spriteSrc).not.toContain('gm-beau');
    await expect(page.locator(`${ROOT} .bk-page[data-bk-active="true"] .bk-bubble-name`)).toContainText('Father Ambrose Bellamy');
    expect(shortM.sprite.height / shortM.stage.height, 'B4 phone sprite >= 55% of stage height').toBeGreaterThanOrEqual(0.55);
    expect(rectsOverlap(shortM.plate, shortM.manuscript), 'B5 Phantom Stage plate vs manuscript').toBe(false);
    expect(rectsOverlap(shortM.plate, shortM.propDock), 'B6 phone Inspect poster vs plate').toBe(false);

    // Advance to page 2 (long beat) and verify consistent bottom docking (B3).
    await press(page, page.locator(`${ROOT} .bk-story-pager .bk-pager-next`), true);
    await settleCssTransitions(page);
    const longM = await measureStoryPage();
    expect(longM.bubble).not.toBeNull();
    expect(Math.abs(shortM.bubble.bottom - longM.bubble.bottom), 'B3 consistent bubble bottom across short & long beats').toBeLessThanOrEqual(6);
    expect(longM.pager.top - longM.bubble.bottom, 'B3 bubble docked right above pager bar').toBeLessThanOrEqual(24);
    await saveShot(page, 'phone-phantom-large-sprite-bottom-dock.png');

    // B2: Switch to Pantheon Plaque, verify two-line nametag does NOT overlap first line of dialogue.
    await pickPresetAndReturn(page, true, 'pantheon-plaque');
    for (let i = 0; i < 6; i += 1) {
        if (await prevBtn.isDisabled()) break;
        await press(page, prevBtn, true);
    }
    await settleCssTransitions(page);
    const pantheonM = await measureStoryPage();
    expect(pantheonM.head).not.toBeNull();
    expect(pantheonM.text).not.toBeNull();
    expect(pantheonM.head.bottom, 'B2 Pantheon Plaque two-line nametag bottom <= dialogue top').toBeLessThanOrEqual(pantheonM.text.top + 1);
    expect(pantheonM.sprite.height / pantheonM.stage.height, 'B4 Pantheon Plaque sprite >= 55% stage height').toBeGreaterThanOrEqual(0.55);
    expect(rectsOverlap(pantheonM.plate, pantheonM.propDock), 'B6 Pantheon Plaque prop dock vs plate').toBe(false);
    await saveShot(page, 'phone-pantheon-twoline-nametag.png');

    // B2 also verify Classic ADV.
    await pickPresetAndReturn(page, true, 'classic-adv');
    for (let i = 0; i < 6; i += 1) {
        if (await prevBtn.isDisabled()) break;
        await press(page, prevBtn, true);
    }
    await settleCssTransitions(page);
    const advM = await measureStoryPage();
    expect(advM.head.bottom, 'B2 Classic ADV two-line nametag bottom <= dialogue top').toBeLessThanOrEqual(advM.text.top + 1);
});

test('Wave B phone working: B9 compact status strip stays above pager bar without yanking off ruling card', async ({ app }) => {
    test.setTimeout(180000);
    const providerOrigin = app.provider.url.replace(/\/v1$/, '');
    const previousHold = app.provider.mode.hold;
    try {
        const { page } = await openAccount(app, { phone: true, activeConnection: true });
        await openMode(page);
        await beginCampaign(page, { phone: true, tier: 'housecat', length: 'short' });
        await goToChoicesPage(page, true);
        app.provider.mode.hold = ['mewmory-writer', MODEL];
        await chooseBest(page, true);

        const working = page.locator(`${ROOT} .bk-working-dock .bk-working`);
        await expect(working).toBeVisible({ timeout: 20000 });
        await settleCssTransitions(page);
        const workingM = await page.evaluate(() => {
            const w = document.querySelector('#bk-root .bk-working-dock .bk-working');
            const p = document.querySelector('#bk-root .bk-pager-bar');
            const activePage = document.querySelector('#bk-root .bk-page[data-bk-active="true"]');
            const wr = w?.getBoundingClientRect();
            const pr = p?.getBoundingClientRect();
            return {
                working: wr ? { top: wr.top, bottom: wr.bottom, height: wr.height } : null,
                pager: pr ? { top: pr.top, bottom: pr.bottom } : null,
                compact: w?.getAttribute('data-bk-compact') === 'true',
                keptRulingOrStoryVisible: Boolean(activePage && !activePage.classList.contains('bk-page-working')),
            };
        });
        expect(workingM.working).not.toBeNull();
        expect(workingM.compact).toBe(true);
        expect(workingM.keptRulingOrStoryVisible).toBe(true);
        expect(workingM.working.height).toBeGreaterThanOrEqual(40);
        expect(workingM.working.bottom, 'B9 working status strip fully above pager bar').toBeLessThanOrEqual(workingM.pager.top + 2);
        await saveShot(page, 'phone-working-banner.png');
    } finally {
        app.provider.mode.hold = previousHold;
        await fetch(`${providerOrigin}/fixture/release`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
    }
});

test('Wave B desktop: B4/B5 Phantom Stage large sprite & plate clearance, B6 Stage Prop zero overlap', async ({ app }) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: false });
    await openMode(page);
    await beginCampaign(page, { phone: false });

    const injectedProp = {
        schema: 'bk.prop/1',
        id: 'prop-belltower-wanted',
        kind: 'poster',
        skin: 'paper',
        anchor: 'stage',
        title: 'Wanted: Belltower Moth',
        blocks: [
            { tag: 'p', text: '<strong>Reward:</strong> 40 silver crowns.' },
            { tag: 'p', text: '<em>By order of the Watch: all ferrymen must moor before the third bell.</em>' },
        ],
    };
    await page.route(STREAM_URL, (route) => route.abort());
    await page.route(CAMPAIGN_URL, async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const response = await route.fetch();
        const body = await response.json();
        if (body?.state?.opening) {
            body.state.opening.prop = injectedProp;
        }
        return route.fulfill({ response, json: body });
    });

    await pickPresetAndReturn(page, false, 'phantom-stage');
    await goToChoicesPage(page, false);
    await settleCssTransitions(page);

    const desktopM = await page.evaluate(() => {
        const rect = (el) => {
            if (!el || el.hidden || getComputedStyle(el).display === 'none') return null;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 ? { top: r.top, left: r.left, right: r.right, bottom: r.bottom, width: r.width, height: r.height } : null;
        };
        return {
            stage: rect(document.querySelector('#bk-root .bk-stage')),
            plate: rect(document.querySelector('#bk-root .bk-stage-plate')),
            sprite: rect(document.querySelector('#bk-root .bk-actor-primary img.bk-actor-sprite')),
            manuscript: rect(document.querySelector('#bk-root .bk-manuscript')),
            propDock: rect(document.querySelector('#bk-root .bk-prop-dock')),
            propPreview: rect(document.querySelector('#bk-root .bk-prop-preview')),
            ruling: rect(document.querySelector('#bk-root .bk-page[data-bk-active="true"] .bk-ruling')),
            choices: rect(document.querySelector('#bk-root .bk-page[data-bk-active="true"] .bk-choices')),
            bubble: rect(document.querySelector('#bk-root .bk-page[data-bk-active="true"] .bk-bubble')),
        };
    });

    expect(desktopM.sprite).not.toBeNull();
    expect(desktopM.plate).not.toBeNull();
    expect(desktopM.manuscript).not.toBeNull();
    expect(rectsOverlap(desktopM.plate, desktopM.manuscript), 'B5 desktop Phantom Stage plate vs manuscript').toBe(false);
    expect(rectsOverlap(desktopM.propDock, desktopM.plate), 'B6 desktop prop dock vs plate').toBe(false);
    if (desktopM.propPreview) {
        expect(rectsOverlap(desktopM.propPreview, desktopM.plate), 'B6 desktop prop preview vs plate').toBe(false);
        expect(rectsOverlap(desktopM.propPreview, desktopM.ruling), 'B6 desktop prop preview vs ruling').toBe(false);
        expect(rectsOverlap(desktopM.propPreview, desktopM.choices), 'B6 desktop prop preview vs choices').toBe(false);
        expect(rectsOverlap(desktopM.propPreview, desktopM.bubble), 'B6 desktop prop preview vs bubble').toBe(false);
    }
    await saveShot(page, 'desktop-phantom-prop.png');
});

test('Wave B phone battle: B8 4-party cards unsliced & clean battle header', async ({ app }) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: true });
    await openMode(page);
    await beginCampaign(page, {
        phone: true,
        name: 'Pip Marlow',
        tier: 'housecat',
        length: 'standard',
        gm: 'bella',
        beforeBegin: async () => {
            await goToSetupStep(page, 'gm', true);
            await press(page, page.locator(`${ROOT} .bk-gm-story label`), true);
            await expect(page.locator('#bk-setup-gm-story')).toBeChecked();
            await goToSetupStep(page, 'terms', true);
        },
    });
    expect(await findEncounter(page, true), 'table offers a fight').toBe(true);
    await press(page, page.locator(`${ROOT} .bk-encounter .bk-plaque`), true);
    await expect(page.locator(`${ROOT} .bk-battle`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);

    await page.route(STREAM_URL, (route) => route.abort());
    await page.route(CAMPAIGN_URL, async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const response = await route.fetch();
        const body = await response.json();
        const battle = body?.state?.mode === 'battle' ? body.state.battle : null;
        if (battle?.actors?.length) {
            const standing = { downed: false, dying: null, out: null, statuses: [] };
            const party = battle.actors.filter((a) => a.side === 'party');
            const foes = battle.actors.filter((a) => a.side === 'foe').slice(0, 3).map((f) => ({ ...f, ...standing }));
            const member = party.find((a) => a.kind === 'member') || party[0];
            for (const name of ['Dock Lurker', 'Net Hauler']) {
                if (foes.length < 3) foes.push({ ...foes[0], ...standing, id: `e-wb-${foes.length}`, name, hp: foes[0].hpMax });
            }
            for (const name of ['Nell Harrow', 'Odo Finch', 'Bramwell']) {
                if (party.length < 4) party.push({ ...member, ...standing, id: `p-wb-${party.length}`, name, kind: 'member', role: 'support', stance: 'balanced', hp: member.hpMax });
            }
            battle.actors = [...party, ...foes];
            battle.title = 'Ambush at the Old Ferry Landing';
            const intent = battle.intents?.[0] ?? { kind: 'attack', band: 'solid', area: false, targetId: 'pc', label: 'Attacks you.' };
            battle.intents = foes.map((f) => battle.intents?.find((e) => e.enemyId === f.id) ?? { ...intent, enemyId: f.id });
        }
        return route.fulfill({ response, json: body });
    });

    await openStudioFromTable(page, true);
    await press(page, page.locator(`${ROOT} .bk-studio-back`), true);
    await expect(page.locator(`${ROOT} .bk-battle`)).toBeVisible({ timeout: 30000 });
    await expect.poll(() => page.locator(`${ROOT} .bk-party-strip .bk-actor[data-bk-side='party']`).count()).toBe(4);
    await page.evaluate(() => document.querySelector('#bk-root .bk-scroll')?.scrollTo(0, 0));
    await settleCssTransitions(page);

    const battleM = await page.evaluate(() => {
        const cards = [...document.querySelectorAll('#bk-root .bk-party-strip .bk-actor')].map((el) => {
            const r = el.getBoundingClientRect();
            const btn = el.querySelector('.bk-actor-token');
            const br = btn?.getBoundingClientRect();
            return {
                left: Math.round(r.left),
                right: Math.round(r.right),
                width: Math.round(r.width),
                btnH: br ? Math.round(br.height) : 0,
            };
        });
        const title = document.querySelector('#bk-root .bk-battle-title');
        const dial = document.querySelector('#bk-root .bk-round-dial');
        const tr = title?.getBoundingClientRect();
        const dr = dial?.getBoundingClientRect();
        return {
            viewportW: innerWidth,
            cards,
            titleRect: tr ? { left: tr.left, right: tr.right, top: tr.top, bottom: tr.bottom, width: tr.width, height: tr.height } : null,
            dialRect: dr ? { left: dr.left, right: dr.right, top: dr.top, bottom: dr.bottom } : null,
            titleOverflowX: title ? title.scrollWidth - title.clientWidth : 0,
        };
    });

    expect(battleM.cards.length).toBe(4);
    for (const [i, card] of battleM.cards.entries()) {
        expect(card.left, `party card ${i} left >= 0`).toBeGreaterThanOrEqual(0);
        expect(card.right, `party card ${i} right <= viewport`).toBeLessThanOrEqual(battleM.viewportW + 1);
        expect(card.btnH, `party card ${i} tap target >= 44px`).toBeGreaterThanOrEqual(44);
    }
    expect(rectsOverlap(battleM.titleRect, battleM.dialRect), 'battle title vs round dial').toBe(false);
    expect(battleM.titleRect.width).toBeGreaterThanOrEqual(160);
    await saveShot(page, 'phone-battle-4party.png');
});
