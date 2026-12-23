/* global document, window */
import fs from 'node:fs';

import { expect } from '@playwright/test';

import { test } from './neconyan-conversation-durable-fixture.js';
import {
    addInDetail, blankStoryHeaders, CAST_DIALOG, castField, castInPage, castPage, castRow, openCardStory, openCast,
    openCodexPart, quickAdd, savedCast, savedEntries, saveCastPage, setPresenceOnPage, traceTitles,
} from './story-cast-helpers.js';
import {
    add, backToStories, consentQuestion, expectStoryOpen, FIRST, notice, openPage, openStart, openStory, reload,
    startBlank, tabTo, withoutModel,
} from './story-standalone-helpers.js';

const noModel = (phone) => ({ phone, seedConversation: false, configureSettings: withoutModel });
const withModel = (phone) => ({ phone, activeConnection: true, seedConversation: false });
const reply = (content) => ({ choices: [{ message: { content } }] });

async function blankStory(app, options) {
    const account = await app.account(options);
    const page = await openPage(account);
    await openStart(page);
    await startBlank(page, 'The Lamplighter');
    await add(page, FIRST);
    return page;
}

async function confirm(page, answer = 'ok') {
    const popup = page.locator('dialog.popup[open]').last();
    await expect(popup).toBeVisible();
    const text = await popup.innerText();
    await popup.locator(answer === 'ok' ? '.popup-button-ok' : '.popup-button-cancel').click();
    return text;
}

/** The copy this browser keeps of a person's page that hasn't been saved, as text. */
const browserCopy = (page) => page.evaluate(async () => {
    const base = '/scripts/extensions/third-party/Neconyan-Story-Mode/src';
    const [{ draftStore }, { scopeOf }] = await Promise.all([import(`${base}/drafts.js`), import(`${base}/unsaved.js`)]);
    return JSON.stringify(await draftStore().get(scopeOf(window.SillyTavern.getContext()), 'cast'));
});

