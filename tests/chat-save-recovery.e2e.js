/* global window */
// A Roleplay chat save that cannot reach the server keeps resending the same save: a short restart or dropped
// connection costs nothing, a longer one shows one notice and unlocks once the server confirms that save, and a chat
// whose saved copy changed elsewhere in the meantime stays locked rather than being overwritten. A deletion that cannot
// be saved puts the message back, so the screen never shows a chat the server does not have.
import { randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(180000);

const SAVE_ROUTE = /\/api\/chats\/(save|patch)$/;
const UNREACHABLE_DELETE = 'Neconyan could not reach its server, so nothing was deleted. Check your internet connection, then try again.';

function bodyOf(request) {
    const bytes = request.postDataBuffer();
    return JSON.parse((request.headers()['content-encoding'] === 'gzip' ? gunzipSync(bytes) : bytes).toString('utf8'));
}

async function openChat(account) {
    const page = await account.open({ workspace: false });
    const file = await page.evaluate(async avatar => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        return core.getCurrentChatId();
    }, account.avatar);
    expect(file).toBeTruthy();
    return { page, file };
}

// Every chat save the page sends, and a switch that makes the server unreachable for them.
async function watchSaves(page) {
    const state = { down: false, dropOnly: false, saves: [] };
    await page.route(SAVE_ROUTE, async route => {
        const request = route.request();
        const save = { key: bodyOf(request).roleplay?.operationKey, at: Date.now() };
        state.saves.push(save);
        if (state.down) {
            save.outcome = 'dropped';
            // Alternate a dropped connection with the answer a restarting server gives, unless only connections drop.
            if (state.dropOnly || state.saves.filter(entry => entry.outcome === 'dropped').length % 2) return route.abort('connectionreset');
            return route.fulfill({ status: 503, json: { error: 'roleplay_recovery_required', code: 'ELOCKED' } });
        }
        const response = await route.fetch();
        save.outcome = response.status();
        return route.fulfill({ response });
    });
    return state;
}

// The save-failure notices the page shows, and the failures it logs.
async function watchNotices(page) {
    const logged = [];
    page.on('console', message => {
        if (message.type() === 'error' && message.text().includes('The save could not be confirmed')) logged.push(message.text());
    });
    await page.evaluate(() => {
        window.saveNotices = [];
        window.errorToasts = [];
        const show = window.toastr.error;
        window.toastr.error = function (message, title, ...rest) {
            window.errorToasts.push({ title: String(title ?? ''), message: String(message ?? '') });
            if (title === 'Chat could not be saved') window.saveNotices.push(String(message));
            return show.call(this, message, title, ...rest);
        };
    });
    return { logged, notices: () => page.evaluate(() => window.saveNotices), toasts: () => page.evaluate(() => window.errorToasts) };
}

// Deletes a message the way its menu does, without waiting for the deletion to be saved.
async function deleteFromMenu(page, message) {
    const button = message.locator('.mes_delete');
    if (!await button.isVisible()) await message.locator('.extraMesButtonsHint').click();
    await button.click();
    await page.locator('dialog.popup:visible').getByRole('button', { name: 'Delete Message', exact: true }).click();
}

// Counts how often a message showing this text leaves the chat on screen.
async function watchRemovals(page, text) {
    await page.evaluate(text => {
        window.removedMessages = 0;
        new window.MutationObserver(records => {
            for (const record of records) {
                for (const node of record.removedNodes) {
                    if (node.nodeType === 1 && node.matches('.mes') && node.querySelector('.mes_text')?.textContent.trim() === text) window.removedMessages++;
                }
            }
        }).observe(window.document.getElementById('chat'), { childList: true });
    }, text);
    return () => page.evaluate(() => window.removedMessages);
}

const chatTexts = page => page.evaluate(async () => (await import('/script.js')).chat.map(message => message.mes));
const lastMessage = page => page.locator('#chat .mes[mesid]').last();

async function savedChat(account, file) {
    const response = await account.context.request.post('/api/chats/get', { headers: account.headers, data: { avatar_url: account.avatar, file_name: file } });
    expect(response.ok(), await response.text()).toBe(true);
    return { records: await response.json(), evidence: JSON.parse(response.headers()['x-neconyan-roleplay']) };
}

const savedMessages = async (account, file) => (await savedChat(account, file)).records.slice(1).map(message => message.mes);

