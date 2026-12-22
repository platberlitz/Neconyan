/* global document, window */
import { expect, webkit } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { applyIOSOnlyCss, installIPhoneSafari, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';
import {
    ROOT,
    goToSetupStep,
    layoutProblems,
    openAccount,
    openMode,
    openStudioTab,
    press,
    screenshot,
    waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';
import { GM_NORMAL_EXPRESSIONS } from '../src/boxes-and-kitties/content/gm-wardrobe.js';

// Wave 1 browser verification: Mecha-Kris House GM portraits (0 404s),
// Setup auto-scroll without hijacking earlier edits, per-role model selects,
// and the 37-preset Decisions (Jev) picker in both Chromium and Linux WebKit.

test.describe.configure({ mode: 'serial' });

function trackBrokenArt(page) {
    const failed = [];
    page.on('response', res => {
        if (res.url().includes('/api/boxes-and-kitties/art/asset/') && res.status() >= 400) {
            failed.push(`${res.status()} ${res.url()}`);
        }
    });
    return failed;
}

async function verifyWave1SetupAndStudio(page, { phone, info, takeShots = false }) {
    const failedArt = trackBrokenArt(page);
    await openMode(page);
    // Verify the 5th lazy stylesheet also loaded on demand.
    await page.waitForFunction(() => Boolean(document.querySelector('#bk-effects-stylesheet')?.sheet));

    // 0. Open Table Studio (desktop) from Hall to verify Mecha-Kris preview + 37-preset Decisions picker
    if (!phone && takeShots) {
        await press(page, page.locator(`${ROOT} .bk-studio-open`), false);
        await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 15000 });
        const mechaPreviewBtn = page.locator(`${ROOT} [data-bk-preview-gm='mecha-kris']`);
        await expect(mechaPreviewBtn).toBeVisible();
        await press(page, mechaPreviewBtn, false);
        await expect.poll(
            () => page.locator(`${ROOT} .bk-studio-preview img`).evaluateAll(imgs => imgs.length >= 1 && imgs.every(img => img.complete && img.naturalWidth > 0)),
            { timeout: 10000 },
        ).toBe(true);
        await openStudioTab(page, 'table', false);
        await expect(page.locator(`${ROOT} .bk-studio [data-bk-decision-select='primary'] optgroup option`)).toHaveCount(37);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, '03-desktop-studio-mecha-kris');
        await press(page, page.locator(`${ROOT} .bk-studio-back`), false);
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 10000 });
    }

    const newBtn = page.locator(`${ROOT} .bk-new-game`);
    await press(page, newBtn, phone);
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible({ timeout: 20000 });

    // 1. Setup auto-scroll: pick a scenario card, then verify re-clicking an already-completed
    //    scenario choice after scrolling back up does NOT hijack scroll back down.
    const scenarioCards = page.locator(`${ROOT} .bk-scn-pick`);
    await expect(scenarioCards.first()).toBeVisible({ timeout: 15000 });
    await press(page, scenarioCards.nth(1), phone);
    await page.waitForFunction(() => Boolean(document.querySelector('#bk-root .bk-scn-pick[aria-checked="true"]')));

    const scrollCheck = await page.evaluate(() => {
        const scroller = document.querySelector('#bk-root .bk-scroll')
            || document.querySelector('#bk-root .bk-page[data-bk-active="true"]');
        if (scroller) scroller.scrollTop = 0;
        return scroller ? scroller.scrollTop : 0;
    });
    await press(page, scenarioCards.nth(0), phone);
    await page.evaluate(() => new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve))));
    const scrollAfterReEdit = await page.evaluate(() => {
        const scroller = document.querySelector('#bk-root .bk-scroll')
            || document.querySelector('#bk-root .bk-page[data-bk-active="true"]');
        return scroller ? scroller.scrollTop : 0;
    });
    expect(scrollAfterReEdit).toBe(scrollCheck);

    // 2. GM step: 3 House GMs (Beau, Bella, Mecha-Kris), 0 broken portraits, plus
    //    per-role routing selects and 37-preset Decisions picker.
    await goToSetupStep(page, 'gm', phone);
    const picker = page.locator(`${ROOT} .bk-gm-picker`);
    await expect(picker.locator('.bk-gm-card')).toHaveCount(3);
    const mechaCard = picker.locator('.bk-gm-card[data-bk-gm=\'mecha-kris\']');
    await expect(mechaCard).toBeVisible();
    await expect.poll(
        () => picker.locator('.bk-gm-card-portrait').evaluateAll(imgs => imgs.every(img => img.complete && img.naturalWidth > 0)),
        { timeout: 15000 },
    ).toBe(true);
    await press(page, mechaCard, phone);
    await expect(mechaCard).toHaveAttribute('aria-checked', 'true');

    // Verify per-role routing selects inside Model roles and fallbacks
    const rolesDetails = page.locator(`${ROOT} [data-bk-storyteller='roles']`);
    await press(page, rolesDetails.locator('summary'), phone);
    await expect(rolesDetails).toHaveJSProperty('open', true);
    for (const roleKey of ['adjudicator', 'turnChecks', 'proofreader', 'humaniser', 'preparation', 'tropeGuardRoute', 'chatroom']) {
        await expect(page.locator(`${ROOT} [data-bk-role-select='${roleKey}-primary']`)).toBeVisible();
    }

    // Verify 37-preset Decisions picker in Setup
    const decisionSelect = page.locator(`${ROOT} [data-bk-decision-select='primary']`);
    await expect(decisionSelect).toBeVisible();
    const presetCount = await decisionSelect.locator('optgroup option').count();
    expect(presetCount).toBe(37);
    const quickNano = page.locator(`${ROOT} [data-bk-decision-quick-pick='preset:nanogpt-jev-latest']`);
    await expect(quickNano).toBeVisible();
    await press(page, quickNano, phone);
    await expect(quickNano).toHaveAttribute('aria-pressed', 'true', { timeout: 10000 });

    if (takeShots) {
        await picker.scrollIntoViewIfNeeded();
        await screenshot(page, info, phone ? '02-phone-gm-picker-decisions' : '01-desktop-gm-picker-decisions');
        if (!phone) {
            await page.locator(`${ROOT} [data-bk-field='checks.decision']`).scrollIntoViewIfNeeded();
            await screenshot(page, info, '05-desktop-decisions-roles');
        }
    }

    // Revert Decisions back to Off cleanly
    const quickOff = page.locator(`${ROOT} [data-bk-decision-quick-pick='off']`);
    await press(page, quickOff, phone);
    await expect(quickOff).toHaveAttribute('aria-pressed', 'true', { timeout: 10000 });

    // Collapse roles drawer and check layout
    await press(page, rolesDetails.locator('summary'), phone);
    expect(await layoutProblems(page)).toEqual([]);

    // 4. Complete Setup with Mecha-Kris as GM and verify Table portrait loads with 0 404s
    await goToSetupStep(page, 'character', phone);
    await page.locator('#bk-setup-name').fill('Wren Ashdown');
    await goToSetupStep(page, 'rules', phone);
    await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='tier'][data-bk-option='housecat']`), phone);
    await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='length'][data-bk-option='short']`), phone);
    await goToSetupStep(page, 'terms', phone);
    await expect(page.locator(`${ROOT} .bk-terms`)).toContainText('Mecha-Kris');
    const begin = page.locator(`${ROOT} .bk-begin`);
    await expect(begin).toBeDisabled();
    await press(page, page.locator('#bk-setup-accept'), phone);
    await expect(begin).toBeEnabled();
    await press(page, begin, phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);

    await expect(page.locator(`${ROOT} .bk-gm-chip`)).toContainText('Mecha-Kris');
    await expect.poll(
        () => page.locator(`${ROOT} .bk-crest-disc .bk-gm-face`).evaluateAll((imgs, count) => imgs.length === count && imgs.every(img => img.complete && img.naturalWidth > 0), GM_NORMAL_EXPRESSIONS.length),
        { timeout: 15000 },
    ).toBe(true);
    expect(await layoutProblems(page)).toEqual([]);

    if (phone && takeShots) {
        await screenshot(page, info, '04-phone-table-mecha-kris');
    }

    expect(failedArt).toEqual([]);
}

