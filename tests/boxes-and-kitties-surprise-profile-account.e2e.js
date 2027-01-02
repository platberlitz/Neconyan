/* global document, localStorage */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, contrastProblems, openMode, press, screenshot, useAccent } from './boxes-and-kitties-e2e-helpers.js';
import { enableBkLiveChoices } from './boxes-and-kitties-live-choices-e2e-adapter.js';

// The Surprise Me connection lives on the account. Three browser contexts share one account,
// each with its own device storage, to cover adoption, a second device and a device that differs.

const DEVICE_KEY = 'neconyan:boxes-and-kitties:surprise-profile:v1';
const NOTICE_TEXT = ['#bk-root [data-bk-surprise-adopt] p', '#bk-root .bk-srp-adopt-use'];

function profilesWithModes(saved, providerUrl) {
    saved.oai_settings = { ...(saved.oai_settings || {}), custom_url: '', custom_model: '' };
    const manager = saved.extension_settings.connectionManager;
    const durable = manager.profiles.find(item => item.id === 'durable') ?? { api: 'custom', mode: 'cc', 'api-url': providerUrl };
    manager.profiles.push(
        { ...durable, id: 'flat', name: 'Flat profile', model: 'flat-writer', 'prompt-post-processing': 'single' },
        { ...durable, id: 'strict', name: 'Strict profile', model: 'strict-writer', 'prompt-post-processing': 'strict' },
    );
}

async function device(app, phone, stored, errors) {
    enableBkLiveChoices(app.provider);
    const account = await app.account({ phone, seedConversation: false, configureSettings: saved => profilesWithModes(saved, app.provider.url) });
    const page = await account.open({ workspace: false, timeout: 30000 });
    page.on('pageerror', error => errors.push(error.message));
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
    // What an older build saved on this device before the choice moved to the account.
    await page.evaluate(([key, value]) => {
        if (value) localStorage.setItem(key, value);
        else localStorage.removeItem(key);
    }, [DEVICE_KEY, stored]);
    await openMode(page);
    return page;
}

async function openSurprise(page, phone) {
    const later = page.locator(`${ROOT} .bk-optional-prompt .bk-optional-later`);
    if (await later.isVisible().catch(() => false)) await press(page, later, phone);
    await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible({ timeout: 30000 });
    await press(page, page.locator(`${ROOT} .bk-scn-gallery .bk-gm-tab[data-bk-scn-tab='surprise']`), phone);
    const panel = page.locator(`${ROOT} .bk-scn-gallery .bk-srp`);
    await expect(panel).toBeVisible();
    return panel;
}

async function reopen(page) {
    await page.reload();
    await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready') && !document.querySelector('.neconyan-home-booting'), undefined, { timeout: 60000 });
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
    await openMode(page);
}

const accountChoice = page => page.evaluate(async () => (await (await fetch('/api/boxes-and-kitties/settings')).json()).values.surpriseProfile);
const deviceChoice = page => page.evaluate(key => localStorage.getItem(key), DEVICE_KEY);

