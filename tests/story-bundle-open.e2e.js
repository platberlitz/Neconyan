/** Opening a Story Bundle from the start page: a new story with its people and ideas, and nothing else touched. */
/* global window */
import fs from 'node:fs';
import path from 'node:path';

import { expect } from '@playwright/test';

import { test } from './neconyan-conversation-durable-fixture.js';
import { addInDetail, castInPage, castRow, openCast, savedEntries } from './story-cast-helpers.js';
import {
    add, backToStories, expectStoryOpen, openPage, openStart, openStory, ownedFiles, passages, reload, startBlank,
    storyFolders, tabTo, withoutModel,
} from './story-standalone-helpers.js';

const SRC = '/scripts/extensions/third-party/Neconyan-Story-Mode/src';
const TITLE = 'The Night Ferry';
const LINES = ['The ferry left without its captain.', 'Kuro found the wheel still warm.'];
const accountFor = (phone) => ({ phone, seedConversation: false, configureSettings: withoutModel });
const control = (page, name) => page.locator(`[data-sbstory-idea-control="${name}"]`);
const question = (page) => page.locator('dialog.popup[open]');
const openTitle = (page) => page.evaluate(() => window.SillyTavern.getContext().standaloneStory?.title ?? null);

async function openIdeas(page) {
    if (!await page.locator('#sbstory-tab-ideas').isVisible()) await page.locator('#sbstory-inspector-toggle').click();
    await page.locator('#sbstory-tab-ideas').click();
    await expect(control(page, 'jot-any')).toBeVisible();
}

async function jot(page, text) {
    await control(page, 'jot-any').fill(text);
    await control(page, 'jot-save-any').click();
    await expect(page.locator('.sbstory-ideas-status')).toHaveText('Kept in Open.');
}

const ideasInPage = (page) => page.evaluate(async (src) => {
    const { loadIdeas, readIdeas } = await import(`${src}/ideas.js`);
    await loadIdeas();
    return readIdeas().items.map(({ text, status }) => ({ text, status }));
}, SRC);

/** A story with someone in it, someone switched Off, and one idea on each side of the choice. */
async function writeStory(app, phone) {
    const account = await app.account(accountFor(phone));
    const page = await openPage(account);
    await openStart(page);
    await startBlank(page, TITLE);
    for (const line of LINES) await add(page, line);
    await openCast(page);
    await addInDetail(page, { name: 'Kuro', role: 'Deckhand', secret: 'He cut the rope.' });
    await addInDetail(page, { name: 'Coco', role: 'Stowaway', privateNotes: 'Coco is the captain.' }, 'off');
    await openIdeas(page);
    await jot(page, 'The rope was cut from the inside.');
    await page.locator('.sbstory-ideas [data-sbstory-idea]', { hasText: 'The rope was cut' }).first()
        .locator('[data-sbstory-idea-control^="choose-"]').click();
    await expect(page.locator('.sbstory-ideas-status')).toHaveText('It\'s in Chosen.');
    await jot(page, 'There was never a captain');
    return page;
}

async function saveBundle(page, target, { includePrivate = false } = {}) {
    const dialog = page.locator('#sbstory-export-dialog');
    await page.evaluate(async (src) => { void (await import(`${src}/export.js`)).openExportDialog(); }, SRC);
    await dialog.locator('[data-sbstory-option="bundle"]').click();
    if (includePrivate) await dialog.locator('input[name="sbstory-export-private"]').check();
    const download = page.waitForEvent('download');
    await dialog.locator('.sbstory-export-primary').click();
    await (await download).saveAs(target);
    if (await dialog.isVisible()) await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    return target;
}

async function choose(page, file, press = () => page.locator('#sbstory-start-bundle').click()) {
    const chooser = page.waitForEvent('filechooser');
    await press();
    await (await chooser).setFiles(file);
}

/** Every byte of the stories, their lorebooks and their ideas. */
function savedFiles(app) {
    const root = path.join(app.dataRoot, 'default-user');
    const files = {};
    for (const folder of ['story-studio', 'worlds']) {
        for (const name of fs.readdirSync(path.join(root, folder), { recursive: true }).map(String)) {
            const file = path.join(root, folder, name);
            if (fs.statSync(file).isFile()) files[path.join(folder, name)] = fs.readFileSync(file, 'base64');
        }
    }
    return files;
}