const locked = (page, account, file) => page.evaluate(async locator => (await import('/scripts/roleplay-save-chain.js')).getRoleplaySourceId(locator) === null,
    { group: false, avatar: account.avatar, chat: file });

const save = page => page.evaluate(async () => (await import('/script.js')).saveChatConditional());

async function reply(app, page, action, answer, text = '') {
    app.provider.mode.reply = { choices: [{ message: { content: answer } }] };
    if (text) await page.locator('#send_textarea').fill(text);
    // Started without waiting on it, so a long save retry cannot outlive the evaluate call.
    await page.evaluate(action => {
        void import('/script.js').then(core => (action === 'swipe' ? core.swipe_right() : core.Generate(action)));
    }, action);
    await expect(page.locator('#chat .mes[mesid]').last().locator('.mes_text')).toHaveText(answer, { timeout: 30000 });
    await expect.poll(() => page.evaluate(() => import('/script.js').then(core => core.isGenerating())), { timeout: 15000 }).toBe(false);
}

// Edits the reply in memory and starts its save without waiting, as the message editor does.
async function editLastMessage(page, text) {
    await page.evaluate(async text => {
        const core = await import('/script.js');
        const last = core.chat.at(-1);
        last.mes = text;
        if (Array.isArray(last.swipes)) last.swipes[last.swipe_id ?? 0] = text;
        void core.saveChatConditional();
    }, text);
}

async function firstReply(app, account) {
    const { page, file } = await openChat(account);
    const notices = await watchNotices(page);
    const saves = await watchSaves(page);
    await reply(app, page, 'normal', 'First answer.', 'Hello, Nova.');
    await expect.poll(() => savedMessages(account, file), { timeout: 20000 }).toContain('First answer.');
    return { page, file, notices, saves };
}

test('a save cut off by a short outage after a regenerate lands with its own key and shows no notice', async ({ app }) => {
    const account = await app.account({ activeConnection: true });
    const { page, file, notices, saves } = await firstReply(app, account);
    saves.down = true;
    const restore = setTimeout(() => { saves.down = false; }, 3000);
    try {
        await reply(app, page, 'regenerate', 'Regenerated answer.');
        await expect.poll(() => savedMessages(account, file), { timeout: 30000 }).toContain('Regenerated answer.');
    } finally { clearTimeout(restore); }
    const dropped = saves.saves.filter(entry => entry.outcome === 'dropped');
    expect(dropped.length).toBeGreaterThan(1);
    expect(dropped.at(-1).at - dropped[0].at).toBeGreaterThan(750);
    for (const key of new Set(dropped.map(entry => entry.key))) {
        expect(saves.saves.some(entry => entry.key === key && entry.outcome === 200), key).toBe(true);
    }
    expect(await savedMessages(account, file)).not.toContain('First answer.');
    expect(await notices.notices()).toEqual([]);
    expect(await locked(page, account, file)).toBe(false);
    await reply(app, page, 'normal', 'Later answer.', 'And again.');
    await expect.poll(() => savedMessages(account, file), { timeout: 20000 }).toContain('Later answer.');
    expect(await notices.notices()).toEqual([]);
});

test('a save cut off past the retry window shows one notice, then unlocks once the server confirms that save', async ({ app }) => {
    const account = await app.account({ activeConnection: true });
    const { page, file, notices, saves } = await firstReply(app, account);
    saves.down = true;
    await editLastMessage(page, 'Local edit.');
    await expect.poll(() => notices.notices(), { timeout: 40000 }).toHaveLength(1);
    // Whether the last try was dropped or answered by a restarting server, the notice says the change is not saved yet.
    expect((await notices.notices())[0]).toContain('so recent changes are not saved yet');
    expect(await locked(page, account, file)).toBe(true);
    const blocker = saves.saves.find(entry => entry.outcome === 'dropped').key;
    for (let attempt = 0; attempt < 3; attempt++) expect(await save(page)).toBe(false);
    expect(await notices.notices()).toHaveLength(1);
    expect(notices.logged.length).toBeGreaterThanOrEqual(4);
    expect(await savedMessages(account, file)).toContain('First answer.');

    saves.down = false;
    expect(await save(page)).toBe(true);
    expect(saves.saves.some(entry => entry.key === blocker && entry.outcome === 200)).toBe(true);
    expect(await locked(page, account, file)).toBe(false);
    expect(await savedMessages(account, file)).toContain('Local edit.');
    await reply(app, page, 'regenerate', 'Regenerated answer.');
    await expect.poll(() => savedMessages(account, file), { timeout: 20000 }).toContain('Regenerated answer.');
    await reply(app, page, 'normal', 'Later answer.', 'And again.');
    await expect.poll(() => savedMessages(account, file), { timeout: 20000 }).toContain('Later answer.');
    expect(await notices.notices()).toHaveLength(1);
});

