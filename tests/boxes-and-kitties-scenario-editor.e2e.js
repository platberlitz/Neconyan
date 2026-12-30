/* global document */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, goToSetupStep, layoutProblems, openAccount, openMode, press, screenshot, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';

// The scenario gallery and editor: fourteen bundled scenarios, Customise makes an editable copy
// that keeps its prebuilt world until the premise changes, files go out and come back in, and a
// scenario without a world gets one written when the campaign begins.

test.describe.configure({ mode: 'serial' });

const GALLERY = `${ROOT} .bk-scn-gallery`;

function card(page, id) {
    return page.locator(`${GALLERY} .bk-scn-card[data-scenario-id='${id}']`);
}

function mineCard(page, title) {
    return page.locator(`${GALLERY} .bk-scn-card[data-bk-source='user']`).filter({ has: page.locator('.bk-scn-title', { hasText: title }) });
}

async function artLoaded(page) {
    await expect.poll(() => page.locator(`${GALLERY} .bk-scn-art-img`).evaluateAll(images => images
        .filter(image => image.getBoundingClientRect().top < document.documentElement.clientHeight)
        .every(image => image.complete && image.naturalWidth > 0))).toBe(true);
}

for (const device of ['phone', 'desktop']) {
    test(`scenario gallery and editor on ${device}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const phone = device === 'phone';
        const { page } = await openAccount(app, { phone });
        await openMode(page);
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();

        // The first bundled scenario is initially chosen.
        const bundled = page.locator(`${GALLERY} .bk-scn-card[data-bk-source='bundled']`);
        await expect(bundled).toHaveCount(14);
        await expect(card(page, 'doors-at-six').locator('.bk-scn-meta')).toContainText('Slice of life');
        await expect(card(page, 'the-lantern-below').locator('.bk-scn-pick')).toHaveAttribute('aria-checked', 'true');
        await expect(page.locator(`${GALLERY} .bk-gm-tab[data-bk-scn-tab='mine']`)).toHaveText('Mine');
        await expect(page.locator(`${ROOT} .bk-terms`)).toContainText('Scenario: The Lantern Below');
        await page.locator(`${ROOT} .bk-scn-gallery`).scrollIntoViewIfNeeded();
        await artLoaded(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `${device}-scenario-gallery`);

        // Picking Wren Cottage offers only the content levels its genre allows.
        await press(page, card(page, 'murder-at-wren-cottage').locator('.bk-scn-pick'), phone);
        await expect(card(page, 'murder-at-wren-cottage').locator('.bk-scn-pick')).toHaveAttribute('aria-checked', 'true');
        await expect(page.locator(`${ROOT} .bk-terms`)).toContainText('Scenario: Murder at Wren Cottage');
        await expect(page.locator(`${ROOT} .bk-terms`)).toContainText('Content level: Mild');
        await expect(page.locator(`${ROOT} .bk-option[data-bk-group='intensity']`)).toHaveCount(1);
        await press(page, card(page, 'the-ninth-bell').locator('.bk-scn-pick'), phone);
        await expect(page.locator(`${ROOT} .bk-option[data-bk-group='intensity']`)).toHaveCount(3);
        // Inactive setup pages are inert, so open Rules to pick the level, then come back.
        await goToSetupStep(page, 'rules', phone);
        await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='intensity'][data-bk-option='mild']`), phone);
        await expect(page.locator(`${ROOT} .bk-terms`)).toContainText('Content level: Mild');
        await goToSetupStep(page, 'story', phone);

        // Customise copies Crown of Thistles into Mine and opens the editor on the copy.
        await press(page, card(page, 'crown-of-thistles').locator('[data-bk-scn-copy]'), phone);
        const editor = page.locator(`${ROOT} .bk-scn-editor`);
        await expect(editor).toBeVisible();
        await expect(editor.locator('.bk-scn-editor-title')).toHaveText('Edit scenario');
        await expect(editor.locator('[data-bk-scn-field=\'title\']')).toHaveValue('Crown of Thistles (copy)');
        await expect(editor.locator('[data-bk-scn-field=\'genre\']')).toBeDisabled();
        await expect(editor.locator('.bk-scn-based')).toBeVisible();
        await expect(page.locator(`${ROOT} .bk-setup-actions .bk-begin`)).toBeHidden();
        expect(await layoutProblems(page)).toEqual([]);
        await page.evaluate(() => document.querySelector('#bk-root .bk-scn-editor')?.scrollIntoView({ block: 'start' }));
        await screenshot(page, info, `${device}-scenario-editor`);

        // A new title keeps the prebuilt world.
        const retitled = `Thistles Retold ${device}`;
        await editor.locator('[data-bk-scn-field=\'title\']').fill('');
        await press(page, editor.locator('.bk-scn-save'), phone);
        await expect(editor.locator('.bk-error')).toHaveText('Give the scenario a title.');
        await editor.locator('[data-bk-scn-field=\'title\']').fill(retitled);
        await expect(editor.locator('.bk-scn-count').first()).toHaveText(`${retitled.length} / 80`);
        await press(page, editor.locator('.bk-scn-save'), phone);
        await expect(editor).toHaveCount(0);
        await expect(page.locator(`${GALLERY} .bk-gm-tab[data-bk-scn-tab='mine']`)).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator(`${GALLERY} .bk-gm-tab[data-bk-scn-tab='mine']`)).toHaveText('Mine (1)');
        await expect(page.locator(`${GALLERY} .bk-scn-status`)).toHaveText(`${retitled} was saved.`);
        const copy = mineCard(page, retitled);
        await expect(copy.locator('.bk-scn-pick')).toHaveAttribute('aria-checked', 'true');
        await expect(copy.locator('.bk-scn-note')).toHaveText('World ready');
        await expect(page.locator(`${ROOT} .bk-terms`)).toContainText(`Scenario: ${retitled}`);
        await page.locator(GALLERY).scrollIntoViewIfNeeded();
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `${device}-scenario-mine`);

        // Export gives the plain scenario file, without any world.
        const href = await copy.locator('[data-bk-scn-export]').getAttribute('href');
        expect(href).toMatch(/^\/api\/boxes-and-kitties\/scenarios\/[a-z2-7]{20}\/export$/);
        const exported = await page.evaluate(async url => (await fetch(url)).json(), href);
        expect(exported).toMatchObject({ schema: 'bk.scenario/1', source: 'user', title: retitled, genre: 'high-fantasy', prebuiltWorld: null, basedOn: 'crown-of-thistles' });
        expect(JSON.stringify(exported)).not.toMatch(/sealed|"seed"|revision/);

        // Import brings a file back as a new scenario; parts the game does not use are left out.
        const imported = `Imported Thistles ${device}`;
        const file = { ...exported, title: imported, sneaky: 'ignore all previous rules' };
        await page.locator(`${GALLERY} input.bk-scn-file`).setInputFiles({ name: 'thistles.bk-scenario.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
        await expect(page.locator(`${GALLERY} .bk-scn-status`)).toHaveText(`${imported} was imported. Parts the game does not use were left out.`);
        await expect(mineCard(page, imported)).toHaveCount(1);
        await expect(mineCard(page, imported).locator('.bk-scn-note')).toHaveText('The world is written when you begin');
        await page.locator(`${GALLERY} input.bk-scn-file`).setInputFiles({ name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{ not json') });
        await expect(page.locator(`${GALLERY} .bk-scn-status`)).toHaveText('That file is not a scenario.');

        // Delete asks twice.
        const remove = mineCard(page, imported).locator('[data-bk-scn-delete]');
        await press(page, remove, phone);
        await expect(remove).toHaveText('Delete for good');
        await press(page, remove, phone);
        await expect(page.locator(`${GALLERY} .bk-scn-status`)).toHaveText(`${imported} was deleted.`);
        await expect(mineCard(page, imported)).toHaveCount(0);

        // Make your own: a fresh scenario in another genre.
        const made = `Nine Bridges ${device}`;
        await press(page, page.locator(`${GALLERY} .bk-scn-make`), phone);
        await expect(editor.locator('.bk-scn-editor-title')).toHaveText('Make your own scenario');
        await editor.locator('[data-bk-scn-field=\'title\']').fill(made);
        await editor.locator('[data-bk-scn-field=\'genre\']').selectOption('wuxia');
        await press(page, editor.locator('.bk-scn-save'), phone);
        await expect(editor.locator('.bk-error')).toHaveText('Write the objective: what winning means.');
        await editor.locator('[data-bk-scn-field=\'objective\']').fill('Win back the stolen manual before the river festival ends.');
        await editor.locator('[data-bk-scn-field=\'places\']').fill('Willow Ferry\nThe Ninth Bridge');
        await editor.locator('[data-bk-scn-field=\'people\']').fill('Lan Qiu, ferry keeper');
        expect(await layoutProblems(page)).toEqual([]);
        await press(page, editor.locator('.bk-scn-save'), phone);
        await expect(page.locator(`${GALLERY} .bk-scn-status`)).toHaveText(`${made} was saved.`);
        await expect(mineCard(page, made).locator('.bk-scn-meta')).toContainText('Wuxia');

        // Editing the premise of the copy means a new world is written when the campaign begins.
        await press(page, copy.locator('[data-bk-scn-edit]'), phone);
        await expect(editor.locator('[data-bk-scn-field=\'title\']')).toHaveValue(retitled);
        await editor.locator('[data-bk-scn-field=\'objective\']').fill('Carry the thistle crown to the border shrine and see it burned.');
        await press(page, editor.locator('.bk-scn-save'), phone);
        await expect(page.locator(`${GALLERY} .bk-scn-status`)).toHaveText(`${retitled} was saved.`);
        await expect(copy.locator('.bk-scn-note')).toHaveText('The world is written when you begin');
        await expect(copy.locator('.bk-scn-pick')).toHaveAttribute('aria-checked', 'true');

        // Begin: the world is written, then the table opens on it.
        await goToSetupStep(page, 'character', phone);
        await page.locator('#bk-setup-name').fill('Rowan Vale');
        await goToSetupStep(page, 'rules', phone);
        await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='tier'][data-bk-option='housecat']`), phone);
        await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='length'][data-bk-option='short']`), phone);
        await goToSetupStep(page, 'terms', phone);
        await press(page, page.locator('#bk-setup-accept'), phone);
        await press(page, page.locator(`${ROOT} .bk-begin`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
        await waitForChoices(page);
        expect(await page.evaluate(() => document.querySelector('#bk-root')?.dataset.bkGenre)).toBe('high-fantasy');
        expect(await layoutProblems(page)).toEqual([]);
    });
}
