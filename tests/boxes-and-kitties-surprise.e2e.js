/* global document */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, goToSetupStep, layoutProblems, openAccount, openMode, press, screenshot, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';

// Surprise Me: the server draws a sealed scenario inside the ticked genres, the player sees only
// its title, pitch, genre and length, may draw again before Begin, and the table opens on it.
// Every draft answer the browser receives is checked for premise, seeds, draws and sealed parts.

test.describe.configure({ mode: 'serial' });

const GALLERY = `${ROOT} .bk-scn-gallery`;
const PANEL = `${GALLERY} .bk-srp`;
const SECRET_KEYS = ['premise', 'seeds', 'draws', 'sealed', 'digest', 'twist', 'setting', 'objective', 'playerRole', 'notes'];

function collectDraftAnswers(page) {
    const answers = [];
    page.on('response', async response => {
        if (!/\/api\/boxes-and-kitties\/drafts(\/|$)/.test(new URL(response.url()).pathname)) return;
        // Begin and the power sheet (with its own clamp notes) answer on this route but carry no draft.
        if (/\/(begin|powers(\/compile)?)$/.test(new URL(response.url()).pathname)) return;
        try {
            answers.push(await response.json());
        } catch {
            // Not JSON (an aborted poll); nothing to check.
        }
    });
    return answers;
}

function keysOf(value, found = new Set()) {
    if (Array.isArray(value)) value.forEach(item => keysOf(item, found));
    else if (value && typeof value === 'object') {
        for (const [key, item] of Object.entries(value)) {
            found.add(key);
            keysOf(item, found);
        }
    }
    return found;
}

for (const device of ['phone', 'desktop']) {
    test(`Surprise Me on ${device}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const phone = device === 'phone';
        const { page } = await openAccount(app, { phone });
        const answers = collectDraftAnswers(page);
        await openMode(page);
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();

        // The third tab holds the panel; the scenario list and toolbar step aside.
        await press(page, page.locator(`${GALLERY} .bk-gm-tab[data-bk-scn-tab='surprise']`), phone);
        await expect(page.locator(PANEL)).toBeVisible();
        await expect(page.locator(`${GALLERY} .bk-scn-list`)).toBeHidden();
        await expect(page.locator(`${GALLERY} .bk-scn-toolbar`)).toBeHidden();
        await expect(page.locator(`${PANEL} [data-bk-srp-genre]`)).toHaveCount(16);
        await expect(page.locator(`${PANEL} [data-bk-srp-option='ironcat']`)).toBeDisabled();
        await expect(page.locator(`${ROOT} .bk-begin`)).toBeDisabled();

        // Narrow it to Wuxia and let the surprise pick the difficulty.
        await press(page, page.locator(`${PANEL} .bk-srp-tick`).filter({ has: page.locator('[data-bk-srp-genre=\'wuxia\']') }), phone);
        await press(page, page.locator(`${PANEL} .bk-srp-tick`).filter({ has: page.locator('[data-bk-srp-option=\'tier\']') }), phone);
        await expect(page.locator(`${PANEL} [data-bk-srp-genre='wuxia']`)).toBeChecked();
        await expect(page.locator(`${PANEL} [data-bk-srp-option='ironcat']`)).toBeEnabled();
        await press(page, page.locator(`${PANEL} .bk-srp-draw`), phone);

        const sealed = page.locator(`${PANEL} .bk-srp-card`);
        await expect(sealed).toBeVisible({ timeout: 30000 });
        await expect(sealed.locator('.bk-scn-meta')).toContainText('Wuxia');
        await expect(sealed.locator('.bk-scn-note').first()).toHaveText('The rest stays sealed until you begin.');
        // No model is connected in tests, so the card also says the house template named it.
        await expect(sealed.locator('.bk-scn-note').nth(1)).toHaveText(/^Named by the house template: no model is connected/);
        await expect(page.locator(`${PANEL} .bk-srp-draw`)).toContainText('Surprise me again');
        const firstTitle = (await sealed.locator('.bk-scn-title').textContent()).trim();
        expect(firstTitle.length).toBeGreaterThan(3);
        await expect(page.locator(`${ROOT} .bk-terms`)).toContainText(`Scenario: ${firstTitle}`);
        // The difficulty was picked by the surprise, so only that one is offered.
        await expect(page.locator(`${ROOT} .bk-option[data-bk-group='tier']`)).toHaveCount(1);
        expect(await layoutProblems(page)).toEqual([]);
        await page.evaluate(() => document.querySelector('#bk-root .bk-srp-card')?.scrollIntoView({ block: 'end' }));
        await screenshot(page, info, `${device}-surprise-drawn`);

        // Drawing again replaces the card with a new sealed scenario from the next roll.
        // Read the newest draft answer that carries the surprise.
        const lastSurprise = () => answers.findLast(answer => answer?.draft?.surprise)?.draft.surprise;
        const rollBefore = lastSurprise()?.roll;
        expect(rollBefore).toEqual(expect.any(Number));
        await press(page, page.locator(`${PANEL} .bk-srp-draw`), phone);
        await expect.poll(() => lastSurprise()?.ready && lastSurprise()?.roll, { timeout: 30000 })
            .toBe(rollBefore + 1);
        await expect(sealed).toBeVisible();
        await expect(sealed.locator('.bk-scn-meta')).toContainText('Wuxia');
        const secondTitle = (await sealed.locator('.bk-scn-title').textContent()).trim();
        await expect(page.locator(`${ROOT} .bk-terms`)).toContainText(`Scenario: ${secondTitle}`);

        // Leaving the tab and coming back keeps the drawn surprise chosen.
        await press(page, page.locator(`${GALLERY} .bk-gm-tab[data-bk-scn-tab='bundled']`), phone);
        await press(page, page.locator(`${GALLERY} .bk-gm-tab[data-bk-scn-tab='surprise']`), phone);
        await expect(page.locator(`${ROOT} .bk-terms`)).toContainText(`Scenario: ${secondTitle}`);

        // Begin: the sealed world is written, then the table opens on it.
        await goToSetupStep(page, 'character', phone);
        await page.locator('#bk-setup-name').fill('Lin Qiao');
        await goToSetupStep(page, 'terms', phone);
        await press(page, page.locator('#bk-setup-accept'), phone);
        await press(page, page.locator(`${ROOT} .bk-begin`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
        await waitForChoices(page);
        expect(await page.evaluate(() => document.querySelector('#bk-root')?.dataset.bkGenre)).toBe('wuxia');
        expect(await layoutProblems(page)).toEqual([]);

        // No draft answer ever carried the premise, the draws or any sealed part.
        expect(answers.length).toBeGreaterThan(2);
        const keys = keysOf(answers);
        for (const key of SECRET_KEYS) expect(keys.has(key), key).toBe(false);
    });
}
