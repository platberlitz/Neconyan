/* global window */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    add, backToStories, FIRST, notice, openPage, openStart, passages, savedPassages, SECOND, startBlank, storyFolders, withoutModel, openStory, reload, tabTo,
} from './story-standalone-helpers.js';

test.setTimeout(240000);

const SAVE = '**/api/story-studio/manuscripts/save';
const box = (page) => page.locator('#send_textarea');
const status = (page) => page.locator('#sbstory-save');

/** The notice is as wide as the dock and its words never run under its buttons or out of the box. */
async function expectReadableNotice(page) {
    const boxes = await page.evaluate(() => ['#sbstory-bar', '#sbstory-notices .sbstory-notice', '#sbstory-notices .sbstory-notice-text', '#sbstory-notices .sbstory-notice-actions'].map((query) => {
        const { left, right, top, bottom } = window.document.querySelector(query).getBoundingClientRect();
        return { left, right, top, bottom };
    }));
    const [bar, row, text, actions] = boxes;
    expect(Math.abs(row.right - bar.right)).toBeLessThanOrEqual(1);
    expect(text.right <= actions.left || text.bottom <= actions.top, JSON.stringify(boxes)).toBe(true);
    expect(await page.locator('#sbstory-notices .sbstory-notice-text').evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
}

async function failOnce(page, handler) {
    await page.route(SAVE, handler, { times: 1 });
}

for (const phone of [false, true]) {
    test(`Saved is only said once the server has the whole story ${phone ? 'on a phone' : 'on desktop'}`, async ({ app }) => {
        const account = await app.account({ phone, seedConversation: false, configureSettings: withoutModel });
        const page = await openPage(account);
        await openStart(page);
        await startBlank(page, 'The Lamplighter');
        await add(page, FIRST);
        const [folder] = storyFolders(app);

        const failures = {
            'the request never arrives': route => route.abort('failed'),
            'the server fails': route => route.fulfill({ status: 500, contentType: 'application/json', body: '{"ok":false,"error":"Disk trouble."}' }),
            'the answer is for a shorter file': async (route) => {
                const response = await route.fetch();
                const answer = await response.json();
                answer.story.bytes -= 1;
                await route.fulfill({ response, json: answer });
            },
        };
        const expected = [FIRST];
        for (const [name, handler] of Object.entries(failures)) {
            const text = `Then ${name}, and she waited.`;
            await failOnce(page, handler);
            await box(page).fill(text);
            await page.locator('#sbstory-add').click();
            await expect(status(page), name).toHaveText('Not saved');
            await expect(notice(page, 'save'), name).toContainText('Your text is still here');
            await expectReadableNotice(page);
            await expect(box(page), name).toHaveValue(text);
            expect(await passages(page), name).toEqual(expected);

            await notice(page, 'save').getByRole('button', { name: 'Try again' }).click();
            expected.push(text);
            await expect(status(page), name).toHaveText('Saved');
            await expect(notice(page, 'save'), name).toHaveCount(0);
            await expect(box(page), name).toHaveValue('');
            expect(await passages(page), name).toEqual(expected);
            expect(savedPassages(folder), name).toEqual(expected);
        }

        await failOnce(page, route => route.fulfill({ status: 413, contentType: 'application/json', body: JSON.stringify({ ok: false, code: 'STORY_TOO_LARGE', error: 'Too large.' }) }));
        await box(page).fill(SECOND);
        await page.locator('#sbstory-add').click();
        await expect(notice(page, 'save')).toContainText('This story is at its size limit. Export it, then carry on in a new story.');
        await expect(box(page)).toHaveValue(SECOND);
        const download = page.waitForEvent('download');
        await notice(page, 'save').getByRole('button', { name: 'Download a copy' }).click();
        const copy = fs.readFileSync(await (await download).path(), 'utf8');
        for (const text of [...expected, SECOND]) expect(copy).toContain(text);
        expect(savedPassages(folder)).toEqual(expected);
    });
}

test('a stale second tab cannot overwrite the story, and its text survives the reload', async ({ app }) => {
    const account = await app.account({ seedConversation: false, configureSettings: withoutModel });
    const first = await openPage(account);
    await openStart(first);
    await startBlank(first, 'The Lamplighter');
    await add(first, FIRST);
    const id = await first.evaluate(() => window.SillyTavern.getContext().chatId);
    const [folder] = storyFolders(app);

    const second = await openPage(account);
    await openStart(second);
    await second.locator(`[data-sbstory-blank="${id}"]`).click();
    await expect.poll(() => passages(second)).toEqual([FIRST]);
    await add(first, 'Written in the first tab.');

    await box(second).fill('Written in the second tab.');
    await second.locator('#sbstory-add').click();
    await expect(status(second)).toHaveText('Not saved');
    await expect(notice(second, 'save')).toContainText('This story changed on another device. Reload it before you carry on - your unsaved text is still in the box.');
    expect(savedPassages(folder)).toEqual([FIRST, 'Written in the first tab.']);

    await notice(second, 'save').getByRole('button', { name: 'Reload' }).click();
    await expect.poll(() => passages(second)).toEqual([FIRST, 'Written in the first tab.']);
    await expect(box(second)).toHaveValue('Written in the second tab.');
    await second.locator('#sbstory-add').click();
    await expect(status(second)).toHaveText('Saved');
    expect(savedPassages(folder)).toEqual([FIRST, 'Written in the first tab.', 'Written in the second tab.']);
});

test('a damaged story opens read-only from its previous copy and can carry on as a copy', async ({ app }) => {
    const account = await app.account({ seedConversation: false, configureSettings: withoutModel });
    const page = await openPage(account);
    await openStart(page);
    await startBlank(page, 'The Lamplighter');
    await add(page, FIRST);
    await add(page, SECOND);
    await backToStories(page);
    const [folder] = storyFolders(app);
    const file = path.join(folder, 'manuscript.jsonl');
    const broken = fs.readFileSync(file, 'utf8').slice(0, 90);
    fs.writeFileSync(file, broken);

    await page.locator('[data-sbstory-blank]').click();
    await expect.poll(() => passages(page)).toEqual([FIRST]);
    await expect(status(page)).toHaveText('Read-only');
    await expect(notice(page, 'save')).toContainText('You\'re reading the copy from before its last save');
    await box(page).fill('Not into the damaged one.');
    await page.locator('#sbstory-add').click();
    await expect(box(page)).toHaveValue('Not into the damaged one.');
    expect(await passages(page)).toEqual([FIRST]);
    expect(fs.readFileSync(file, 'utf8')).toBe(broken);

    await notice(page, 'save').getByRole('button', { name: 'Make a copy to carry on' }).click();
    await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().standaloneStory?.title)).toBe('The Lamplighter copy');
    await expect(status(page)).toHaveText('Saved');
    await add(page, 'Into the copy.');
    const copy = storyFolders(app).find(item => item !== folder);
    expect(savedPassages(copy)).toEqual([FIRST, 'Into the copy.']);
    expect(fs.readFileSync(file, 'utf8')).toBe(broken);
});

