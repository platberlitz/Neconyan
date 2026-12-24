/* global requestAnimationFrame, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { add, backToStories, consentQuestion, idle, openPage, openStart, openStory, ownedFiles, passages, reload, startBlank, storyFolders } from './story-standalone-helpers.js';

const SRC = '/scripts/extensions/third-party/Neconyan-Story-Mode/src';
const MEMORY = '/scripts/mewmory/index.js';
const TITLE = 'The Lamplighter';
const EYES = 'Mara has silver eyes and a lamp in her hand.';
const GIFT = 'Mara accepts the gift.';
/** Only a memory says this; no passage does. */
const REMEMBERED = 'placed it in her bag';

const reply = text => ({ choices: [{ message: { content: text }, finish_reason: 'stop' }] });
const shot = async (page, name, phone) => {
    if (process.env.STORY_MEWMORY_SCREENSHOT_DIR) {
        await page.screenshot({ path: path.join(process.env.STORY_MEWMORY_SCREENSHOT_DIR, `${name}-${phone ? 'phone' : 'desktop'}.png`) });
    }
};

async function writer(app, { phone = false, ...changes } = {}) {
    const account = await app.account({ phone, activeConnection: true, seedConversation: false });
    const { config } = await account.post('/api/mewmory/config/get');
    Object.assign(config, { autoUpdate: false, writerTokenizer: 'cl100k_base', ...changes });
    Object.assign(config.roles.extractor, { enabled: true, endpoint: app.provider.url, model: 'extractor', profileId: '' });
    await account.post('/api/mewmory/config/save', { config });
    return { account, page: await openPage(account) };
}

const openId = page => page.evaluate(() => window.SillyTavern.getContext().standaloneStory?.id ?? null);
const openTitle = page => page.evaluate(() => window.SillyTavern.getContext().standaloneStory?.title ?? null);
const enabled = page => page.evaluate(async src => (await import(src)).mewmory.view?.enabled ?? null, MEMORY);
const folderOf = (app, id) => storyFolders(app).find(folder => folder.endsWith(id));
const records = folder => JSON.parse(fs.readFileSync(path.join(folder, 'mewmory.json'), 'utf8')).records.map(record => [record.text, record.appearance].filter(Boolean).join(' '));

async function openMemory(page) {
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'mewmory'));
    const workspace = page.locator('#mewmory-workspace');
    await expect(workspace.getByLabel('Use Mewmory in this chat')).toBeVisible();
    return workspace;
}

const closeMemory = page => page.evaluate(() => window.NeconyanShell.closeMewmory());

/** Runs what starts a reading and waits until the page shows how that reading ended, or why it never began. */
async function readBy(page, start) {
    const before = await page.evaluate(async src => {
        window.testMewmory = (await import(src)).mewmory;
        return window.testMewmory.view?.health?.processing?.id ?? null;
    }, MEMORY);
    await start();
    await page.waitForFunction(id => {
        const { error, view } = window.testMewmory;
        const run = view?.health?.processing;
        return Boolean(error) || (run && run.id !== id && run.status !== 'running');
    }, before);
    expect(await page.evaluate(() => [window.testMewmory.error, window.testMewmory.view.health.processing.status])).toEqual(['', 'complete']);
}

/** Reads the story into memory. `extract` answers for the recording model; without it the provider knows Mara's passages. */
async function record(app, page, body = { all: true }, extract = null) {
    app.provider.mode.reply = extract;
    await readBy(page, () => page.evaluate(async ([src, options]) => (await import(src)).processMewmory(options), [MEMORY, body]));
    app.provider.mode.reply = null;
}

/** Remembers one thing about the clock, in words no passage uses. */
const CLOCK = 'It stopped at a quarter to nine.';
/** Answers for the recording model: each fact is drawn from the passage that holds its words. */
const remember = facts => body => {
    const { sources = [] } = JSON.parse(body.messages.at(-1).content);
    const records = Object.entries(facts).flatMap(([words, text], index) => {
        const source = sources.find(item => item.text?.includes(words));
        return source ? [{ id: `event:fact-${index}`, kind: 'event', text, refs: [{ id: source.id, revision: source.revision }] }] : [];
    });
    return reply(JSON.stringify({ records, activeNpcIds: [], interviews: [] }));
};
const rememberClock = remember({ 'The clock stops.': CLOCK });

/** Presses Continue, or `press`, and gives back what the writing model was sent. */
async function continueStory(app, page, text, press = () => page.locator('#sbstory-continue').click()) {
    const before = app.provider.calls.length;
    app.provider.mode.reply = reply(text);
    await press();
    const allow = consentQuestion(page).locator('.popup-button-ok');
    await expect.poll(async () => app.provider.calls.length > before || await allow.isVisible()).toBe(true);
    if (await allow.isVisible()) await allow.click();
    await expect.poll(async () => (await passages(page)).at(-1)).toContain(text);
    await idle(page);
    app.provider.mode.reply = null;
    return app.provider.calls.slice(before).map(call => JSON.stringify(call.body)).join('\n');
}