for (const phone of [false, true]) {
    test(`${phone ? 'phone' : 'desktop'}: a name and one line make a person with no model, and they can be edited, switched Off and deleted`, async ({ app }) => {
        test.setTimeout(180_000);
        const page = await blankStory(app, noModel(phone));
        await openCast(page);
        await expect(page.locator('.sbstory-cast')).toContainText('Nobody here yet. A name and one line is enough to start.');
        await expect(page.locator('.sbstory-cast-suggest')).toBeDisabled();
        await expect(page.locator('.sbstory-cast')).toContainText('Connect a model to get suggestions.');
        const room = await page.locator('.sbstory-cast-line').evaluate((line) => {
            const style = window.getComputedStyle(line);
            const pen = document.createElement('canvas').getContext('2d');
            pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
            return line.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - pen.measureText(line.placeholder).width;
        });
        expect(room, 'the example in the quick line is not cut off').toBeGreaterThanOrEqual(0);

        await page.locator('.sbstory-cast-line').fill('Mara - the ferrywoman who never asks why');
        await page.locator('.sbstory-cast-line').press('Enter');
        const mara = castRow(page, 'Mara');
        await expect(mara).toContainText('the ferrywoman who never asks why');
        await expect(mara.locator('.sbstory-cast-label')).toHaveText('When mentioned');
        await expect.poll(() => savedCast(app)).toMatchObject([{
            name: 'Mara', role: 'the ferrywoman who never asks why', presence: 'mentioned',
        }]);
        await expect.poll(() => savedEntries(app)).toMatchObject([{ key: ['Mara'], comment: 'Mara', constant: false, disable: false }]);
        expect(app.provider.calls).toHaveLength(0);

        await mara.locator('.sbstory-cast-edit').click();
        await expect(castPage(page)).toBeVisible();
        await expect(page.locator(CAST_DIALOG)).toHaveCount(phone ? 1 : 0);
        // On a phone the page is a full-height sheet with Save resting at the bottom of the screen.
        const sheets = () => page.locator(CAST_DIALOG).evaluateAll(all => all.map(sheet => {
            const { left, top, width, height } = sheet.getBoundingClientRect();
            const actions = sheet.querySelector('.sbstory-cast-page-actions').getBoundingClientRect();
            return [left, top, window.innerWidth - width, window.innerHeight - height, Math.max(0, window.innerHeight - actions.bottom - 20)].map(Math.round);
        }));
        await expect.poll(sheets).toEqual(phone ? [[0, 0, 0, 0, 0]] : []);
        await expect(page.locator('.sbstory-cast-fill')).toBeDisabled();
        expect(await page.locator('.sbstory-cast-field label').allTextContents()).toEqual([
            'Name', 'Also called', 'Role in the story', 'Looks', 'Personality', 'Wants', 'Voice', 'Relationships', 'Secret', 'Private notes',
        ]);
        await castField(page, 'aliases').fill('the ferrywoman, Old Mara');
        await castField(page, 'wants').fill('To be left alone on the water.');
        await castField(page, 'privateNotes').fill('She dies in chapter nine.');
        await saveCastPage(page);
        await expect.poll(() => savedCast(app)[0]?.privateNotes).toBe('She dies in chapter nine.');
        expect(savedEntries(app)).toHaveLength(1);
        expect(savedEntries(app)[0].key).toEqual(['Mara', 'the ferrywoman', 'Old Mara']);
        expect(savedEntries(app)[0].content).toContain('To be left alone on the water.');
        expect(JSON.stringify(savedEntries(app))).not.toContain('chapter nine');

        await mara.locator('.sbstory-cast-switch').click();
        await expect(mara.locator('.sbstory-cast-label')).toHaveText('Off');
        await expect.poll(() => savedEntries(app)[0].disable).toBe(true);
        await mara.locator('.sbstory-cast-switch').click();
        await expect(mara.locator('.sbstory-cast-label')).toHaveText('When mentioned');
        await expect.poll(() => savedEntries(app)[0].disable).toBe(false);

        await mara.locator('.sbstory-cast-edit').click();
        await page.locator('.sbstory-cast-delete').click();
        expect(await confirm(page, 'cancel')).toContain('Delete Mara?');
        await expect(castPage(page)).toBeVisible();
        await page.locator('.sbstory-cast-delete').click();
        await confirm(page);
        await expect(castPage(page)).toHaveCount(0);
        await expect(mara).toHaveCount(0);
        await expect.poll(() => savedEntries(app)).toHaveLength(0);
        expect(savedCast(app)).toEqual([]);
    });

    test(`${phone ? 'phone' : 'desktop'}: Fill in for me fills no field until its drafts are accepted, stores nothing until Save, and asks first`, async ({ app }) => {
        test.setTimeout(180_000);
        const page = await blankStory(app, withModel(phone));
        await openCast(page);
        await quickAdd(page, 'Mara - the ferrywoman');
        await castRow(page, 'Mara').locator('.sbstory-cast-edit').click();
        await castField(page, 'looks').fill('Grey coat, wet boots.');

        app.provider.mode.reply = reply(JSON.stringify({
            looks: 'A red dress.', personality: 'Patient until she is lied to.', wants: 'A quiet river.',
        }));
        const before = app.provider.calls.length;
        await page.locator('.sbstory-cast-fill').click();
        await expect(consentQuestion(page)).toContainText('Durable fixture');
        await consentQuestion(page).locator('.popup-button-cancel').click();
        await expect(page.locator('.sbstory-cast-fill')).toBeEnabled();
        expect(app.provider.calls).toHaveLength(before);
        await expect(castField(page, 'personality')).toHaveValue('');

        await page.locator('.sbstory-cast-fill').click();
        await consentQuestion(page).locator('.popup-button-ok').click();
        await expect(page.locator('[data-sbstory-draft="personality"]')).toBeVisible();
        expect(app.provider.calls).toHaveLength(before + 1);
        // The ticks start on, but a draft stays a draft until it is accepted: not in a field, the story,
        // the lorebook, or the copy this browser keeps of an unsaved page.
        await expect(page.locator('[data-sbstory-draft="personality"] input')).toBeChecked();
        await expect(castField(page, 'personality')).toHaveValue('');
        await expect(castField(page, 'wants')).toHaveValue('');
        await expect(castField(page, 'looks')).toHaveValue('Grey coat, wet boots.');
        await expect.poll(() => browserCopy(page)).toContain('Grey coat, wet boots.');
        expect(await browserCopy(page)).not.toContain('Patient until she is lied to.');
        const stored = () => JSON.stringify([savedCast(app), savedEntries(app)]);
        expect(JSON.stringify(await castInPage(page)) + stored()).not.toContain('Patient until she is lied to.');

        await page.locator('[data-sbstory-draft="wants"] input').uncheck();
        await page.locator('.sbstory-cast-use-drafts').click();
        await expect(castField(page, 'personality')).toHaveValue('Patient until she is lied to.');
        await expect(castField(page, 'wants')).toHaveValue('');
        await expect(castField(page, 'looks')).toHaveValue('Grey coat, wet boots.');
        expect((await castInPage(page))[0].personality).toBe('');
        expect(stored()).not.toContain('Patient until she is lied to.');
        await saveCastPage(page);
        await expect.poll(() => savedCast(app)[0]?.personality).toBe('Patient until she is lied to.');
        expect(savedCast(app)[0].wants).toBe('');

        await castRow(page, 'Mara').locator('.sbstory-cast-edit').click();
        await setPresenceOnPage(page, 'off');
        await expect(page.locator('.sbstory-cast-fill')).toBeDisabled();
        await expect(page.locator('#sbstory-cast-fill-note')).toHaveText('Turn this person on to get help with them.');
    });

    test(`${phone ? 'phone' : 'desktop'}: Move to cast turns a lorebook entry into a person and keeps it through a reload`, async ({ app }) => {
        test.setTimeout(180_000);
        const page = await blankStory(app, noModel(phone));
        await openCodexPart(page, 'lore');
        await page.locator('.sbstory-codex-new-keys').fill('Mara, the ferrywoman');
        await page.locator('.sbstory-codex-new-content').fill('Poles the night boat and never asks why.');
        await page.locator('.sbstory-codex-add').click();
        const entry = page.locator('.sbstory-codex-row', { hasText: 'Mara' });
        await expect(entry).toHaveCount(1);
        await expect.poll(() => savedEntries(app)).toHaveLength(1);
        const [before] = savedEntries(app);

        await entry.locator('.sbstory-codex-to-cast').click();
        await expect(castField(page, 'name')).toHaveValue('Mara');
        await expect(castField(page, 'aliases')).toHaveValue('the ferrywoman');
        await expect(castField(page, 'role')).toHaveValue('Poles the night boat and never asks why.');
        expect(await castInPage(page)).toEqual([]);
        expect(savedEntries(app)).toEqual([before]);

        await castField(page, 'privateNotes').fill('She dies in chapter nine.');
        await saveCastPage(page);
        await expect(castRow(page, 'Mara').locator('.sbstory-cast-label')).toHaveText('When mentioned');
        await expect.poll(() => savedCast(app)).toMatchObject([{
            name: 'Mara', aliases: ['the ferrywoman'], privateNotes: 'She dies in chapter nine.', loreUid: before.uid,
        }]);
        await expect.poll(() => savedEntries(app)).toMatchObject([{
            uid: before.uid, key: ['Mara', 'the ferrywoman'], disable: false, sbstoryCast: savedCast(app)[0].id,
        }]);

        await reload(page);
        await expectStoryOpen(page).catch(async () => { await openStart(page); await openStory(page, 'The Lamplighter'); });
        await openCast(page);
        await castRow(page, 'Mara').locator('.sbstory-cast-edit').click();
        await expect(castField(page, 'role')).toHaveValue('Poles the night boat and never asks why.');
        await expect(castField(page, 'privateNotes')).toHaveValue('She dies in chapter nine.');
        await page.locator('.sbstory-cast-back').click();
        await openCodexPart(page, 'lore');
        await expect(entry).toHaveCount(1);
        await expect(entry.locator('.sbstory-codex-cast-label')).toHaveText('Cast');
        await expect(entry.locator('.sbstory-codex-to-cast')).toHaveCount(0);
        expect(savedEntries(app)).toHaveLength(1);
    });
}