test('Wave 1 verified in Chromium on desktop (1280x900)', async ({ app }, info) => {
    test.setTimeout(180000);
    const { page } = await openAccount(app, { phone: false });
    await verifyWave1SetupAndStudio(page, { phone: false, info, takeShots: true });
});

test('Wave 1 verified in Chromium on phone (393x852)', async ({ app }, info) => {
    test.setTimeout(180000);
    const { page } = await openAccount(app, { phone: true });
    await verifyWave1SetupAndStudio(page, { phone: true, info, takeShots: true });
});

test('Wave 1 verified in Linux WebKit on phone (393x852, iOS Safari emulation)', async ({ app }, info) => {
    test.setTimeout(240000);
    const account = await app.account({
        phone: true,
        seedConversation: false,
        configureSettings: saved => {
            saved.oai_settings = { ...(saved.oai_settings || {}), custom_url: '', custom_model: '' };
        },
    });
    const storageState = await account.context.storageState();
    const browser = await webkit.launch();
    try {
        const context = await browser.newContext({
            ...IPHONE_SAFARI_CONTEXT,
            baseURL: app.url,
            storageState,
            serviceWorkers: 'block',
        });
        await installIPhoneSafari(context, { standalone: false });
        const page = await context.newPage();
        await page.addInitScript(() => {
            window.addEventListener('neconyan:ready', () => {
                window.__bkWebkitReady = true;
            }, { once: true });
        });
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 90000 });
        await page.waitForFunction(() => Boolean(window.__bkWebkitReady && window.NeconyanShell?.activateMode), undefined, { timeout: 90000 });
        await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; } *, *::before, *::after { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }' });
        const tourSkip = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
        if (await tourSkip.isVisible({ timeout: 5000 }).catch(() => false)) {
            await tourSkip.click();
            await expect(page.locator('#neconyan-tour-coachmark')).toHaveCount(0, { timeout: 15000 });
        }
        await applyIOSOnlyCss(page);
        await verifyWave1SetupAndStudio(page, { phone: true, info, takeShots: false });
        await context.close();
    } finally {
        await browser.close();
    }
});
