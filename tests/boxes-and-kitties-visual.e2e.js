import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, chooseBest, contrastProblems, layoutProblems, openAccount, openMode, screenshot,
    tableState, useAccent, useTheme, waitForChoices,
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
        const before = await page.locator(`${ROOT} .bk-story .bk-entry`).count();
        await chooseBest(page, phone);
        await expect.poll(() => page.locator(`${ROOT} .bk-story .bk-entry`).count(), { timeout: 30000 }).toBeGreaterThan(before);
        const state = await waitForChoices(page);
        expect(state.view).toBe('table');
        if (state.offers || state.resume) return;
    }
}

async function checkTable(page) {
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
        } finally {
            await useTheme(page, 'Neconyan Calico');
        }
        expect(failures).toEqual([]);
        await checkTable(page);
    });
}
