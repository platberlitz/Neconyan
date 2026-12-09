/* global document */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, chooseBest, layoutProblems, openAccount, openMode, screenshot, tableState } from './boxes-and-kitties-e2e-helpers.js';

// The house Game Masters: pick Beau or Bella in Setup, then see the chosen GM's name and
// face at the table. The face follows the ruling without the portrait flickering.

test.describe.configure({ mode: 'serial' });

function gmFace(page) {
    return page.evaluate(() => {
        const root = document.querySelector('#bk-root');
        const stage = root?.querySelector('.bk-stage');
        const faces = [...(root?.querySelectorAll('.bk-crest-disc .bk-gm-face') || [])];
        const shown = faces.filter(face => !face.hidden);
        return {
            expression: stage?.dataset.bkExpression || '',
            name: root?.querySelector('.bk-gm-chip .bk-gm-name')?.textContent || '',
            faces: faces.length,
            shown: shown.map(face => new URL(face.src).pathname),
            loaded: faces.every(face => face.complete && face.naturalWidth > 0),
        };
    });
}

for (const device of ['phone', 'desktop']) {
    test(`Bella runs the table on ${device}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const phone = device === 'phone';
        const { page } = await openAccount(app, { phone });
        await openMode(page);

        await beginCampaign(page, {
            phone,
            gm: 'bella',
            tier: 'housecat',
            length: 'short',
            beforeBegin: async () => {
                const picker = page.locator(`${ROOT} .bk-gm-picker`);
                await expect(picker.locator('.bk-gm-tab[aria-selected=\'true\']')).toHaveText('House GMs');
                await expect(picker.locator('.bk-gm-card')).toHaveCount(2);
                await expect(picker.locator('.bk-gm-card[data-bk-gm=\'beau\']')).toHaveAttribute('aria-checked', 'false');
                await expect(picker.locator('.bk-gm-card[data-bk-gm=\'bella\'] .bk-gm-card-tagline')).toContainText('Head of household');
                await expect(page.locator(`${ROOT} .bk-terms`)).toContainText('Game Master: Bella');
                await expect.poll(() => picker.locator('.bk-gm-card-portrait').evaluateAll(images => images.every(image => image.complete && image.naturalWidth > 0))).toBe(true);
                expect(await layoutProblems(page)).toEqual([]);
                await picker.scrollIntoViewIfNeeded();
                await screenshot(page, info, `${device}-gm-picker`);
            },
        });

        await expect(page.locator(`${ROOT} .bk-gm-chip`)).toContainText('Bella');
        await expect(page.locator(`${ROOT} .bk-gm-chip`)).toContainText('Game Master');
        await expect.poll(async () => (await gmFace(page)).loaded).toBe(true);
        const opening = await gmFace(page);
        expect(opening).toMatchObject({ expression: 'neutral', name: 'Bella', faces: 4 });
        expect(opening.shown).toEqual(['/img/boxes-and-kitties/core/gm-bella-neutral.webp']);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `${device}-gm-table-neutral`);

        // The face follows the newest ruling; every sprite stays in the page, so swapping is instant.
        await chooseBest(page, phone);
        await expect.poll(async () => (await tableState(page)).phase, { timeout: 30000 }).not.toBe('narrating');
        await expect.poll(async () => (await gmFace(page)).expression, { timeout: 30000 }).not.toBe('neutral');
        const after = await gmFace(page);
        expect(['proud', 'pleased', 'thinking', 'worried', 'wince', 'grim']).toContain(after.expression);
        expect(after.faces).toBe(4);
        expect(after.shown).toHaveLength(1);
        expect(after.shown[0]).toMatch(/^\/img\/boxes-and-kitties\/core\/gm-bella-(neutral|pleased|worried|grim)\.webp$/);
        await page.locator(`${ROOT} .bk-stage`).scrollIntoViewIfNeeded();
        await screenshot(page, info, `${device}-gm-table-${after.expression}`);

        if (!phone) {
            // The margin rail stays inside the table when the story scrolls.
            const rail = await page.evaluate(() => {
                const root = document.querySelector('#bk-root');
                const scroll = root.querySelector('.bk-scroll');
                scroll.scrollTop = scroll.scrollHeight;
                const inner = root.querySelector('.bk-right-inner').getBoundingClientRect();
                const box = scroll.getBoundingClientRect();
                return { top: inner.top, scrollTop: box.top, bottom: inner.bottom, scrollBottom: box.bottom };
            });
            expect(rail.top).toBeGreaterThanOrEqual(rail.scrollTop - 1);
            expect(rail.bottom).toBeLessThanOrEqual(rail.scrollBottom + 1);
        }
    });
}

test('Beau is the Game Master unless another is chosen', async ({ app }) => {
    test.setTimeout(120000);
    const { page } = await openAccount(app, { phone: false });
    await openMode(page);
    await beginCampaign(page, { tier: 'housecat', length: 'short' });
    await expect(page.locator(`${ROOT} .bk-gm-chip .bk-gm-name`)).toHaveText('Beau');
    await expect.poll(async () => (await gmFace(page)).shown).toEqual(['/img/boxes-and-kitties/core/gm-beau-neutral.webp']);
});
