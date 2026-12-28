/* global document */
import { expect } from '@playwright/test';
import { ROOT, chooseBest, goToSetupStep, layoutProblems, openBuilderTab, press, screenshot, tableState, takeAdvance } from './boxes-and-kitties-e2e-helpers.js';
import { closeStageCard, follow, lastRoll, phase, playOne, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';

// Making a kamige by hand, for the Maker's browser tests.

export const BUILDER = `${ROOT} .bk-bld`;
export const PANEL = `${BUILDER} .bk-bld-panel`;
export const SKILLS = ['notice', 'survival', 'persuade', 'tinker', 'athletics'];

export const PREMISE = {
    title: 'The Long Winter Ferry to Saltholm', pitch: 'One ferry, one long winter, and a mate who never says what she means.', setting: 'A small ferry on a cold strait.',
    playerRole: 'The new deckhand, hired for one season.', objective: 'Bring the ferry through the winter.', threat: 'The company wants to sell her in spring.',
};
export const PLACES = ['The Wheelhouse', 'The Car Deck', 'The Galley', 'The Harbour Wall', 'The Ticket Hut', 'The Lamp Room'];
export const PEOPLE = [['Marta Quill', 'First mate'], ['Osk Bramwell', 'Engineer'], ['Tilly Fenwick', 'Ticket seller'], ['Captain Yarrow', 'Captain'], ['Ivo Lanthorn', 'Lamp keeper'], ['Pearl Dunnock', 'Cook']];
export const FACTS = ['The ferry has never missed a crossing.', 'Marta turned down a post on the mainland.', 'The company has already found a buyer.'];
export const FINALE = ['Hold the wheel through the storm', 'Read the ice ahead of the bow', 'Talk the crew into one last crossing', 'Mend the engine while it runs', 'Haul the last rope in by hand'];

/** What a person does in the Maker, on a phone. */
export function hands(page, info) {
    const phone = true;
    const show = async name => {
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `maker-${name}-phone`);
    };
    const saved = async () => {
        // The bar with 'Play' gives way to the keyboard while a field is in use.
        await page.evaluate(() => document.activeElement?.blur());
        await expect.poll(async () => `${await page.locator(`${BUILDER} .bk-bld-save`).textContent()} | ${await page.locator(`${BUILDER} .bk-bld-alert`).textContent()}`, { timeout: 20000 }).toBe('Saved | ');
    };
    const field = name => page.locator(`${PANEL} [data-bk-bld-field="${name}"]`);
    const tab = id => openBuilderTab(page, id, phone);
    const card = async id => {
        const opener = page.locator(`${PANEL} [data-bk-bld-card="${id}"] .bk-bld-open`);
        if (await opener.getAttribute('aria-expanded') !== 'true') await press(page, opener, phone);
        await expect(opener).toHaveAttribute('aria-expanded', 'true');
        const editor = page.locator(`#bk-bld-edit-${id}`);
        await expect(editor).toBeVisible();
        return editor;
    };
    const write = async words => {
        for (const [name, value] of Object.entries(words)) {
            const control = field(name);
            if (await control.evaluate(node => node.tagName) === 'SELECT') await control.selectOption(value);
            else await control.fill(value);
        }
    };
    /** Fills every blank line of an open card that a person can see. */
    const fillBlanks = async (editor, words) => {
        for (const control of await editor.locator('input[type="text"]:visible, textarea:visible').all()) {
            if (await control.inputValue()) continue;
            const name = await control.getAttribute('data-bk-bld-field');
            const text = words(name);
            if (text) await control.fill(text);
        }
    };
    /** Plays the build on screen to whatever ending it reaches. */
    const play = async (name, picture) => {
        await press(page, page.locator(`${BUILDER} .bk-bld-primary`), phone);
        const problems = page.locator(`${BUILDER} .bk-bld-finding:visible`);
        const steps = page.locator(`${ROOT} .bk-setup-pager`);
        await expect.poll(async () => await problems.count() > 0 || (await steps.isVisible() && !await page.locator(BUILDER).isVisible()), { timeout: 30000 }).toBe(true);
        expect(await problems.allTextContents(), 'nothing is left to put right').toEqual([]);

        await goToSetupStep(page, 'character', phone);
        await page.locator('#bk-setup-name').fill(name);
        await goToSetupStep(page, 'terms', phone);
        await press(page, page.locator('#bk-setup-accept'), phone);
        const [begun] = await Promise.all([
            page.waitForResponse(response => response.request().method() === 'POST' && /\/drafts\/[^/]+\/begin$/.test(new URL(response.url()).pathname)),
            press(page, page.locator(`${ROOT} .bk-begin`), phone),
        ]);
        const { campaignId } = await begun.json();
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
        await settled(page);
        const title = page.locator(`${ROOT} .bk-topbar-title`);
        expect(await title.evaluate(node => node.scrollWidth - node.clientWidth), 'the story title stands in full').toBeLessThanOrEqual(1);
        await show(picture);
        const plain = page.locator(`${ROOT} .bk-page--choices :is(.bk-plaque-plain, .bk-talk-chip, .bk-talk-leave, .bk-hearing)`);
        for (let turn = 0; turn < 160 && (await tableState(page)).view === 'table'; turn++) {
            await settled(page);
            await closeStageCard(page, phone);
            if (await phase(page) === 'awaiting-advance') await takeAdvance(page, phone);
            else if (await plain.count()) await follow(page, () => playOne(page, phone, turn), campaignId);
            else await lastRoll(page, () => chooseBest(page, phone));
        }
    };
    const add = async (within, at = 0) => press(page, within.locator('.bk-bld-add:visible').nth(at), phone);
    /** Opens every drawer of a card, spoilers too. */
    const openAll = async editor => {
        const shut = editor.locator('details:not([open])');
        for (let left = await shut.count(); left > 0; left--) {
            await press(page, shut.first().locator('summary').first(), phone);
            await expect(shut).toHaveCount(left - 1);
        }
        await expect(editor.getByText('Opening the script.')).toHaveCount(0);
    };
    /** A new hearing or question opens its own card. */
    const addPuzzle = async (kind, prefix) => {
        await card('puzzle-list');
        await press(page, page.locator(`${PANEL} [data-bk-bld-add="${kind}"]`), phone);
        const made = page.locator(`${PANEL} [data-bk-bld-card^="${prefix}-"]`).last();
        await expect(made.locator('.bk-bld-open')).toHaveAttribute('aria-expanded', 'true');
        const id = await made.getAttribute('data-bk-bld-card');
        return { id, editor: await card(id) };
    };
    const drawerOf = (editor, label) => editor.locator('details').filter({ has: page.locator('summary', { hasText: label }) }).last();
    return { add, addPuzzle, card, drawerOf, field, fillBlanks, openAll, play, saved, show, tab, write };
}