test('Japanese and emoji are counted in the same bytes here, on the server and on disk', async ({ app }) => {
    const account = await app.account({ seedConversation: false, configureSettings: withoutModel });
    const page = await openPage(account);
    await openStart(page);
    await startBlank(page, '灯台守 🕯️');
    const text = '灯台の灯りは三晩も消えたままだった。👩‍👩‍👧‍👦 マーラは階段を上った 🕯️';
    const [response] = await Promise.all([
        page.waitForResponse(answer => answer.url().includes('/manuscripts/save') && Boolean(answer.request().postData()?.includes('灯台の灯り'))),
        add(page, text),
    ]);
    const sent = response.request().postDataJSON().chat.map(line => JSON.stringify(line)).join('\n');
    const bytes = Buffer.byteLength(sent);
    expect(bytes).toBeGreaterThan(sent.length);
    expect((await response.json()).story.bytes).toBe(bytes);
    const [folder] = storyFolders(app);
    expect(fs.statSync(path.join(folder, 'manuscript.jsonl')).size).toBe(bytes);
    expect(savedPassages(folder)).toEqual([text]);
    const words = await page.locator('#sbstory-words').textContent();

    await reload(page);
    await openStart(page);
    await openStory(page, '灯台守 🕯️');
    expect(await passages(page)).toEqual([text]);
    await expect(page.locator('#sbstory-words')).toHaveText(words);

    // The one place a size is shown: a limit just above this story's bytes makes the warning speak.
    let used = null;
    await page.route(SAVE, async (route) => {
        const answer = await route.fetch();
        const body = await answer.json();
        body.story.limit = Math.ceil(body.story.bytes / 0.85);
        used = Math.floor((body.story.bytes / body.story.limit) * 100);
        await route.fulfill({ response: answer, json: body });
    }, { times: 1 });
    await add(page, '次の朝、海は静かだった 🌊');
    await expect(notice(page, 'size')).toContainText(`This story has used ${used}% of its size limit.`);
    expect(used).toBeGreaterThanOrEqual(84);
    expect(fs.statSync(path.join(folder, 'manuscript.jsonl')).size).toBeGreaterThan(bytes);
});

