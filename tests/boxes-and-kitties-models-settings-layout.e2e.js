/* eslint-env node */
/* global document */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT,
    openAccount,
    openMode,
    beginCampaign,
    waitForChoices,
    openStudioTab,
    press,
    layoutProblems,
} from './boxes-and-kitties-e2e-helpers.js';

test.describe.configure({ mode: 'serial' });

const SHOT_DIR = path.resolve(process.cwd(), '..', 'screenshots', 'bk-outcome2');
const SAVE_SHOTS = process.env.BK_SAVE_OUTCOME2_SHOTS === '1';

async function maybeShot(page, name) {
    if (!SAVE_SHOTS) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: false });
}

for (const phone of [true, false]) {
    const device = phone ? 'phone' : 'desktop';

    test(`Models & profiles groups Story length, Models and Fallbacks, syncs with Table Studio, and opens from Story so far (${device})`, async ({ app }) => {
        test.setTimeout(180000);
        const { page } = await openAccount(app, { phone });
        await openMode(page);
        await beginCampaign(page, { phone });
        await waitForChoices(page);
        await settleCssTransitions(page);

        // 1. Open Models & profiles from the table menu.
        await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
        const mpItem = page.locator(`${ROOT} .bk-menu .bk-menu-models`);
        await expect(mpItem).toBeVisible();
        await press(page, mpItem, phone);

        const popup = page.locator('#bk-models-popup');
        await expect(popup).toBeVisible({ timeout: 30000 });
        await settleCssTransitions(page);

        // Named sections appear in clear order: Story length, Models, Fallbacks.
        const storySection = popup.locator('[data-bk-mp-section="story-length"]');
        const modelsSection = popup.locator('[data-bk-mp-section="models"]');
        const fallbacksSection = popup.locator('[data-bk-mp-section="fallbacks"]');
        await expect(storySection).toBeVisible();
        await expect(modelsSection).toBeVisible();
        await expect(fallbacksSection).toBeVisible();

        const order = await popup.evaluate(el => Array.from(el.querySelectorAll('[data-bk-mp-section]')).map(n => n.dataset.bkMpSection));
        expect(order.slice(0, 3)).toEqual(['story-length', 'models', 'fallbacks']);

        // Story length holds Campaign length, Turn length and Dialogue depth.
        await expect(storySection.locator('h3')).toHaveText('Story length');
        const campLen = storySection.locator('[data-bk-campaign-length]');
        const turnLen = storySection.locator('[data-bk-story-pace="targetWords"]');
        const dialDepth = storySection.locator('[data-bk-story-pace="minExchanges"]');
        await expect(campLen).toBeVisible();
        await expect(turnLen).toBeVisible();
        await expect(dialDepth).toBeVisible();

        // Models names Storyteller model with the default-or-dedicated Story so far note and Specialist roles.
        await expect(modelsSection.locator('h3')).toHaveText('Models');
        await expect(modelsSection).toContainText('Storyteller model');
        await expect(modelsSection).toContainText('Story so far uses this Storyteller model by default, or give it its own profile and backups under Specialist roles.');
        await expect(modelsSection.locator('[data-bk-storyteller="roles"] summary')).toHaveText('Specialist roles');
        await expect(modelsSection.locator('[data-bk-decision-select="primary"]')).toBeVisible();

        // Fallbacks holds Storyteller fallbacks and Specialist role fallbacks.
        await expect(fallbacksSection.locator('h3')).toHaveText('Fallbacks');
        await expect(fallbacksSection.locator('[data-bk-storyteller="fallbacks"]')).toBeVisible();
        await expect(fallbacksSection.locator('[data-bk-storyteller="specialist-fallbacks"] summary')).toHaveText('Specialist role fallbacks');

        // Existing global controls remain intact.
        await expect(popup.locator('#bk-mp-polish-mode')).toBeVisible();
        await expect(popup.locator('#bk-mp-custom-prompt')).toBeVisible();
        await expect(popup.locator('#bk-mp-art-instructions')).toBeVisible();

        expect(await layoutProblems(page)).toEqual([]);
        await maybeShot(page, `after-models-${device}.png`);

        // Edit Campaign length, Turn length and Dialogue depth from Models & profiles.
        await campLen.selectOption('long');
        await expect(storySection).toContainText('Campaign length saved.');
        await turnLen.selectOption('long');
        await expect(storySection).toContainText('Saved for this campaign; applies from the next turn.');
        await dialDepth.selectOption('extended');
        await expect(storySection).toContainText('Saved for this campaign; applies from the next turn.');

        // Close Models & profiles.
        await press(page, page.locator('dialog.popup .popup-button-ok').last(), phone);
        await expect(popup).toHaveCount(0);

        // 2. Verify Table Studio reflects the exact same saved values (no duplicate storage).
        await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
        await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
        const studio = page.locator(`${ROOT} .bk-studio`);
        await expect(studio).toBeVisible({ timeout: 30000 });
        await openStudioTab(page, 'notes', phone);
        await expect(studio.locator('[data-bk-campaign-length]')).toHaveValue('long');
        await expect(studio.locator('[data-bk-story-pace="targetWords"]')).toHaveValue('long');
        await expect(studio.locator('[data-bk-story-pace="minExchanges"]')).toHaveValue('extended');

        // Table Studio -> Table tab still exposes Storyteller settings.
        await openStudioTab(page, 'table', phone);
        await expect(studio.locator('[data-bk-storyteller="select"]')).toBeVisible();
        await press(page, studio.locator('.bk-studio-back'), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });

        // 3. Open Story so far and verify the plain shared-model note and direct Storyteller model button.
        await press(page, page.locator(`${ROOT} button[aria-label='Read the story so far']`), phone);
        const relog = page.locator(`${ROOT} dialog.popup.bk-relog`);
        await expect(relog).toBeVisible({ timeout: 30000 });
        const summaryCard = relog.locator('.bk-relog-summary');
        await expect(summaryCard).toContainText('Story so far uses your Storyteller model by default across your whole account. You can give it its own profile and backups in Models & profiles.');
        const modelBtn = summaryCard.locator('.bk-relog-model-btn');
        await expect(modelBtn).toBeVisible();
        await expect(modelBtn).toHaveText('Change model');
        expect((await modelBtn.boundingBox()).height).toBeGreaterThanOrEqual(44);
        expect(await layoutProblems(page)).toEqual([]);
        await maybeShot(page, `after-relog-${device}.png`);

        // Pressing Storyteller model opens Models & profiles directly with Storyteller focused.
        await press(page, modelBtn, phone);
        await expect(popup).toBeVisible({ timeout: 30000 });
        const focusedIsStoryteller = await page.evaluate(() => {
            const active = document.activeElement;
            return Boolean(active?.matches?.('[data-bk-storyteller="select"]'));
        });
        expect(focusedIsStoryteller).toBe(true);
        await press(page, page.locator('dialog.popup .popup-button-ok').last(), phone);
        await expect(popup).toHaveCount(0);
        await expect(relog).toBeVisible();
        await press(page, relog.locator('.bk-relog-close'), phone);
    });
}
