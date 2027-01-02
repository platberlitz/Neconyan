/* global indexedDB, localStorage, PageTransitionEvent, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    add, backToStories, consentQuestion, FIRST, idle, notice, openPage, openStart, openStory, passages, reload, savedPassages, SECOND, startBlank,
    storyFolders, withoutModel,
} from './story-standalone-helpers.js';

test.setTimeout(240000);

const SAVE = '**/api/story-studio/manuscripts/save';
const HALF = 'She had half a sentence and no';
const box = (page) => page.locator('#send_textarea');

/** The drafts this browser holds, wherever they ended up. */
const heldDrafts = (page) => page.evaluate(() => new Promise((resolve, reject) => {
    const spare = Object.keys(localStorage).filter(key => key.startsWith('NeconyanMeownuscript_draft:')).map(key => JSON.parse(localStorage.getItem(key)));
    const request = indexedDB.open('neconyan-meownuscript');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
        const all = request.result.transaction('drafts').objectStore('drafts').getAll();
        all.onsuccess = () => {
            request.result.close();
            resolve([...all.result, ...spare].map(({ account, field, value }) => ({ account, field, value })));
        };
        all.onerror = () => reject(all.error);
    };
}));

async function typed(page, text) {
    await box(page).fill(text);
    await expect.poll(async () => (await heldDrafts(page)).some(draft => draft.value === text)).toBe(true);
}

for (const phone of [false, true]) {
    test(`half-typed text comes back to its own story only ${phone ? 'on a phone' : 'on desktop'}`, async ({ app }) => {
        const account = await app.account({ phone, seedConversation: false, configureSettings: withoutModel });
        const page = await openPage(account);
        await openStart(page);
        await startBlank(page, 'The Lamplighter');
        await add(page, FIRST);
        await typed(page, HALF);

        await reload(page);
        await openStart(page);
        await openStory(page, 'The Lamplighter');
        await expect(box(page)).toHaveValue(HALF);
        await expect(notice(page, 'typing')).toContainText('Restored what you were typing.');
        expect(await passages(page)).toEqual([FIRST]);
        expect(savedPassages(storyFolders(app)[0])).toEqual([FIRST]);

        await backToStories(page);
        await startBlank(page, 'Salt Weather');
        await expect(box(page)).toHaveValue('');
        await expect(notice(page, 'typing')).toHaveCount(0);

        // The app itself puts the last typed text back after a reload; it must not end up in the other story.
        await backToStories(page);
        await openStory(page, 'The Lamplighter');
        await expect(box(page)).toHaveValue(HALF);
        await reload(page);
        await openStart(page);
        await openStory(page, 'Salt Weather');
        await expect(box(page)).toHaveValue('');
        await expect(notice(page, 'typing')).toHaveCount(0);

        await backToStories(page);
        await openStory(page, 'The Lamplighter');
        await expect(box(page)).toHaveValue(HALF);
        await notice(page, 'typing').getByRole('button', { name: 'Discard' }).click();
        await expect(box(page)).toHaveValue('');
        await expect(notice(page, 'typing')).toHaveCount(0);

        await reload(page);
        await openStart(page);
        await openStory(page, 'The Lamplighter');
        expect(await passages(page)).toEqual([FIRST]);
        await expect(box(page)).toHaveValue('');
        await expect(notice(page, 'typing')).toHaveCount(0);
        expect(await heldDrafts(page)).toEqual([]);
    });
}