test('Add and the notices work from the keyboard, and focus is never dropped', async ({ app }) => {
    const account = await app.account({ seedConversation: false, configureSettings: withoutModel });
    const page = await openPage(account);
    await openStart(page);
    await startBlank(page, 'The Lamplighter');
    const addButton = page.locator('#sbstory-add');

    for (const [text, key] of [[FIRST, 'Enter'], [SECOND, 'Space']]) {
        await box(page).focus();
        await page.keyboard.type(text);
        await tabTo(page, addButton);
        await page.keyboard.press(key);
        await expect(box(page)).toHaveValue('');
        await expect(box(page)).toBeFocused();
        await expect(status(page)).toHaveText('Saved');
    }
    expect(await passages(page)).toEqual([FIRST, SECOND]);

    // Refused: the words stay, and so does the place on the page. The notice comes before the dock.
    await page.route(SAVE, route => route.abort(), { times: 1 });
    await page.keyboard.type('She went up anyway.');
    await tabTo(page, addButton);
    await page.keyboard.press('Enter');
    await expect(status(page)).toHaveText('Not saved');
    await expect(box(page)).toBeFocused();
    const retry = notice(page, 'save').getByRole('button', { name: 'Try again' });
    const copy = notice(page, 'save').getByRole('button', { name: 'Download a copy' });
    await tabTo(page, retry);
    await tabTo(page, copy);
    const download = page.waitForEvent('download');
    await page.keyboard.press('Enter');
    await download;
    await expect(copy).toBeFocused();
    await tabTo(page, addButton);
    await box(page).focus();
    await tabTo(page, retry);
    await page.keyboard.press('Space');
    await expect(status(page)).toHaveText('Saved');
    await expect(notice(page, 'save')).toHaveCount(0);
    await expect(box(page)).toBeFocused();
    expect(await passages(page)).toEqual([FIRST, SECOND, 'She went up anyway.']);

    await page.keyboard.type('Half a line');
    await reload(page);
    await openStart(page);
    await openStory(page, 'The Lamplighter');
    await expect(notice(page, 'typing')).toContainText('Restored what you were typing.');
    await box(page).focus();
    await tabTo(page, notice(page, 'typing').getByRole('button', { name: 'Discard' }));
    await page.keyboard.press('Enter');
    await expect(notice(page, 'typing')).toHaveCount(0);
    await expect(box(page)).toHaveValue('');
    await expect(box(page)).toBeFocused();
});
