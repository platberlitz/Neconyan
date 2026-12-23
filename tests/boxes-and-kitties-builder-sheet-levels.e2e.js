/* global document */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, goToSetupStep, layoutProblems, openAccount, openMode, press, screenshot, settle, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';
import { BUILDER, buildFile, importBuild, openBuild } from './boxes-and-kitties-builder-e2e-fixture.js';

// Character sheets and levelling in campaign builds and older campaigns (plan 8.4, 8.9, 9.8, 9.9, P7) at
// 393x852 with touch and at 1280x900, against the mock provider: the Party tab's 'Character sheet' and
// 'Levelling' rows, a kept sheet and a starting level carried into Play, a build whose kept sheet is out of
// date drafting again and saying so, Simple Mode hiding the Levelling row, and the table menu's upgrades for
// a campaign saved by Part 1, with a refusal and its plain reason on Ironcat.

test.describe.configure({ mode: 'serial' });

const PERSONA_ID = 'bk-p7-wren.png';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
const PART1 = fileURLToPath(new URL('./fixtures/boxes-and-kitties/part1-campaign/', import.meta.url));
const SHEET = {
    attributes: { strength: 3, perception: 8, endurance: 5, presence: 4, intelligence: 7, agility: 4, luck: 4 },
    training: { lore: 25, notice: 10, survival: 10, tinker: 5 },
    skillLabels: { lore: 'Old Maps', survival: 'Fen Craft' },
    specialities: [{ name: 'Channel Pilot', parent: 'survival', rank: 1 }, { name: 'Star Sighting', parent: 'notice', rank: 1 }],
    traits: [
        { name: 'Candle Reader', sentence: 'Sharp over a map, slow to trust a crowd.', edgeId: 'skill-alone', edgeParam: 'lore', flawId: 'skill-party', flawParam: 'notice' },
        { name: 'Tide Sense', sentence: 'Feels the water turn before anyone else.', edgeId: 'skill-risky', edgeParam: 'survival', flawId: 'skill-battle', flawParam: 'lore' },
    ],
    perks: [{ name: 'Fen Sense', sentence: 'Knows the water by its smell.', effectId: 'skill-ten-alone', param: 'survival' }, { name: 'Steady Hum', sentence: 'Humming keeps her calm.', effectId: 'nerve-risky' }, { name: 'Sextant', sentence: 'Always finds north.', effectId: 'skill-risky', param: 'notice' }],
    weaknesses: [{ name: 'Bookish', sentence: 'Happier with paper than people.', effectId: 'group-hurt', param: 'utility' }, { name: 'Soft Hands', sentence: 'Bruises easily.', effectId: 'harm-alone' }, { name: 'Shy', sentence: 'Hates being watched.', effectId: 'skill-party', param: 'lore' }],
};

function configureSettings(saved) {
    saved.power_user.personas = { ...saved.power_user.personas, [PERSONA_ID]: 'Wren Hollow' };
    saved.power_user.persona_descriptions = {
        ...saved.power_user.persona_descriptions,
        [PERSONA_ID]: { description: 'Wren is a quiet archivist who reads old maps by candlelight.', title: 'Keeper of Maps', position: 0, appendices: [], activeAppendices: [] },
    };
}

async function open(app, phone, { part1 = false } = {}) {
    const account = path.join(app.dataRoot, 'default-user');
    await fs.mkdir(path.join(account, 'User Avatars'), { recursive: true });
    await fs.writeFile(path.join(account, 'User Avatars', PERSONA_ID), PNG);
    if (part1) await fs.cp(PART1, path.join(account, 'boxes-and-kitties'), { recursive: true });
    const { page } = await openAccount(app, { phone, activeConnection: true, configureSettings });
    // A sheet draft gets a sheet; every other call gets a reply the rules replace with their templates.
    app.provider.mode.reply = body => ({ choices: [{ message: { role: 'assistant', content: JSON.stringify(body.messages ?? '').includes('Propose a character sheet') ? JSON.stringify(SHEET) : 'Not a story reply.' } }] });
    await openMode(page);
    return page;
}

const api = (page, method, url, body) => page.evaluate(async ([m, u, b]) => {
    const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
    return createApi().call(m, u, b);
}, [method, url, body]);

async function openPartyCard(page, id, phone) {
    await press(page, page.locator(`${BUILDER} .bk-bld-tab[data-bk-bld-tab='party']`), phone);
    const opener = page.locator(`${BUILDER} [data-bk-bld-card='${id}'] .bk-bld-open`);
    if (await opener.getAttribute('aria-expanded') !== 'true') await press(page, opener, phone);
    await expect(opener).toHaveAttribute('aria-expanded', 'true');
    await page.evaluate(() => document.activeElement?.blur());
}

