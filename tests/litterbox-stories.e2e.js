/* global document, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { addInDetail, castInPage, openCast } from './story-cast-helpers.js';
import {
    add, backToStories, expectStoryOpen, openStart, openStory, passages, startBlank, storyFolders,
} from './story-standalone-helpers.js';

const SRC = '/scripts/extensions/third-party/Neconyan-Story-Mode/src';
const MEMORY = '/scripts/mewmory/index.js';
const ASK = 'dialog.popup[open]:has(.nn-litterbox-gone)';
const SURE = 'dialog.popup[open]:has(.nn-litterbox-danger)';
const SECRET_PASSAGE = 'The lantern behind the boathouse held a silver key.';
const SECRET_OFF_PERSON = 'Hidden Clerk';
const SECRET_IDEA = 'Private twist about the lighthouse keeper';

test.setTimeout(300000);

const accountRoot = app => path.join(app.dataRoot, 'default-user');
const openId = page => page.evaluate(() => window.SillyTavern.getContext().standaloneStory?.id ?? null);
const openTitle = page => page.evaluate(() => window.SillyTavern.getContext().standaloneStory?.title ?? null);
const openBook = page => page.evaluate(() => window.SillyTavern.getContext().chatMetadata?.world_info ?? '');
const enabledMemory = page => page.evaluate(async src => (await import(src)).mewmory.view?.enabled ?? null, MEMORY);
const folderOf = (app, id) => storyFolders(app).find(folder => folder.endsWith(id));
const sidewaysOverflow = page => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const reply = text => ({ choices: [{ message: { content: text }, finish_reason: 'stop' }] });

const row = (page, title) => page.locator('.sbstory-start-item', {
    has: page.locator('.sbstory-start-story-title').getByText(title, { exact: true }),
});

async function tool(page, title, name) {
    const button = row(page, title).getByRole('button', { name, exact: true });
    if (!await button.isVisible()) await row(page, title).locator('.sbstory-start-more').click();
    await button.click();
}

async function openReady(account) {
    const page = await account.open({ workspace: false });
    await page.addStyleTag({ content: '#nn-update-toast { display: none !important; }' });
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/litterbox-policy.js')).isLitterboxOn()), { timeout: 30000 }).toBe(true);
    return page;
}

async function openLitterboxScreen(page) {
    await page.evaluate(() => { void import('/scripts/litterbox/index.js').then(module => module.openLitterbox()); });
    const screen = page.locator('.nn-litterbox-dialog');
    await expect(screen).toBeVisible();
    return screen;
}

async function confirmForGood(page) {
    const sure = page.locator(SURE);
    await expect(sure).toBeVisible();
    await expect(async () => {
        if (await sure.count()) await sure.locator('.nn-litterbox-danger').click();
        await expect(sure).toHaveCount(0, { timeout: 1000 });
    }).toPass({ timeout: 15000 });
}

async function openMemory(page) {
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'mewmory'));
    const workspace = page.locator('#mewmory-workspace');
    await expect(workspace.getByLabel('Use Mewmory in this chat')).toBeVisible();
    return workspace;
}

async function recordMemory(app, page, passageWords, factText) {
    app.provider.mode.reply = body => {
        const { sources = [] } = JSON.parse(body.messages.at(-1).content);
        const source = sources.find(item => item.text?.includes(passageWords));
        const records = source ? [{ id: 'event:fact-0', kind: 'event', text: factText, refs: [{ id: source.id, revision: source.revision }] }] : [];
        return reply(JSON.stringify({ records, activeNpcIds: [], interviews: [] }));
    };
    const before = await page.evaluate(async src => {
        window.testMewmory = (await import(src)).mewmory;
        return window.testMewmory.view?.health?.processing?.id ?? null;
    }, MEMORY);
    await page.evaluate(async src => (await import(src)).processMewmory({ all: true }), MEMORY);
    await page.waitForFunction(id => {
        const { error, view } = window.testMewmory;
        const run = view?.health?.processing;
        return Boolean(error) || (run && run.id !== id && run.status !== 'running');
    }, before);
    expect(await page.evaluate(() => [window.testMewmory.error, window.testMewmory.view.health.processing.status])).toEqual(['', 'complete']);
    app.provider.mode.reply = null;
}

async function seedRichStory(app, page, title, bookName, { withMemories = true } = {}) {
    await openStart(page);
    await startBlank(page, title);
    await add(page, SECRET_PASSAGE);
    const id = await openId(page);

    // Save outline, settings, and linked lorebook.
    const saved = await page.evaluate(async ({ src, book }) => {
        const { updateStoryMeta } = await import(`${src}/api.js`);
        const ctx = window.SillyTavern.getContext();
        ctx.chatMetadata.world_info = book;
        return updateStoryMeta({ outline: [{ id: 'ch1', kind: 'chapter', title: 'Chapter One', anchor: 0 }], paper: 'espresso' });
    }, { src: SRC, book: bookName });
    expect(saved).toBe(true);
    await expect(page.locator('#sbstory-save')).toHaveText('Saved');

    // Add a cast person with private notes and mark them Off.
    await openCast(page);
    await addInDetail(page, { name: SECRET_OFF_PERSON, role: 'Clerk', privateNotes: 'Never shown in Litterbox' }, 'off');
    await expect.poll(async () => (await castInPage(page)).map(person => person.name)).toContain(SECRET_OFF_PERSON);

    // Add an unchosen idea.
    if (!await page.locator('#sbstory-tab-ideas').isVisible()) await page.locator('#sbstory-inspector-toggle').click();
    await page.locator('#sbstory-tab-ideas').click();
    await page.locator('[data-sbstory-idea-control="jot-any"]').fill(SECRET_IDEA);
    await page.locator('[data-sbstory-idea-control="jot-save-any"]').click();
    await expect(page.locator('.sbstory-ideas-status')).toHaveText('Kept in Open.');

    if (withMemories) {
        const workspace = await openMemory(page);
        await workspace.getByLabel('Use Mewmory in this chat').check();
        await expect.poll(() => enabledMemory(page)).toBe(true);
        await recordMemory(app, page, 'boathouse', 'Mara hid the silver key behind the boathouse.');
        await page.evaluate(() => window.NeconyanShell.closeMewmory());
    }

    return id;
}

for (const phone of [false, true]) {
    test(`deleting and restoring a blank story through the Litterbox ${phone ? 'on a phone' : 'on desktop'}`, async ({ app }) => {
        const account = await app.account({ phone, activeConnection: true, seedConversation: false });
        const { config } = await account.post('/api/mewmory/config/get');
        Object.assign(config, { autoUpdate: false, writerTokenizer: 'cl100k_base' });
        Object.assign(config.roles.extractor, { enabled: true, endpoint: app.provider.url, model: 'extractor', profileId: '' });
        await account.post('/api/mewmory/config/save', { config });

        const bookName = `Harbour Lore ${phone ? 'Phone' : 'Desktop'}`;
        await account.post('/api/worldinfo/edit', { name: bookName, data: { entries: {} } });

        const page = await openReady(account);
        const title = 'The Boathouse Key';
        const id = await seedRichStory(app, page, title, bookName, { withMemories: true });
        const folder = folderOf(app, id);
        expect(fs.existsSync(path.join(folder, 'mewmory.json'))).toBe(true);

        await backToStories(page);
        await tool(page, title, 'Delete');

        const ask = page.locator(ASK);
        await expect(ask).toBeVisible();
        await expect(ask).toContainText(`Move ${title} to the Litterbox?`);
        await expect(ask).toContainText('Its memories go to the Litterbox with it.');
        await expect(ask.locator('.popup-button-ok')).toHaveText('Move to Litterbox');
        await expect(ask.locator('.popup-button-cancel')).toHaveText('Keep');
        if (phone) {
            expect(await sidewaysOverflow(page)).toBeLessThanOrEqual(1);
            expect((await ask.locator('.popup-button-ok').boundingBox()).height).toBeGreaterThanOrEqual(44);
        }

        await ask.locator('.popup-button-ok').click();
        await expect(row(page, title)).toHaveCount(0);
        expect(fs.existsSync(folder)).toBe(false);
        await expect(page.locator('#toast-container')).toContainText(`${title} moved to the Litterbox.`);

        // Open Litterbox and confirm no private content leaks into the list.
        const screen = await openLitterboxScreen(page);
        const storiesFilter = screen.locator('[data-filter="stories"]');
        if (await storiesFilter.isVisible()) await storiesFilter.click();
        const itemRow = screen.locator('.nn-litterbox-row', { hasText: title });
        await expect(itemRow).toBeVisible();
        await expect(itemRow).toContainText('Blank story');
        const listText = await screen.innerText();
        expect(listText).not.toContain(SECRET_PASSAGE);
        expect(listText).not.toContain(SECRET_OFF_PERSON);
        expect(listText).not.toContain(SECRET_IDEA);
        const restoreButton = itemRow.getByRole('button', { name: `Restore ${title}`, exact: true });
        if (phone) {
            expect(await sidewaysOverflow(page)).toBeLessThanOrEqual(1);
            expect((await restoreButton.boundingBox()).height).toBeGreaterThanOrEqual(44);
        }

        // Restore through the real Litterbox Restore button, then open via the toast's Open button.
        await restoreButton.click();
        await expect(itemRow).toHaveCount(0);
        const openButton = page.locator('#toast-container').getByRole('button', { name: 'Open', exact: true });
        await expect(openButton).toBeVisible();
        await openButton.click();

        await expectStoryOpen(page);
        await expect.poll(() => openId(page)).toBe(id);
        await expect.poll(() => openTitle(page)).toBe(title);
        expect(await passages(page)).toEqual([SECRET_PASSAGE]);
        expect(await openBook(page)).toBe(bookName);
        expect((await castInPage(page)).map(person => person.name)).toContain(SECRET_OFF_PERSON);
        const ideas = await page.evaluate(async src => {
            const { loadIdeas, readIdeas } = await import(`${src}/ideas.js`);
            await loadIdeas();
            return readIdeas().items.map(item => item.text);
        }, SRC);
        expect(ideas).toContain(SECRET_IDEA);

        // Verify Mewmory memories came back and are readable in the panel.
        await openMemory(page);
        await expect.poll(() => enabledMemory(page)).toBe(true);
        const restoredRecords = await page.evaluate(async src => {
            const { mewmory } = await import(src);
            return (mewmory.view?.records ?? []).map(item => item.text);
        }, MEMORY);
        expect(restoredRecords).toContain('Mara hid the silver key behind the boathouse.');
        await page.evaluate(() => window.NeconyanShell.closeMewmory());
    });
}

test('undo toast, failed deletes, memory-check fallback, lorebook relink and delete for good', async ({ app }) => {
    const account = await app.account({ phone: false, activeConnection: true, seedConversation: false });
    const bookName = 'Lighthouse Atlas';
    await account.post('/api/worldinfo/edit', { name: bookName, data: { entries: {} } });

    const page = await openReady(account);
    const title = 'Storm Watch';
    const id = await seedRichStory(app, page, title, bookName, { withMemories: false });
    const folder = folderOf(app, id);
    await backToStories(page);

    // 1. Failed delete (server 500) leaves the story in place and tells the writer.
    const failOnce = route => route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ ok: false, error: 'Could not move to the Litterbox right now.' }),
    });
    await page.route('**/api/story-studio/manuscripts/delete', failOnce);
    await tool(page, title, 'Delete');
    await page.locator(ASK).locator('.popup-button-ok').click();
    await expect(page.locator('#toast-container')).toContainText('The story could not be deleted. Try again.');
    await expect(row(page, title)).toHaveCount(1);
    expect(fs.existsSync(folder)).toBe(true);
    await page.unroute('**/api/story-studio/manuscripts/delete', failOnce);

    // 1b. No room in the Litterbox (507) asks the writer and leaves the story untouched when they choose Keep.
    const noRoomOnce = route => route.fulfill({
        status: 507,
        contentType: 'application/json',
        body: JSON.stringify({ ok: false, code: 'LITTERBOX_NO_ROOM', error: 'There is not enough free space for a Litterbox copy.' }),
    });
    await page.route('**/api/story-studio/manuscripts/delete', noRoomOnce);
    await tool(page, title, 'Delete');
    await page.locator(ASK).locator('.popup-button-ok').click();
    const noRoomDialog = page.locator('dialog.popup[open]', { hasText: 'Litterbox' });
    await expect(noRoomDialog).toContainText('no room');
    await noRoomDialog.locator('.popup-button-cancel').click();
    await expect(row(page, title)).toHaveCount(1);
    expect(fs.existsSync(folder)).toBe(true);
    await page.unroute('**/api/story-studio/manuscripts/delete', noRoomOnce);

    // 2. When the memory check fails, the question warns truthfully; Undo toast brings the story right back to the open list.
    const failMemories = route => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
    await page.route('**/api/story-studio/manuscripts/memories', failMemories);
    await tool(page, title, 'Delete');
    const ask = page.locator(ASK);
    await expect(ask).toBeVisible();
    await expect(ask).toContainText('Any memories it has go to the Litterbox with it.');
    await ask.locator('.popup-button-ok').click();
    await expect(row(page, title)).toHaveCount(0);
    await page.unroute('**/api/story-studio/manuscripts/memories', failMemories);

    const undo = page.locator('#toast-container .nn-litterbox-toast-action', { hasText: 'Undo' });
    await expect(undo).toBeVisible();
    await undo.click();
    await expect(row(page, title)).toHaveCount(1);
    expect(fs.existsSync(folder)).toBe(true);

    // 3. Delete the lorebook to Litterbox via real UI, delete the story to Litterbox, restore the story, then restore the lorebook -> story relinks.
    await page.evaluate(async book => { await (await import('/scripts/world-info.js')).showWorldEditor(book); }, bookName);
    await page.evaluate(() => { document.getElementById('world_popup_delete').click(); });
    await page.locator(ASK).locator('.popup-button-ok').click();
    await expect(page.locator('#toast-container')).toContainText(`${bookName} moved to the Litterbox.`);

    await openStart(page);
    await tool(page, title, 'Delete');
    await page.locator(ASK).locator('.popup-button-ok').click();
    await expect(row(page, title)).toHaveCount(0);

    const screen = await openLitterboxScreen(page);
    await screen.locator('[data-filter="stories"]').click();
    await screen.locator('.nn-litterbox-row', { hasText: title }).getByRole('button', { name: `Restore ${title}`, exact: true }).click();
    const report = page.locator('dialog.popup[open]:not(.nn-litterbox-dialog)');
    await expect(report).toContainText(`The lorebook ${bookName} is still in the Litterbox.`);
    await report.locator('.popup-button-ok').click();

    await screen.locator('[data-filter="lorebooks"]').click();
    await screen.locator('.nn-litterbox-row', { hasText: bookName }).getByRole('button', { name: `Restore ${bookName}`, exact: true }).click();
    await expect(screen.locator('.nn-litterbox-row', { hasText: bookName })).toHaveCount(0);
    const close = screen.locator('.popup-button-ok');
    await expect(close).toHaveAccessibleName('Close');
    await close.click();

    await openStory(page, title);
    await expect.poll(() => openBook(page)).toBe(bookName);

    // 4. Delete for good skips the Litterbox completely.
    await backToStories(page);
    await tool(page, title, 'Delete');
    const askAgain = page.locator(ASK);
    await expect(askAgain).toBeVisible();
    await askAgain.locator('.nn-litterbox-gone').click();
    await confirmForGood(page);
    await expect(row(page, title)).toHaveCount(0);
    expect(fs.existsSync(folder)).toBe(false);
    const itemsDir = path.join(accountRoot(app), 'litterbox', 'items');
    const keptStories = fs.existsSync(itemsDir)
        ? fs.readdirSync(itemsDir).map(name => JSON.parse(fs.readFileSync(path.join(itemsDir, name, 'manifest.json'), 'utf8'))).filter(item => item.kind === 'story')
        : [];
    expect(keptStories).toHaveLength(0);
});