test('Suggest someone new saves nobody until Save', async ({ app }) => {
    test.setTimeout(180_000);
    const page = await blankStory(app, withModel(false));
    await openCast(page);
    app.provider.mode.reply = reply(JSON.stringify([
        { name: 'Ines', role: 'the harbour doctor', personality: 'Dry.', wants: 'Sleep.' },
        { name: 'Tomas', role: 'a boy who counts boats' },
        { name: 'Odile', role: 'the lamp inspector' },
    ]));
    await page.locator('.sbstory-cast-suggest').click();
    await consentQuestion(page).locator('.popup-button-ok').click();
    await expect(page.locator('.sbstory-cast-candidate')).toHaveCount(3);
    expect(await castInPage(page)).toEqual([]);
    await page.locator('.sbstory-cast-candidate', { hasText: 'Ines' }).locator('.sbstory-cast-open-candidate').click();
    await expect(castField(page, 'name')).toHaveValue('Ines');
    await expect(castField(page, 'role')).toHaveValue('the harbour doctor');
    expect(await castInPage(page)).toEqual([]);
    await saveCastPage(page);
    await expect.poll(() => savedCast(app).map((person) => person.name)).toEqual(['Ines']);
});

test('the send estimate follows When mentioned, Always and Off', async ({ app }) => {
    test.setTimeout(180_000);
    const page = await blankStory(app, noModel(false));
    await openCast(page);
    await addInDetail(page, { name: 'Bram', aliases: 'the smith' });
    await addInDetail(page, { name: 'Ines', role: 'the doctor' }, 'always');
    await addInDetail(page, { name: 'Mara', role: 'the ferrywoman' });
    await openCodexPart(page, 'lore');
    await expect.poll(async () => (await traceTitles(page)).sort()).toEqual(['Ines', 'Mara']);
    await expect(page.locator('.sbstory-codex-cast-label')).toHaveCount(3);

    await openCast(page);
    await castRow(page, 'Mara').locator('.sbstory-cast-switch').click();
    await expect(castRow(page, 'Mara').locator('.sbstory-cast-label')).toHaveText('Off');
    await add(page, 'Behind her, the smith banked his fire.');
    await openCodexPart(page, 'lore');
    await expect.poll(async () => (await traceTitles(page)).sort()).toEqual(['Bram', 'Ines']);

    await page.locator('.sbstory-codex-row', { hasText: 'Bram' }).locator('.sbstory-codex-open-cast').click();
    await expect(castField(page, 'name')).toHaveValue('Bram');
});