const row = (page, title) => page.locator('.sbstory-start-item', { has: page.locator('.sbstory-start-story-title').getByText(title, { exact: true }) });

async function tool(page, title, name) {
    const button = row(page, title).getByRole('button', { name, exact: true });
    if (!await button.isVisible()) await row(page, title).locator('.sbstory-start-more').click();
    await button.click();
}

async function branchFrom(page, mesId, phone) {
    const passage = page.locator(`#chat .mes[mesid="${mesId}"]`);
    await (phone ? passage.locator('.mes_text').tap() : passage.locator('.mes_text').hover());
    const press = async target => {
        if (phone) return target.tap();
        await target.focus();
        await page.keyboard.press('Enter');
    };
    await press(passage.locator('.sbstory-passage-more'));
    const item = page.locator('.sbstory-passage-menu-item', { hasText: 'Branch timeline from here' });
    await expect(item).toBeVisible();
    await press(item);
}

test.setTimeout(300_000);

for (const phone of [true, false]) {
    test(`a writer turns Mewmory on in a blank story, and its memories follow the story (${phone ? 'phone' : 'desktop'})`, async ({ app }) => {
        const { page } = await writer(app, { phone });
        await openStart(page);
        await startBlank(page, TITLE);
        await add(page, EYES);
        await add(page, GIFT);
        const id = await openId(page);

        const workspace = await openMemory(page);
        await expect(workspace.locator('.mewmory-scope')).toHaveText(TITLE);
        await expect(workspace.getByLabel('Use Mewmory in this chat')).not.toBeChecked();
        const privacy = workspace.locator('.mewmory-story-privacy');
        await expect(privacy).toContainText('People switched Off and Private notes are never read.');
        await expect(privacy).toContainText('Switching a person Off does not remove what the story itself says about them.');
        await expect(privacy).toContainText('Older passages Mewmory has already read are left out of the prompt');
        await workspace.getByLabel('Use Mewmory in this chat').check();
        await expect.poll(() => enabled(page)).toBe(true);
        await shot(page, 'panel-on', phone);

        app.provider.mode.reply = null;
        await readBy(page, () => workspace.getByRole('button', { name: 'Update now', exact: true }).click());
        expect(records(folderOf(app, id)).join('\n')).toContain('Mara accepted the gift');
        await workspace.getByRole('tab', { name: 'Archive' }).click();
        await expect(workspace.locator('.mewmory-record').first()).toBeVisible();
        await expect(workspace.locator('option[value="share"]')).toHaveCount(0);
        await shot(page, 'panel-archive', phone);
        for (const name of ['Story', 'Settings']) {
            await workspace.getByRole('tab', { name, exact: true }).click();
            await expect(workspace.locator('#mewmory-shared, #mewmory-settings-continue')).toHaveCount(0);
        }
        expect(fs.existsSync(path.join(app.dataRoot, 'default-user', 'mewmory', 'stories'))
            ? fs.readdirSync(path.join(app.dataRoot, 'default-user', 'mewmory', 'stories')) : []).toEqual([]);
        await closeMemory(page);

        const sent = await continueStory(app, page, 'She struck a match.');
        expect(sent).toContain(REMEMBERED);

        await branchFrom(page, 0, phone);
        await expect.poll(() => openTitle(page)).toBe(`${TITLE} - branch`);
        const branch = records(folderOf(app, await openId(page))).join('\n');
        expect(branch).toContain('Mara');
        expect(branch).not.toContain('accepted the gift');

        await backToStories(page);
        await tool(page, TITLE, 'Duplicate');
        await expect(row(page, `${TITLE} copy`)).toBeVisible();
        const copy = storyFolders(app).find(folder => JSON.parse(fs.readFileSync(path.join(folder, 'meta.json'), 'utf8')).title === `${TITLE} copy`);
        expect(records(copy).join('\n')).toContain('Mara accepted the gift');

        await expect.poll(() => page.evaluate(async () => (await import('/scripts/litterbox-policy.js')).isLitterboxOn()), { timeout: 30000 }).toBe(true);
        await tool(page, `${TITLE} copy`, 'Delete');
        const question = page.locator('dialog.popup[open]');
        await expect(question).toContainText('Its memories go to the Litterbox with it.');
        await shot(page, 'delete-question', phone);
        await question.locator('.popup-button-ok').click();
        await expect(row(page, `${TITLE} copy`)).toHaveCount(0);
        expect(fs.existsSync(copy)).toBe(false);
        expect(records(folderOf(app, id)).join('\n')).toContain('Mara accepted the gift');
    });
}

