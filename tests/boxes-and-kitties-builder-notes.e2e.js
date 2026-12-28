/* global document, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, goToSetupStep, layoutProblems, openAccount, openMode, press, screenshot, settle, useOriginalStage, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';
import { BUILDER, LIVE_SETTINGS, buildFile, importBuild, openBuild, openTab, scripted } from './boxes-and-kitties-builder-e2e-fixture.js';

// A campaign build's Bible and keepsakes (milestone M11). The keepsake editor names who carries
// each one, an invited character by card name from an imported file. Begin freezes them into the
// campaign: the keepsakes show on the character sheet as story notes, apart from what is carried,
// and one for a character who is not in this campaign is left out.

test.describe.configure({ mode: 'serial' });

const KEPT = 'The hedge gate creaks at dusk and Sir Hesketh Marr waits beside you, a crown of thistles cold in his gauntlet.';
const KEEPSAKES = [
    { owner: 'player', name: 'Thistle brooch', about: 'A palm-sized pin from home, dull and bent, its leaves worn smooth by a thumb that never quite stopped worrying at them on the long road down to the hedge gate.' },
    { owner: 'ally', name: 'Hedge lantern', about: 'It has never once gone out. The maker scratched one word under the handle: Thornwickhollowbridgegatehousekeeperslantern.' },
    { owner: 'named:Mira', name: 'Silver key', about: 'Mira keeps it on a cord.' },
];

/** Words that leave their own card, cards that leave the sheet, and descriptions still held on one line. */
function cardProblems(keepsakes) {
    return keepsakes.evaluate(section => {
        const problems = [];
        const inside = (rect, box) => rect.left >= box.left - 1 && rect.right <= box.right + 1 && rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1;
        const sheet = section.closest('.bk-sheet');
        const edge = sheet.getBoundingClientRect();
        if (sheet.scrollWidth > sheet.clientWidth) problems.push(`the sheet scrolls sideways ${sheet.scrollWidth}>${sheet.clientWidth}`);
        for (const card of section.querySelectorAll('li')) {
            const box = card.getBoundingClientRect();
            if (box.left < edge.left || box.right > edge.right) problems.push(`card leaves the sheet: ${card.textContent}`);
            for (const words of card.children) {
                const range = document.createRange();
                range.selectNodeContents(words);
                const lines = [...range.getClientRects()];
                if (!lines.length || !lines.every(line => inside(line, box))) problems.push(`words leave their card: ${words.textContent}`);
                if (words.matches('.bk-quiet') && new Set(lines.map(line => Math.round(line.top))).size < 2) problems.push(`on one line: ${words.textContent}`);
            }
        }
        return problems;
    });
}

for (const device of ['phone', 'desktop']) {
    test(`keepsakes go from the builder to the character sheet on ${device}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const phone = device === 'phone';
        app.provider.mode.reply = scripted().reply;
        const { page } = await openAccount(app, { phone, activeConnection: true, configureSettings: LIVE_SETTINGS });
        const errors = [];
        page.on('pageerror', error => errors.push(String(error?.message || error)));
        await openMode(page);

        const title = `Keepsake Road ${device}`;
        const file = buildFile(title, { complete: true });
        file.parts.opening = { value: { direction: 'Start at the hedge gate.', pinned: { text: KEPT } }, status: 'edited' };
        file.parts.keepsakes = { value: KEEPSAKES, status: 'edited' };
        await importBuild(page, file);
        await openBuild(page, title, phone);

        // The editor names each carrier; Mira came from the file by name and keeps it.
        await openTab(page, 'party', phone);
        const card = page.locator(`${BUILDER} [data-bk-bld-card='keepsakes']`);
        const opener = card.locator('.bk-bld-open');
        if (await opener.getAttribute('aria-expanded') !== 'true') await press(page, opener, phone);
        await expect(opener).toHaveAttribute('aria-expanded', 'true');
        // On a phone the part opens inside its card; on a desktop beside the list.
        const editor = page.locator(`${BUILDER} [role='group'][aria-label='Keepsakes']`);
        const owners = editor.locator('select[data-bk-bld-field$=".owner"]');
        await expect(owners).toHaveCount(3);
        await expect(owners.nth(0).locator('option:checked')).toHaveText('Your character');
        await expect(owners.nth(1).locator('option:checked')).toHaveText('Starting ally');
        await expect(owners.nth(2).locator('option:checked')).toHaveText('Mira');
        await expect(editor).toContainText('Invited characters carry only what their card says.');
        await page.evaluate(() => document.activeElement?.blur());
        await owners.nth(2).evaluate(node => node.scrollIntoView({ block: 'center' }));
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-keepsakes`);

        // Play and Begin: the sheet shows the keepsakes as story notes, never as carried things.
        await press(page, page.locator(`${BUILDER} .bk-bld-primary`), phone);
        await goToSetupStep(page, 'character', phone);
        await page.locator('#bk-setup-name').fill('Wren Ashdown');
        await goToSetupStep(page, 'terms', phone);
        await press(page, page.locator('#bk-setup-accept'), phone);
        await press(page, page.locator(`${ROOT} .bk-begin`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
        await waitForChoices(page);
        if (phone) await press(page, page.locator(`${ROOT} .bk-tab[data-bk-tab='sheet']`), phone);
        const sheet = page.locator(`${ROOT} .bk-sheet`);
        const keepsakes = sheet.locator('[data-bk-widget="keepsakes"]');
        await expect(keepsakes.locator('li')).toHaveCount(2);
        await expect(keepsakes.locator('li').nth(0)).toContainText('Thistle brooch');
        await expect(keepsakes.locator('li').nth(1)).toContainText('Hedge lantern, carried by Sir Hesketh Marr');
        await expect(keepsakes).toContainText('Story only: no dice bonus');
        await expect(keepsakes).not.toContainText('Silver key');
        await expect(sheet.locator('.bk-sheet-carried')).not.toContainText('Thistle brooch');
        await keepsakes.scrollIntoViewIfNeeded();
        await page.mouse.move(0, 0);
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        expect(await cardProblems(keepsakes)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-keepsakes-sheet`);
        if (phone) {
            // A 320px phone leaves the sheet just under 300px.
            await page.setViewportSize({ width: 320, height: 852 });
            await settle(page);
            expect(await cardProblems(keepsakes)).toEqual([]);
            await page.setViewportSize({ width: 393, height: 852 });
        }
        const restoreStage = await useOriginalStage(page, info);
        try {
            await page.reload();
            await page.waitForFunction(() => window.durableFixtureAppReady === true);
            await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
            await openMode(page);
            await press(page, page.getByRole('button', { name: /^Continue / }).first(), phone);
            await waitForChoices(page);
            if (phone) await press(page, page.locator(`${ROOT} .bk-tab[data-bk-tab='sheet']`), phone);
            // The sheet is drawn once more when its late parts arrive.
            await expect(() => keepsakes.scrollIntoViewIfNeeded({ timeout: 2000 })).toPass({ timeout: 15000 });
            await page.mouse.move(0, 0);
            await settle(page);
            await screenshot(page, info, `before-${device}-builder-keepsakes-sheet`);
        } finally {
            await restoreStage();
        }
        expect(errors).toEqual([]);
    });
}
