/** Copying a cast from another story: copies with entries of their own, and the other stories left alone. */
/* global window */
import fs from 'node:fs';
import path from 'node:path';

import { expect } from '@playwright/test';

import { test } from './neconyan-conversation-durable-fixture.js';
import { addInDetail, castInPage, castRow, openCardStory, openCast, savedEntries } from './story-cast-helpers.js';
import {
    backToStories, openPage, openStart, openStory, reload, startBlank, tabTo, withoutModel,
} from './story-standalone-helpers.js';

const SOURCE = 'The Night Ferry and the very long way home round the lighthouse at the far end of the world';
const TARGET = 'The Morning Tide';
const picker = (page) => page.locator('.sbstory-cast-copy');
const stories = (page) => picker(page).locator('.sbstory-cast-story');
const personRow = (page, name) => picker(page).locator('.sbstory-cast-draft', { hasText: name });
const copyButton = (page) => picker(page).locator('.sbstory-cast-copy-people');

/** Every byte of the chats, stories, ideas and lorebooks, apart from what belongs to one story. */
function filesWithout(app, id) {
    const root = path.join(app.dataRoot, 'default-user');
    const files = {};
    for (const folder of ['chats', 'story-studio', 'worlds']) {
        for (const name of fs.readdirSync(path.join(root, folder), { recursive: true }).map(String)) {
            const file = path.join(root, folder, name);
            if (!name.includes(id) && fs.statSync(file).isFile()) files[path.join(folder, name)] = fs.readFileSync(file, 'base64');
        }
    }
    return files;
}

