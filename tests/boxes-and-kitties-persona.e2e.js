/* global document */
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, chooseBest, currentTurnNumber, goToSetupStep, layoutProblems, openAccount, openMode, press, screenshot, settle, tableState, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';
import { enableBkLiveChoices } from './boxes-and-kitties-live-choices-e2e-adapter.js';

// Play as your own persona: pick a Neconyan persona and its Scenario Notes in Setup, see the
// note's portrait at the table and the persona in the opening, while the account's persona
// settings and active persona stay exactly as they were.

test.describe.configure({ mode: 'serial' });

const PERSONA_ID = 'bk-wren.png';
const NAME = 'Wren Hollow';
const TITLE = 'Keeper of Maps';
const LONG_NOTE = 'The tide comes in and the tide goes out. '.repeat(50) + 'The end.';
const BLADE = 'Wren once fought duels with a sword and a shield. The scars still ache in the rain.';

function chunk(type, data) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([length, body, crc]);
}

function solidPng(width, height, [red, green, blue]) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header.set([8, 2, 0, 0, 0], 8);
    const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [red, green, blue]).flat())]);
    const pixels = Buffer.concat(Array.from({ length: height }, () => row));
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', header),
        chunk('IDAT', zlib.deflateSync(pixels)),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

const RED = [210, 40, 40];
const BLUE = [30, 60, 220];

function configureSettings(saved) {
    saved.power_user.personas = { ...saved.power_user.personas, [PERSONA_ID]: NAME };
    saved.power_user.persona_descriptions = {
        ...saved.power_user.persona_descriptions,
        [PERSONA_ID]: {
            description: 'Wren maps the alleys behind the fish market and knows every rooftop shortcut.',
            title: TITLE,
            position: 0,
            appendices: [
                { id: 'blade', name: 'Old duellist', description: BLADE },
                { id: 'masked', name: 'Masked ball', description: 'Wren wears a blue mask to the harbour ball.', avatar: `data:image/png;base64,${solidPng(48, 64, BLUE).toString('base64')}` },
                { id: 'long', name: 'Tide tables', description: LONG_NOTE },
                { id: 'debts', name: 'Harbour debts', description: 'Wren owes three captains a song each.' },
            ],
            activeAppendices: [],
        },
    };
}

// The centre pixel of a loaded image, read through a canvas.
function centrePixel(page, selector) {
    return page.evaluate(selector => {
        const image = document.querySelector(selector);
        if (!image?.complete || !image.naturalWidth) return null;
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        return [...context.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data].slice(0, 3);
    }, selector);
}

function near(pixel, colour) {
    return Array.isArray(pixel) && pixel.every((value, index) => Math.abs(value - colour[index]) <= 24);
}

// settings.json once the host has finished its own start-up saves.
async function settledSettings(file) {
    let previous = null;
    await expect.poll(async () => {
        await new Promise(resolve => setTimeout(resolve, 1500));
        const current = await fs.readFile(file);
        const same = previous !== null && previous.equals(current);
        previous = current;
        return same;
    }, { timeout: 30000, intervals: [0] }).toBe(true);
    return previous;
}