async function toBegin(page, phone) {
    await goToSetupStep(page, 'terms', phone);
    await press(page, page.locator('#bk-setup-accept'), phone);
    await press(page, page.locator(`${ROOT} .bk-begin`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
    await waitForChoices(page);
}

async function openSheet(page, phone) {
    if (phone) await press(page, page.locator(`${ROOT} .bk-tab[data-bk-tab='sheet']`), phone);
    const rows = page.locator(`${ROOT} [data-bk-widget='persona-sheet']`).first();
    await expect(rows).toBeVisible();
    return rows;
}

async function openMenu(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-table-view .bk-menu-button`).filter({ visible: true }).first(), phone);
    const menu = page.locator(`${ROOT} .bk-table-view .bk-menu`).filter({ visible: true }).first();
    await expect(menu).toBeVisible();
    return menu;
}

for (const device of ['phone', 'desktop']) {
    const phone = device === 'phone';

    test(`a build keeps a character sheet and a starting level, and an out-of-date sheet is drafted again on ${device}`, async ({ app }, info) => {
        test.setTimeout(360000);
        const page = await open(app, phone);
        const title = `Lamp Fen ${device}`;
        const file = buildFile(title, { complete: true });
        file.setup = { persona: { id: PERSONA_ID, noteIds: [] }, tier: 'alley-cat', length: 'standard', webSearch: 'off' };
        const made = await importBuild(page, file);
        await openBuild(page, title, phone);

        // The Party tab: the sheet in Setup's own editor, and levelling with its defaults.
        await openPartyCard(page, 'levels', phone);
        // An open card's editor sits in the card on a phone and beside the list on desktop.
        const builder = page.locator(BUILDER);
        const levels = page.locator(`${BUILDER} [data-bk-bld-card='levels']`);
        await expect(builder.locator('[data-bk-bld-field=\'setup.levels.enabled\']')).toBeChecked();
        const start = builder.locator('[data-bk-bld-field=\'setup.levels.startLevel\']');
        await expect(start).toHaveValue('1');
        await expect(start.locator('option')).toHaveText(['1', '2', '3']);
        await expect(builder.locator('[data-bk-bld-field=\'setup.levels.pace\']')).toHaveValue('standard');
        await start.selectOption('2');
        await expect(levels.locator('.bk-bld-summary').first()).toHaveText('Level 2, Standard');
        await start.scrollIntoViewIfNeeded();
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-party-levels`);
        await openPartyCard(page, 'sheet', phone);
        const sheet = page.locator(`${BUILDER} [data-bk-bld-card='sheet']`);
        await press(page, builder.getByRole('button', { name: 'Draft from my persona' }), phone);
        await expect(builder.locator('[data-bk-sheet-section=\'attributes\']')).toBeVisible({ timeout: 60000 });
        await expect(builder.locator('[data-bk-sheet-section=\'perks\'] input').first()).toHaveValue('Fen Sense');
        // In a build the other choice is 'Draft it when I play', not an archetype.
        await expect(builder.getByRole('button', { name: 'Use an archetype instead' })).toHaveCount(0);
        await press(page, builder.getByRole('button', { name: 'Keep this sheet in the build' }), phone);
        await expect(builder.getByText('Kept: every campaign from this build starts with it while your persona stays the same.')).toBeVisible();
        await expect(sheet.locator('.bk-bld-summary').first()).toHaveText('Kept in this build');
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-party-sheet`);

        // The build carries both, and so does its export. Opening the sheet already saved the level; the kept sheet follows in its own autosave.
        await expect.poll(async () => {
            const { setup } = (await api(page, 'GET', `/builds/${made.id}`)).build;
            return { startLevel: setup.levels?.startLevel, sheet: Boolean(setup.sheet) };
        }, { timeout: 15000 }).toEqual({ startLevel: 2, sheet: true });
        const exported = await api(page, 'GET', `/builds/${made.id}/export`);
        expect(exported.setup.levels).toEqual({ enabled: true, startLevel: 2, pace: 'standard' });
        expect(exported.setup.sheet.sheet.perks.map(perk => perk.name)).toEqual(['Fen Sense', 'Steady Hum', 'Sextant']);

        // Play: Setup opens with that exact sheet, no new draft, and the campaign starts at level 2.
        await press(page, page.locator(`${BUILDER} .bk-bld-primary`), phone);
        await expect(page.locator(BUILDER)).toHaveCount(0);
        await expect(page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step='gm']`)).toHaveAttribute('aria-current', 'step');
        await goToSetupStep(page, 'sheet', phone);
        const step = page.locator(`${ROOT} .bk-sheet-step`);
        await expect(step.locator('[data-bk-sheet-section=\'perks\'] input').first()).toHaveValue('Fen Sense');
        await expect(step.getByRole('status').first()).toHaveText('');
        await toBegin(page, phone);
        const rows = await openSheet(page, phone);
        await expect(rows).toContainText('Level 2');
        await expect(rows).toContainText('Fen Craft');

        // The same sheet kept before the persona changed: Play drafts a new one and says why.
        const stale = { ...exported, title: `Old Lamp Fen ${device}`, setup: { ...exported.setup, sheet: { ...exported.setup.sheet, personaHash: '0'.repeat(64) } } };
        stale.parts = { ...stale.parts, premise: { ...stale.parts.premise, value: { ...stale.parts.premise.value, title: stale.title } } };
        await importBuild(page, stale);
        await press(page, page.locator(`${ROOT} .bk-table-view .bk-back`).filter({ visible: true }).first(), phone);
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await press(page, page.locator(`${ROOT} .bk-scn-gallery [data-bk-scn-tab='mine']`), phone);
        const card = page.locator(`${ROOT} .bk-scn-gallery .bk-scn-card[data-bk-source='build']`).filter({ hasText: stale.title });
        await press(page, card.locator('[data-bk-build-play]'), phone);
        // Play opens Setup at step 2 once the build has filled it in.
        await expect(page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step='gm']`)).toHaveAttribute('aria-current', 'step');
        await goToSetupStep(page, 'sheet', phone);
        await expect(step.getByRole('status').first()).toHaveText('Your persona changed since this build kept its sheet, so a new one is drafted.');
        await expect(step.locator('[data-bk-sheet-section=\'attributes\']')).toBeVisible({ timeout: 60000 });
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-sheet-redraft-notice`);
    });

    test(`Simple Mode keeps the build's sheet row and hides its Levelling row on ${device}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const page = await open(app, phone);
        const title = `Quiet Fen ${device}`;
        const file = buildFile(title, { complete: true });
        file.setup = { persona: { id: PERSONA_ID, noteIds: [] } };
        await importBuild(page, file);
        await page.evaluate(() => document.documentElement.classList.add('neconyan-simple-mode'));
        await openBuild(page, title, phone);
        await press(page, page.locator(`${BUILDER} .bk-bld-tab[data-bk-bld-tab='party']`), phone);
        await expect(page.locator(`${BUILDER} [data-bk-bld-card='sheet']`)).toBeVisible();
        await expect(page.locator(`${BUILDER} [data-bk-bld-card='levels']`)).toHaveCount(0);
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-party-simple`);
    });

    test(`an older campaign takes the two upgrades from the table menu, and Ironcat says why it cannot on ${device}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const page = await open(app, phone, { part1: true });
        await press(page, page.locator(`${ROOT} .bk-hall .bk-card[data-campaign-id='rte5t2gvacofmrmp4t5h']`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
        let menu = await openMenu(page, phone);
        const add = menu.locator('.bk-menu-opt-in-sheet');
        await expect(add).toHaveText('Add traits, perks and weaknesses');
        await expect(menu.locator('.bk-menu-opt-in-levels')).toHaveText('Turn on levelling');
        await settle(page);
        await screenshot(page, info, `after-${device}-older-campaign-menu`);
        await press(page, add, phone);
        const dialog = page.locator('dialog.popup:has(.bk-confirm)');
        await expect(dialog.locator('h3')).toHaveText('Add traits, perks and weaknesses?');
        await expect(dialog).toContainText('You gain those of the archetype closest to you.');
        await settle(page);
        await screenshot(page, info, `after-${device}-older-campaign-opt-in`);
        await press(page, dialog.locator('.popup-button-ok'), phone);
        await expect(dialog).toHaveCount(0);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toContainText('Added to your sheet.');
        menu = await openMenu(page, phone);
        await expect(menu.locator('.bk-menu-opt-in-sheet')).toBeHidden();
        await press(page, menu.locator('.bk-menu-opt-in-levels'), phone);
        await press(page, page.locator('dialog.popup:has(.bk-confirm) .popup-button-ok'), phone);
        await expect(page.locator('dialog.popup:has(.bk-confirm)')).toHaveCount(0);
        const rows = await openSheet(page, phone);
        await expect(rows).toContainText('0 of 3 marks to level 2');

        // An Ironcat campaign begun with levelling off: the item is there, and pressing it says why not.
        const begun = await api(page, 'POST', '/begin', { scenarioId: 'the-lantern-below', character: { name: 'Pip', archetype: 'scout' }, accept: true, tier: 'ironcat', length: 'short', levels: { enabled: false } });
        await press(page, page.locator(`${ROOT} .bk-table-view .bk-back`).filter({ visible: true }).first(), phone);
        await press(page, page.locator(`${ROOT} .bk-hall .bk-card[data-campaign-id='${begun.campaignId}']`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
        menu = await openMenu(page, phone);
        await expect(menu.locator('.bk-menu-opt-in-sheet')).toBeHidden();
        await press(page, menu.locator('.bk-menu-opt-in-levels'), phone);
        const refusal = page.locator('dialog.popup:has(.bk-confirm)');
        await expect(refusal.locator('h3')).toHaveText('Turn on levelling?');
        await expect(refusal.locator('p')).toHaveText('Ironcat campaigns keep the rules they began with.');
        // Nothing to cancel: a refusal only has OK.
        await expect(refusal.locator('.popup-button-cancel')).toBeHidden();
        await settle(page);
        await screenshot(page, info, `after-${device}-older-campaign-refusal`);
        await press(page, refusal.locator('.popup-button-ok'), phone);
        expect((await api(page, 'GET', `/campaigns/${begun.campaignId}`)).state.levels).toBeUndefined();
    });
}