for (const phone of [true, false]) {
    const label = phone ? 'phone' : 'desktop';

    test(`Chromium ${label}: Surprise Me keeps its connection on the account across three devices`, async ({ app }, info) => {
        test.setTimeout(420000);
        const errors = [];

        // Device A used Flat on this device before: it moves to the empty account value.
        const a = await device(app, phone, 'flat', errors);
        const panelA = await openSurprise(a, phone);
        await expect(panelA.locator('[data-bk-surprise-profile]')).toHaveValue('profile:flat');
        await expect.poll(() => accountChoice(a)).toEqual({ kind: 'profile', profileId: 'flat' });
        await expect.poll(() => deviceChoice(a)).toBeNull();
        await expect(panelA.locator('[data-bk-surprise-adopt]')).toBeHidden();
        await expect(panelA).toContainText('Saved to your account, so every device uses it.');
        await screenshot(a, info, `bk-surprise-account-${label}-adopted`);

        // Device B never chose: it shows the account's choice and nothing else.
        const b = await device(app, phone, null, errors);
        const panelB = await openSurprise(b, phone);
        await expect(panelB.locator('[data-bk-surprise-profile]')).toHaveValue('profile:flat');
        await expect(panelB.locator('[data-bk-surprise-adopt]')).toBeHidden();

        // Device C used Strict: it is told once, and the account stays on Flat until the button.
        const c = await device(app, phone, 'strict', errors);
        const panelC = await openSurprise(c, phone);
        const notice = panelC.locator('[data-bk-surprise-adopt]');
        await expect(notice).toBeVisible();
        await expect(notice).toContainText('Surprise Me now uses the connection saved to your account: Flat profile. This device used Strict profile.');
        const use = notice.locator('.bk-srp-adopt-use');
        await expect(use).toHaveText('Use Strict profile on every device');
        await expect(panelC.locator('[data-bk-surprise-profile]')).toHaveValue('profile:flat');
        await expect.poll(() => deviceChoice(c)).toBeNull();
        expect(await accountChoice(c)).toEqual({ kind: 'profile', profileId: 'flat' });
        const box = await use.boundingBox();
        expect(box.height, 'the button is a full tap target').toBeGreaterThanOrEqual(44);
        const viewport = c.viewportSize();
        expect(box.x + box.width, 'the button stays on screen').toBeLessThanOrEqual(viewport.width + 1);
        await use.scrollIntoViewIfNeeded();
        await screenshot(c, info, `bk-surprise-account-${label}-notice`);
        if (phone) {
            for (const [name, rgba] of [['mint-glass', 'rgba(110,231,183,1)'], ['plum-wine', 'rgba(126,34,206,1)'], ['default', 'rgba(217,119,6,1)']]) {
                await useAccent(c, rgba);
                expect(await contrastProblems(c, { text: NOTICE_TEXT }), `${name} accent`).toEqual([]);
                await screenshot(c, info, `bk-surprise-account-${label}-notice-${name}`);
            }
        }

        // The notice says it once: opening the card again shows nothing new.
        await reopen(c);
        const again = await openSurprise(c, phone);
        await expect(again.locator('[data-bk-surprise-adopt]')).toBeHidden();
        await expect(again.locator('[data-bk-surprise-profile]')).toHaveValue('profile:flat');
        expect(await accountChoice(c)).toEqual({ kind: 'profile', profileId: 'flat' });

        // Pressing the button is the only thing that moves every device.
        const c2 = await device(app, phone, 'strict', errors);
        const panelC2 = await openSurprise(c2, phone);
        await press(c2, panelC2.locator('.bk-srp-adopt-use'), phone);
        await expect.poll(() => accountChoice(c2)).toEqual({ kind: 'profile', profileId: 'strict' });
        await expect(panelC2.locator('[data-bk-surprise-adopt]')).toBeHidden();
        await expect(panelC2.locator('[data-bk-surprise-profile]')).toHaveValue('profile:strict');

        await reopen(b);
        const reloaded = await openSurprise(b, phone);
        await expect(reloaded.locator('[data-bk-surprise-profile]')).toHaveValue('profile:strict');
        await screenshot(b, info, `bk-surprise-account-${label}-second-device`);

        // The same choice in Models & global settings, mid-campaign.
        await reopen(b);
        await beginCampaign(b, { phone });
        await press(b, b.locator(`${ROOT} .bk-menu-button`), phone);
        await press(b, b.locator(`${ROOT} .bk-menu .bk-menu-models`), phone);
        const row = b.locator('#bk-models-popup [data-bk-mp-surprise]');
        await expect(row).toHaveValue('profile:strict');
        await row.scrollIntoViewIfNeeded();
        await screenshot(b, info, `bk-surprise-account-${label}-models-row`);
        await row.selectOption('');
        await expect.poll(() => accountChoice(b)).toEqual({ kind: 'prep' });
        await expect(b.locator('#bk-models-popup [data-bk-mp-section="surprise"]')).toContainText('Saved the Surprise Me connection to your account.');

        expect(errors).toEqual([]);
    });
}