for (const device of ['phone', 'desktop']) {
    test(`plays as a persona with Scenario Notes on ${device}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const phone = device === 'phone';
        const avatars = path.join(app.dataRoot, 'default-user', 'User Avatars');
        await fs.mkdir(avatars, { recursive: true });
        await fs.writeFile(path.join(avatars, PERSONA_ID), solidPng(48, 64, RED));
        const settingsFile = path.join(app.dataRoot, 'default-user', 'settings.json');

        const { account, page } = await openAccount(app, { phone, configureSettings });
        await openMode(page);
        const before = await settledSettings(settingsFile);
        const userAvatar = JSON.parse(before.toString('utf8')).user_avatar;

        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
        await goToSetupStep(page, 'character', phone);
        const picker = page.locator(`${ROOT} .bk-persona-picker`);
        await expect(picker.locator('.bk-persona-option[data-bk-persona=\'new\']')).toContainText('New adventurer');
        const option = picker.locator(`.bk-persona-option[data-bk-persona='${PERSONA_ID}']`);
        await expect(option).toContainText(NAME);
        // Names wrap rather than hide behind an ellipsis.
        expect(await picker.locator('.bk-persona-name').evaluateAll(names => names.filter(name => name.scrollWidth > name.clientWidth + 1).map(name => name.textContent))).toEqual([]);
        await press(page, option, phone);
        await expect(option).toHaveAttribute('aria-checked', 'true');
        await expect(page.locator('#bk-setup-name')).toBeHidden();

        const detail = page.locator(`${ROOT} .bk-persona-detail`);
        await expect(detail.locator('.bk-persona-title')).toHaveText(NAME);
        await expect(detail).toContainText(TITLE);
        await expect(detail.locator('.bk-persona-frozen')).toHaveText('This is a copy for this story. Changing the persona later will not change it.');
        const portrait = detail.locator('.bk-persona-portrait');
        await expect(portrait).toHaveAttribute('data-bk-portrait-from', 'persona');
        await expect.poll(() => centrePixel(page, `${ROOT} .bk-persona-portrait`)).toEqual(expect.anything());
        expect(near(await centrePixel(page, `${ROOT} .bk-persona-portrait`), RED)).toBe(true);
        await expect.poll(() => picker.locator('img.bk-persona-thumb').evaluateAll(images => images.every(image => image.complete && image.naturalWidth > 0))).toBe(true);

        // Every note is used whole, so even a long one carries no cut warning.
        await expect(detail.locator('label.bk-persona-note:has(#bk-persona-note-long)')).toBeVisible();
        await expect(detail.locator('.bk-note-cut')).toHaveCount(0);

        // Ticking notes: the first ticked note with a portrait, in persona order, gives the face.
        await press(page, detail.locator('label.bk-persona-note:has(#bk-persona-note-blade)'), phone);
        await expect(page.locator('#bk-persona-note-blade')).toBeChecked();
        await expect(portrait).toHaveAttribute('data-bk-portrait-from', 'persona');
        await press(page, detail.locator('label.bk-persona-note:has(#bk-persona-note-masked)'), phone);
        await expect(page.locator('#bk-persona-note-masked')).toBeChecked();
        await expect(detail.locator('.bk-persona-note-count')).toHaveText('2 chosen');
        await expect(portrait).toHaveAttribute('data-bk-portrait-from', 'note');
        await expect.poll(async () => near(await centrePixel(page, `${ROOT} .bk-persona-portrait`), BLUE)).toBe(true);
        // There is no note count limit: a fourth note can be ticked beside the others.
        await press(page, detail.locator('label.bk-persona-note:has(#bk-persona-note-long)'), phone);
        await press(page, detail.locator('label.bk-persona-note:has(#bk-persona-note-debts)'), phone);
        await expect(page.locator('#bk-persona-note-debts')).toBeChecked();
        await expect(page.locator('#bk-persona-note-debts')).toBeEnabled();
        await expect(detail.locator('.bk-persona-note-count')).toHaveText('4 chosen');

        // Campaign notes are sent whole, so the box has no maxlength and counts characters only.
        const campaignNotes = page.locator('#bk-setup-campaign-notes');
        await expect(campaignNotes).not.toHaveAttribute('maxlength');
        await campaignNotes.fill('Wren owes the harbour master a favour.');
        await expect(detail.locator('.bk-notes-count')).toHaveText('38 characters');
        const longNotes = 'Wren keeps a diary of every favour. '.repeat(40);
        await campaignNotes.fill(longNotes);
        await expect(campaignNotes).toHaveValue(longNotes);
        await expect(detail.locator('.bk-notes-count')).toHaveText(`${longNotes.length} characters`);
        await campaignNotes.fill('Wren owes the harbour master a favour.');

        // The suggestion picks an archetype in the archetype group and says why.
        await press(page, detail.locator('.bk-suggest-go'), phone);
        const result = detail.locator('.bk-suggest-result');
        await expect(result).toHaveText(/^Suggested: \S/);
        // With no model connected the house pick also gives its reason after the label.
        const suggested = (await result.textContent()).replace('Suggested: ', '').split('. House pick, because ')[0];
        await expect(page.locator(`${ROOT} .bk-option[data-bk-group='archetype'][aria-checked='true'] .bk-option-label`)).toHaveText(suggested);

        expect(await layoutProblems(page)).toEqual([]);
        await picker.scrollIntoViewIfNeeded();
        await screenshot(page, info, `${device}-persona-picker`);
        await detail.locator('.bk-persona-notes').scrollIntoViewIfNeeded();
        await screenshot(page, info, `${device}-persona-notes`);
        await detail.locator('.bk-suggest').scrollIntoViewIfNeeded();
        await screenshot(page, info, `${device}-persona-suggest`);

        await goToSetupStep(page, 'rules', phone);
        await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='tier'][data-bk-option='housecat']`), phone);
        await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='length'][data-bk-option='short']`), phone);
        await goToSetupStep(page, 'terms', phone);
        const begin = page.locator(`${ROOT} .bk-begin`);
        await expect(begin).toBeDisabled();
        await press(page, page.locator('#bk-setup-accept'), phone);
        await expect(begin).toBeEnabled();
        await press(page, begin, phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await waitForChoices(page);

        // The opening names the persona cleanly without pasting raw bio or note prose into the template.
        const opening = page.locator(`${ROOT} .bk-story`);
        await expect(opening).toContainText(`You are ${NAME}, ${TITLE}.`);
        await expect(opening).not.toContainText('Wren once fought duels with a sword and a shield.');
        await expect(opening).not.toContainText('behind the fish market');

        if (phone) await press(page, page.locator(`${ROOT} .bk-tab[data-bk-tab='sheet']`), phone);
        const sheet = page.locator(`${ROOT} .bk-sheet`);
        await expect(sheet.locator('.bk-name strong')).toHaveText(NAME);
        await expect(sheet.locator('.bk-sheet-persona')).toContainText(TITLE);
        await expect(sheet.locator('.bk-sheet-persona')).toContainText('Old duellist');
        const face = sheet.locator('.bk-sheet-portrait');
        await expect(face).toHaveAttribute('data-bk-portrait-from', 'note');
        await expect.poll(async () => near(await centrePixel(page, `${ROOT} .bk-sheet-portrait`), BLUE)).toBe(true);
        expect(await layoutProblems(page)).toEqual([]);
        await sheet.scrollIntoViewIfNeeded();
        await screenshot(page, info, `${device}-persona-table`);

        // The sheet redraws after a turn without reloading the portrait.
        await face.evaluate(image => { image.bkPersonaMark = true; });
        if (phone) await press(page, page.locator(`${ROOT} .bk-tab[data-bk-tab='story']`), phone);
        const turnBefore = await currentTurnNumber(page);
        await chooseBest(page, phone);
        await expect.poll(async () => currentTurnNumber(page), { timeout: 30000 }).toBeGreaterThan(turnBefore);
        await expect.poll(async () => (await tableState(page)).phase, { timeout: 30000 }).not.toBe('narrating');
        await settle(page);
        expect(await page.locator(`${ROOT} .bk-sheet-portrait`).evaluate(image => image.bkPersonaMark === true && image.complete && image.naturalWidth > 0)).toBe(true);

        // The account's persona settings and active persona are untouched.
        const after = await fs.readFile(settingsFile);
        expect(after.equals(before)).toBe(true);
        expect(JSON.parse(after.toString('utf8')).user_avatar).toBe(userAvatar);

        // Setup opens on the persona played last.
        const again = await account.open({ workspace: false, timeout: 30000 });
        await again.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
        await openMode(again);
        await press(again, again.locator(`${ROOT} .bk-new-game`), phone);
        await goToSetupStep(again, 'character', phone);
        await expect(again.locator(`${ROOT} .bk-persona-option[data-bk-persona='${PERSONA_ID}']`)).toHaveAttribute('aria-checked', 'true');
        await expect(again.locator('#bk-setup-name')).toBeHidden();
        await again.close();
    });
}

test('markdown persona heading never leaks into opening while still reaching the Storyteller prompt', async ({ app }) => {
    test.setTimeout(180000);
    const KRIS_ID = 'bk-kris.png';
    const capturedPrompts = [];
    const originalReply = app.provider.mode.reply;
    const avatarsDir = path.join(app.dataRoot, 'default-user', 'User Avatars');
    await fs.mkdir(avatarsDir, { recursive: true });
    await fs.writeFile(path.join(avatarsDir, KRIS_ID), solidPng(48, 64, RED));
    enableBkLiveChoices(app.provider);
    const account = await app.account({
        phone: false,
        seedConversation: false,
        activeConnection: true,
        configureSettings: saved => {
            saved.active_generation = { api: 'openai', source: 'custom', model: 'mewmory-writer' };
            saved.power_user.personas = { ...saved.power_user.personas, [KRIS_ID]: 'Kris' };
            saved.power_user.persona_descriptions = {
                ...saved.power_user.persona_descriptions,
                [KRIS_ID]: {
                    description: '# Kris he/him.\nA quiet runner with silver hair.',
                    title: '',
                    position: 0,
                    appendices: [
                        { id: 'relay', name: 'Relay kit', description: '## Relay kit\nCarries a cracked relay deck.' },
                    ],
                    activeAppendices: ['relay'],
                },
            };
        },
    });

    // First verify the offline template opening has only "You are Kris." with no raw Markdown.
    app.provider.mode.httpError = { status: 503, body: { error: { message: 'Temporary outage' } } };
    try {
        const page = await account.open({ workspace: false, timeout: 30000 });
        await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
        await openMode(page);
        await press(page, page.locator(`${ROOT} .bk-new-game`), false);
        await goToSetupStep(page, 'character', false);
        await press(page, page.locator(`${ROOT} .bk-persona-option[data-bk-persona='${KRIS_ID}']`), false);
        await press(page, page.locator(`${ROOT} .bk-persona-detail label.bk-persona-note:has(#bk-persona-note-relay)`), false);
        await expect(page.locator('#bk-persona-note-relay')).toBeChecked();
        await goToSetupStep(page, 'rules', false);
        await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='tier'][data-bk-option='housecat']`), false);
        await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='length'][data-bk-option='short']`), false);
        await goToSetupStep(page, 'terms', false);
        await press(page, page.locator('#bk-setup-accept'), false);
        await press(page, page.locator(`${ROOT} .bk-begin`), false);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await waitForChoices(page);

        const opening = page.locator(`${ROOT} .bk-story`);
        await expect(opening).toContainText('You are Kris.');
        await expect(opening).not.toContainText('# Kris');
        await expect(opening).not.toContainText('he/him');
        await expect(opening).not.toContainText('silver hair');

        // Now let the mock Storyteller answer and retry the opening; confirm the full persona and note reach the prompt.
        app.provider.mode.httpError = null;
        app.provider.mode.reply = body => {
            const prompt = (body.messages || []).map(message => String(message?.content || '')).join('\n');
            if (/Open the story\./.test(prompt)) capturedPrompts.push(prompt);
            return {
                id: 'bk-kris-opening',
                object: 'chat.completion',
                model: body.model || 'mewmory-writer',
                choices: [{
                    index: 0,
                    message: {
                        role: 'assistant',
                        content: 'Rain needles the shuttered arcade as Kris steps past the humming turnstile.',
                    },
                    finish_reason: 'stop',
                }],
            };
        };

        const retryBtn = page.locator(`${ROOT} .bk-table-notice .bk-storyteller-retry`);
        await expect(retryBtn).toBeVisible({ timeout: 15000 });
        await press(page, retryBtn, false);
        await expect(page.locator(`${ROOT} .bk-story`)).toContainText('shuttered arcade', { timeout: 20000 });
        expect(capturedPrompts.length).toBeGreaterThanOrEqual(1);
        expect(capturedPrompts[0]).toContain('A quiet runner with silver hair.');
        expect(capturedPrompts[0]).toContain('Carries a cracked relay deck.');
    } finally {
        app.provider.mode.httpError = null;
        app.provider.mode.reply = originalReply;
    }
});