for (const phone of [true, false]) {
    const device = phone ? 'phone' : 'desktop';

    test(`a Story Bundle opens as a new story beside the one it came from (${device})`, async ({ app }, info) => {
        test.setTimeout(180_000);
        const page = await writeStory(app, phone);
        const file = await saveBundle(page, info.outputPath('ferry.neconyan-story.json'));
        await backToStories(page);
        const before = savedFiles(app);
        const others = ownedFiles(app);
        const button = page.locator('#sbstory-start-bundle');
        const height = (await button.boundingBox()).height;
        expect(height).toBe((await page.locator('#sbstory-start-blank').boundingBox()).height);
        if (phone) expect(height).toBeGreaterThanOrEqual(44);

        // Saying no leaves everything as it was, and the button is still there for a keyboard user.
        await choose(page, file, phone ? undefined : async () => {
            await page.locator('#sbstory-start-blank').focus();
            await tabTo(page, button);
            await page.keyboard.press('Enter');
        });
        await expect(question(page)).toContainText(`Open '${TITLE}' as a new story?`);
        await expect(question(page)).toContainText('1 person, 1 idea');
        await expect(question(page)).not.toContainText('private parts');
        await question(page).locator('.popup-button-cancel').click();
        await expect(question(page)).toHaveCount(0);
        await expect(button).toBeEnabled();
        expect(savedFiles(app)).toEqual(before);

        await choose(page, file);
        await question(page).locator('.popup-button-ok').click();
        await expectStoryOpen(page);
        await expect.poll(() => openTitle(page)).toBe(`${TITLE} 2`);
        expect(await passages(page)).toEqual(LINES);
        await openCast(page);
        await expect(castRow(page, 'Kuro')).toBeVisible();
        await expect(castRow(page, 'Coco')).toHaveCount(0);
        expect(await ideasInPage(page)).toEqual([{ text: 'The rope was cut from the inside.', status: 'chosen' }]);

        await reload(page);
        await expectStoryOpen(page).catch(async () => { await openStart(page); await openStory(page, `${TITLE} 2`); });
        expect(await passages(page)).toEqual(LINES);
        const people = await castInPage(page);
        expect(people.map(({ name, secret }) => ({ name, secret }))).toEqual([{ name: 'Kuro', secret: 'He cut the rope.' }]);
        const { id } = await page.evaluate(() => window.SillyTavern.getContext().standaloneStory);
        expect(savedEntries(app, `Chat Book ${id}`).map((entry) => [entry.uid, entry.comment])).toEqual([[people[0].loreUid, 'Kuro']]);

        // The first story, its lorebook and its ideas are the same bytes, and no chat or card was made.
        expect(savedFiles(app)).toMatchObject(before);
        expect(ownedFiles(app)).toEqual(others);
        expect(storyFolders(app)).toHaveLength(2);
        expect(app.provider.calls).toHaveLength(0);
    });
}

test('a file with private parts says so first, and a damaged file makes no story', async ({ app }, info) => {
    test.setTimeout(180_000);
    const page = await writeStory(app, false);
    const file = await saveBundle(page, info.outputPath('ferry-private.neconyan-story.json'), { includePrivate: true });
    await backToStories(page);
    const before = savedFiles(app);

    const damaged = info.outputPath('damaged.neconyan-story.json');
    fs.writeFileSync(damaged, fs.readFileSync(file, 'utf8').slice(0, -200));
    await choose(page, damaged);
    await expect(page.locator('#toast-container')).toContainText('This file is not a Story Bundle.');
    await expect(question(page)).toHaveCount(0);
    expect(savedFiles(app)).toEqual(before);

    await choose(page, file);
    await expect(question(page)).toContainText('This file also holds private parts');
    await question(page).locator('.popup-button-ok').click();
    await expectStoryOpen(page);
    await expect.poll(() => openTitle(page)).toBe(`${TITLE} 2`);
    expect((await castInPage(page)).map(({ name, presence, privateNotes }) => ({ name, presence, privateNotes }))).toEqual([
        { name: 'Kuro', presence: 'mentioned', privateNotes: '' },
        { name: 'Coco', presence: 'off', privateNotes: 'Coco is the captain.' },
    ]);
    const { id } = await page.evaluate(() => window.SillyTavern.getContext().standaloneStory);
    const coco = savedEntries(app, `Chat Book ${id}`).find((entry) => entry.comment === 'Coco');
    expect(coco.disable).toBe(true);
    expect(JSON.stringify(coco)).not.toContain('the captain');
    expect((await ideasInPage(page)).map((idea) => idea.status).sort()).toEqual(['chosen', 'open']);
});
