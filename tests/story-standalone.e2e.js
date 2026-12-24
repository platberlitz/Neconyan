/* global window */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    FIRST, SECOND, add, backToStories, consentQuestion, expectStoryOpen, idle, openPage, openStart, openStory, ownedFiles, passages,
    reload, savedPassages, startBlank, storyFolders, withoutModel,
} from './story-standalone-helpers.js';

test.setTimeout(180000);

for (const phone of [false, true]) {
    test(`a blank story is written, saved and resumed with no character and no model ${phone ? 'on a phone' : 'on desktop'}`, async ({ app }) => {
        const account = await app.account({ phone, seedConversation: false, configureSettings: withoutModel });
        const page = await openPage(account);
        const before = ownedFiles(app);
        await openStart(page);
        await expect(page.locator('#sbstory-start-blank')).toBeVisible();
        await startBlank(page, 'The Lamplighter');
        await expect(page.locator('#sbstory-empty-page')).toHaveText('Your first line goes here.');
        await expect(page.locator('#send_form')).toHaveClass(/no-connection/);
        await expect(page.locator('#sbstory-continue')).toBeHidden();
        await expect(page.locator('#sbstory-add')).toBeDisabled();
        await add(page, FIRST);
        await add(page, SECOND);
        expect(await passages(page)).toEqual([FIRST, SECOND]);
        await expect(page.locator('#sbstory-empty-page')).toHaveCount(0);
        if (!phone) await expect(page.getByText('18 words in the prompt', { exact: true })).toBeVisible();

        expect(await page.evaluate(async () => {
            const { updateStoryMeta } = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/api.js');
            return updateStoryMeta({ outline: [{ id: 'harbour', kind: 'chapter', title: 'The Harbour', anchor: 0 }], paper: 'espresso' });
        })).toBe(true);
        await expect(page.locator('#sbstory-save')).toHaveText('Saved');

        await reload(page);
        await openStart(page);
        const story = page.locator('[data-sbstory-blank]');
        await expect(story).toHaveCount(1);
        await expect(story).toContainText('The Lamplighter');
        await expect(story).toContainText('18 words');
        await story.click();
        await expectStoryOpen(page);
        expect(await passages(page)).toEqual([FIRST, SECOND]);
        await expect(page.locator('#sbstory-words')).toContainText('18');
        await expect(page.locator('body')).toHaveAttribute('data-sbstory-paper', 'espresso');
        const { outline, paper } = await page.evaluate(async () => (await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/api.js')).getStoryMeta());
        expect(outline).toMatchObject([{ kind: 'chapter', title: 'The Harbour', anchor: 0 }]);
        expect(paper).toBe('espresso');

        expect(ownedFiles(app)).toEqual(before);
        expect(app.provider.calls).toEqual([]);
    });
}

test('Continue asks before the first request, then streams, saves, retries, undoes and redoes', async ({ app }) => {
    const account = await app.account({ activeConnection: true, seedConversation: false, configureSettings: (saved) => { saved.oai_settings.stream_openai = true; } });
    const page = await openPage(account);
    const before = ownedFiles(app);
    await openStart(page);
    await startBlank(page, 'The Lamplighter');
    await page.locator('#send_textarea').fill(FIRST);
    await page.locator('#sbstory-add').click();
    await expect(page.locator('#sbstory-save')).toHaveText('Saved');

    const question = consentQuestion(page);
    await page.locator('#sbstory-continue').click();
    await expect(question).toBeVisible();
    await expect(question).toContainText('Durable fixture');
    await question.locator('.popup-button-cancel').click();
    await expect(question).toHaveCount(0);
    expect(app.provider.calls).toEqual([]);
    expect(await passages(page)).toEqual([FIRST]);

    app.provider.mode.streamReply = { first: 'The door ', rest: 'was already open.' };
    await page.locator('#sbstory-continue').click();
    await question.locator('.popup-button-ok').click();
    await expect(page.locator('#chat .mes_text').last()).toContainText('The door');
    app.provider.mode.finishStream();
    await expect(page.locator('#chat .mes_text').last()).toContainText('was already open.');
    await expect(page.locator('#sbstory-save')).toHaveText('Saved');
    await idle(page);

    expect(app.provider.calls).toHaveLength(1);
    const sent = JSON.stringify(app.provider.calls[0].body);
    expect(sent).toContain(FIRST);
    expect(sent).not.toMatch(/Assistant's|Durable Nova|SillyTavern System/);
    expect(ownedFiles(app)).toEqual(before);

    const CONTINUED = 'The door was already open.';
    expect((await passages(page)).join(' ')).toContain(CONTINUED);
    const continued = await passages(page);
    await page.locator('#sbstory-undo').click();
    await expect.poll(() => passages(page)).toEqual([FIRST]);
    await page.locator('#sbstory-redo').click();
    await expect.poll(() => passages(page)).toEqual(continued);
    app.provider.mode.reply = { choices: [{ message: { content: ' A bell rang below.' } }] };
    await page.locator('#sbstory-retry').click();
    await expect(page.locator('#chat .mes_text').last()).toContainText('A bell rang below.');
    await idle(page);
    await expect(page.locator('#sbstory-save')).toHaveText('Saved');
    expect((await passages(page)).join(' ')).not.toContain(CONTINUED);
    expect(app.provider.calls).toHaveLength(2);
    expect(ownedFiles(app)).toEqual(before);
});

test('Stop keeps what was written so far in a blank story', async ({ app }) => {
    const account = await app.account({ activeConnection: true, seedConversation: false, configureSettings: (saved) => { saved.oai_settings.stream_openai = true; } });
    const page = await openPage(account);
    const before = ownedFiles(app);
    await openStart(page);
    await startBlank(page, 'The Lamplighter');
    // Typed text and Continue together: the text joins the story, and no Assistant chat is made for it.
    app.provider.mode.streamReply = { first: 'The door creaked', rest: ' and never closed again.' };
    await page.locator('#send_textarea').fill(FIRST);
    await page.locator('#sbstory-continue').click();
    await consentQuestion(page).locator('.popup-button-ok').click();
    await expect(page.locator('#chat .mes_text').last()).toContainText('The door creaked');
    await page.locator('#mes_stop').click();
    await idle(page);
    app.provider.mode.finishStream();
    await expect(page.locator('#sbstory-save')).toHaveText('Saved');
    const written = (await passages(page)).join(' ');
    expect(written).toContain(FIRST);
    expect(written).toContain('The door creaked');
    expect(written).not.toContain('never closed again');
    await expect.poll(() => savedPassages(storyFolders(app)[0]).join(' ')).toBe(written);
    expect(ownedFiles(app)).toEqual(before);
});

test('a blank story can be renamed, duplicated, exported and deleted', async ({ app }) => {
    const account = await app.account({ seedConversation: false, configureSettings: withoutModel });
    const page = await openPage(account);
    await openStart(page);
    await startBlank(page, 'The Lamplighter');
    await add(page, FIRST);
    await add(page, SECOND);
    await backToStories(page);

    const row = (title) => page.locator('.sbstory-start-item', { has: page.locator('.sbstory-start-story-title').getByText(title, { exact: true }) });
    const tool = async (title, name) => {
        const button = row(title).getByRole('button', { name, exact: true });
        if (!await button.isVisible()) await row(title).locator('.sbstory-start-more').click();
        await button.click();
    };
    const popup = page.locator('dialog.popup[open]');

    await tool('The Lamplighter', 'Rename');
    await popup.locator('.popup-input').fill('Three Nights');
    await popup.locator('.popup-button-ok').click();
    await expect(row('Three Nights')).toHaveCount(1);
    await expect(row('The Lamplighter')).toHaveCount(0);

    await tool('Three Nights', 'Duplicate');
    await expect(row('Three Nights copy')).toContainText('18 words');
    expect(storyFolders(app)).toHaveLength(2);

    await expect.poll(() => page.evaluate(async () => (await import('/scripts/litterbox-policy.js')).isLitterboxOn()), { timeout: 30000 }).toBe(true);
    await tool('Three Nights copy', 'Delete');
    await popup.locator('.popup-button-cancel').click();
    await expect(row('Three Nights copy')).toHaveCount(1);
    await tool('Three Nights copy', 'Delete');
    await expect(popup).toContainText('Move Three Nights copy to the Litterbox?');
    await popup.locator('.popup-button-ok').click();
    await expect(row('Three Nights copy')).toHaveCount(0);
    expect(storyFolders(app)).toHaveLength(1);
    const backups = path.join(app.dataRoot, 'default-user', 'backups');
    const legacyBackups = fs.existsSync(backups)
        ? fs.readdirSync(backups).filter(name => name.startsWith('chat_meownuscript_three_nights_copy_'))
        : [];
    expect(legacyBackups).toHaveLength(0);
    const litterboxRoot = path.join(app.dataRoot, 'default-user', 'litterbox', 'items');
    const kept = fs.readdirSync(litterboxRoot)
        .map(name => JSON.parse(fs.readFileSync(path.join(litterboxRoot, name, 'manifest.json'), 'utf8')))
        .filter(item => item.kind === 'story' && item.label === 'Three Nights copy');
    expect(kept).toHaveLength(1);

    await tool('Three Nights', 'Export');
    const dialog = page.locator('#sbstory-export-dialog');
    // The list's Export opens the story first, then its own dialog. Only the later formats open one from here.
    await expect(dialog).toBeVisible();
    for (const [format, ending] of [['markdown', '.md'], ['html', '.html'], ['text', '.txt'], ['bundle', '.neconyan-story.json']]) {
        if (format !== 'markdown') await page.evaluate(async () => {
            const { openExportDialog } = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/export.js');
            void openExportDialog();
        });
        await dialog.locator(`[data-sbstory-option="${format}"]`).click();
        const download = page.waitForEvent('download');
        await dialog.locator('.sbstory-export-primary').click();
        const saved = await download;
        expect(saved.suggestedFilename()).toBe(`Three Nights${ending}`);
        const content = fs.readFileSync(await saved.path(), 'utf8');
        expect(content).toContain(FIRST);
        expect(content).toContain(SECOND);
        await expect(dialog).toHaveCount(0);
        await expect(page.locator('#toast-container')).toContainText('Export ready - check your downloads.');
    }
    expect(app.provider.calls).toEqual([]);
});

test('choosing a character saves the open blank story first and keeps it out of the character\'s chats', async ({ app }) => {
    const account = await app.account({ seedConversation: false, configureSettings: withoutModel });
    const page = await openPage(account);
    await openStart(page);
    await startBlank(page, 'The Lamplighter');
    await add(page, FIRST);
    const edited = 'The lamp had been out for a week.';
    await page.evaluate(async (text) => {
        const context = window.SillyTavern.getContext();
        context.chat[0].mes = text;
        context.saveChatDebounced?.();
        const target = context.characters.findIndex(character => character.name === 'Durable Nova');
        if (!context.saveChatDebounced) void context.saveChat();
        await context.selectCharacterById(target);
    }, edited);
    await expect.poll(() => page.evaluate(() => {
        const context = window.SillyTavern.getContext();
        return [context.characters[context.characterId]?.name, context.standaloneStory];
    })).toEqual(['Durable Nova', null]);
    expect(savedPassages(storyFolders(app)[0])).toEqual([edited]);
    const chats = path.join(app.dataRoot, 'default-user', 'chats');
    for (const name of fs.readdirSync(chats, { recursive: true }).map(String).filter(name => name.endsWith('.jsonl'))) {
        expect(fs.readFileSync(path.join(chats, name), 'utf8')).not.toContain('The lamp had been out');
    }

    // With a character open the start page still leads back to the blank story.
    await page.evaluate(() => window.NeconyanShell.activateMode('story'));
    await openStart(page);
    await openStory(page, 'The Lamplighter');
    expect(await passages(page)).toEqual([edited]);
});

test('account search finds a word in a blank story and opens it', async ({ app }) => {
    const account = await app.account({ seedConversation: false, configureSettings: withoutModel });
    const page = await openPage(account);
    await openStart(page);
    await startBlank(page, 'The Lamplighter');
    await add(page, FIRST);
    await page.evaluate(() => window.SillyTavern.getContext().closeCurrentChat());
    await page.evaluate(() => window.NeconyanWelcome.activateRoute('search'));
    const input = page.locator('#sb-universal-search-input');
    await input.click();
    await input.fill('climbed the stairs');
    const found = page.locator('.sb-search-result', { has: page.locator('strong', { hasText: 'The Lamplighter' }) });
    await expect(found).toContainText('Open story');
    await found.click();
    await expectStoryOpen(page);
    expect(await passages(page)).toEqual([FIRST]);
});

test('a story with a character still continues, saves and reopens without a consent question', async ({ app }) => {
    const account = await app.account({ activeConnection: true, seedConversation: false });
    const page = await openPage(account);
    const openCardStory = async () => {
        await page.evaluate(async () => {
            const context = window.SillyTavern.getContext();
            await context.selectCharacterById(context.characters.findIndex(character => character.name === 'Durable Nova'));
            await window.NeconyanModeLifecycle.story.setEnabled(true);
        });
        await expectStoryOpen(page);
    };
    const cardChats = () => {
        const chats = path.join(app.dataRoot, 'default-user', 'chats');
        return fs.readdirSync(chats, { recursive: true }).map(String).filter(name => name.endsWith('.jsonl'))
            .map(name => fs.readFileSync(path.join(chats, name), 'utf8')).join('\n');
    };
    await openCardStory();
    expect(await page.evaluate(() => window.SillyTavern.getContext().standaloneStory)).toBeNull();
    app.provider.mode.reply = { choices: [{ message: { content: 'The door creaked and never closed again.' } }] };
    await page.locator('#send_textarea').fill(FIRST);
    await page.locator('#sbstory-continue').click();
    await expect(page.locator('#chat .mes_text').last()).toContainText('The door creaked and never closed again.');
    await idle(page);
    await expect(consentQuestion(page)).toHaveCount(0);
    expect(app.provider.calls).toHaveLength(1);
    await expect.poll(cardChats).toContain('The door creaked and never closed again.');
    expect(cardChats()).toContain(FIRST);
    expect(storyFolders(app)).toEqual([]);

    const written = await passages(page);
    await reload(page);
    await openCardStory();
    expect(await passages(page)).toEqual(written);
});

test('a group story still continues, saves and reopens without a consent question', async ({ app }) => {
    const account = await app.account({ activeConnection: true, seedConversation: false });
    const group = await account.post('/api/groups/create', { name: 'Night watch', members: [account.avatar] });
    const page = await openPage(account);
    const openGroupStory = async () => {
        await page.evaluate(async (id) => {
            const groups = await import('/scripts/group-chats.js');
            await groups.getGroups();
            await groups.openGroupById(id, { switchMenu: false });
            await window.NeconyanModeLifecycle.story.setEnabled(true);
        }, group.id);
        await expectStoryOpen(page);
    };
    const groupChats = () => {
        const chats = path.join(app.dataRoot, 'default-user', 'group chats');
        return fs.readdirSync(chats, { recursive: true }).map(String).filter(name => name.endsWith('.jsonl'))
            .map(name => fs.readFileSync(path.join(chats, name), 'utf8')).join('\n');
    };
    await openGroupStory();
    app.provider.mode.reply = { choices: [{ message: { content: ' The door creaked and never closed again.' } }] };
    await page.locator('#sbstory-continue').click();
    await expect(page.locator('#chat .mes_text').last()).toContainText('The door creaked and never closed again.');
    await idle(page);
    await expect(consentQuestion(page)).toHaveCount(0);
    expect(app.provider.calls).toHaveLength(1);
    await expect.poll(groupChats).toContain('The door creaked and never closed again.');
    expect(storyFolders(app)).toEqual([]);

    const written = await passages(page);
    await reload(page);
    await openGroupStory();
    expect(await passages(page)).toEqual(written);
});