test('a chat whose saved copy changed during an outage stays locked, says so once and keeps that change', async ({ app }) => {
    const account = await app.account({ activeConnection: true });
    const { page, file, notices, saves } = await firstReply(app, account);
    saves.down = true;
    await editLastMessage(page, 'Local edit.');
    await expect.poll(() => notices.notices(), { timeout: 40000 }).toHaveLength(1);
    const blocker = saves.saves.find(entry => entry.outcome === 'dropped').key;

    const { records, evidence } = await savedChat(account, file);
    await account.post('/api/chats/save', { avatar_url: account.avatar, file_name: file,
        chat: [...records, { name: 'User', is_user: true, is_system: false, send_date: new Date().toISOString(), mes: 'Changed elsewhere.', extra: {} }],
        roleplay: { account: evidence.account, source: evidence.source, operationKey: randomUUID() } });
    saves.down = false;
    for (let attempt = 0; attempt < 2; attempt++) expect(await save(page)).toBe(false);
    expect(saves.saves.filter(entry => entry.key === blocker && entry.outcome === 400)).toHaveLength(2);
    expect(await locked(page, account, file)).toBe(true);
    // Once the server answers, the outage notice gives way to one that names the real cause, shown once.
    const shown = await notices.notices();
    expect(shown).toHaveLength(2);
    expect(shown[1]).toContain('The saved copy of this chat changed somewhere else');

    // A regenerate on the locked chat is refused before it reaches the model, and adds no notice of its own.
    const calls = app.provider.calls.length;
    await page.evaluate(() => {
        window.regenerated = null;
        void import('/script.js').then(core => core.Generate('regenerate'))
            .then(() => { window.regenerated = 'finished'; }, () => { window.regenerated = 'refused'; });
    });
    await expect.poll(() => page.evaluate(() => window.regenerated), { timeout: 30000 }).not.toBeNull();
    expect(app.provider.calls.length).toBe(calls);
    expect(await locked(page, account, file)).toBe(true);
    expect(await notices.notices()).toHaveLength(2);
    expect(notices.logged.length).toBeGreaterThanOrEqual(3);
    const messages = await savedMessages(account, file);
    expect(messages).toContain('Changed elsewhere.');
    expect(messages).not.toContain('Local edit.');
});

test('a deletion that cannot be saved puts the message back with one notice, and goes through once saves do', async ({ app }) => {
    const account = await app.account({ activeConnection: true });
    const { page, file, notices, saves } = await firstReply(app, account);
    const before = await chatTexts(page);
    const removals = await watchRemovals(page, 'First answer.');
    saves.down = true;
    saves.dropOnly = true;

    // The first deletion leaves the screen while its save is retried, then comes back once the save gives up.
    await deleteFromMenu(page, lastMessage(page));
    await expect.poll(removals).toBe(1);
    await expect(lastMessage(page).locator('.mes_text')).toHaveText('First answer.', { timeout: 40000 });
    expect(await chatTexts(page)).toEqual(before);
    expect(await notices.toasts()).toEqual([{ title: 'Message not deleted', message: UNREACHABLE_DELETE }]);
    expect(await notices.notices()).toEqual([]);
    expect(await savedMessages(account, file)).toContain('First answer.');

    // With the failure known, the next deletion checks the save first and never takes the message away.
    await expect(page.locator('#toast-container .toast-error')).toHaveCount(0, { timeout: 30000 });
    await deleteFromMenu(page, lastMessage(page));
    await expect.poll(() => notices.toasts(), { timeout: 20000 }).toHaveLength(2);
    expect((await notices.toasts())[1]).toEqual({ title: 'Message not deleted', message: UNREACHABLE_DELETE });
    expect(await removals()).toBe(1);
    expect(await chatTexts(page)).toEqual(before);
    expect(await notices.notices()).toEqual([]);

    // Once saves work again, deleting works as normal and stays deleted after the chat is opened again.
    saves.down = false;
    await deleteFromMenu(page, lastMessage(page));
    // The held-back save lands first, so the message leaves the screen only once the chat can save again.
    await expect.poll(() => chatTexts(page), { timeout: 20000 }).toEqual(before.slice(0, -1));
    await expect(lastMessage(page).locator('.mes_text')).toHaveText('Hello, Nova.');
    await expect.poll(() => savedMessages(account, file), { timeout: 20000 }).toEqual(before.slice(0, -1));
    expect(await notices.toasts()).toHaveLength(2);
    await page.close();
    const reopened = await openChat(account);
    await expect(lastMessage(reopened.page).locator('.mes_text')).toHaveText('Hello, Nova.');
    expect(await chatTexts(reopened.page)).toEqual(before.slice(0, -1));
});