test('a save refused because the account changed keeps the text for the account it was written in', async ({ app }) => {
    const account = await app.account({ seedConversation: false, configureSettings: withoutModel });
    await account.post('/api/users/create', { handle: 'second-user', name: 'Second user', password: '', admin: false });
    await app.account({ handle: 'second-user', seedConversation: false, configureSettings: withoutModel });
    const signIn = async (handle) => {
        const response = await account.context.request.post(new URL('/api/users/login', app.url).href, { headers: account.headers, data: { handle, password: '' } });
        expect(response.ok(), await response.text()).toBe(true);
    };
    const page = await openPage(account);
    await openStart(page);
    await startBlank(page, 'The Lamplighter');
    await add(page, FIRST);
    const [folder] = storyFolders(app);

    // The second account has never opened the app, so its first visit brings the tour and an import question.
    const importQuestion = page.locator('dialog.popup[open]:has(.qig-dialog-title)');
    await page.addLocatorHandler(importQuestion, () => importQuestion.locator('.popup-button-cancel').click());
    // The page still belongs to the first account, so its own settings save can meet the second one's.
    const settingsQuestion = page.locator('dialog.popup[open]', { hasText: 'Settings changed on another device' });
    await page.addLocatorHandler(settingsQuestion, () => settingsQuestion.locator('.popup-button-cancel').click());
    const tour = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
    await page.addLocatorHandler(tour, () => tour.click());

    await signIn('second-user');
    await box(page).fill(SECOND);
    await page.locator('#sbstory-add').click();
    await expect(notice(page, 'save')).toContainText('Another account is signed in now');
    await expect(box(page)).toHaveValue(SECOND);
    expect(savedPassages(folder)).toEqual([FIRST]);
    expect(storyFolders(app, 'second-user')).toEqual([]);

    await reload(page);
    await openStart(page);
    await expect(page.locator('[data-sbstory-blank]')).toHaveCount(0);
    await startBlank(page, 'Elsewhere');
    await expect(box(page)).toHaveValue('');
    await expect(page.locator('[data-sbstory-notice]')).toHaveCount(0);

    await signIn('default-user');
    await reload(page);
    await openStart(page);
    await openStory(page, 'The Lamplighter');
    await expect(box(page)).toHaveValue(SECOND);
    await expect(notice(page, 'typing')).toContainText('Restored what you were typing.');
    await page.locator('#sbstory-add').click();
    await expect(page.locator('#sbstory-save')).toHaveText('Saved');
    expect(savedPassages(folder)).toEqual([FIRST, SECOND]);
    await expect.poll(() => heldDrafts(page)).toEqual([]);
});

test('a generated passage whose save failed can be put back after a reload', async ({ app }) => {
    const WRITTEN = ' The stairs answered with a creak.';
    const account = await app.account({ activeConnection: true, seedConversation: false });
    app.provider.mode.reply = { choices: [{ message: { content: WRITTEN } }] };
    const page = await openPage(account);
    await openStart(page);
    await startBlank(page, 'The Lamplighter');
    await add(page, FIRST);
    const [folder] = storyFolders(app);

    await page.locator('#sbstory-continue').click();
    await consentQuestion(page).locator('.popup-button-ok').click();
    await expect.poll(() => app.provider.calls.length).toBe(1);
    await idle(page);
    await expect(page.locator('#sbstory-save')).toHaveText('Saved');
    const before = savedPassages(folder);
    expect(before.join('')).toContain(WRITTEN.trim());

    app.provider.mode.reply = { choices: [{ message: { content: ' Then the bell rang twice.' } }] };
    // Let the pre-generation save succeed (Mewmory requires it) and fail only the reply's save.
    await page.route(SAVE, route => app.provider.calls.length < 2 ? route.continue() : route.abort('failed'));
    await page.locator('#sbstory-continue').click();
    await expect.poll(() => app.provider.calls.length).toBe(2);
    await expect(page.locator('#sbstory-save')).toHaveText('Not saved');
    await idle(page);
    expect(savedPassages(folder)).toEqual(before);

    await page.unroute(SAVE);
    await reload(page);
    await openStart(page);
    await openStory(page, 'The Lamplighter');
    expect(await passages(page)).toEqual(before);
    await expect(notice(page, 'passages')).toContainText(/You have 1 unsaved passage from \d/);
    expect(app.provider.calls).toHaveLength(2);
    await notice(page, 'passages').getByRole('button', { name: 'Put it back' }).click();
    await expect(notice(page, 'passages')).toHaveCount(0);
    await expect(page.locator('#sbstory-save')).toHaveText('Saved');
    await expect.poll(() => savedPassages(folder).join('')).toContain('Then the bell rang twice.');
    expect(savedPassages(folder)).toEqual(await passages(page));
    await expect.poll(() => heldDrafts(page)).toEqual([]);
});

test('a passage that was already added never comes back as unsaved text', async ({ app }) => {
    const account = await app.account({ seedConversation: false, configureSettings: withoutModel });
    const page = await openPage(account);
    const hostText = () => page.evaluate(() => localStorage.getItem('default-user_userInput'));
    await openStart(page);
    await startBlank(page, 'The Lamplighter');
    await add(page, FIRST);
    await expect.poll(hostText).toBe('');

    // Closed right after typing: the app keeps the newest text, not what it stored before.
    await box(page).fill(HALF);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
    expect(await hostText()).toBe(HALF);
    await box(page).fill('');
    await expect.poll(hostText).toBe('');

    // Crashed before the app stored anything: its older text is a passage by now.
    await page.evaluate((text) => localStorage.setItem('default-user_userInput', text), FIRST);
    await reload(page);
    await openStart(page);
    await openStory(page, 'The Lamplighter');
    await expect(box(page)).toHaveValue('');
    await expect(notice(page, 'typing')).toHaveCount(0);
    expect(await passages(page)).toEqual([FIRST]);
});
