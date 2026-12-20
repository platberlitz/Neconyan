/* global document, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect, webkit } from '@playwright/test';

import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT,
    beginCampaign,
    openAccount,
    openMode,
    openStudioTab,
    press,
    showStudioPreview,
} from './boxes-and-kitties-e2e-helpers.js';
import { IPHONE_SAFARI_CONTEXT, applyIOSOnlyCss, installIPhoneSafari } from './ios-safari-emulation.js';

const SCREEN_DIR = '/tmp/opencode/bk-v5-wave3-screens';
fs.mkdirSync(SCREEN_DIR, { recursive: true });

function relativeLuminance(r, g, b) {
    const channel = (v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastFromRgb(a, b) {
    const l1 = relativeLuminance(a[0], a[1], a[2]);
    const l2 = relativeLuminance(b[0], b[1], b[2]);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

async function openStudioFromTable(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    const studioBtn = page.locator(`${ROOT} .bk-studio-open`);
    await expect(studioBtn).toBeVisible({ timeout: 10000 });
    await press(page, studioBtn, phone);
    await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 15000 });
}

async function openTab(page, tabId, phone) {
    await openStudioTab(page, tabId, phone);
}

async function assertNoHorizontalOverflow(page, label) {
    const metrics = await page.evaluate(() => ({
        docScroll: document.documentElement.scrollWidth,
        docClient: document.documentElement.clientWidth,
        rootScroll: document.querySelector('#bk-root')?.scrollWidth || 0,
        rootClient: document.querySelector('#bk-root')?.clientWidth || 0,
    }));
    expect(metrics.docScroll, `${label} document scrollWidth`).toBeLessThanOrEqual(metrics.docClient + 2);
    expect(metrics.rootScroll, `${label} #bk-root scrollWidth`).toBeLessThanOrEqual(metrics.rootClient + 2);
}

async function runWave3Flow(page, { phone, tag }) {
    const shot = async (name) => {
        await page.screenshot({ path: path.join(SCREEN_DIR, `${tag}-${name}.png`) });
    };

    // Start a fresh campaign cleanly with the standard setup helper.
    await beginCampaign(page, { phone, name: 'Pip Lantern', length: 'short' });

    if (phone) {
        await assertNoHorizontalOverflow(page, `${tag} table initial`);
        const tableFit = await page.evaluate(() => {
            const root = document.querySelector('#bk-root');
            return {
                scrollHeight: root?.scrollHeight || 0,
                clientHeight: root?.clientHeight || 0,
            };
        });
        expect(tableFit.scrollHeight).toBeLessThanOrEqual(tableFit.clientHeight + 4);
    }

    // Open Table Studio from the active campaign.
    await openStudioFromTable(page, phone);

    // 1. Bubble styles + automatic comic cues (v5-q4-comic-cues):
    //    - Comic/Manga has automatic comic cues ON by default.
    //    - Storybook has automatic comic cues OFF by default, opt-in via 'Match the line'.
    await openTab(page, 'stage-type', phone);

    // Select Comic/Manga bubble theme.
    const comicBtn = page.locator(`${ROOT} [data-bk-field="bubble.theme"] .bk-studio-segment[data-bk-value="comic-manga"]`);
    await comicBtn.scrollIntoViewIfNeeded();
    await press(page, comicBtn, phone);

    // Switch preview line to Shout (!) and verify automatic comic cue is active.
    await showStudioPreview(page, phone);
    const shoutBtn = page.locator(`${ROOT} .bk-studio-preview-tones button`, { hasText: 'Shout !' });
    await shoutBtn.scrollIntoViewIfNeeded();
    await press(page, shoutBtn, phone);

    const previewBubble = page.locator(`${ROOT} .bk-studio-stage-frame .bk-bubble`).first();
    await expect(previewBubble).toHaveAttribute('data-bk-bubble', 'comic-manga');
    await expect(previewBubble).toHaveAttribute('data-bk-tone', 'exclaim');
    await expect(previewBubble.locator('.bk-bubble-cue')).toBeVisible();
    await previewBubble.scrollIntoViewIfNeeded();
    await shot('01-comic-shout');

    // Switch preview line to Question (?) and verify automatic question cue.
    const questionBtn = page.locator(`${ROOT} .bk-studio-preview-tones button`, { hasText: 'Question ?' });
    await press(page, questionBtn, phone);
    await expect(previewBubble).toHaveAttribute('data-bk-tone', 'question');
    await expect(previewBubble.locator('.bk-bubble-cue')).toBeVisible();

    // Switch back to Storybook: automatic comic cues MUST default OFF!
    const storybookBtn = page.locator(`${ROOT} [data-bk-field="bubble.theme"] .bk-studio-segment[data-bk-value="storybook"]`);
    await storybookBtn.scrollIntoViewIfNeeded();
    await press(page, storybookBtn, phone);
    await expect(previewBubble).toHaveAttribute('data-bk-bubble', 'storybook');
    await expect(previewBubble).toHaveAttribute('data-bk-tone', 'normal');
    await expect(previewBubble.locator('.bk-bubble-cue')).toHaveCount(0);

    // Opt-in via 'Match the line' -> On: now Storybook gets comic cues!
    const matchOnBtn = page.locator(`${ROOT} [data-bk-field="bubble.autoComic"] .bk-studio-segment[data-bk-value="on"]`);
    await matchOnBtn.scrollIntoViewIfNeeded();
    await press(page, matchOnBtn, phone);
    await expect(previewBubble).toHaveAttribute('data-bk-tone', 'question');
    await expect(previewBubble.locator('.bk-bubble-cue')).toBeVisible();

    // 2. Modifiable Dialogue Colours + contrast check.
    const dialogueModeBoth = page.locator(`${ROOT} .bk-dialogue-panel .bk-studio-segment[data-bk-dialogue-mode-opt="both"]`);
    await dialogueModeBoth.scrollIntoViewIfNeeded();
    await press(page, dialogueModeBoth, phone);

    // Confirm Mecha-Kris row exists and defaults to #4ade80, and Beau row can be recoloured.
    const mechaRow = page.locator(`${ROOT} .bk-dialogue-row[data-bk-speaker-row="gm:mecha-kris"]`);
    await mechaRow.scrollIntoViewIfNeeded();
    await expect(mechaRow).toBeVisible();
    await expect(mechaRow.locator('.bk-dialogue-hex-input')).toHaveValue('#4ade80');

    const beauRow = page.locator(`${ROOT} .bk-dialogue-row[data-bk-speaker-row="gm:beau"]`);
    await beauRow.scrollIntoViewIfNeeded();
    const beauHex = beauRow.locator('.bk-dialogue-hex-input');
    await beauHex.fill('#1d4ed8');
    await beauHex.dispatchEvent('change');

    // Wait for resolved colour CSS rule to appear and measure contrast on the preview bubble!
    await expect.poll(async () => page.evaluate(() => {
        const style = document.getElementById('bk-dialogue-colours')?.textContent || '';
        return style.includes('gm:beau');
    }), { timeout: 10000 }).toBe(true);

    const contrastCheck = await page.evaluate(() => {
        const toRgb = raw => {
            if (!raw) return null;
            const c = document.createElement('canvas');
            c.width = 1;
            c.height = 1;
            const ctx = c.getContext('2d');
            if (!ctx) return null;
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = raw;
            ctx.fillRect(0, 0, 1, 1);
            const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
            return { r, g, b, a };
        };
        const bubble = document.querySelector('#bk-root .bk-studio-stage-frame .bk-bubble');
        const nameEl = bubble?.querySelector('.bk-bubble-name');
        const fg = nameEl ? toRgb(window.getComputedStyle(nameEl).color) : null;
        let bg = null;
        for (let el = bubble; el; el = el.parentElement) {
            const sample = toRgb(window.getComputedStyle(el).backgroundColor);
            if (sample && sample.a >= 200) {
                bg = sample;
                break;
            }
        }
        return { fg, bg };
    });
    expect(contrastCheck.fg, 'speaker name fg colour').toBeTruthy();
    expect(contrastCheck.bg, 'bubble bg colour').toBeTruthy();
    expect(
        contrastFromRgb(
            [contrastCheck.fg.r, contrastCheck.fg.g, contrastCheck.fg.b],
            [contrastCheck.bg.r, contrastCheck.bg.g, contrastCheck.bg.b],
        ),
    ).toBeGreaterThanOrEqual(4.2);

    await shot('02-dialogue-colours');

    // 3. Custom UI Looks + Scoped Custom CSS + Safe look recovery isolation.
    await openTab(page, 'looks', phone);

    // Save a personal custom look and duplicate it.
    const saveLookBtn = page.locator(`${ROOT} .bk-studio-save`);
    await saveLookBtn.scrollIntoViewIfNeeded();
    await press(page, saveLookBtn, phone);
    const promptInput = page.locator('.popup .popup-input, .popup textarea, .popup input[type="text"]').first();
    await expect(promptInput).toBeVisible({ timeout: 10000 });
    await promptInput.fill('Lantern Ink');
    await press(page, page.locator('.popup .popup-button-ok').first(), phone);

    const savedRow = page.locator(`${ROOT} .bk-studio-look`, { hasText: 'Lantern Ink' }).first();
    await expect(savedRow).toBeVisible({ timeout: 10000 });

    const duplicateBtn = savedRow.locator('.bk-studio-duplicate');
    await duplicateBtn.scrollIntoViewIfNeeded();
    await press(page, duplicateBtn, phone);
    await expect(page.locator(`${ROOT} .bk-studio-look`, { hasText: 'Lantern Ink (Copy)' }).first()).toBeVisible({ timeout: 10000 });

    // Enable scoped Custom CSS with both valid decorative CSS and a hostile escape attempt.
    const cssEnable = page.locator(`${ROOT} .bk-look-css-toggle`);
    await cssEnable.scrollIntoViewIfNeeded();
    await press(page, cssEnable, phone);

    const cssInput = page.locator(`${ROOT} .bk-look-css-input`);
    await cssInput.fill([
        '@import url(https://evil.example/a.css);',
        '.bk-bubble { border-width: 3px; border-style: solid; letter-spacing: 0.04em; }',
        '.bk-studio-top { display: none; }',
    ].join('\n'));
    await cssInput.dispatchEvent('input');

    // Confirm hostile rules were stripped/warned, custom CSS is strictly scoped,
    // and Safe look / studio topbar remain visible and outside [data-bk-look-scope].
    await expect.poll(async () => page.evaluate(() => {
        const css = document.getElementById('bk-look-custom')?.textContent || '';
        return {
            hasScoped: css.includes('#bk-root .bk-custom-look-scope'),
            hasImport: css.includes('@import'),
            hasDisplayNone: css.includes('display: none'),
            customAttr: document.querySelector('#bk-root')?.dataset.bkCustomCss || '',
            safeInsideScope: Boolean(document.querySelector('#bk-root .bk-safe-look-reset-btn')?.closest('.bk-custom-look-scope')),
            topbarInsideScope: Boolean(document.querySelector('#bk-root .bk-studio-top')?.closest('.bk-custom-look-scope')),
        };
    }), { timeout: 10000 }).toEqual({
        hasScoped: true,
        hasImport: false,
        hasDisplayNone: false,
        customAttr: 'active',
        safeInsideScope: false,
        topbarInsideScope: false,
    });
    await expect(page.locator(`${ROOT} .bk-look-css-warnings`)).toBeVisible();
    await shot('03-custom-css-safe-look');

    // Tap one-tap Safe look / Reset CSS and confirm #bk-look-custom clears immediately.
    const safeBtn = page.locator(`${ROOT} .bk-safe-look-reset-btn`);
    await safeBtn.scrollIntoViewIfNeeded();
    await press(page, safeBtn, phone);

    await expect.poll(async () => page.evaluate(() => ({
        css: document.getElementById('bk-look-custom')?.textContent || '',
        attr: document.querySelector('#bk-root')?.dataset.bkCustomCss || '',
    })), { timeout: 10000 }).toEqual({ css: '', attr: 'off' });

    // Return to the Table and verify coloured transcript + bubble cues + zero-scroll phone fit!
    await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 15000 });
    await expect(page.locator(`${ROOT} .bk-bubble`).first()).toBeVisible({ timeout: 15000 });

    if (phone) {
        await assertNoHorizontalOverflow(page, `${tag} table after studio`);
        const afterFit = await page.evaluate(() => {
            const root = document.querySelector('#bk-root');
            return {
                scrollHeight: root?.scrollHeight || 0,
                clientHeight: root?.clientHeight || 0,
            };
        });
        expect(afterFit.scrollHeight).toBeLessThanOrEqual(afterFit.clientHeight + 4);
    }
    await shot('04-table-transcript');
}

test.describe('Boxes & Kitties V5 Wave 3 (Custom Looks, Comic Bubbles, Dialogue Colours)', () => {
    test('desktop Chromium (1280x900): custom look + scoped CSS + comic bubbles + dialogue colours', async ({ app }) => {
        test.setTimeout(180000);
        const { page } = await openAccount(app, { phone: false });
        await openMode(page);
        await runWave3Flow(page, { phone: false, tag: 'desktop' });
    });

    test('phone Chromium (393x852): zero-scroll fit + comic bubbles + custom CSS + dialogue colours', async ({ app }) => {
        test.setTimeout(180000);
        const { page } = await openAccount(app, { phone: true });
        await openMode(page);
        await runWave3Flow(page, { phone: true, tag: 'phone-chromium' });
    });

    test('phone real Linux WebKit (393x852 + iOS emulation): Wave 3 flow + zero-scroll fit', async ({ app }) => {
        test.setTimeout(240000);
        await app.account({
            phone: true,
            seedConversation: false,
            activeConnection: false,
            configureSettings: saved => {
                saved.oai_settings = { ...(saved.oai_settings || {}), custom_url: '', custom_model: '' };
            },
        });
        const wkBrowser = await webkit.launch({ headless: true });
        try {
            const context = await wkBrowser.newContext({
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
            await runWave3Flow(page, { phone: true, tag: 'phone-webkit' });
        } finally {
            await wkBrowser.close();
        }
    });
});
