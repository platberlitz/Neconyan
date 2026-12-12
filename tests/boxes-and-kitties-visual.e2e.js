import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, chooseBest, contrastProblems, currentTurnNumber, goToChoicesPage, layoutProblems, openAccount, openMode, openStudioTab,
    press, screenshot, tableState, useAccent, useTheme, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';

// The table reads well under both Calico tones with the default, a pale and a dark accent:
// text at 4.5:1, marks at 3:1, no overflow, no clipped labels and no text fields.

const ACCENTS = [
    ['default', null],
    ['mint', 'rgba(110,231,183,1)'],
    ['plum', 'rgba(126,34,206,1)'],
];
const THEMES = [
    ['light', 'Neconyan Calico'],
    ['dark', 'Neconyan Calico Dark'],
];

async function playTurns(page, count, phone) {
    for (let turn = 0; turn < count; turn++) {
        const before = await currentTurnNumber(page);
        await chooseBest(page, phone);
        await expect.poll(() => currentTurnNumber(page), { timeout: 30000 }).toBeGreaterThan(before);
        const state = await waitForChoices(page);
        expect(state.view).toBe('table');
        if (state.offers || state.resume) return;
    }
}

const PRESETS = ['phantom-stage', 'cinema-dock', 'standing-stage', 'casebook-column', 'pantheon-plaque', 'classic-adv', 'nvl-overlay', 'tactical-minimal'];

// Picks a Table Studio preset from the table menu and returns to the table.
async function usePreset(page, phone, preset) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
    await openStudioTab(page, 'layout', phone);
    await press(page, page.locator(`${ROOT} .bk-studio-preset[data-bk-preset='${preset}']`), phone);
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', preset);
    await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
    await goToChoicesPage(page, phone);
}

async function checkTable(page, phone = false) {
    await goToChoicesPage(page, phone);
    await expect(page.locator(`${ROOT} .bk-tier-badge`)).toBeVisible();
    await expect(page.locator(`${ROOT} .bk-reroll`)).toBeVisible();
    await expect(page.locator(`${ROOT} .bk-table-view :is(input, textarea, select, [contenteditable])`)).toHaveCount(0);
}

for (const device of ['desktop', 'phone']) {
    test(`the table keeps its contrast under every Calico tone and accent on ${device}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const phone = device === 'phone';
        const { page } = await openAccount(app, { phone });
        await openMode(page);
        await beginCampaign(page, { phone, tier: 'alley-cat', length: 'short' });
        await playTurns(page, 2, phone);
        expect((await tableState(page)).plaques).toBeGreaterThan(0);
        await checkTable(page);

        const failures = [];
        try {
            for (const [tone, theme] of THEMES) {
                for (const [accentName, rgba] of ACCENTS) {
                    await useTheme(page, theme);
                    if (rgba) await useAccent(page, rgba);
                    await settleCssTransitions(page);
                    const problems = [...await contrastProblems(page), ...await layoutProblems(page)];
                    if (problems.length) failures.push(`${tone}/${accentName}: ${problems.join(', ')}`);
                    await screenshot(page, info, `${device}-table-calico-${tone}-${accentName}`);
                }
            }
            if (phone) {
                await page.locator(`${ROOT} .bk-tab[data-bk-tab='sheet']`).tap();
                await settleCssTransitions(page);
                const problems = [...await contrastProblems(page), ...await layoutProblems(page)];
                if (problems.length) failures.push(`sheet: ${problems.join(', ')}`);
                await screenshot(page, info, `${device}-table-sheet-plum-dark`);
                await page.locator(`${ROOT} .bk-tab[data-bk-tab='story']`).tap();
            }
            // Every Table Studio preset holds the same contrast under the dark tone and the dark accent.
            for (const preset of PRESETS) {
                await usePreset(page, phone, preset);
                await settleCssTransitions(page);
                const problems = [...await contrastProblems(page), ...await layoutProblems(page)];
                if (problems.length) failures.push(`${preset}: ${problems.join(', ')}`);
                await screenshot(page, info, `${device}-table-${preset}-plum-dark`);
            }
        } finally {
            await usePreset(page, phone, phone ? 'phantom-stage' : 'storybook-folio');
            await useTheme(page, 'Neconyan Calico');
        }
        expect(failures).toEqual([]);
        await checkTable(page);
    });
}