test('deleting the Codex entry by hand turns the person Off and says so', async ({ app }) => {
    test.setTimeout(180_000);
    const page = await blankStory(app, noModel(false));
    await openCast(page);
    await quickAdd(page, 'Mara - the ferrywoman');
    await page.evaluate(async () => {
        const world = await import('/scripts/world-info.js');
        const book = window.SillyTavern.getContext().chatMetadata.world_info;
        const data = await world.loadWorldInfo(book);
        for (const uid of Object.keys(data.entries)) await world.deleteWorldInfoEntry(data, Number(uid), { silent: true });
        await world.saveWorldInfo(book, data, true);
    });
    await expect(notice(page, 'cast')).toContainText('The Codex entry for Mara is gone, so they\'re Off in the Cast now.');
    await expect(castRow(page, 'Mara').locator('.sbstory-cast-label')).toHaveText('Off');
    await expect.poll(() => savedCast(app)[0]?.presence).toBe('off');

    await castRow(page, 'Mara').locator('.sbstory-cast-switch').click();
    await expect(castRow(page, 'Mara').locator('.sbstory-cast-label')).toHaveText('When mentioned');
    await expect.poll(() => savedEntries(app).map((entry) => entry.key)).toEqual([['Mara']]);
});

test('a half-typed lorebook entry stays put, focus and all, when the lorebook is saved elsewhere', async ({ app }) => {
    test.setTimeout(180_000);
    const page = await blankStory(app, noModel(false));
    await openCodexPart(page, 'lore');
    const keys = page.locator('.sbstory-codex-new-keys');
    const content = page.locator('.sbstory-codex-new-content');
    await keys.fill('harbour');
    await content.fill('The harbour froze.');
    await page.locator('.sbstory-codex-add').click();
    await expect(page.locator('.sbstory-codex-row', { hasText: 'harbour' })).toHaveCount(1);
    await expect(content).toHaveValue('');
    const [{ chat_metadata: { world_info: book } }] = blankStoryHeaders(app);

    const saveElsewhere = async (order) => {
        await page.evaluate(async ({ book, order }) => {
            document.querySelector('.sbstory-codex-list').dataset.beforeSave = 'true';
            const world = await import('/scripts/world-info.js');
            const data = await world.loadWorldInfo(book);
            for (const entry of Object.values(data.entries)) entry.order = order;
            await world.saveWorldInfo(book, data, true);
        }, { book, order });
        await expect(page.locator('[data-before-save]'), 'the list was drawn again').toHaveCount(0);
    };

    await page.locator('.sbstory-codex-edit').click();
    const edited = page.locator('.sbstory-codex-form .sbstory-codex-content');
    await edited.fill('The harbour thawed');
    await saveElsewhere(41);
    await expect(edited).toHaveValue('The harbour thawed');
    await expect(edited).toBeFocused();
    await page.keyboard.type(' in May.');

    await keys.fill('lamp');
    await content.fill('The lamp is');
    await saveElsewhere(42);
    await expect(keys).toHaveValue('lamp');
    await expect(content).toBeFocused();
    await page.keyboard.type(' green.');
    await page.locator('.sbstory-codex-add').click();
    await expect.poll(() => savedEntries(app, book).map((entry) => entry.content)).toEqual(['The harbour froze.', 'The lamp is green.']);

    await expect(edited).toHaveValue('The harbour thawed in May.');
    await page.locator('.sbstory-codex-save').click();
    await expect(page.locator('.sbstory-codex-form')).toHaveCount(0);
    await expect.poll(() => savedEntries(app, book).map((entry) => entry.content)).toEqual(['The harbour thawed in May.', 'The lamp is green.']);
    await page.locator('.sbstory-codex-row', { hasText: 'harbour' }).locator('.sbstory-codex-edit').click();
    await expect(edited).toHaveValue('The harbour thawed in May.');
});