test('closing and reopening a chat after an unconfirmed save loads it cleanly and lets follow-up replies save', async ({ app }) => {
    const account = await app.account({ activeConnection: true });
    const { page, file, saves, notices } = await firstReply(app, account);
    expect(await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))).toEqual({ width: 1280, height: 900 });
    await page.evaluate(async () => {
        const chain = await import('/scripts/roleplay-save-chain.js');
        chain.setRoleplaySaveRetryDelays([10, 10]);
    });
    saves.down = true;
    await editLastMessage(page, 'Unsaved edit.');
    await expect.poll(() => locked(page, account, file), { timeout: 20000 }).toBe(true);
    await expect.poll(() => notices.notices(), { timeout: 20000 }).toHaveLength(1);
    saves.down = false;

    // Close and reopen the chat in the same page (without restarting or reloading the app).
    const chid = await page.evaluate(async () => {
        const core = await import('/script.js');
        const id = core.this_chid;
        await core.closeCurrentChat();
        return id;
    });
    await expect(page.locator('#chat .mes[mesid]')).toHaveCount(0);

    const reopened = await page.evaluate(async id => {
        const core = await import('/script.js');
        return core.selectCharacterById(id);
    }, chid);
    expect(reopened).toBe(true);
    await expect(lastMessage(page).locator('.mes_text')).toHaveText('First answer.', { timeout: 20000 });
    expect(await locked(page, account, file)).toBe(false);

    // Follow-up reply, swipe and regenerate all save cleanly on the reopened chat.
    await reply(app, page, 'normal', 'Second answer.', 'Follow-up.');
    await expect.poll(() => savedMessages(account, file), { timeout: 20000 }).toContain('Second answer.');
    await reply(app, page, 'swipe', 'Swiped answer.');
    await expect.poll(() => savedMessages(account, file), { timeout: 20000 }).toContain('Swiped answer.');
    await reply(app, page, 'regenerate', 'Regenerated answer.');
    await expect.poll(() => savedMessages(account, file), { timeout: 20000 }).toContain('Regenerated answer.');
    expect(await notices.toasts()).toHaveLength(1);
});

test('a save interrupted while the native app is backgrounded waits for resume and lets the next reply save', async ({ app }) => {
    const account = await app.account({ activeConnection: true });
    const { page, file, saves, notices } = await firstReply(app, account);
    await page.evaluate(async () => {
        const chain = await import('/scripts/roleplay-save-chain.js');
        chain.setRoleplaySaveRetryDelays([10, 10]);
    });
    saves.down = true;
    await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent('neconyan:app-lifecycle', { detail: { state: 'stopped' } }));
    });

    const beforeCount = saves.saves.length;
    await editLastMessage(page, 'Saved after resume.');
    await expect.poll(async () => ({
        localText: await page.evaluate(() => import('/script.js').then(core => core.chat.at(-1)?.mes ?? '')),
        sourceId: await page.evaluate(({ avatar, chat }) => import('/scripts/roleplay-save-chain.js').then(chain => (
            chain.getRoleplaySourceId({ group: false, avatar, chat })
        )), { avatar: account.avatar, chat: file }),
        isLocked: await locked(page, account, file),
        noticeCount: (await notices.notices()).length,
        saveCount: saves.saves.length,
    }), { timeout: 5000 }).toEqual({
        localText: 'Saved after resume.',
        sourceId: expect.any(String),
        isLocked: false,
        noticeCount: 0,
        saveCount: beforeCount,
    });
    expect(await notices.notices()).toEqual([]);

    // Returning to the foreground immediately lets the waiting save complete.
    saves.down = false;
    await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent('neconyan:app-lifecycle', { detail: { state: 'resumed' } }));
    });
    await expect.poll(() => savedMessages(account, file), { timeout: 20000 }).toContain('Saved after resume.');
    expect(await locked(page, account, file)).toBe(false);
    expect(await notices.notices()).toEqual([]);

    // Follow-up reply, swipe and regenerate all save cleanly with zero error notices.
    await reply(app, page, 'normal', 'Second answer.', 'Next turn.');
    await expect.poll(() => savedMessages(account, file), { timeout: 20000 }).toContain('Second answer.');
    await reply(app, page, 'swipe', 'Swiped answer.');
    await expect.poll(() => savedMessages(account, file), { timeout: 20000 }).toContain('Swiped answer.');
    await reply(app, page, 'regenerate', 'Third answer.');
    await expect.poll(() => savedMessages(account, file), { timeout: 20000 }).toContain('Third answer.');
    expect(await notices.toasts()).toEqual([]);
});

