/* global document, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, layoutProblems, openAccount, openMode, press, screenshot, settle } from './boxes-and-kitties-e2e-helpers.js';

// Who writes a campaign build (milestone M5): 'Written by' with 'Change' on the Brief tab, the
// sheet with 'One model' and 'Several models', 'Let the model think while planning', the same
// controls in Fine-tuning and as the 'Campaign Builder' section of Models & global settings.
// The choice is saved to the account, survives a reload and reads the same in a second browser.
// Simple Mode hides 'Several models' and the switch and resets neither. No model is called.

test.describe.configure({ mode: 'serial' });

const GALLERY = `${ROOT} .bk-scn-gallery`;
const BUILDER = `${ROOT} .bk-bld`;
const SHEET = '[data-bk-builder-sheet]';

async function openBuilder(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
    await press(page, page.locator(`${GALLERY} [data-bk-scn-tab='mine']`), phone);
    await press(page, page.locator(`${GALLERY} .bk-scn-build`), phone);
    await expect(page.locator(`${BUILDER} .bk-bld-writer`)).toBeVisible();
}

async function builderSetting(page) {
    return (await (await page.request.get('/api/boxes-and-kitties/settings')).json()).values.builder;
}

async function closeSheet(page, phone) {
    await press(page, page.locator('dialog.popup:has([data-bk-builder-sheet]) .popup-button-ok'), phone);
    await expect(page.locator(SHEET)).toHaveCount(0);
}

for (const device of ['phone', 'desktop']) {
    test(`Campaign Builder models on ${device}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const phone = device === 'phone';
        const { account, page: first } = await openAccount(app, { phone });
        let page = first;
        await openMode(page);
        await openBuilder(page, phone);

        // 'Written by' names the scenario prep model, with 'Change' beside it.
        const writer = page.locator(`${BUILDER} .bk-bld-writer`);
        await expect(writer.locator('.bk-bld-writer-name')).toContainText('Current Neconyan connection');
        await expect(writer.locator('.bk-bld-change')).toHaveText('Change');
        await expect(writer).toContainText('Same as scenario prep model.');
        await writer.scrollIntoViewIfNeeded();
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-models-brief`);

        // The sheet: one model by default, then several with a model for one job, and thinking on.
        await press(page, writer.locator('.bk-bld-change'), phone);
        const sheet = page.locator(SHEET);
        await expect(sheet).toBeVisible();
        await expect(sheet.locator('[data-bk-builder-mode]')).toHaveText(['One model', 'Several models']);
        await expect(sheet.locator('[data-bk-builder-mode=\'one\']')).toHaveAttribute('aria-pressed', 'true');
        await expect(sheet.locator('[data-bk-builder-job]')).toHaveCount(6);
        for (const row of await sheet.locator('[data-bk-builder-job]').all()) await expect(row).toBeHidden();
        await expect(sheet.locator('[data-bk-builder-model=\'primary\'] option')).toHaveText(['Same as scenario prep model', /Current Neconyan connection/, /Durable fixture/]);
        await sheet.locator('[data-bk-builder-model=\'primary\']').selectOption('profile:durable');
        await expect.poll(async () => (await builderSetting(page)).primary).toEqual({ kind: 'profile', profileId: 'durable' });
        await press(page, sheet.locator('[data-bk-builder-mode=\'several\']'), phone);
        await expect(sheet.locator('[data-bk-builder-mode=\'several\']')).toHaveAttribute('aria-pressed', 'true');
        await expect(sheet.locator('[data-bk-builder-job]').first()).toBeVisible();
        await expect(sheet.locator('[data-bk-builder-job] .bk-field-label')).toHaveText(['Questions and planning', 'World and places', 'Cast and factions', 'Chapters and endings', 'Opening scene', 'Checking']);
        await expect(sheet.locator('[data-bk-builder-model=\'plot\'] option').first()).toHaveText('Same as above');
        await sheet.locator('[data-bk-builder-model=\'plot\']').selectOption('active');
        await expect.poll(async () => (await builderSetting(page)).steps.plot).toEqual({ kind: 'active' });
        await press(page, sheet.locator('label[for$=\'-think\']'), phone);
        await expect(sheet.locator('[data-bk-builder-think]')).toBeChecked();
        await expect.poll(async () => (await builderSetting(page)).thinking).toBe(true);
        await expect(sheet).toContainText('Used for the questions, the chapters and the check.');
        await settle(page);
        await screenshot(page, info, `after-${device}-builder-models-sheet`);
        await closeSheet(page, phone);
        await expect(writer.locator('.bk-bld-writer-name')).toContainText('Durable fixture');
        await expect(writer.locator('.bk-bld-note')).toHaveText([/^Chapters and endings: Current Neconyan connection/]);
        await expect(writer.locator('.bk-bld-change')).toBeFocused();

        // Fine-tuning holds the same controls, already showing the saved choice.
        const fine = page.locator(`${BUILDER} [data-bk-bld-fine]`);
        await press(page, fine.locator('summary'), phone);
        await expect(fine.locator('[data-bk-builder-mode=\'several\']')).toHaveAttribute('aria-pressed', 'true');
        await expect(fine.locator('[data-bk-builder-think]')).toBeChecked();
        await expect(fine.locator('[data-bk-builder-model=\'plot\']')).toHaveValue('active');
        await fine.scrollIntoViewIfNeeded();
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-models-fine-tuning`);

        // 'Fallbacks' opens Models & global settings at its Fallbacks section, with the Campaign Builder section after it.
        await press(page, fine.locator('.bk-bld-fallbacks'), phone);
        const popup = page.locator('#bk-models-popup');
        await expect(popup).toBeVisible();
        const builderSection = popup.locator('[data-bk-mp-section=\'builder\']');
        await expect(builderSection.locator('h3')).toHaveText('Campaign Builder');
        await expect(builderSection.locator('[data-bk-builder-mode=\'several\']')).toHaveAttribute('aria-pressed', 'true');
        await expect(builderSection.locator('[data-bk-builder-think]')).toBeChecked();
        const order = await popup.evaluate(node => [...node.querySelectorAll('[data-bk-mp-section]')].map(item => item.dataset.bkMpSection));
        // No campaign is open here, so Story length is absent and Models leads.
        expect(order).toEqual(['models', 'fallbacks', 'surprise', 'builder']);
        await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[data-bk-mp-section]')?.dataset.bkMpSection)).toBe('fallbacks');
        // A change here reaches the builder screen too.
        await builderSection.locator('[data-bk-builder-model=\'review\']').selectOption('profile:durable');
        await expect.poll(async () => (await builderSetting(page)).steps.review).toEqual({ kind: 'profile', profileId: 'durable' });
        await builderSection.scrollIntoViewIfNeeded();
        await settle(page);
        await screenshot(page, info, `after-${device}-builder-models-global`);
        await press(page, page.locator('dialog.popup:has(#bk-models-popup) .popup-button-ok'), phone);
        await expect(popup).toHaveCount(0);
        await expect(writer.locator('.bk-bld-note')).toHaveText([/^Chapters and endings:/, /^Checking: Durable fixture/]);

        // A reload and a second browser on the same account read the same choice.
        const expected = { mode: 'several', primary: { kind: 'profile', profileId: 'durable' }, steps: { questions: null, world: null, cast: null, plot: { kind: 'active' }, opening: null, review: { kind: 'profile', profileId: 'durable' } }, thinking: true };
        // Reopened through the fixture, which waits for the app to be ready, in the same browser context.
        await page.close();
        page = await account.open({ workspace: false, timeout: 30000 });
        await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
        await openMode(page);
        await openBuilder(page, phone);
        await expect(page.locator(`${BUILDER} .bk-bld-writer-name`)).toContainText('Durable fixture');
        expect(await builderSetting(page)).toEqual(expected);
        const second = await account.open({ workspace: false, timeout: 30000 });
        await second.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
        expect(await builderSetting(second)).toEqual(expected);
        await openMode(second);
        await openBuilder(second, phone);
        await press(second, second.locator(`${BUILDER} .bk-bld-change`), phone);
        await expect(second.locator(`${SHEET} [data-bk-builder-mode='several']`)).toHaveAttribute('aria-pressed', 'true');
        await expect(second.locator(`${SHEET} [data-bk-builder-think]`)).toBeChecked();
        await expect(second.locator(`${SHEET} [data-bk-builder-model='plot']`)).toHaveValue('active');
        await closeSheet(second, phone);
        await second.close();

        const writerNow = page.locator(`${BUILDER} .bk-bld-writer`);
        const sheetNow = page.locator(SHEET);
        // Simple Mode: one model only, no switch, and the saved choice is neither reset nor hidden from 'Written by'.
        await page.evaluate(() => {
            document.documentElement.classList.add('neconyan-simple-mode');
            window.dispatchEvent(new CustomEvent('neconyan:simple-mode-changed', { detail: { enabled: true } }));
        });
        await press(page, page.locator(`${BUILDER} .bk-bld-tab[data-bk-bld-tab='premise']`), phone);
        await press(page, page.locator(`${BUILDER} .bk-bld-tab[data-bk-bld-tab='brief']`), phone);
        await expect(writerNow.locator('.bk-bld-note')).toHaveText([/^Chapters and endings:/, /^Checking: Durable fixture/]);
        await press(page, writerNow.locator('.bk-bld-change'), phone);
        await expect(sheetNow.locator('[data-bk-builder-model=\'primary\']')).toBeVisible();
        await expect(sheetNow.locator('.bk-studio-segments')).toBeHidden();
        for (const row of await sheetNow.locator('[data-bk-builder-job]').all()) await expect(row).toBeHidden();
        await expect(sheetNow.locator('[data-bk-builder-think]')).toBeHidden();
        await settle(page);
        await screenshot(page, info, `after-${device}-builder-models-simple`);
        await closeSheet(page, phone);
        expect(await builderSetting(page)).toEqual(expected);
        await page.evaluate(() => {
            document.documentElement.classList.remove('neconyan-simple-mode');
            window.dispatchEvent(new CustomEvent('neconyan:simple-mode-changed', { detail: { enabled: false } }));
        });
    });
}