test('the Librarian shows what Mewmory remembers in a blank story', async ({ app }) => {
    const { page } = await writer(app);
    await openStart(page);
    await startBlank(page, TITLE);
    await add(page, EYES);
    const workspace = await openMemory(page);
    await workspace.getByLabel('Use Mewmory in this chat').check();
    await expect.poll(() => enabled(page)).toBe(true);
    await record(app, page);
    await closeMemory(page);
    if (!await page.locator('#sbstory-tab-librarian').isVisible()) await page.locator('#sbstory-inspector-toggle').click();
    await page.locator('#sbstory-tab-librarian').click();
    await page.locator('.sbstory-librarian-tab[data-tab="memory"]').click();
    const section = page.locator('.sbstory-memory');
    await expect(section).toContainText('Mara');
    await expect(section).not.toContainText('needs a story with a character');
    await section.scrollIntoViewIfNeeded();
    await shot(page, 'librarian-memory', false);
});

test('Mewmory for new chats turns on in a new blank story, and never in one that was there', async ({ app }) => {
    const { account, page } = await writer(app);
    await openStart(page);
    await startBlank(page, 'Before');
    await add(page, EYES);
    await backToStories(page);
    const { config } = await account.post('/api/mewmory/config/get');
    await account.post('/api/mewmory/config/save', { config: { ...config, enableNewChats: true } });
    await reload(page);
    await openStart(page);
    await startBlank(page, 'After');
    await expect.poll(() => enabled(page)).toBe(true);
    await add(page, GIFT);
    await backToStories(page);
    await openStory(page, 'Before');
    await expect.poll(() => enabled(page)).toBe(false);
});

test('a passage leaves the prompt only when a memory or a summary stands in for it', async ({ app }) => {
    const { page } = await writer(app, { excludeHistory: true, historyMode: 'messages', recentMessages: 1, historyBatchMessages: 1 });
    await openStart(page);
    await startBlank(page, TITLE);
    const files = ownedFiles(app);
    const told = ['The rain begins.', 'The clock stops.', 'The street is dark.', 'A tram goes by.'];
    for (const text of told) await add(page, text);
    const unread = await continueStory(app, page, 'A dog barked.');
    for (const text of told) expect(unread).toContain(text);

    const workspace = await openMemory(page);
    await workspace.getByLabel('Use Mewmory in this chat').check();
    await expect.poll(() => enabled(page)).toBe(true);
    await closeMemory(page);
    const waiting = await continueStory(app, page, 'The dog went quiet.');
    expect(waiting, 'on, and nothing read yet').toContain('The clock stops.');

    await record(app, page, { all: true, checkpoint: true }, rememberClock);
    const read = await continueStory(app, page, 'A door closed.');
    expect(read).toContain(CLOCK);
    expect(read).not.toContain('The clock stops.');
    expect(read).toContain('The dog went quiet.');

    // Continue lengthened the last passage, so what was read together with it waits for a new reading.
    const changed = await continueStory(app, page, 'The wind rose.');
    for (const text of told) expect(changed, 'until then the passages themselves are sent').toContain(text);

    // A summarised chapter goes out as its summary, with or without memories of it.
    app.provider.mode.reply = reply('It rained on the old town.');
    await page.evaluate(async src => {
        const api = await import(`${src}/api.js`);
        const compaction = await import(`${src}/compaction.js`);
        await api.updateStoryMeta({ outline: [
            { id: 'one', kind: 'chapter', title: 'One', anchor: 0 },
            { id: 'two', kind: 'chapter', title: 'Two', anchor: 3 },
        ] });
        await compaction.summarizeChapter('one');
    }, SRC);
    const summarised = await continueStory(app, page, 'The lamp went out.');
    expect(summarised).toContain('It rained on the old town.');
    expect(summarised).not.toContain('The clock stops.');

    // Its passages can still be read, and then the summary and the memory are both sent.
    await record(app, page, { all: true, checkpoint: true }, rememberClock);
    const both = await continueStory(app, page, 'A bell rang.');
    expect(both).toContain('It rained on the old town.');
    expect(both).toContain(CLOCK);
    expect(both).not.toContain('The clock stops.');
    expect(ownedFiles(app), 'no card, chat or shared memory was made').toEqual(files);
});