for (const phone of [true, false]) {
    const device = phone ? 'phone' : 'desktop';

    test(`people are copied from a blank story and a card story, and neither changes (${device})`, async ({ app }) => {
        test.setTimeout(240_000);
        const account = await app.account({ phone, seedConversation: false, configureSettings: withoutModel });
        const page = await openPage(account);
        await openCardStory(page);
        await openCast(page);
        await addInDetail(page, { name: 'Fran', role: 'Lighthouse keeper' });

        await backToStories(page);
        await startBlank(page, SOURCE);
        await openCast(page);
        await addInDetail(page, { name: 'Kuro', role: 'Deckhand' });
        await addInDetail(page, { name: 'Jin-ri', role: 'Navigator', secret: 'She drew the wrong map.' });
        await addInDetail(page, { name: 'Coco', role: 'Stowaway', privateNotes: 'Coco is the captain.' }, 'off');
        await backToStories(page);
        await startBlank(page, TARGET);
        await openCast(page);
        await addInDetail(page, { name: 'Kuro', role: 'Harbour master' });
        const { id } = await page.evaluate(() => window.SillyTavern.getContext().standaloneStory);
        const others = filesWithout(app, id);

        // One list that does not load is said, and the other is still there.
        const open = page.locator('.sbstory-cast-from-story');
        await page.route('**/api/chats/recent', (route) => route.fulfill({ status: 500, json: {} }));
        await open.click();
        await expect(picker(page)).toContainText('Some of your stories didn\'t load');
        await expect(stories(page)).toHaveCount(1);
        await page.unroute('**/api/chats/recent');
        await open.click();
        await expect(picker(page)).toHaveCount(0);

        await open.focus();
        await page.keyboard.press('Enter');
        await expect(stories(page)).toHaveCount(2);
        const ferry = stories(page).filter({ hasText: SOURCE });
        await expect(ferry).toContainText('3 people');
        await expect(stories(page).filter({ hasText: 'Durable Nova - 1 person' })).toHaveCount(1);
        expect(await picker(page).evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
        if (phone) {
            for (const story of await stories(page).all()) expect((await story.boundingBox()).height).toBeGreaterThanOrEqual(44);
        }

        await ferry.click();
        await expect(personRow(page, 'Kuro')).toContainText('Already in this cast');
        await expect(personRow(page, 'Kuro').locator('input')).toBeDisabled();
        await expect(personRow(page, 'Coco')).toContainText('Off');
        await expect(copyButton(page)).toHaveText('Copy 2 people');
        await personRow(page, 'Coco').locator('input').uncheck();
        await expect(copyButton(page)).toHaveAccessibleName('Copy 1 person');
        await personRow(page, 'Coco').locator('input').check();
        if (phone) {
            expect((await copyButton(page).boundingBox()).height).toBeGreaterThanOrEqual(44);
            await copyButton(page).click();
        } else {
            await tabTo(page, copyButton(page));
            await page.keyboard.press('Enter');
        }
        await expect(page.locator('.sbstory-cast')).toContainText(`Copied 2 people from ${SOURCE}.`);
        await expect(picker(page)).toHaveCount(0);
        await expect(open).toBeFocused();

        await open.click();
        await stories(page).filter({ hasText: 'Durable Nova' }).click();
        await copyButton(page).click();
        await expect(castRow(page, 'Fran')).toBeVisible();

        await expect(page.locator('.sbstory-cast')).toContainText('Copied 1 person from');
        await reload(page);
        await openStart(page);
        await openStory(page, TARGET);
        const people = await castInPage(page);
        expect(people.map(({ name, role, presence }) => [name, role, presence])).toEqual([
            ['Kuro', 'Harbour master', 'mentioned'],
            ['Jin-ri', 'Navigator', 'mentioned'],
            ['Coco', 'Stowaway', 'off'],
            ['Fran', 'Lighthouse keeper', 'mentioned'],
        ]);
        expect(people[1].secret).toBe('She drew the wrong map.');
        expect(people[2].privateNotes).toBe('Coco is the captain.');
        const entries = savedEntries(app, await page.evaluate(() => window.SillyTavern.getContext().chatMetadata.world_info));
        expect(entries.map((entry) => [entry.uid, entry.comment, entry.disable])).toEqual(
            people.map((person) => [person.loreUid, person.name, person.presence === 'off']),
        );
        expect(JSON.stringify(savedEntries(app))).not.toContain('Coco is the captain.');

        expect(filesWithout(app, id)).toEqual(others);
        expect(app.provider.calls).toHaveLength(0);
    });
}

test('a copy cut off by a reload keeps the person, switched off, and says so', async ({ app }) => {
    test.setTimeout(240_000);
    const page = await openPage(await app.account({ phone: false, seedConversation: false, configureSettings: withoutModel }));
    await openStart(page);
    await startBlank(page, SOURCE);
    await openCast(page);
    await addInDetail(page, { name: 'Fran', role: 'Keeper' });
    await backToStories(page);
    await startBlank(page, TARGET);
    await openCast(page);
    await addInDetail(page, { name: 'Kuro', role: 'Deckhand' });

    // The second lorebook save is the one that switches a copied person on. It never gets an answer.
    let saves = 0;
    await page.route('**/api/worldinfo/edit', async (route) => {
        saves += 1;
        if (saves < 2) await route.continue();
    });
    await page.locator('.sbstory-cast-from-story').click();
    await page.locator('.sbstory-cast-story').first().click();
    await page.locator('.sbstory-cast-copy-people').click();
    await expect.poll(() => saves).toBe(2);
    await reload(page);
    await page.unroute('**/api/worldinfo/edit');

    await openStart(page);
    await openStory(page, TARGET);
    await openCast(page);
    await expect.poll(async () => (await castInPage(page)).map((person) => [person.name, person.presence])).toEqual([['Kuro', 'mentioned'], ['Fran', 'off']]);
    await expect(page.getByText('Fran was switched off in the lorebook, so they\'re Off in the Cast now.')).toBeVisible();
    const entries = savedEntries(app, await page.evaluate(() => window.SillyTavern.getContext().chatMetadata.world_info));
    expect(entries.map((entry) => [entry.comment, entry.disable])).toEqual([['Kuro', false], ['Fran', true]]);
});