for (const withCast of [false, true]) {
    test(`editing the lore of a duplicated story leaves the original alone, ${withCast ? 'with' : 'without'} a cast`, async ({ app }) => {
        test.setTimeout(180_000);
        const page = await blankStory(app, noModel(false));
        const people = withCast ? ['Mara'] : [];
        for (const name of people) await addInDetail(page, { name, role: 'the ferrywoman' });
        await openCodexPart(page, 'lore');
        await page.locator('.sbstory-codex-new-keys').fill('harbour');
        await page.locator('.sbstory-codex-new-content').fill('The harbour froze.');
        await page.locator('.sbstory-codex-add').click();
        await expect(page.locator('.sbstory-codex-row', { hasText: 'harbour' })).toHaveCount(1);
        await expect.poll(() => savedEntries(app)).toHaveLength(people.length + 1);
        const original = savedEntries(app);
        const [{ chat_metadata: { world_info: firstBook } }] = blankStoryHeaders(app);

        await backToStories(page);
        const row = page.locator('.sbstory-start-item', { has: page.locator('.sbstory-start-story-title').getByText('The Lamplighter', { exact: true }) });
        const duplicate = row.getByRole('button', { name: /Duplicate/ });
        if (!await duplicate.isVisible()) await row.locator('.sbstory-start-more').click();
        await duplicate.click();
        await expect(page.locator('.sbstory-start-story-title').getByText('The Lamplighter copy', { exact: true })).toBeVisible();
        await openStory(page, 'The Lamplighter copy');
        await openCodexPart(page, 'lore');
        const entry = page.locator('.sbstory-codex-row', { hasText: 'harbour' });
        await entry.locator('.sbstory-codex-edit').click();
        await page.locator('.sbstory-codex-form .sbstory-codex-content').fill('Only the copy knows it thawed.');
        await page.locator('.sbstory-codex-save').click();
        await expect(page.locator('.sbstory-codex-form')).toHaveCount(0);

        const books = [...new Set(blankStoryHeaders(app).map((saved) => saved.chat_metadata.world_info))];
        expect(books).toHaveLength(2);
        const copyBook = books.find((name) => name !== firstBook);
        await expect.poll(() => JSON.stringify(savedEntries(app, copyBook))).toContain('Only the copy knows it thawed.');
        expect(savedEntries(app, firstBook)).toEqual(original);
        expect(savedEntries(app), 'each story has one lorebook').toHaveLength(original.length * 2);

        await backToStories(page);
        await openStory(page, 'The Lamplighter');
        await openCodexPart(page, 'lore');
        await entry.locator('.sbstory-codex-edit').click();
        await expect(page.locator('.sbstory-codex-form .sbstory-codex-content')).toHaveValue('The harbour froze.');
        expect((await castInPage(page)).map((person) => person.name)).toEqual(people);
    });
}

