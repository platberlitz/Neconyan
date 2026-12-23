/** Saving a person as a character card: a new card each time, and the story left alone. */
/* global window */
import fs from 'node:fs';
import path from 'node:path';

import { expect } from '@playwright/test';

import { test } from './neconyan-conversation-durable-fixture.js';
import { addInDetail, castField, castPage, castRow, openCast } from './story-cast-helpers.js';
import { openPage, openStart, startBlank, tabTo, withoutModel } from './story-standalone-helpers.js';

const PRIVATE = 'Fran is really the captain.';
const saveCard = (page) => page.locator('.sbstory-cast-save-card');
const status = (page) => page.locator('.sbstory-cast-page-status');
const question = (page) => page.locator('dialog.popup[open]:has(.sbstory-cast-card-ask)');
const tick = (page) => question(page).locator('.sbstory-cast-card-private');
const cardFiles = (app) => fs.readdirSync(path.join(app.dataRoot, 'default-user', 'characters')).filter((name) => /^Fran.*\.png$/.test(name)).sort();
const cardBytes = (app, name) => fs.readFileSync(path.join(app.dataRoot, 'default-user', 'characters', name), 'base64');

/** Every byte of the stories, their cast and ideas, and the lorebooks. */
function storyFiles(app) {
    const root = path.join(app.dataRoot, 'default-user');
    const names = ['story-studio', 'worlds'].flatMap((folder) => fs.readdirSync(path.join(root, folder), { recursive: true }).map((name) => path.join(folder, String(name))));
    return Object.fromEntries(names.filter((name) => fs.statSync(path.join(root, name)).isFile()).map((name) => [name, fs.readFileSync(path.join(root, name), 'base64')]));
}

const savedCard = (page, avatar) => page.evaluate(async (avatarUrl) => {
    const response = await fetch('/api/characters/get', { method: 'POST', headers: window.SillyTavern.getContext().getRequestHeaders(), body: JSON.stringify({ avatar_url: avatarUrl }) });
    return response.json();
}, avatar);

for (const phone of [true, false]) {
    test(`a person is saved as a new card, and the story stays as it was (${phone ? 'phone' : 'desktop'})`, async ({ app }) => {
        test.setTimeout(240_000);
        const page = await openPage(await app.account({ phone, seedConversation: false, configureSettings: withoutModel }));
        const modelCalls = [];
        page.on('request', (request) => { if (/\/api\/backends\/.*generate/.test(request.url())) modelCalls.push(request.url()); });
        await openStart(page);
        await startBlank(page, 'The Night Ferry');
        await openCast(page);
        await page.locator('.sbstory-cast-new').click();
        await expect(castPage(page)).toBeVisible();
        await expect(saveCard(page)).toHaveCount(0);
        await page.locator('.sbstory-cast-back').click();
        await addInDetail(page, { name: 'Fran', role: 'Lighthouse keeper', voice: 'Short words', secret: 'She put the lamp out.', privateNotes: PRIVATE }, 'off');
        await castRow(page, 'Fran').locator('button').first().click();
        await expect(castPage(page)).toBeVisible();
        const before = storyFiles(app);

        // No means no, and unsaved words are never what the card is made from.
        await saveCard(page).click();
        await expect(tick(page)).not.toBeChecked();
        await tick(page).check();
        await question(page).locator('.popup-button-cancel').click();
        await expect(question(page)).toHaveCount(0);
        await castField(page, 'role').fill('Somebody else');
        await saveCard(page).click();
        await expect(status(page)).toHaveText('Save your changes first. The card is made from what is saved.');
        await castField(page, 'role').fill('Lighthouse keeper');
        expect(cardFiles(app)).toEqual([]);

        // A refusal makes no card, and a dropped connection does not claim to know.
        await page.route('**/api/characters/create', (route) => route.fulfill({ status: 500, body: '' }), { times: 1 });
        await saveCard(page).click();
        await question(page).locator('.popup-button-ok').click();
        await expect(status(page)).toHaveText('The card was not made. Try again.');
        await page.route('**/api/characters/create', (route) => route.abort(), { times: 1 });
        await saveCard(page).click();
        await question(page).locator('.popup-button-ok').click();
        await expect(status(page)).toContainText('Look in your characters before you try again.');
        expect(cardFiles(app)).toEqual([]);

        if (phone) await saveCard(page).click();
        else {
            await castField(page, 'privateNotes').focus();
            await tabTo(page, saveCard(page));
            await page.keyboard.press('Enter');
        }
        await expect(tick(page)).not.toBeChecked();
        await expect(question(page)).toContainText('Their Secret goes into the description');
        if (phone) {
            expect((await saveCard(page).boundingBox()).height).toBeGreaterThanOrEqual(44);
            expect((await question(page).locator('.sbstory-cast-card-ask-tick').boundingBox()).height).toBeGreaterThanOrEqual(44);
        }
        await question(page).locator('.popup-button-ok').click();
        await expect(status(page)).toHaveText('Fran is saved as a character card.');
        expect(cardFiles(app)).toEqual(['Fran.png']);
        const first = await savedCard(page, 'Fran.png');
        // A form sends its line breaks as CRLF, as the character editor does.
        expect(first.data).toMatchObject({ name: 'Fran', description: 'Role: Lighthouse keeper\r\nSecret: She put the lamp out.', personality: 'Voice: Short words', creator_notes: '' });
        expect(JSON.stringify(first)).not.toContain(PRIVATE);

        // The same name again: the first card keeps every byte, and only this one gets the notes.
        const bytes = cardBytes(app, 'Fran.png');
        await saveCard(page).click();
        await expect(question(page)).toContainText('You already have a card with this name.');
        await tick(page).check();
        await question(page).locator('.popup-button-ok').click();
        await expect.poll(() => cardFiles(app).length).toBe(2);
        await expect(status(page)).toHaveText('Fran is saved as a character card.');
        expect(cardBytes(app, 'Fran.png')).toBe(bytes);
        const second = await savedCard(page, cardFiles(app).find((name) => name !== 'Fran.png'));
        expect(second.data).toMatchObject({ name: 'Fran', creator_notes: PRIVATE, description: first.data.description });
        await saveCard(page).click();
        await expect(tick(page)).not.toBeChecked();
        await question(page).locator('.popup-button-cancel').click();

        expect(await page.evaluate(() => window.SillyTavern.getContext().characters.filter((item) => item.name === 'Fran').length)).toBe(2);
        expect(await page.evaluate(() => window.SillyTavern.getContext().standaloneStory?.title)).toBe('The Night Ferry');
        expect(storyFiles(app)).toEqual(before);
        expect(modelCalls).toEqual([]);
    });
}
