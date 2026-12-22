/* global document, getComputedStyle */
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, goToSetupStep, layoutProblems, openAccount, openMode, press, screenshot, settle, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';

// Setup's 'Character sheet' step (plan 8.4, 8.7, 8.11) at 393x852 with touch and at 1280x900,
// against the mock provider: drafting from a persona, an edit inside the budget, Begin with the
// exact sheet, the new rows in the table's sheet panel, and the Simple Mode summary card.

const PERSONA_ID = 'bk-sheet-wren.png';
const NAME = 'Wren Hollow';
const OTHER_ID = 'bk-sheet-bram.png';
// A 1x1 PNG is enough for the picker.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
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

const OTHER_SHEET = {
    ...SHEET,
    skillLabels: { melee: 'Prize Fighting' },
    perks: [{ name: 'Iron Jaw', sentence: 'Takes a punch.', effectId: 'harm-alone' }, ...SHEET.perks.slice(1).map((perk, index) => ({ ...perk, name: `Dock Trick ${index + 1}` }))],
};

function configureSettings(saved) {
    saved.power_user.personas = { ...saved.power_user.personas, [PERSONA_ID]: NAME, [OTHER_ID]: 'Bram Ironside' };
    saved.power_user.persona_descriptions = {
        ...saved.power_user.persona_descriptions,
        [OTHER_ID]: { description: 'Bram is a loud dockside boxer who cannot read a map.', title: 'Boxer', position: 0, appendices: [], activeAppendices: [] },
        [PERSONA_ID]: {
            description: 'Wren is a quiet archivist who reads old maps by candlelight and guides barges through the fen.',
            title: 'Keeper of Maps',
            position: 0,
            appendices: [{ id: 'fen', name: 'Fen guide', description: 'In the rain season Wren knows every sandbar of the fen channels.' }],
            activeAppendices: [],
        },
    };
}

async function setup(app, phone, { simple = false } = {}) {
    const avatars = path.join(app.dataRoot, 'default-user', 'User Avatars');
    await fs.mkdir(avatars, { recursive: true });
    for (const id of [PERSONA_ID, OTHER_ID]) await fs.writeFile(path.join(avatars, id), PNG);
    const { page } = await openAccount(app, { phone, activeConnection: true, configureSettings });
    // The sheet step's draft gets a sheet; every other call gets the fixture's reply and falls back to templates.
    app.provider.mode.reply = body => {
        const asked = JSON.stringify(body.messages ?? '');
        const sheet = asked.includes('loud dockside boxer') ? OTHER_SHEET : SHEET;
        return { choices: [{ message: { role: 'assistant', content: asked.includes('Propose a character sheet') ? JSON.stringify(sheet) : 'Not a story reply.' } }] };
    };
    await openMode(page);
    if (simple) await page.evaluate(() => document.documentElement.classList.add('neconyan-simple-mode'));
    await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
    await goToSetupStep(page, 'character', phone);
    await press(page, page.locator(`${ROOT} .bk-persona-option[data-bk-persona='${PERSONA_ID}']`), phone);
    await goToSetupStep(page, 'sheet', phone);
    await expect(page.locator(`${ROOT} .bk-sheet-step`)).toBeVisible();
    return page;
}

const isSheetSave = request => request.method() === 'PUT' && /\/drafts\/[^/]+\/sheet$/.test(new URL(request.url()).pathname);

// Holds every sheet save until the returned function is called.
async function holdSheetSaves(page) {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(url => /\/drafts\/[^/]+\/sheet$/.test(url.pathname), async route => {
        if (isSheetSave(route.request())) await gate;
        await route.continue();
    });
    return release;
}