test('the cast of a blank story survives a reload and Duplicate, and the copy has entries of its own', async ({ app }) => {
    test.setTimeout(180_000);
    const page = await blankStory(app, noModel(false));
    await openCast(page);
    await addInDetail(page, { name: 'Mara', privateNotes: 'She dies in chapter nine.' });
    await addInDetail(page, { name: 'Quill', role: 'the informer' }, 'off');
    await reload(page);
    await expectStoryOpen(page).catch(async () => { await openStart(page); await openStory(page, 'The Lamplighter'); });
    await openCast(page);
    await expect(castRow(page, 'Mara')).toBeVisible();
    await expect(castRow(page, 'Quill').locator('.sbstory-cast-label')).toHaveText('Off');
    await castRow(page, 'Mara').locator('.sbstory-cast-edit').click();
    await expect(castField(page, 'privateNotes')).toHaveValue('She dies in chapter nine.');
    await page.locator('.sbstory-cast-back').click();

    await backToStories(page);
    const row = page.locator('.sbstory-start-item', { has: page.locator('.sbstory-start-story-title').getByText('The Lamplighter', { exact: true }) });
    const duplicate = row.getByRole('button', { name: /Duplicate/ });
    if (!await duplicate.isVisible()) await row.locator('.sbstory-start-more').click();
    await duplicate.click();
    await expect(page.locator('.sbstory-start-story-title').getByText('The Lamplighter copy', { exact: true })).toBeVisible();
    await openStory(page, 'The Lamplighter copy');
    await openCast(page);
    await expect(castRow(page, 'Quill').locator('.sbstory-cast-label')).toHaveText('Off');
    await castRow(page, 'Mara').locator('.sbstory-cast-edit').click();
    await expect(castField(page, 'privateNotes')).toHaveValue('She dies in chapter nine.');
    await castField(page, 'role').fill('Only in the copy.');
    await saveCastPage(page);

    await expect.poll(() => new Set(blankStoryHeaders(app).map((saved) => saved.chat_metadata.world_info)).size).toBe(2);
    const books = blankStoryHeaders(app).map((saved) => ({
        role: saved.chat_metadata.story_mode.cast.people.find((person) => person.name === 'Mara').role,
        entries: savedEntries(app, saved.chat_metadata.world_info),
    }));
    const copy = books.find((book) => book.role);
    const original = books.find((book) => !book.role);
    expect(JSON.stringify(copy.entries)).toContain('Only in the copy.');
    expect(JSON.stringify(original.entries)).not.toContain('Only in the copy.');
    expect(original.entries).toHaveLength(2);
});

