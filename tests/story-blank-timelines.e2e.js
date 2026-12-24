/** Branching a blank story: the branch is a story of its own, and the first story keeps what it had. */
/* global window */
import fs from 'node:fs';
import path from 'node:path';

import { expect } from '@playwright/test';

import { test } from './neconyan-conversation-durable-fixture.js';
import { addInDetail, castInPage, openCast, savedEntries } from './story-cast-helpers.js';
import {
    add, openPage, openStart, openStory, passages, reload, savedPassages, startBlank, storyFolders, tabTo, withoutModel,
} from './story-standalone-helpers.js';

const TITLE = 'The Night Ferry';
const LINES = ['The ferry left without its lights.', 'Kuro counted the passengers twice.', 'There was one too many.'];
const SRC = '/scripts/extensions/third-party/Neconyan-Story-Mode/src';
const control = (page, id) => page.locator(`[data-sbstory-idea-control="${id}"]`);
const row = (page, title) => page.locator('.sbstory-timeline', {
    has: page.locator('.sbstory-timeline-title').getByText(title, { exact: true }),
});
const openTitle = (page) => page.evaluate(() => window.SillyTavern.getContext().standaloneStory?.title);
const openBook = (page) => page.evaluate(() => window.SillyTavern.getContext().chatMetadata.world_info);
const folderOf = (app, id) => storyFolders(app).find((folder) => folder.endsWith(id));

const ideasInPage = (page) => page.evaluate(async (src) => {
    const { loadIdeas, readIdeas } = await import(`${src}/ideas.js`);
    await loadIdeas();
    return readIdeas().items.map(({ text, status }) => ({ text, status }));
}, SRC);

async function chooseIdea(page, text) {
    if (!await page.locator('#sbstory-tab-ideas').isVisible()) await page.locator('#sbstory-inspector-toggle').click();
    await page.locator('#sbstory-tab-ideas').click();
    await control(page, 'jot-any').fill(text);
    await control(page, 'jot-save-any').click();
    await expect(page.locator('.sbstory-ideas-status')).toHaveText('Kept in Open.');
    await page.locator('.sbstory-ideas [data-sbstory-idea] [data-sbstory-idea-control^="choose-"]').click();
    await expect.poll(() => ideasInPage(page)).toEqual([{ text, status: 'chosen' }]);
}