for (const device of ['phone', 'desktop']) {
    const phone = device === 'phone';

    test(`drafts, edits and begins with a persona sheet on ${device}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const page = await setup(app, phone);
        const step = page.locator(`${ROOT} .bk-sheet-step`);
        await expect(step.getByRole('button', { name: 'Draft from my persona' })).toBeVisible();
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-sheet-step`);

        await press(page, step.getByRole('button', { name: 'Draft from my persona' }), phone);
        const attributes = step.locator('[data-bk-sheet-section=\'attributes\']');
        await expect(attributes).toBeVisible({ timeout: 60000 });
        await expect(attributes).toContainText('0 points left');
        await expect(step.locator('[data-bk-sheet-section=\'perks\'] input').first()).toHaveValue('Fen Sense');
        await expect(step.locator('[data-bk-sheet-section=\'perks\']')).toContainText('+10 to Fen Craft when acting alone');
        await expect(step.locator('[data-bk-sheet-section=\'skills\']')).toContainText('Old Maps');
        // The steppers cannot leave the budget: with no points left nothing can rise.
        await expect(attributes.getByRole('button', { name: 'One more: Strength' })).toBeDisabled();
        await press(page, attributes.getByRole('button', { name: 'One less: Perception' }), phone);
        await expect(attributes).toContainText('1 points left');
        // The redrawn stepper keeps focus, so a keyboard can press it again.
        expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('One less: Perception');
        // A save that comes back after a newer press does not undo that press.
        const release = await holdSheetSaves(page);
        const held = page.waitForRequest(isSheetSave);
        await press(page, attributes.getByRole('button', { name: 'One more: Perception' }), phone);
        await held;
        const late = page.waitForResponse(response => isSheetSave(response.request()));
        await press(page, attributes.getByRole('button', { name: 'One less: Luck' }), phone);
        release();
        await late;
        await settle(page);
        await expect(attributes).toContainText('1 points left');
        await page.unrouteAll();
        const saved = page.waitForResponse(response => isSheetSave(response.request()));
        await press(page, attributes.getByRole('button', { name: 'One more: Strength' }), phone);
        await expect(attributes).toContainText('0 points left');
        // The save that follows changes nothing on screen, so the editor is not rebuilt under the player's finger.
        await attributes.evaluate(node => { node.dataset.bkKept = '1'; });
        await saved;
        await settle(page);
        await expect(step.locator('[data-bk-kept=\'1\']')).toHaveCount(1);
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await attributes.scrollIntoViewIfNeeded();
        await screenshot(page, info, `after-${device}-sheet-editor`);

        await goToSetupStep(page, 'terms', phone);
        await press(page, page.locator('#bk-setup-accept'), phone);
        await press(page, page.locator(`${ROOT} .bk-begin`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
        await waitForChoices(page);
        if (phone) {
            await press(page, page.locator(`${ROOT} .bk-tab[data-bk-tab='sheet']`), phone);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveAttribute('data-bk-tab', 'sheet');
        }
        const rows = page.locator(`${ROOT} [data-bk-widget='persona-sheet']`).first();
        await expect(rows).toBeVisible();
        await expect(rows).toContainText('Level 1');
        await expect(rows.locator('.bk-vt-attrs li')).toHaveCount(7);
        await expect(rows.locator('.bk-vt-attrs li[aria-label=\'Strength 4/10\']')).toHaveText('Str4/10');
        // Plan 8.7: two skill columns on desktop, one on phones; every row on one line of cells; groups closed at first.
        const layout = await rows.evaluate(node => ({
            attrsTop: new Set([...node.querySelectorAll('.bk-vt-attrs li')].map(cell => Math.round(cell.getBoundingClientRect().top))).size,
            columns: getComputedStyle(node.querySelector('.bk-vt-twin')).gridTemplateColumns.split(' ').length,
            twin: getComputedStyle(node.querySelector('.bk-vt-twin')).display,
            clipped: [...node.querySelectorAll('li, li > span, summary')].filter(item => item.scrollWidth > item.clientWidth + 1).map(item => item.textContent),
            open: [...node.querySelectorAll('details')].filter(group => group.open).length,
            summaries: [...node.querySelectorAll('summary')].map(item => Math.round(item.getBoundingClientRect().height)),
            width: Math.round(node.getBoundingClientRect().width),
            cell: Math.round(node.querySelector('.bk-vt-twin li').getBoundingClientRect().width),
            // A skill with a speciality takes the whole row, so its sentence reads in one or two lines.
            special: [...node.querySelectorAll('.bk-vt-twin li')].filter(li => li.querySelector('.bk-quiet')).map(li => ({
                width: Math.round(li.getBoundingClientRect().width),
                lines: li.querySelector('.bk-quiet').getBoundingClientRect().height / parseFloat(getComputedStyle(li.querySelector('.bk-quiet')).fontSize),
            })),
        }));
        info.annotations.push({ type: 'sheet-rows', description: `rows ${layout.width}px, skill cell ${layout.cell}px` });
        console.log(`sheet rows on ${device}: rows ${layout.width}px, skill cell ${layout.cell}px`);
        expect(layout.attrsTop).toBe(1);
        expect(layout.special.length).toBeGreaterThan(0);
        for (const cell of layout.special) {
            expect(cell.width).toBeGreaterThan(layout.width * 0.8);
            // Two lines of text are under three times the font size tall.
            expect(cell.lines).toBeLessThan(3);
        }
        expect(phone ? layout.twin : layout.columns).toBe(phone ? 'flex' : 2);
        expect(layout.clipped).toEqual([]);
        expect(layout.open).toBe(0);
        expect(Math.min(...layout.summaries)).toBeGreaterThanOrEqual(44);
        await expect(rows).toContainText('Old Maps');
        await rows.evaluate(node => node.scrollIntoView({ block: 'start' }));
        await settle(page);
        await screenshot(page, info, `after-${device}-table-sheet-rows`);
        const perks = rows.locator('details[data-bk-sheet-group=\'perks\']');
        await perks.locator('summary').click();
        await expect(perks).toContainText('Fen Sense');
        await expect(perks).toContainText('+10 to Fen Craft when acting alone');
        await perks.scrollIntoViewIfNeeded();
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-table-sheet-groups`);
    });

    test(`Simple Mode drafts at once and shows the summary card on ${device}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const page = await setup(app, phone, { simple: true });
        const card = page.locator(`${ROOT} [data-bk-sheet-summary]`);
        await expect(card).toBeVisible({ timeout: 60000 });
        await expect(card).toContainText('Specialities: Channel Pilot, Star Sighting');
        await expect(card).toContainText('Perks: Fen Sense, Steady Hum, Sextant');
        await expect(card.getByRole('button', { name: 'Looks good' })).toBeVisible();
        await expect(card.getByRole('button', { name: 'Redraft' })).toBeVisible();
        await expect(page.locator(`${ROOT} [data-bk-sheet-section]`)).toHaveCount(0);
        // Simple Mode hides the Levelling choice too; Begin takes the default (plan 9.8).
        await expect(page.locator(`${ROOT} [data-bk-setup-extra='levels']`)).toHaveCount(0);
        await expect(page.locator(`${ROOT} [data-bk-setup-extra='views']`)).toHaveCount(1);
        await card.scrollIntoViewIfNeeded();
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-sheet-simple`);
    });
}

test('switching to a wholly different persona hides the old sheet and drafts from the new one on phone', async ({ app }) => {
    test.setTimeout(240000);
    const page = await setup(app, true);
    const step = page.locator(`${ROOT} .bk-sheet-step`);
    const draft = step.getByRole('button', { name: 'Draft from my persona' });
    const perks = step.locator('[data-bk-sheet-section=\'perks\']');
    await press(page, draft, true);
    await expect(perks.locator('input').first()).toHaveValue('Fen Sense', { timeout: 60000 });
    await goToSetupStep(page, 'character', true);
    await press(page, page.locator(`${ROOT} .bk-persona-option[data-bk-persona='${OTHER_ID}']`), true);
    await goToSetupStep(page, 'sheet', true);
    await expect(draft).toBeVisible();
    await expect(perks).toHaveCount(0);
    await press(page, draft, true);
    await expect(perks.locator('input').first()).toHaveValue('Iron Jaw', { timeout: 60000 });
    await expect(step.locator('[data-bk-sheet-section=\'skills\']')).toContainText('Prize Fighting');
    await expect(step).not.toContainText('Old Maps');
    expect(await layoutProblems(page)).toEqual([]);
});