test('a card story keeps the card first, copies from a card and keeps its cast through a reload', async ({ app }) => {
    test.setTimeout(180_000);
    const account = await app.account(noModel(false));
    const page = await openPage(account);
    await openCardStory(page);
    await openCast(page);
    const card = page.locator('.sbstory-cast-card-row');
    await expect(card).toContainText('Durable Nova');
    await expect(card).toContainText('From the card');
    await expect(card.locator('.sbstory-cast-edit')).toHaveCount(0);

    const cardBefore = await page.evaluate(() => JSON.stringify(window.SillyTavern.getContext().characters.map((character) => [character.name, character.description, character.personality])));
    await page.locator('.sbstory-cast-from-card').click();
    await page.locator('.sbstory-cast-card', { hasText: 'Durable Nova' }).click();
    await expect(castField(page, 'name')).toHaveValue('Durable Nova');
    await expect(castField(page, 'looks')).toHaveValue(await page.evaluate(() => window.SillyTavern.getContext().characters.find((character) => character.name === 'Durable Nova').description));
    await castField(page, 'name').fill('Nova\'s sister');
    await saveCastPage(page);
    await expect.poll(() => savedCast(app, 'card').map((person) => [person.name, person.source])).toEqual([['Nova\'s sister', 'card']]);
    expect(await page.evaluate(() => JSON.stringify(window.SillyTavern.getContext().characters.map((character) => [character.name, character.description, character.personality])))).toBe(cardBefore);

    await reload(page);
    await openCardStory(page);
    await openCast(page);
    await expect(castRow(page, 'Nova\'s sister')).toBeVisible();
});

test('a selected name goes to the Cast from the manuscript', async ({ app }) => {
    test.setTimeout(180_000);
    const page = await blankStory(app, noModel(false));
    await page.evaluate(() => {
        const walker = document.createTreeWalker(document.querySelector('#chat .mes .mes_text'), window.NodeFilter.SHOW_TEXT);
        let node = walker.nextNode();
        while (node && !node.data.includes('Mara')) node = walker.nextNode();
        const range = document.createRange();
        const start = node.data.indexOf('Mara');
        range.setStart(node, start);
        range.setEnd(node, start + 4);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
        node.parentElement.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true }));
    });
    await page.locator('[data-sbstory-more]').click();
    await page.locator('.sbstory-add-to-cast').click();
    await expect(castField(page, 'name')).toHaveValue('Mara');
    expect(await castInPage(page)).toEqual([]);
    await saveCastPage(page);
    await expect.poll(() => savedCast(app).map((person) => person.name)).toEqual(['Mara']);
});

test('fields stop at their byte limits on a whole character', async ({ app }) => {
    test.setTimeout(180_000);
    const page = await blankStory(app, noModel(false));
    await openCast(page);
    await page.locator('.sbstory-cast-new').click();
    const bytes = (text) => Buffer.byteLength(text);
    const graphemes = (text) => [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(text)].map((part) => part.segment);
    for (const [sample, unit] of [['กี่ก็น้ำ', 'Thai'], ['漢字かな', 'Japanese'], ['👩‍👩‍👧‍👦🏳️‍🌈', 'emoji']]) {
        for (const [id, limit] of [['name', 256], ['looks', 4096]]) {
            const typed = sample.repeat(Math.ceil((limit + 200) / bytes(sample)));
            await castField(page, id).fill(typed);
            const kept = await castField(page, id).evaluate((input) => input.value);
            const whole = graphemes(typed);
            const count = graphemes(kept).length;
            expect(bytes(kept), `${unit} ${id}`).toBeLessThanOrEqual(limit);
            expect(kept, `${unit} ${id}`).toBe(whole.slice(0, count).join(''));
            expect(bytes(kept) + bytes(whole[count]), `${unit} ${id}`).toBeGreaterThan(limit);
            await expect(page.locator(`#sbstory-cast-field-${id}-full`)).toHaveText('This field is full.');
        }
    }
});