test('Directions and Retry send what Mewmory remembers, and Retry nothing from the text it replaces', async ({ app }) => {
    const { page } = await writer(app);
    await openStart(page);
    await startBlank(page, TITLE);
    for (const text of ['The rain begins.', 'The clock stops.', 'The street is dark.']) await add(page, text);
    const workspace = await openMemory(page);
    await workspace.getByLabel('Use Mewmory in this chat').check();
    await expect.poll(() => enabled(page)).toBe(true);
    await closeMemory(page);
    // Recall looks for shared words; the hour is in no passage.
    const HOUR = 'The clock stopped at a quarter to nine.';
    await record(app, page, { all: true }, remember({ 'The clock stops.': HOUR }));

    app.provider.mode.reply = reply(JSON.stringify([{ title: 'Up the stairs', description: 'She climbs.', instruction: 'She climbs the stairs.', pacing: 'steady' }]));
    await page.locator('#sbstory-more-button').click();
    await page.locator('#sbstory-studio-menu button', { hasText: 'Clarify & Brief' }).click();
    await page.locator('#sbstory-prewrite-tray [aria-controls="sbstory-prewrite-directions"]').click();
    await page.locator('.sbstory-directions-suggest').click();
    const allow = consentQuestion(page).locator('.popup-button-ok');
    const card = page.locator('.sbstory-direction-card', { hasText: 'Up the stairs' });
    await expect(allow.or(card).first()).toBeVisible();
    if (await allow.isVisible()) await allow.click();
    await expect(card).toBeVisible();
    const directed = await continueStory(app, page, 'She looked back once.', () => card.locator('.sbstory-direction-write').click());
    expect(directed).toContain('She climbs the stairs.');
    expect(directed).toContain(HOUR);

    // One memory comes from an earlier passage, the other only from the words Retry is about to replace.
    const REPLACED = 'She looked back because someone was following her.';
    await record(app, page, { all: true }, remember({ 'The clock stops.': HOUR, 'She looked back once.': REPLACED }));
    expect(records(folderOf(app, await openId(page)))).toEqual(expect.arrayContaining([HOUR, REPLACED]));
    const retried = await continueStory(app, page, 'She never looked back.', () => page.locator('#sbstory-retry').click());
    expect(retried).toContain('The street is dark.');
    expect(retried).toContain(HOUR);
    expect(retried).not.toContain('She looked back once.');
    expect(retried).not.toContain(REPLACED);
    expect((await passages(page)).at(-1)).not.toContain('She looked back once.');
});

test('one press on the switch is enough, and a refused update keeps its message until one works', async ({ app }) => {
    const { page } = await writer(app);
    await openStart(page);
    await startBlank(page, TITLE);
    await add(page, EYES);
    await openMemory(page);
    await closeMemory(page);
    await add(page, GIFT);

    // The server has already taken in the new passage, and the panel does not know yet.
    const late = Promise.withResolvers();
    const held = Promise.withResolvers();
    const inspect = async route => {
        const response = await route.fetch();
        held.resolve();
        await late.promise;
        await route.fulfill({ response });
    };
    await page.route('**/api/mewmory/inspect', inspect);
    const workspace = await openMemory(page);
    await held.promise;
    const toggle = workspace.getByLabel('Use Mewmory in this chat');
    await expect(toggle).toBeEnabled();
    const answered = page.waitForResponse('**/api/mewmory/enabled');
    await toggle.click();
    await answered;
    late.resolve();
    await page.unroute('**/api/mewmory/inspect', inspect);
    await expect.poll(() => enabled(page)).toBe(true);
    await expect(toggle).toBeChecked();

    const refuse = route => route.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ error: 'Mewmory is busy updating other chats. Try again in a moment.' }) });
    await page.route('**/api/mewmory/process', refuse);
    const update = workspace.getByRole('button', { name: 'Update now', exact: true });
    const status = workspace.locator('.mewmory-status');
    await update.click();
    await expect(status).toContainText('Mewmory is busy updating other chats.');
    // The panel reads the story again by itself shortly after every press.
    await (await page.waitForResponse('**/api/mewmory/inspect')).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(status).toContainText('Mewmory is busy updating other chats.');
    await page.unroute('**/api/mewmory/process', refuse);
    app.provider.mode.reply = null;
    await update.click();
    await expect(status).not.toContainText('Mewmory is busy');
    await expect(workspace.locator('.mewmory-overview')).toContainText('2 of 2 messages');
});

test('the delete question warns about memories when it cannot find out whether there are any', async ({ app }) => {
    const { page } = await writer(app);
    await openStart(page);
    await startBlank(page, TITLE);
    await add(page, EYES);
    const folder = folderOf(app, await openId(page));
    await backToStories(page);
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/litterbox-policy.js')).isLitterboxOn()), { timeout: 30000 }).toBe(true);
    await page.route('**/api/story-studio/manuscripts/memories', route => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
    await tool(page, TITLE, 'Delete');
    const question = page.locator('dialog.popup[open]');
    await expect(question).toContainText('Any memories it has go to the Litterbox with it.');
    await question.locator('.popup-button-ok').click();
    await expect(row(page, TITLE)).toHaveCount(0);
    expect(fs.existsSync(folder)).toBe(false);
});