test('phone viewport (393x852 touch) recovers backgrounded saves and reloads cleanly after close and reopen', async ({ app }) => {
    const account = await app.account({ activeConnection: true, phone: true });
    const { page, file, saves, notices } = await firstReply(app, account);
    await page.evaluate(async () => {
        const chain = await import('/scripts/roleplay-save-chain.js');
        chain.setRoleplaySaveRetryDelays([10, 10]);
    });
    const viewportInfo = await page.evaluate(() => ({
        width: window.innerWidth,
        height: window.innerHeight,
        touch: window.navigator.maxTouchPoints,
    }));
    expect(viewportInfo.width).toBe(393);
    expect(viewportInfo.height).toBe(852);
    expect(viewportInfo.touch).toBeGreaterThan(0);

    // 1. Background pause holds the save until resume, with zero error notices.
    saves.down = true;
    const beforePauseSaves = saves.saves.length;
    await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent('neconyan:app-lifecycle', { detail: { state: 'stopped' } }));
    });
    await editLastMessage(page, 'Phone saved after resume.');
    await expect.poll(() => page.evaluate(async () => {
        const core = await import('/script.js');
        return core.chat.at(-1)?.mes;
    }), { timeout: 10000 }).toBe('Phone saved after resume.');
    expect(saves.saves.length).toBe(beforePauseSaves);
    expect(await locked(page, account, file)).toBe(false);

    saves.down = false;
    await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent('neconyan:app-lifecycle', { detail: { state: 'resumed' } }));
    });
    await expect.poll(() => savedMessages(account, file), { timeout: 20000 }).toContain('Phone saved after resume.');
    expect(await notices.notices()).toEqual([]);

    // 2. An unconfirmed foreground save blocks the chat, then closing and reopening loads it cleanly.
    saves.down = true;
    await editLastMessage(page, 'Phone unsaved draft.');
    await expect.poll(() => locked(page, account, file), { timeout: 20000 }).toBe(true);
    await expect.poll(() => notices.toasts(), { timeout: 20000 }).toHaveLength(1);

    saves.down = false;
    await page.evaluate(async () => {
        const core = await import('/script.js');
        const chid = core.this_chid;
        await core.closeCurrentChat();
        await core.selectCharacterById(chid);
    });
    await expect.poll(() => chatTexts(page), { timeout: 20000 }).toEqual(['Hello.', 'Hello, Nova.', 'Phone saved after resume.']);
    expect(await locked(page, account, file)).toBe(false);

    await reply(app, page, 'normal', 'Phone second answer.', 'Phone next turn.');
    await expect.poll(() => savedMessages(account, file), { timeout: 20000 }).toContain('Phone second answer.');
    await reply(app, page, 'swipe', 'Phone swiped answer.');
    await expect.poll(() => savedMessages(account, file), { timeout: 20000 }).toContain('Phone swiped answer.');
    await reply(app, page, 'regenerate', 'Phone regenerated answer.');
    await expect.poll(() => savedMessages(account, file), { timeout: 20000 }).toContain('Phone regenerated answer.');
    expect(await notices.toasts()).toHaveLength(1);
});