test('shared files leave Private notes and Off people out unless they are ticked', async ({ app }) => {
    test.setTimeout(180_000);
    const page = await blankStory(app, noModel(false));
    await openCast(page);
    await addInDetail(page, { name: 'Mara', role: 'the ferrywoman', privateNotes: 'SENTINEL-PRIVATE' });
    await addInDetail(page, { name: 'Quillfeather', role: 'SENTINEL-OFF' }, 'off');
    const open = () => page.evaluate(async () => {
        const { openExportDialog } = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/export.js');
        void openExportDialog();
    });
    const dialog = page.locator('#sbstory-export-dialog');
    const save = async (format, prepare = async () => {}) => {
        await open();
        await dialog.locator(`[data-sbstory-option="${format}"]`).click();
        await prepare();
        const download = page.waitForEvent('download');
        await dialog.locator('.sbstory-export-primary').click();
        const text = fs.readFileSync(await (await download).path(), 'utf8');
        if (await dialog.isVisible()) await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        return text;
    };
    for (const format of ['markdown', 'html', 'text']) {
        const text = await save(format);
        expect(text).toContain(FIRST.slice(0, 20));
        expect(text).not.toMatch(/SENTINEL|Quillfeather|the ferrywoman/);
    }
    const tick = dialog.locator('input[name="sbstory-export-private"]');
    const shared = await save('bundle', async () => {
        await expect(tick).not.toBeChecked();
        await expect(dialog).toContainText('Private notes and people switched Off are left out of this file.');
    });
    expect(shared).not.toMatch(/SENTINEL|Quillfeather/);
    expect(JSON.parse(shared).cast.people.map((person) => person.name)).toEqual(['Mara']);
    expect(JSON.parse(shared).includesPrivate).toBeUndefined();

    const full = await save('bundle', async () => {
        await tick.check();
        await expect(dialog).toContainText('Anyone you give this file to can read them.');
    });
    expect(full).toContain('SENTINEL-PRIVATE');
    expect(full).toContain('SENTINEL-OFF');
    expect(JSON.parse(full).includesPrivate).toBe(true);
    await open();
    await dialog.locator('[data-sbstory-option="bundle"]').click();
    await expect(tick).not.toBeChecked();
});

test('what was typed on a page comes back after a reload', async ({ app }) => {
    test.setTimeout(180_000);
    const page = await blankStory(app, noModel(false));
    await openCast(page);
    await quickAdd(page, 'Mara - the ferrywoman');
    await castRow(page, 'Mara').locator('.sbstory-cast-edit').click();
    await castField(page, 'voice').fill('Short sentences. Never a question.');
    await expect.poll(() => page.evaluate(async () => {
        const root = '/scripts/extensions/third-party/Neconyan-Story-Mode/src';
        const [{ draftStore }, { scopeOf }] = await Promise.all([import(`${root}/drafts.js`), import(`${root}/unsaved.js`)]);
        const draft = await draftStore().get(scopeOf(window.SillyTavern.getContext()), 'cast');
        return JSON.stringify(draft?.value ?? '');
    })).toContain('Never a question.');
    await reload(page);
    await expectStoryOpen(page).catch(async () => { await openStart(page); await openStory(page, 'The Lamplighter'); });
    await openCodexPart(page, 'cast');
    await expect(castField(page, 'voice')).toHaveValue('Short sentences. Never a question.');
    await expect(page.locator('.sbstory-cast-page-note')).toContainText('What you typed is back.');
    expect((await castInPage(page))[0].voice).toBe('');
    await saveCastPage(page);
    await expect.poll(() => savedCast(app)[0]?.voice).toBe('Short sentences. Never a question.');
});

test('the Cast works from the keyboard and puts focus back', async ({ app }) => {
    test.setTimeout(180_000);
    const page = await blankStory(app, noModel(false));
    await openCast(page);
    await page.locator('.sbstory-cast-line').focus();
    await page.keyboard.type('Mara, the ferrywoman');
    await tabTo(page, page.locator('.sbstory-cast-add'));
    await page.keyboard.press('Enter');
    await expect(castRow(page, 'Mara')).toBeVisible();
    await expect(page.locator('.sbstory-cast-line')).toBeFocused();
    await tabTo(page, castRow(page, 'Mara').locator('.sbstory-cast-edit'));
    await page.keyboard.press('Enter');
    await expect(castPage(page)).toBeVisible();
    await expect(page.locator('#sbstory-cast-title')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(castField(page, 'name')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(castField(page, 'aliases')).toBeFocused();
    await page.locator('.sbstory-cast-presence-radio:checked').focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('.sbstory-cast-presence-radio[value="always"]')).toBeChecked();
    await tabTo(page, page.locator('.sbstory-cast-save'));
    await page.keyboard.press('Enter');
    await expect(castPage(page)).toHaveCount(0);
    await expect(castRow(page, 'Mara').locator('.sbstory-cast-edit')).toBeFocused();
    await expect(castRow(page, 'Mara').locator('.sbstory-cast-label')).toHaveText('Always');
});