/** What the story holds on disk. Saving gives it a new revision, so that alone is left out. */
function savedStory(app, id, book) {
    const lines = fs.readFileSync(path.join(folderOf(app, id), 'manuscript.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
    delete lines[0].manuscript.revision;
    return { lines, lorebook: fs.readFileSync(path.join(app.dataRoot, 'default-user', 'worlds', `${book}.json`), 'utf8') };
}

async function openTimelines(page) {
    if (!await page.locator('.sbstory-binder-view[data-sbstory-binder-view="timelines"]').isVisible()) {
        await page.locator('#sbstory-binder-toggle').click();
    }
    await page.locator('.sbstory-binder-view[data-sbstory-binder-view="timelines"]').click();
    await expect(page.locator('#sbstory-timelines .sbstory-timeline').first()).toBeVisible();
}

async function branchFrom(page, mesId, phone) {
    const passage = page.locator(`#chat .mes[mesid="${mesId}"]`);
    await (phone ? passage.locator('.mes_text').tap() : passage.locator('.mes_text').hover());
    const more = passage.locator('.sbstory-passage-more');
    if (phone) await more.tap();
    else {
        await more.focus();
        await page.keyboard.press('Enter');
    }
    const item = page.locator('.sbstory-passage-menu-item', { hasText: 'Branch timeline from here' });
    await expect(item).toBeVisible();
    if (phone) await item.tap();
    else {
        await item.focus();
        await page.keyboard.press('Enter');
    }
}

for (const phone of [true, false]) {
    test(`a passage of a blank story branches into a story of its own (${phone ? 'phone' : 'desktop'})`, async ({ app }) => {
        test.setTimeout(240_000);
        const account = await app.account({ phone, seedConversation: false, configureSettings: withoutModel });
        const page = await openPage(account);
        const modelCalls = [];
        page.on('request', (request) => {
            if (/\/api\/.*generat/.test(request.url())) modelCalls.push(request.url());
        });
        await openStart(page);
        await startBlank(page, TITLE);
        for (const line of LINES) await add(page, line);
        await openCast(page);
        await addInDetail(page, { name: 'Kuro', role: 'Deckhand', secret: 'He sold the lamps.' });
        await addInDetail(page, { name: 'Coco', role: 'Stowaway', privateNotes: 'Coco is the captain.' }, 'off');
        await chooseIdea(page, 'The extra passenger is Coco.');
        await reload(page);
        await openStart(page);
        await openStory(page, TITLE);
        const { id } = await page.evaluate(() => window.SillyTavern.getContext().standaloneStory);
        const book = await openBook(page);
        const before = savedStory(app, id, book);

        // A branch the server refuses leaves the story open and makes nothing.
        await page.route('**/manuscripts/branch', (route) => route.fulfill({ status: 500, json: {} }));
        const refused = page.waitForResponse('**/manuscripts/branch');
        await branchFrom(page, 1, phone);
        await refused;
        expect(storyFolders(app)).toHaveLength(1);
        expect(await openTitle(page)).toBe(TITLE);
        await page.unroute('**/manuscripts/branch');

        await branchFrom(page, 1, phone);
        await expect.poll(() => openTitle(page)).toBe(`${TITLE} - branch`);
        expect(await passages(page)).toEqual(LINES.slice(0, 2));
        expect((await castInPage(page)).map(({ name, presence, secret, privateNotes }) => [name, presence, secret, privateNotes])).toEqual([
            ['Kuro', 'mentioned', 'He sold the lamps.', ''],
            ['Coco', 'off', '', 'Coco is the captain.'],
        ]);
        expect(await ideasInPage(page)).toEqual([{ text: 'The extra passenger is Coco.', status: 'chosen' }]);
        const branchBook = await openBook(page);
        expect(branchBook).not.toBe(book);
        expect(savedEntries(app, branchBook).map((entry) => [entry.comment, entry.disable])).toEqual([['Kuro', false], ['Coco', true]]);
        expect(savedStory(app, id, book)).toEqual(before);

        await openTimelines(page);
        await expect(page.locator('.sbstory-timeline')).toHaveCount(2);
        await expect(row(page, TITLE).locator('.sbstory-timeline-fork')).toHaveText('Main story');
        await expect(row(page, `${TITLE} - branch`).locator('.sbstory-timeline-fork')).toContainText('Branches after passage 2');

        // Renaming the open branch shows at once, wherever the title is.
        await row(page, `${TITLE} - branch`).locator('.sbstory-timeline-rename').click();
        const popup = page.locator('dialog.popup[open]');
        await expect(popup.locator('.popup-input')).toHaveValue(`${TITLE} - branch`);
        await popup.locator('.popup-input').fill('The Extra Passenger');
        await popup.locator('.popup-button-ok').click();
        await expect(row(page, 'The Extra Passenger')).toBeVisible();
        expect(await openTitle(page)).toBe('The Extra Passenger');
        await expect(page.getByText(`${TITLE} - branch`, { exact: true }).filter({ visible: true })).toHaveCount(0);

        const back = row(page, TITLE).locator('.sbstory-timeline-open');
        if (phone) {
            expect((await back.boundingBox()).height).toBeGreaterThanOrEqual(44);
            await back.tap();
        } else {
            await page.locator('.sbstory-timeline-new').focus();
            await tabTo(page, back);
            await page.keyboard.press('Enter');
        }
        await expect.poll(() => openTitle(page)).toBe(TITLE);
        expect(await passages(page)).toEqual(LINES);

        // Two more branches of the same story: the second takes a title of its own.
        for (const name of [`${TITLE} - branch`, `${TITLE} - branch 2`]) {
            await openTimelines(page);
            await page.locator('.sbstory-timeline-new').click();
            await expect.poll(() => openTitle(page)).toBe(name);
            expect(await passages(page)).toEqual(LINES);
            await openTimelines(page);
            await row(page, TITLE).locator('.sbstory-timeline-open').click();
            await expect.poll(() => openTitle(page)).toBe(TITLE);
        }
        await expect.poll(() => page.evaluate(async () => (await import('/scripts/litterbox-policy.js')).isLitterboxOn()), { timeout: 30000 }).toBe(true);
        await openTimelines(page);
        await row(page, `${TITLE} - branch 2`).locator('.sbstory-timeline-delete').click();
        await expect(popup).toContainText(`Move ${TITLE} - branch 2 to the Litterbox?`);
        await popup.locator('.popup-button-ok').click();
        await expect(row(page, `${TITLE} - branch 2`)).toHaveCount(0);
        await expect(page.locator('.sbstory-timeline')).toHaveCount(3);

        await reload(page);
        await openStart(page);
        await openStory(page, 'The Extra Passenger');
        expect(await passages(page)).toEqual(LINES.slice(0, 2));
        expect(savedPassages(folderOf(app, id))).toEqual(LINES);
        expect(savedStory(app, id, book)).toEqual(before);
        expect(modelCalls).toEqual([]);
    });
}
