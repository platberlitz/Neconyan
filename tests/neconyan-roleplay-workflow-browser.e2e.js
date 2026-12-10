/* global window, document, getComputedStyle */
import { expect } from '@playwright/test';
import fs from 'node:fs/promises';
import zlib from 'node:zlib';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test } from './neconyan-conversation-durable-fixture.js';
import { startNativeReply } from './native-roleplay-helpers.js';
import { setConfigFilePath } from '../src/util.js';
import { USER_DIRECTORY_TEMPLATE } from '../src/constants.js';
import { IPHONE_SAFARI_CONTEXT, installIPhoneSafari, applyIOSOnlyCss } from './ios-safari-emulation.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { roleplayAccountStamp } = await import('../src/roleplay-store.js');
const { readRoleplayChat } = await import('../src/generation/roleplay-source.js');
const { enableMewmoryHiding } = await import('./mewmory-hiding-fixture.js');

test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(240000);

const ANSWER = 'The server wrote this reply.';

function owned(app) {
    const owner = 'default-user';
    const directories = Object.fromEntries(Object.entries(USER_DIRECTORY_TEMPLATE)
        .map(([key, relative]) => [key, path.join(app.directory, 'data', owner, relative)]));
    const base = { owner, directories };
    const { accountId, dataEpoch } = roleplayAccountStamp(base);
    return { base, account: { accountId, dataEpoch }, directories, scope: { ...base, accountId, dataEpoch } };
}

async function savedChat(account, name, firstMessageExtra = {}, chatMetadata = {}) {
    const fields = { avatar_url: account.avatar, file_name: name };
    const source = await account.context.request.post('/api/chats/get', { headers: account.headers, data: { ...fields, allow_create: true } });
    expect(source.ok(), await source.text()).toBe(true);
    const vacancy = JSON.parse(source.headers()['x-neconyan-roleplay']);
    await account.post('/api/chats/save', { ...fields, chat: [
        { user_name: 'User', character_name: 'Durable Nova', chat_metadata: { stage9: true, ...chatMetadata } },
        { name: 'Durable Nova', is_user: false, mes: 'Retained answer.', extra: firstMessageExtra,
            swipes: ['Retained answer.', 'Retained alternative.'], swipe_id: 0 },
        { name: 'User', is_user: true, mes: 'Retained question.', extra: {} },
    ], roleplay: { account: vacancy.account, vacancy: vacancy.vacancy, operationKey: randomUUID() } });
    return { group: false, avatar: account.avatar, chat: name };
}

async function openChat(page, { avatar, chat }, greeting = 'Retained answer.') {
    const opened = await page.evaluate(async ({ avatar, chat }) => {
        const context = window.SillyTavern.getContext();
        const core = await import('/script.js');
        await context.getCharacters();
        await core.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        // The card remembers the saved chat, so selecting the character opens it.
        if (core.getCurrentChatId() !== chat) await core.openCharacterChat(chat);
        return core.getCurrentChatId();
    }, { avatar, chat });
    expect(opened).toBe(chat);
    await expect(page.locator('#chat .mes').first()).toContainText(greeting);
}

// A stale settings acknowledgement is refused once; the browser saves its settings and
// replays the same key, so the test waits for the submission the server accepted.
function acceptedSubmission(response) {
    return response.url().endsWith('/api/roleplay/workflow/submit') && response.status() !== 409;
}

function noPages(browser) {
    return browser.contexts().flatMap(context => context.pages());
}

async function dismissTour(page) {
    const skip = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
    if (await skip.isVisible()) await skip.click();
}

async function terminal(account, id) {
    await expect.poll(async () => (await account.job(id)).state, { timeout: 60000 })
        .toMatch(/^(completed|failed|interrupted|cancelled|conflict)$/);
    return account.job(id);
}

for (const phone of [false, true]) {
    const viewport = phone ? 'phone' : 'desktop';

    test(`${viewport} Home recent chats preserve spaces in card filenames`, async ({ app }) => {
        const account = await app.account({ phone, contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {}, configureSettings(settings) {
            settings.accountStorage.WelcomePage_PanelMode = 'list';
        } });
        if (phone) await installIPhoneSafari(account.context);
        const native = owned(app);
        const avatar = ' ' + account.avatar;
        await fs.copyFile(path.join(native.directories.characters, account.avatar), path.join(native.directories.characters, avatar));
        // A distinct unspaced card and chat must never be selected instead.
        await savedChat(account, 'Exact Home chat');
        const locator = await savedChat({ ...account, avatar }, 'Exact Home chat');
        const page = await account.open({ workspace: false, readyTimeout: 120000 });
        const showHome = async () => {
            await page.evaluate(async () => { await window.NeconyanShell.showHome(); });
            await expect(page.locator('body')).toHaveClass(/neconyan-home-visible/);
            if (phone) await applyIOSOnlyCss(page);
        };
        const exactChat = () => page.evaluate(() => {
            const context = window.SillyTavern.getContext();
            return { avatar: context.characters[context.characterId]?.avatar, chat: context.chatId };
        });
        await showHome();
        // Confirm the user's working entry point before exercising Home.
        if (phone) await page.locator('#sb-hamburger').click();
        await page.locator(`[data-neconyan-recent-key=${JSON.stringify(`char_${avatar}_${locator.chat}.jsonl`)}]`).click();
        await expect.poll(exactChat).toEqual({ avatar, chat: locator.chat });
        await expect(page.locator('body')).not.toHaveClass(/neconyan-home-visible/);
        await expect(page.locator('#chat .mes').first()).toContainText('Retained answer.');
        await showHome();
        const homeChat = page.locator('.welcomePanel .recentChat[data-file="Exact Home chat"]').filter({
            has: page.locator(`.avatar img[src*=${JSON.stringify('file=' + encodeURIComponent(avatar))}]`),
        });
        await homeChat.locator('.recentChatOpen').click({ trial: true });
        await fs.mkdir(path.join('..', 'screenshots'), { recursive: true });
        const phase = process.env.NECONYAN_HOME_SCREENSHOT_PHASE || 'after';
        await page.screenshot({ path: path.join('..', 'screenshots', `home-recent-${viewport}-${phase}-home.png`) });
        await homeChat.locator('.recentChatOpen').click();
        // Even when that chat is already active, Home must close after the click.
        try {
            await expect(page.locator('body')).not.toHaveClass(/neconyan-home-visible/);
        } finally {
            await page.screenshot({ path: path.join('..', 'screenshots', `home-recent-${viewport}-${phase}-clicked.png`) });
        }
        await expect.poll(exactChat).toEqual({ avatar, chat: locator.chat });
        await expect(page.locator('#chat .mes').first()).toContainText('Retained answer.');
        // Also switch from the unspaced card, rather than only resuming an active chat.
        await openChat(page, { avatar: account.avatar, chat: locator.chat });
        await showHome();
        await expect(homeChat).toHaveAttribute('data-avatar', avatar);
        await expect(homeChat).toHaveAttribute('data-file', locator.chat);
        await homeChat.locator('.recentChatOpen').click();
        await expect.poll(exactChat).toEqual({ avatar, chat: locator.chat });
        await expect(page.locator('body')).not.toHaveClass(/neconyan-home-visible/);
        const bounds = await page.locator('#chat .mes').first().boundingBox();
        expect(bounds.width).toBeGreaterThan(0);
        expect(bounds.width).toBeLessThanOrEqual(phone ? 393 : 1280);
        await expect(page.locator('.toast-error')).toHaveCount(0);
    });

    test(`${viewport} browser and server replies find a card filename with a leading space`, async ({ app }) => {
        const account = await app.account({ phone, activeConnection: true });
        const native = owned(app);
        const avatar = ' ' + account.avatar;
        await fs.copyFile(path.join(native.directories.characters, account.avatar), path.join(native.directories.characters, avatar));
        const locator = await savedChat({ ...account, avatar }, 'Exact filename chat');
        enableMewmoryHiding(native.directories, locator, { remembered: false });
        const page = await account.open({ workspace: false, readyTimeout: 120000 });
        await openChat(page, locator);
        await fs.mkdir(path.join('..', 'screenshots'), { recursive: true });
        await page.screenshot({ path: path.join('..', 'screenshots', `exact-chat-${viewport}-initial.png`) });
        const errors = [];
        page.on('response', response => {
            if (response.url().includes('/api/mewmory/') && !response.ok()) errors.push(response.status() + ' ' + response.url());
        });
        await page.evaluate(async () => {
            const memory = await import('/scripts/mewmory/index.js');
            await memory.hideOverflowAutomatically();
        });
        await page.screenshot({ path: path.join('..', 'screenshots', `exact-chat-${viewport}-memory.png`) });
        expect(errors).toEqual([]);
        const memory = await page.evaluate(async () => {
            const { mewmory } = await import('/scripts/mewmory/index.js');
            return { error: mewmory.error, locator: mewmory.view?.locator, enabled: mewmory.view?.enabled };
        });
        expect(memory.error).toBeFalsy();
        expect(memory.locator).toEqual(locator);
        expect(memory.enabled).toBe(true);
        for (const server of [false, true]) {
            const answer = server ? 'A server reply to the exact chat.' : 'A browser reply to the exact chat.';
            app.provider.mode.reply = { choices: [{ message: { content: answer }, finish_reason: 'stop' }] };
            await page.locator('#send_textarea').fill(server ? 'Reply on the server.' : 'Reply in the browser.');
            if (server) {
                const submitted = page.waitForResponse(acceptedSubmission);
                await startNativeReply(page);
                const response = await submitted;
                expect(response.ok(), await response.text()).toBe(true);
                await account.settled((await response.json()).jobId);
            } else {
                await page.evaluate(async () => { void (await import('/script.js')).Generate('normal', { skipNativeRoleplay: true }); });
            }
            await expect(page.locator('#chat .mes').last()).toContainText(answer, { timeout: 60000 });
            expect(readRoleplayChat(native.scope, locator).records.at(-1).mes).toContain(answer);
        }
        expect(errors).toEqual([]);
        await expect(page.locator('.toast-error')).toHaveCount(0);
        // A saved reply preserves the reader's place until they scroll the chat.
        await page.locator('#chat').hover();
        await page.mouse.wheel(0, 2000);
        await page.locator('[title="Go to bottom of chat"]').click();
        await expect(page.locator('#chat .mes').last()).toBeInViewport({ ratio: 1 });
        const bounds = await page.locator('#chat .mes').last().boundingBox();
        expect(bounds.width).toBeGreaterThan(0);
        expect(bounds.width).toBeLessThanOrEqual(phone ? 393 : 1280);
        await page.screenshot({ path: path.join('..', 'screenshots', `exact-chat-${viewport}-after.png`) });
    });

    test(`${viewport} a completed reply and Agent edit survive closing and reopening the page`, async ({ app }) => {
        app.provider.mode.streamReply = { first: 'The server ', rest: 'wrote this reply.' };
        const account = await app.account({ phone, activeConnection: true,
            contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {}, configureSettings(settings) {
                settings.oai_settings.stream_openai = true;
                settings.extension_settings.inChatAgents = { globalSettings: { enabled: true, separateRecentChats: false,
                    connectionProfile: 'durable' } };
            } });
        if (phone) await installIPhoneSafari(account.context);
        const native = owned(app);
        await fs.mkdir(native.directories.inChatAgents, { recursive: true });
        await fs.writeFile(path.join(native.directories.inChatAgents, 'closed-edit.json'), JSON.stringify({
            id: 'closed-edit', name: 'Closed edit', enabled: true, phase: 'post',
            postProcess: { enabled: true, type: 'append', appendText: '\n\nThe Agent finished while the page was closed.' },
        }));
        const locator = await savedChat(account, `Closed completion ${viewport}`);
        let page = await account.open({ workspace: false, readyTimeout: 120000 });
        await openChat(page, locator);
        const submitted = page.waitForResponse(acceptedSubmission);
        await page.locator('#send_textarea').fill('Finish this reply after I close the page.');
        await startNativeReply(page);
        const { jobId } = await (await submitted).json();
        await expect(page.locator('#neconyan-roleplay-preview')).toContainText('The server');
        await page.close();
        app.provider.mode.finishStream();
        await account.settled(jobId);
        await account.post('/api/settings/get');
        page = await account.open({ workspace: false, readyTimeout: 120000 });
        await openChat(page, locator);
        await expect(page.locator('#chat .mes').last()).toContainText(ANSWER);
        await expect(page.locator('#chat .mes').last()).toContainText('The Agent finished while the page was closed.');
        expect(readRoleplayChat(native.scope, locator).records.filter(row => row.mes?.includes(ANSWER))).toHaveLength(1);
        expect(app.provider.calls).toHaveLength(1);
    });

    test(`${viewport} returning through a failed saved reply read keeps the chat until recovery`, async ({ app }) => {
        app.provider.mode.streamReply = { first: 'The server ', rest: 'wrote this reply.' };
        const account = await app.account({ phone, activeConnection: true,
            contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {}, configureSettings(settings) {
                settings.oai_settings.stream_openai = true;
                settings.extension_settings.inChatAgents = { globalSettings: { enabled: true, separateRecentChats: false,
                    connectionProfile: 'durable' } };
            } });
        const native = owned(app);
        await fs.mkdir(native.directories.inChatAgents, { recursive: true });
        await fs.writeFile(path.join(native.directories.inChatAgents, 'return-edit.json'), JSON.stringify({
            id: 'return-edit', name: 'Return edit', enabled: true, phase: 'post',
            postProcess: { enabled: true, type: 'append', appendText: '\n\n**The Agent finished.**' },
        }));
        if (phone) await installIPhoneSafari(account.context);
        const locator = await savedChat(account, `Return read failure ${viewport}`);
        const page = await account.open({ workspace: false, readyTimeout: 120000 });
        await openChat(page, locator);
        if (phone) await applyIOSOnlyCss(page);
        const appearance = () => page.locator('#chat .mes').first().evaluate(node => {
            const style = getComputedStyle(node);
            const textStyle = getComputedStyle(node.querySelector('.mes_text'));
            return { background: style.backgroundColor, radius: style.borderRadius, padding: style.padding,
                colour: textStyle.color, font: textStyle.fontFamily };
        });
        const beforeAppearance = await appearance();
        const submitted = page.waitForResponse(acceptedSubmission);
        await page.locator('#send_textarea').fill('Keep the chat while reconnecting.');
        await startNativeReply(page);
        const { jobId } = await (await submitted).json();
        await expect(page.locator('#neconyan-roleplay-preview')).toContainText('The server');
        let reads = 0;
        await page.route('**/api/chats/get', route => {
            reads += 1;
            return route.fulfill({ status: 503, json: { error: 'Temporary reconnect failure' } });
        });
        app.provider.mode.finishStream();
        await account.settled(jobId);
        await expect.poll(() => reads).toBeGreaterThan(0);
        // Let the readback fail, including any destructive fallback.
        await page.waitForTimeout(1500);
        await dismissTour(page);
        await page.screenshot({ path: path.join('..', 'screenshots', `return-read-${viewport}-after.png`) });
        await expect(page.locator('#chat .mes').first()).toContainText('Retained answer.');
        expect(await appearance()).toEqual(beforeAppearance);
        await expect(page.locator('#send_textarea')).toBeVisible();
        await page.unroute('**/api/chats/get');
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await expect(page.locator('#chat .mes').last()).toContainText(ANSWER);
        await expect(page.locator('#chat .mes').last().locator('.mes_text strong')).toHaveText('The Agent finished.');
        await expect(page.locator('#chat .mes').last().locator('.agent-transform-badge')).toBeVisible();
        await expect(page.locator('#neconyan-roleplay-preview')).toHaveCount(0);
        expect(await appearance()).toEqual(beforeAppearance);
        expect(readRoleplayChat(native.scope, locator).records.at(-1).extra.inChatAgentTransformHistory).toHaveLength(1);
        // Let the saved reply's reading-position hold settle before inspecting its controls.
        await page.waitForTimeout(2800);
        await page.locator('#chat').evaluate(node => { node.scrollTop = node.scrollHeight; node.dispatchEvent(new Event('scroll')); });
        const bubble = await page.locator('#chat .mes').last().locator('.mes_text').boundingBox();
        expect(bubble.width).toBeGreaterThan(100);
        expect(bubble.height).toBeGreaterThan(0);
        await page.screenshot({ path: path.join('..', 'screenshots', `return-recovered-${viewport}.png`) });
        expect(app.provider.calls).toHaveLength(1);
    });

    test(`${viewport} stopping Agents saves the completed reply and keeps it after reopening`, async ({ app }) => {
        app.provider.mode.streamReply = { first: 'The server ', rest: 'wrote this reply.' };
        app.provider.mode.reply = { choices: [{ message: { content: 'An unfinished note.' }, finish_reason: 'stop' }] };
        const account = await app.account({ phone, activeConnection: true, configureSettings(settings) {
            settings.oai_settings.stream_openai = true;
            settings.extension_settings.inChatAgents = { globalSettings: { enabled: true, separateRecentChats: false,
                connectionProfile: 'durable', companionConcurrentWithPostGen: true } };
        } });
        const native = owned(app);
        await fs.mkdir(native.directories.inChatAgents, { recursive: true });
        await fs.writeFile(path.join(native.directories.inChatAgents, 'stop-note.json'), JSON.stringify({
            id: 'stop-note', name: 'Stop note', enabled: true, category: 'companion', execution: 'companion', prompt: 'Keep a note.',
        }));
        const locator = await savedChat(account, `Stopped Agents ${viewport}`);
        const page = await account.open({ workspace: false, readyTimeout: 120000 });
        await openChat(page, locator);
        const submitted = page.waitForResponse(acceptedSubmission);
        await page.locator('#send_textarea').fill('Keep the reply when I stop the Agents.');
        await startNativeReply(page);
        const { jobId } = await (await submitted).json();
        try {
            await expect.poll(() => typeof app.provider.mode.finishStream).toBe('function');
            app.provider.mode.hold = 'unused-named-model';
            app.provider.mode.finishStream();
            await expect.poll(() => app.provider.calls.length, { timeout: 30000 }).toBe(2);
            await expect(page.locator('#neconyan-roleplay-preview')).toContainText(ANSWER);
            expect(readRoleplayChat(native.scope, locator).records.at(-1).is_user).toBe(true);
            // Use the same Stop action as the composer, including its abort listener.
            await page.evaluate(async () => (await import('/script.js')).stopGeneration());
            const result = await terminal(account, jobId);
            await expect(page.locator('#neconyan-roleplay-preview')).toHaveCount(0);
            expect(result.state, JSON.stringify(result.error)).toBe('completed');
            expect(readRoleplayChat(native.scope, locator).records.filter(row => row.mes === ANSWER)).toHaveLength(1);
            await expect(page.locator('#chat .mes').last()).toContainText(ANSWER);
            const tourSkip = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
            if (await tourSkip.isVisible()) await tourSkip.click();
            const replyBounds = await page.locator('#chat .mes').last().boundingBox();
            expect(replyBounds.width).toBeLessThanOrEqual(phone ? 393 : 1280);
            await page.screenshot({ path: path.join('..', 'screenshots', `agent-stop-${viewport}-after.png`) });
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 120000 });
            await openChat(page, locator);
            await expect(page.locator('#chat .mes').last()).toContainText(ANSWER);
            expect(app.provider.calls).toHaveLength(2);
        } finally {
            app.provider.mode.finishStream?.();
            await app.release();
        }
    });

    test(`${viewport} a reply stopped while it streams stays in the chat and after reopening`, async ({ app }) => {
        app.provider.mode.streamReply = { first: 'The server ', rest: 'wrote this reply.' };
        const account = await app.account({ phone, activeConnection: true,
            contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {}, configureSettings(settings) {
                settings.oai_settings.stream_openai = true;
            } });
        if (phone) await installIPhoneSafari(account.context);
        const native = owned(app);
        const locator = await savedChat(account, `Stopped stream ${viewport}`);
        const page = await account.open({ workspace: false, readyTimeout: 120000 });
        await openChat(page, locator);
        if (phone) await applyIOSOnlyCss(page);
        const submitted = page.waitForResponse(acceptedSubmission);
        await page.locator('#send_textarea').fill('Keep what you wrote when I stop.');
        await startNativeReply(page);
        const { jobId } = await (await submitted).json();
        try {
            await expect(page.locator('#neconyan-roleplay-preview')).toContainText('The server', { timeout: 60000 });
            const pageSaves = [];
            page.on('request', request => {
                if (new URL(request.url()).pathname === '/api/chats/save') pageSaves.push(request.postData());
            });
            await dismissTour(page);
            await page.screenshot({ path: path.join('..', 'screenshots', `stopped-stream-${viewport}-before-stop.png`) });
            await page.evaluate(async () => (await import('/script.js')).stopGeneration());
            expect((await terminal(account, jobId)).state).toBe('cancelled');
            await expect(page.locator('#neconyan-roleplay-preview')).toHaveCount(0);
            await expect(page.locator('#chat .mes').last()).toContainText('The server');
            await expect.poll(() => readRoleplayChat(native.scope, locator).records.at(-1).mes, { timeout: 30000 })
                .toBe('The server ');
            expect(readRoleplayChat(native.scope, locator).records.at(-2).mes).toBe('Keep what you wrote when I stop.');
            await expect.poll(() => page.evaluate(async () => (await import('/script.js')).isGenerating())).toBe(false);
            await page.screenshot({ path: path.join('..', 'screenshots', `stopped-stream-${viewport}-after-stop.png`) });
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 120000 });
            await openChat(page, locator);
            await expect(page.locator('#chat .mes').last()).toContainText('The server');
            expect(readRoleplayChat(native.scope, locator).records.filter(row => row.mes === 'The server ')).toHaveLength(1);
            expect(pageSaves, 'The server keeps the reply without a browser chat save').toHaveLength(0);
        } finally {
            app.provider.mode.finishStream?.();
            await app.release();
        }
    });

    for (const failure of ['cancelled', 'changed-source']) {
        test(`${viewport} recovered regex survives ${failure} and reopening`, async ({ app }) => {
            app.provider.mode.streamReply = { first: '[MOOD|Calm] The server ', rest: 'wrote this reply.' };
            const account = await app.account({ phone, activeConnection: true,
                contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {}, configureSettings(settings) {
                    settings.oai_settings.stream_openai = true;
                    settings.extension_settings.inChatAgents = { globalSettings: { enabled: true, separateRecentChats: false,
                        connectionProfile: 'durable' } };
                } });
            if (phone) await installIPhoneSafari(account.context);
            const native = owned(app);
            await fs.mkdir(native.directories.inChatAgents, { recursive: true });
            await fs.writeFile(path.join(native.directories.inChatAgents, 'recovery-mood.json'), JSON.stringify({
                id: 'recovery-mood', name: 'Recovery mood', enabled: true, phase: 'post',
                regexScripts: [{ id: 'mood', scriptName: 'Mood display', findRegex: '/\\[MOOD\\|([^\\]]+)\\]/g',
                    replaceString: '<em class="recovery-mood">$1</em>', placement: [2], markdownOnly: true, promptOnly: false }],
            }));
            const locator = await savedChat(account, `Recovered regex ${failure} ${viewport}`);
            const page = await account.open({ workspace: false, readyTimeout: 120000 });
            await openChat(page, locator);
            if (phone) await applyIOSOnlyCss(page);
            const submitted = page.waitForResponse(acceptedSubmission);
            await page.locator('#send_textarea').fill('Keep my reply and its mood formatting.');
            await startNativeReply(page);
            const { jobId } = await (await submitted).json();
            try {
                await expect(page.locator('#neconyan-roleplay-preview .custom-recovery-mood')).toHaveText('Calm', { timeout: 60000 });
                if (failure === 'cancelled') {
                    await page.evaluate(async () => (await import('/script.js')).stopGeneration());
                    expect((await terminal(account, jobId)).state).toBe('cancelled');
                } else {
                    // A concurrent saved edit makes the server refuse its final write.
                    const source = readRoleplayChat(native.scope, locator);
                    source.records.at(-1).mes += ' Edited while replying.';
                    const { instanceId, revision, rawHash } = source;
                    await account.post('/api/chats/save', { avatar_url: locator.avatar, file_name: locator.chat, chat: source.records,
                        roleplay: { account: native.account, source: { instanceId, revision, rawHash }, operationKey: randomUUID() } });
                    app.provider.mode.finishStream();
                    const result = await terminal(account, jobId);
                    expect(result.state).toBe('interrupted');
                    expect(result.error.code).toBe('ROLEPLAY_WORKFLOW_CHILD');
                    const children = await Promise.all(result.children.map(id => account.job(id)));
                    expect(children.some(child => child.error?.code === 'ROLEPLAY_SOURCE_CHANGED')).toBe(true);
                }
                await expect(page.locator('#neconyan-roleplay-preview')).toHaveCount(0);
                const reply = page.locator('#chat .mes').last();
                await expect(reply).toContainText('The server');
                await dismissTour(page);
                await reply.scrollIntoViewIfNeeded();
                await page.screenshot({ path: path.join('..', 'screenshots', `recovered-regex-${viewport}-${failure}.png`) });
                await expect(reply.locator('.custom-recovery-mood')).toHaveText('Calm');
                const appearance = await reply.locator('.custom-recovery-mood').evaluate(node => ({
                    fontStyle: getComputedStyle(node).fontStyle, width: node.getBoundingClientRect().width,
                }));
                expect(appearance.fontStyle).toBe('italic');
                expect(appearance.width).toBeGreaterThan(0);
                const text = '[MOOD|Calm] ' + (failure === 'cancelled' ? 'The server ' : ANSWER);
                await expect.poll(() => readRoleplayChat(native.scope, locator).records.at(-1).mes).toBe(text);
                const snapshot = readRoleplayChat(native.scope, locator).records.at(-1).extra.inChatAgents;
                expect(snapshot.nativeRegexScripts[0].script.id).toBe('mood');
                await page.reload({ waitUntil: 'domcontentloaded' });
                await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 120000 });
                await openChat(page, locator);
                await expect(page.locator('#chat .mes').last().locator('.custom-recovery-mood')).toHaveText('Calm');
                expect(readRoleplayChat(native.scope, locator).records.filter(row => row.mes === text)).toHaveLength(1);
                expect(app.provider.calls).toHaveLength(1);
            } finally {
                app.provider.mode.finishStream?.();
                await app.release();
            }
        });
    }

    for (const together of [false, true]) {
        test(`${viewport} ${together
            ? 'Rerun agents from an interrupted reply runs Companions alongside after-reply Agents when set to'
            : 'an interrupted reply kept in the chat offers Rerun agents'}`, async ({ app }) => {
            app.provider.mode.streamReply = { first: 'The server ', rest: 'wrote this reply.' };
            const account = await app.account({ phone, activeConnection: true,
                contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {}, configureSettings(settings) {
                    settings.oai_settings.stream_openai = true;
                    settings.extension_settings.inChatAgents = { globalSettings: { enabled: true, separateRecentChats: false,
                        connectionProfile: 'durable', hiddenCompanionAgentIds: ['hidden-companion'], companionConcurrentWithPostGen: together } };
                    settings.extension_settings.connectionManager.profiles.push({ id: 'companion', name: 'Automatic Companion',
                        api: 'custom', mode: 'cc', model: 'automatic-companion', 'api-url': app.provider.url });
                    settings.extension_settings.connectionManager.profiles.push({ id: 'reviser', name: 'After-reply Agent',
                        api: 'custom', mode: 'cc', model: 'post-reviser', 'api-url': app.provider.url });
                } });
            if (phone) await installIPhoneSafari(account.context);
            const native = owned(app);
            await fs.mkdir(native.directories.inChatAgents, { recursive: true });
            await fs.writeFile(path.join(native.directories.inChatAgents, 'interrupted-reviser.json'), JSON.stringify({
                id: 'interrupted-reviser', name: 'Interrupted reviser', enabled: true, phase: 'post',
                connectionProfile: 'reviser', prompt: 'Revise the reply.', postProcess: { enabled: false, promptTransformEnabled: true },
            }));
            for (const [id, trigger, enabled] of [['auto-companion', 'auto', true], ['manual-companion', 'manual', true],
                ['hidden-companion', 'auto', true], ['disabled-companion', 'auto', false]]) {
                await fs.writeFile(path.join(native.directories.inChatAgents, `${id}.json`), JSON.stringify({ id, name: id, enabled,
                    execution: 'companion', category: 'companion', phase: 'post', prompt: `Write a note for ${id}.`,
                    connectionProfile: 'companion', companion: { trigger, contextMessages: 10, format: 'markdown', displayMode: 'card' } }));
            }
            const locator = await savedChat(account, `Interrupted rerun ${together ? 'together ' : ''}${viewport}`);
            const page = await account.open({ workspace: false, readyTimeout: 120000 });
            await expect(page.locator('#ica--setupSave')).toBeEnabled();
            await openChat(page, locator);
            if (phone) await applyIOSOnlyCss(page);
            const submitted = page.waitForResponse(acceptedSubmission);
            await page.locator('#send_textarea').fill('Keep my reply when the chat changes.');
            await startNativeReply(page);
            const { jobId } = await (await submitted).json();
            try {
                await expect(page.locator('#neconyan-roleplay-preview')).toContainText('The server', { timeout: 60000 });
                // A concurrent saved edit makes the server refuse its final write and keep the text instead.
                const source = readRoleplayChat(native.scope, locator);
                source.records.at(-1).mes += ' Edited while replying.';
                const { instanceId, revision, rawHash } = source;
                await account.post('/api/chats/save', { avatar_url: locator.avatar, file_name: locator.chat, chat: source.records,
                    roleplay: { account: native.account, source: { instanceId, revision, rawHash }, operationKey: randomUUID() } });
                app.provider.mode.finishStream();
                expect((await terminal(account, jobId)).state).toBe('interrupted');
                const notice = page.locator('.toast-error').filter({ hasText: 'Reply interrupted' });
                await expect(notice).toContainText('The text written so far was saved in this chat.', { timeout: 30000 });
                await dismissTour(page);
                if (!together) await page.screenshot({ path: path.join('..', 'screenshots', `interrupted-rerun-${viewport}.png`) });
                const rerun = notice.getByRole('button', { name: 'Rerun agents', exact: true });
                await expect(rerun).toBeVisible();
                // The notice waits for a choice instead of timing out under the reader.
                await delay(6000);
                await expect(rerun).toBeVisible();
                await page.locator('#chat .mes').last().locator('.mes_edit').dispatchEvent('click');
                await expect(page.locator('#chat .mes').last().locator('.edit_textarea')).toBeVisible();
                const calls = app.provider.calls.length;
                app.provider.mode.streamReply = null;
                app.provider.mode.reply = body => ({ choices: [{ message: { role: 'assistant',
                    content: body.model === 'automatic-companion' ? 'The automatic Companion was rerun.' : `${ANSWER} Revised by the after-reply Agent.` } }] });
                await rerun.click();
                await expect(notice).toHaveCount(0);
                await expect(page.locator('#chat .mes').last()).toContainText('Revised by the after-reply Agent.', { timeout: 30000 });
                await expect.poll(() => page.evaluate(async () => (await import('/script.js')).chat.at(-1)
                    ?.extra?.inChatAgentCompanionResults?.['auto-companion']?.content)).toBe('The automatic Companion was rerun.');
                const retryCalls = app.provider.calls.slice(calls);
                if (together) {
                    // Run together, the Companion reads the reply as the after-reply Agent found it.
                    expect(retryCalls.map(call => call.model).sort()).toEqual(['automatic-companion', 'post-reviser']);
                    expect(JSON.stringify(retryCalls.find(call => call.model === 'automatic-companion'))).not.toContain('Revised by the after-reply Agent.');
                } else {
                    expect(retryCalls.map(call => call.model)).toEqual(['post-reviser', 'automatic-companion']);
                    expect(JSON.stringify(retryCalls[1])).toContain('Revised by the after-reply Agent.');
                }
            } finally {
                app.provider.mode.finishStream?.();
                await app.release();
            }
        });
    }

    for (const departure of ['closed', 'another chat', 'hidden']) {
        test(`${viewport} a reply stopped with the page ${departure} is kept by the server exactly once`, async ({ app }, info) => {
            app.provider.mode.streamReply = { first: 'The server ', rest: 'wrote this reply.' };
            const account = await app.account({ phone, activeConnection: true,
                contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {}, configureSettings(settings) {
                    settings.oai_settings.stream_openai = true;
                } });
            if (phone) await installIPhoneSafari(account.context);
            const native = owned(app);
            const locator = await savedChat(account, `Away stop ${departure} ${viewport}`);
            const other = departure === 'another chat' ? await savedChat(account, `Other chat ${viewport}`) : null;
            let page = await account.open({ workspace: false, readyTimeout: 120000 });
            await openChat(page, locator);
            if (phone) await applyIOSOnlyCss(page);
            const submitted = page.waitForResponse(acceptedSubmission);
            await page.locator('#send_textarea').fill('Keep the text even if I leave.');
            await startNativeReply(page);
            const { jobId } = await (await submitted).json();
            try {
                await expect(page.locator('#neconyan-roleplay-preview')).toContainText('The server');
                const pageSaves = [];
                account.context.on('request', request => {
                    if (new URL(request.url()).pathname === '/api/chats/save') pageSaves.push(request.postData());
                });
                if (departure === 'closed') await page.close();
                else if (other) await openChat(page, other);
                else await page.evaluate(() => {
                    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
                    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
                    document.dispatchEvent(new Event('visibilitychange'));
                });
                // The server receives text the departed page has never seen.
                app.provider.mode.writeStream('kept writing while you were away.');
                // Read the real preview stream from a separate HTTP client as a barrier.
                const controller = new AbortController();
                const cookie = (await account.context.cookies()).map(item => `${item.name}=${item.value}`).join('; ');
                const response = await fetch(`${app.url}/api/jobs/${jobId}/preview`, {
                    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]), headers: { Cookie: cookie },
                });
                try {
                    expect(response.ok).toBe(true);
                    const reader = response.body.getReader();
                    let received = '';
                    while (!received.includes('kept writing while you were away.')) {
                        const { value, done } = await reader.read();
                        if (done) throw new Error(`Preview ended before the server received the additional text: ${JSON.stringify(await account.job(jobId))}`);
                        received += new TextDecoder().decode(value);
                    }
                } finally { controller.abort(); }
                await account.post(`/api/jobs/${jobId}/cancel`);
                expect((await terminal(account, jobId)).state).toBe('cancelled');
                const kept = 'The server kept writing while you were away.';
                const persistedBeforeReturn = readRoleplayChat(native.scope, locator).records;
                if (departure === 'closed') page = await account.open({ workspace: false, readyTimeout: 120000 });
                else if (departure === 'hidden') await page.evaluate(() => {
                    delete document.visibilityState;
                    delete document.hidden;
                    document.dispatchEvent(new Event('visibilitychange'));
                });
                await openChat(page, locator);
                if (phone) await applyIOSOnlyCss(page);
                await dismissTour(page);
                // Returning to the chat lets the kept-reply refresh redraw this list. Wait for
                // the retained row, then scroll the stable container the redraw cannot detach.
                await expect(page.locator('#chat .mes').last()).toContainText(kept);
                await page.locator('#chat').evaluate(node => { node.scrollTop = node.scrollHeight; node.dispatchEvent(new Event('scroll')); });
                await page.screenshot({ path: path.join('..', 'screenshots', `away-stop-${departure.replaceAll(' ', '-')}-${viewport}.png`) });
                expect(persistedBeforeReturn.filter(row => row.mes === kept), 'Server saved all text before any page returned').toHaveLength(1);
                await expect.poll(() => page.evaluate(async () => (await import('/script.js')).isGenerating())).toBe(false);
                await page.reload({ waitUntil: 'domcontentloaded' });
                await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 120000 });
                await openChat(page, locator);
                await expect(page.locator('#chat .mes').last()).toContainText(kept);
                expect(readRoleplayChat(native.scope, locator).records.filter(row => row.mes === kept)).toHaveLength(1);
                expect(pageSaves, 'No page saves an incomplete copy after cancellation').toHaveLength(0);
                expect(app.provider.calls).toHaveLength(1);
            } catch (error) {
                await info.attach('away-stop-error', { body: String(error.stack || error), contentType: 'text/plain' });
                const diagnosticPath = info.outputPath('away-stop-diagnostics.json');
                await fs.writeFile(diagnosticPath, JSON.stringify({
                    job: await account.job(jobId),
                    records: readRoleplayChat(native.scope, locator).records,
                    serverOutput: app.serverOutput,
                    page: page.isClosed() ? null : await page.evaluate(async () => {
                        const core = await import('/script.js');
                        return { chat: core.getCurrentChatId(), generating: core.isGenerating(), hidden: document.hidden,
                            messages: core.chat.map(row => row.mes) };
                    }),
                }, null, 2));
                await info.attach('away-stop-diagnostics', { path: diagnosticPath, contentType: 'application/json' });
                throw error;
            } finally {
                app.provider.mode.finishStream?.();
                await app.release();
            }
        });
    }

    test(`${viewport} a broken provider stream keeps its partial reply and shows the failure`, async ({ app }) => {
        const partial = 'This reply was cut short by the provider.';
        app.provider.mode.streamReply = { first: partial, rest: 'This must never arrive.' };
        const account = await app.account({ phone, activeConnection: true,
            contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {}, configureSettings(settings) {
                settings.oai_settings.stream_openai = true;
            } });
        if (phone) await installIPhoneSafari(account.context);
        const native = owned(app);
        const locator = await savedChat(account, `Failed partial ${viewport}`);
        const page = await account.open({ workspace: false, readyTimeout: 120000 });
        await openChat(page, locator);
        if (phone) await applyIOSOnlyCss(page);
        const submitted = page.waitForResponse(acceptedSubmission);
        await page.locator('#send_textarea').fill('Keep what arrives if the connection fails.');
        await startNativeReply(page);
        const { jobId } = await (await submitted).json();
        try {
            await expect(page.locator('#neconyan-roleplay-preview')).toContainText(partial);
            // Start recording only after setup has settled, so an unrelated startup
            // toast cannot stand in for reporting this provider failure.
            await page.evaluate(() => {
                window.__replyFailureNotices = [];
                const seen = new WeakSet(document.querySelectorAll('#toast-container .toast-error, #toast-container .toast-warning'));
                window.__replyFailureObserver = new window.MutationObserver(() => {
                    for (const notice of document.querySelectorAll('#toast-container .toast-error, #toast-container .toast-warning')) {
                        if (!seen.has(notice)) {
                            window.__replyFailureNotices.push(notice.textContent);
                            seen.add(notice);
                        }
                    }
                });
                window.__replyFailureObserver.observe(document.body, { childList: true, subtree: true });
            });
            app.provider.mode.failStream();
            // The workflow reports an interrupted child, preserving the provider
            // failure without automatically repeating a possibly charged call.
            const stopped = await terminal(account, jobId);
            expect(stopped.state).toBe('interrupted');
            expect(stopped.error.code).toBe('ROLEPLAY_WORKFLOW_CHILD');
            await expect(page.locator('#chat .mes').last()).toContainText(partial);
            await expect.poll(() => page.evaluate(() => window.__replyFailureNotices)).not.toEqual([]);
            const notices = await page.evaluate(() => {
                window.__replyFailureObserver.disconnect();
                return window.__replyFailureNotices.join('\n');
            });
            expect(notices).not.toContain('Reply stopped');
            expect(readRoleplayChat(native.scope, locator).records.filter(row => row.mes === partial)).toHaveLength(1);
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 120000 });
            await openChat(page, locator);
            await expect(page.locator('#chat .mes').last()).toContainText(partial);
            expect(app.provider.calls).toHaveLength(1);
        } finally {
            app.provider.mode.finishStream?.();
            await app.release();
        }
    });

    test(`${viewport} editing the chat and leaving during Agents keeps the completed reply and reasoning`, async ({ app }) => {
        app.provider.mode.streamReply = { first: 'The server ', rest: 'wrote this reply.', reasoning: 'Keep this reasoning too.' };
        app.provider.mode.reply = { choices: [{ message: { content: 'A Companion note.' }, finish_reason: 'stop' }] };
        app.provider.mode.hold = 'unused-named-model';
        const account = await app.account({ phone, activeConnection: true,
            contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {}, configureSettings(settings) {
                settings.oai_settings.stream_openai = true;
                settings.extension_settings.inChatAgents = { globalSettings: { enabled: true, separateRecentChats: false,
                    connectionProfile: 'durable', companionConcurrentWithPostGen: true } };
            } });
        if (phone) await installIPhoneSafari(account.context);
        const native = owned(app);
        await fs.mkdir(native.directories.inChatAgents, { recursive: true });
        await fs.writeFile(path.join(native.directories.inChatAgents, 'edited-note.json'), JSON.stringify({
            id: 'edited-note', name: 'Edited note', enabled: true, category: 'companion', execution: 'companion', prompt: 'Keep a note.',
        }));
        const locator = await savedChat(account, `Edited during Agents ${viewport}`);
        let page = await account.open({ workspace: false, readyTimeout: 120000 });
        await openChat(page, locator);
        if (phone) await applyIOSOnlyCss(page);
        const submitted = page.waitForResponse(acceptedSubmission);
        await page.locator('#send_textarea').fill('Keep the answer if I edit another message.');
        await startNativeReply(page);
        const { jobId } = await (await submitted).json();
        try {
            await expect(page.locator('#neconyan-roleplay-preview')).toContainText('The server');
            app.provider.mode.finishStream();
            await expect.poll(() => app.provider.calls.length).toBe(2);
            await expect(page.locator('#neconyan-roleplay-preview')).toContainText(ANSWER);
            await page.evaluate(async () => {
                const core = await import('/script.js');
                core.chat[0].mes = 'Edited retained answer.';
                await core.saveChat();
            });
            await page.close();
            await app.release();
            await terminal(account, jobId);
            await expect.poll(() => readRoleplayChat(native.scope, locator).records.filter(row => row.mes === ANSWER).length).toBe(1);
            const records = readRoleplayChat(native.scope, locator).records;
            expect(records[1].mes).toBe('Edited retained answer.');
            expect(records.at(-1).extra.reasoning).toBe('Keep this reasoning too.');
            page = await account.open({ workspace: false, readyTimeout: 120000 });
            await openChat(page, locator, 'Edited retained answer.');
            await expect(page.locator('#chat .mes').last()).toContainText(ANSWER);
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 120000 });
            await openChat(page, locator, 'Edited retained answer.');
            await expect(page.locator('#chat .mes').last()).toContainText(ANSWER);
            expect(readRoleplayChat(native.scope, locator).records.filter(row => row.mes === ANSWER)).toHaveLength(1);
        } finally {
            app.provider.mode.finishStream?.();
            await app.release();
        }
    });

    test(`${viewport} streamed text paints promptly and steadily before completion`, async ({ app }, info) => {
        app.provider.mode.streamReply = { first: 'First words', rest: ' Finished.' };
        const account = await app.account({ phone, activeConnection: true,
            contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {}, configureSettings(settings) {
                settings.oai_settings.stream_openai = true;
            } });
        if (phone) await installIPhoneSafari(account.context);
        const locator = await savedChat(account, `Paint timing ${viewport}`);
        const page = await account.open({ workspace: false, readyTimeout: 120000 });
        await openChat(page, locator);
        if (phone) await applyIOSOnlyCss(page);
        await page.evaluate(() => {
            window.replyPaints = [];
            let previous = '';
            const sample = () => {
                const text = document.querySelector('#neconyan-roleplay-preview .mes_text')?.textContent || '';
                if (text && text !== previous) {
                    window.replyPaints.push({ text, at: Date.now() });
                    previous = text;
                }
                window.replyPaintFrame = window.requestAnimationFrame(sample);
            };
            window.replyPaintFrame = window.requestAnimationFrame(sample);
        });
        const submitted = page.waitForResponse(acceptedSubmission);
        await page.locator('#send_textarea').fill('Show each part as it arrives.');
        await startNativeReply(page);
        const { jobId } = await (await submitted).json();
        try {
            await expect.poll(() => page.evaluate(() => window.replyPaints.some(paint => paint.text.includes('First words')))).toBe(true);
            const sent = [];
            for (let index = 1; index <= 6; index++) {
                const text = ` part${index}`;
                sent.push({ text, at: Date.now() });
                app.provider.mode.writeStream(text);
                await delay(250);
            }
            await expect(page.locator('#neconyan-roleplay-preview')).toContainText('part6');
            await expect.poll(() => page.evaluate(() => window.replyPaints.some(paint => paint.text.includes('part6')))).toBe(true);
            const paints = await page.evaluate(() => window.replyPaints);
            const firstPaintMs = paints.find(paint => paint.text.includes('First words')).at - app.provider.calls[0].firstTokenAt;
            const chunkPaintMs = sent.map(chunk => paints.find(paint => paint.text.includes(chunk.text.trim())).at - chunk.at);
            const timingPath = info.outputPath('stream-paint-timing.json');
            await fs.writeFile(timingPath, JSON.stringify({ viewport, firstPaintMs, chunkPaintMs, paints, sent }, null, 2));
            await info.attach('stream-paint-timing', { contentType: 'application/json', path: timingPath });
            expect(firstPaintMs, 'First provider text reaches a foreground animation frame promptly').toBeLessThan(2000);
            expect(Math.max(...chunkPaintMs), 'Each streamed part reaches a foreground animation frame promptly').toBeLessThan(1500);
            expect(new Set(sent.map(chunk => paints.find(paint => paint.text.includes(chunk.text.trim())).at)).size).toBeGreaterThanOrEqual(3);
            expect(app.provider.calls[0].completedAt).toBeNull();
            app.provider.mode.finishStream();
            await account.settled(jobId);
            await expect(page.locator('#chat .mes').last()).toContainText('part6 Finished.');
        } finally {
            await page.evaluate(() => window.cancelAnimationFrame(window.replyPaintFrame));
            app.provider.mode.finishStream?.();
            await app.release();
        }
    });

    test(`${viewport} leaving before the first token submits without a paint and finishes with the page frozen`, async ({ app }) => {
        app.provider.mode.hold = 'conversation-fixture';
        app.provider.mode.streamReply = { first: 'The server ', rest: 'wrote this reply.' };
        app.provider.mode.reply = { choices: [{ message: { content: 'A background Companion note.' }, finish_reason: 'stop' }] };
        const account = await app.account({ phone, activeConnection: true,
            contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {},
            configureSettings: settings => {
                settings.oai_settings.stream_openai = true;
                settings.extension_settings.inChatAgents = {
                    globalSettings: {
                        enabled: true,
                        separateRecentChats: false,
                        connectionProfile: 'durable',
                        companionConcurrentWithPostGen: true,
                    },
                };
            } });
        if (phone) await installIPhoneSafari(account.context);
        const native = owned(app);
        await fs.mkdir(native.directories.inChatAgents, { recursive: true });
        await fs.writeFile(path.join(native.directories.inChatAgents, 'bg-note.json'), JSON.stringify({
            id: 'bg-note',
            name: 'Background note',
            enabled: true,
            category: 'companion',
            execution: 'companion',
            prompt: 'Keep a note.',
            feedback: { enabled: true },
        }));
        const locator = await savedChat(account, `Background send ${viewport}`, {
            inChatAgentCompanionResults: { 'bg-note': { status: 'done', content: 'Earlier note.' } },
        });
        const page = await account.open({ workspace: false, readyTimeout: 120000 });
        await openChat(page, locator);
        if (phone) await applyIOSOnlyCss(page);
        await page.evaluate(async () => {
            const core = await import('/script.js');
            await core.Generate('normal', { suppressUserMessage: true }, true);
        });
        await page.evaluate(() => {
            const context = window.SillyTavern.getContext();
            context.eventSource.once(context.eventTypes.USER_MESSAGE_RENDERED, () => {
                // Headless Chromium keeps painting background tabs. Model Safari's
                // paused frames at the exact point before Generate submits its work.
                const request = window.requestAnimationFrame;
                const cancel = window.cancelAnimationFrame;
                const frames = new Map();
                let nextId = -1;
                window.requestAnimationFrame = callback => {
                    const id = nextId--;
                    frames.set(id, callback);
                    return id;
                };
                window.cancelAnimationFrame = id => frames.delete(id) || cancel.call(window, id);
                Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
                Object.defineProperty(document, 'hidden', { configurable: true, value: true });
                document.dispatchEvent(new Event('visibilitychange'));
                window.restoreBackgroundSend = () => {
                    window.requestAnimationFrame = request;
                    window.cancelAnimationFrame = cancel;
                    delete document.visibilityState;
                    delete document.hidden;
                    for (const callback of frames.values()) request.call(window, callback);
                    document.dispatchEvent(new Event('visibilitychange'));
                };
            });
        });
        const client = await account.context.newCDPSession(page);
        const submissions = [];
        page.on('response', response => { if (acceptedSubmission(response)) submissions.push(response); });
        await page.locator('#send_textarea').fill('Start my reply even if I leave immediately.');
        await startNativeReply(page);
        try {
            await expect.poll(() => app.provider.calls.length, { timeout: 15000,
                message: 'The provider starts without a foreground animation frame' }).toBe(1);
            expect(await page.evaluate(() => document.visibilityState)).toBe('hidden');
            expect(app.provider.calls[0].completedAt).toBeNull();
            expect(app.provider.calls[0].firstTokenAt).toBeUndefined();
            expect(app.provider.calls[0].stream).toBe(true);
            await expect.poll(() => submissions.length).toBe(1);
            const response = submissions[0];
            expect(response.status(), await response.text()).toBe(202);
            const { jobId } = await response.json();
            await client.send('Page.setWebLifecycleState', { state: 'frozen' });
            await app.release();
            await expect.poll(() => typeof app.provider.mode.finishStream).toBe('function');
            app.provider.mode.finishStream();
            await expect.poll(() => app.provider.calls.length, { timeout: 15000,
                message: 'The Companion agent runs immediately after the main generation ends while hidden' }).toBe(2);
            await account.settled(jobId);
            const records = readRoleplayChat(native.scope, locator).records;
            expect(records.filter(row => row.mes === ANSWER)).toHaveLength(1);
            expect(records.filter(row => row.mes === 'Start my reply even if I leave immediately.')).toHaveLength(1);
            expect(records.at(-1).extra.inChatAgentCompanionResults['bg-note'].status).toBe('done');
            expect(records.at(-1).extra.inChatAgentCompanionResults['bg-note'].content).toBe('A background Companion note.');
        } finally {
            app.provider.mode.finishStream?.();
            await client.send('Page.setWebLifecycleState', { state: 'active' });
            await page.bringToFront();
            await page.evaluate(() => window.restoreBackgroundSend?.());
            await client.detach();
            await app.release();
        }
        await expect(page.locator('#chat .mes').last()).toContainText(ANSWER, { timeout: 30000 });
        await expect.poll(() => page.evaluate(async () => (await import('/script.js')).isGenerating()), { timeout: 30000 }).toBe(false);
        expect(app.provider.calls).toHaveLength(2);
        expect(submissions).toHaveLength(1);
    });

    test(`${viewport} live Roleplay text appears before completion and remains visible while Companions run`, async ({ app }, info) => {
        app.provider.mode.streamReply = { first: 'First words', rest: ' and the finished reply.', reasoning: 'Considering the answer.', holdReasoning: true };
        app.provider.mode.reply = { choices: [{ message: { content: 'A saved Companion note.' }, finish_reason: 'stop' }] };
        app.provider.mode.hold = 'unused-named-model';
        const account = await app.account({ phone, activeConnection: true, configureSettings(saved) {
            saved.oai_settings.stream_openai = true;
            saved.power_user.message_token_count_enabled = true;
            saved.power_user.timestamp_model_name = true;
            saved.power_user.timestamp_model_icon = false;
            saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, separateRecentChats: false,
                connectionProfile: 'durable', companionConcurrentWithPostGen: true } };
        } });
        const native = owned(app);
        await fs.mkdir(native.directories.inChatAgents, { recursive: true });
        await fs.writeFile(path.join(native.directories.inChatAgents, 'live-note.json'), JSON.stringify({
            id: 'live-note', name: 'Live note', enabled: true, category: 'companion', execution: 'companion', prompt: 'Keep a note.',
        }));
        const locator = await savedChat(account, `Live preview ${viewport}`);
        const page = await account.open({ workspace: false, readyTimeout: 120000 });
        await openChat(page, locator);
        const submitted = page.waitForResponse(acceptedSubmission);
        await page.locator('#send_textarea').fill('Show the reply as it arrives.');
        await startNativeReply(page);
        const response = await submitted;
        expect(response.status(), await response.text()).toBe(202);
        const { jobId } = await response.json();
        const preview = page.locator('#neconyan-roleplay-preview');
        let firstCount;
        let thinkingSeconds;
        try {
            const thinking = preview.locator('.mes_reasoning_header_title');
            await expect(thinking).toBeVisible({ timeout: 60000 });
            await expect.poll(async () => Number(await thinking.getAttribute('data-duration'))).toBeGreaterThan(1);
            const initialSeconds = Number(await thinking.getAttribute('data-duration'));
            await expect.poll(async () => Number(await thinking.getAttribute('data-duration'))).toBeGreaterThan(initialSeconds);
            app.provider.mode.finishReasoning();
            await expect(preview).toContainText('First words', { timeout: 60000 });
            thinkingSeconds = Number(await thinking.getAttribute('data-duration'));
            await expect(preview.locator('.tokenCounterDisplay')).toHaveText(/^[1-9]\d*t$/);
            await expect(preview.locator('.tokenCounterDisplay')).toBeVisible();
            firstCount = parseInt(await preview.locator('.tokenCounterDisplay').textContent());
            await expect(preview.locator('.timestamp-model')).toHaveCount(1);
            await expect(preview.locator('.timestamp-model')).toBeVisible();
            expect(app.provider.calls[0].stream).toBe(true);
            expect(app.provider.calls[0].completedAt).toBeNull();
            expect(readRoleplayChat(native.scope, locator).records.at(-1).is_user).toBe(true);
            expect(await page.evaluate(() => window.SillyTavern.getContext().chat.at(-1).is_user)).toBe(true);
            const geometry = await preview.boundingBox();
            expect(geometry.width).toBeGreaterThan(0);
            expect(geometry.x + geometry.width).toBeLessThanOrEqual(phone ? 393 : 1280);
            app.provider.mode.finishStream();
            await expect(preview).toContainText('First words and the finished reply.', { timeout: 30000 });
            await expect.poll(() => app.provider.calls.length, { timeout: 30000 }).toBe(2);
            await expect.poll(async () => parseInt(await preview.locator('.tokenCounterDisplay').textContent())).toBeGreaterThan(firstCount);
            await expect(thinking).toHaveAttribute('data-duration', String(thinkingSeconds));
            expect(app.provider.calls[1].completedAt).toBeNull();
            expect(readRoleplayChat(native.scope, locator).records.at(-1).is_user).toBe(true);
            await page.screenshot({ path: info.outputPath('live-reply-with-companion-pending.png') });
            // Reopening only observes the existing reply; it cannot pay for another one.
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 120000 });
            await openChat(page, locator);
            await page.evaluate(async () => (await import('/scripts/neconyan-conversation/roleplay-workflows.js')).resumeNativeRoleplayWorkflowObservation());
            await expect(preview).toContainText('First words and the finished reply.', { timeout: 30000 });
            expect(app.provider.calls).toHaveLength(2);
            await page.evaluate(() => { window.retainedMessage = document.querySelector('#chat .mes[mesid="0"]'); });
        } finally {
            app.provider.mode.finishReasoning?.();
            app.provider.mode.finishStream?.();
            await app.release();
        }
        await account.settled(jobId);
        await expect(page.locator('#chat .mes').last()).toContainText('First words and the finished reply.', { timeout: 30000 });
        await expect(preview).toHaveCount(0);
        // The saved reply joins the chat in place: earlier messages are not drawn again.
        expect(await page.evaluate(() => Boolean(window.retainedMessage?.isConnected)
            && window.retainedMessage === document.querySelector('#chat .mes[mesid="0"]'))).toBe(true);
        const records = readRoleplayChat(native.scope, locator).records;
        expect(records.filter(row => row.mes === 'First words and the finished reply.')).toHaveLength(1);
        expect(records.at(-1).extra.inChatAgentCompanionResults['live-note'].status).toBe('done');
        expect(records.at(-1).extra.token_count).toBeGreaterThan(firstCount);
        expect(records.at(-1).extra.model).toBe(app.provider.calls[0].model);
        expect(records.at(-1).extra.reasoning_duration / 1000).toBe(thinkingSeconds);
        await expect(page.locator('#chat .mes').last().locator('.mes_reasoning_header_title')).toHaveAttribute('data-duration', String(thinkingSeconds));
        await expect(page.locator('#chat .mes').last().locator('.tokenCounterDisplay')).toHaveText(`${records.at(-1).extra.token_count}t`);
        await expect(page.locator('#chat .mes').last().locator('.timestamp-model')).toHaveCount(1);
        expect(app.provider.calls).toHaveLength(2);
    });

    test(`${viewport} a server reply that asks Quick Image Gen for a picture shows its words live before and after the tool`, async ({ app }, info) => {
        const picture = 'Nova holding up a charcoal sketch of the harbour';
        const draw = { text: 'Let me draw that.', parts: [{ id: 'call-picture', type: 'function', function: { name: 'generate_image', arguments: '{"prompt":"' } },
            { function: { arguments: JSON.stringify(picture).slice(1, -1) + '"}' } }] };
        app.provider.mode.streamReply = body => (body.tools || []).some(tool => tool.function?.name === 'generate_image')
            && !(body.messages || []).some(message => message.role === 'tool') ? { toolCall: draw } : { first: 'She waves', rest: ' back, grinning.' };
        const images = await app.images();
        // Quick Image Gen rejects 1x1 and blank pictures in the browser, so the fixture paints a striped picture.
        const size = 160;
        const chunk = (type, data) => {
            const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
            const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type), data])));
            return Buffer.concat([length, Buffer.from(type), data, crc]);
        };
        const header = Buffer.alloc(13); header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header.set([8, 2, 0, 0, 0], 8);
        const rows = [];
        for (let y = 0; y < size; y++) {
            rows.push(0);
            for (let x = 0; x < size; x++) rows.push(x * 15, y * 15, (x + y) % 2 ? 200 : 40);
        }
        images.mode.reply = { images: [Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
            chunk('IDAT', zlib.deflateSync(Buffer.from(rows))), chunk('IEND', Buffer.alloc(0))]).toString('base64')] };
        const account = await app.account({ phone, activeConnection: true, contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {}, configureSettings(saved) {
            saved.oai_settings.stream_openai = true;
            saved.oai_settings.function_calling = true;
            saved.extension_settings['quick-image-gen'] = { provider: 'local', localUrl: images.url.replace(/\/v1$/, ''),
                localType: 'stable-diffusion', a1111Model: 'nova.safetensors', sampler: 'euler_a', setupWizardSeen: true, functionTool: true };
        } });
        if (phone) await installIPhoneSafari(account.context);
        const locator = await savedChat(account, `Live tool reply ${viewport}`);
        const page = await account.open({ workspace: false, readyTimeout: 120000 });
        await page.addLocatorHandler(page.locator('#qig-setup-wizard'), async () => {
            await page.evaluate(() => document.querySelector('#qig-setup-wizard')?.remove());
        });
        await openChat(page, locator);
        if (phone) await applyIOSOnlyCss(page);
        const tooled = () => app.provider.calls.filter(call => (call.tools || []).some(tool => tool.function?.name === 'generate_image'));
        const submitted = page.waitForResponse(acceptedSubmission);
        await page.locator('#send_textarea').fill('Can I see what you drew?');
        await startNativeReply(page);
        const { jobId } = await (await submitted).json();
        const preview = page.locator('#neconyan-roleplay-preview');
        try {
            // The turn that asks for the picture streams like any other instead of waiting for the whole answer.
            await expect(preview).toContainText('Let me draw that.', { timeout: 60000 });
            expect(tooled()).toHaveLength(1);
            expect(tooled()[0].stream).toBe(true);
            expect(tooled()[0].completedAt).toBeNull();
            await page.screenshot({ path: info.outputPath('tool-reply-asking.png') });
            app.provider.mode.finishStream();
            await expect(preview).not.toContainText('Let me draw that.', { timeout: 60000 });
            await expect.poll(() => tooled().length, { timeout: 90000 }).toBe(2);
            // Words written beside the picture request are dropped, so they never return while the picture is drawn or after it.
            await expect(preview).toContainText('She waves', { timeout: 60000 });
            expect(tooled()[1].stream).toBe(true);
            expect(tooled()[1].completedAt).toBeNull();
            expect(images.calls.length).toBe(1);
            expect(images.calls[0].body.prompt).toContain(picture);
            expect(await preview.textContent()).not.toContain('Let me draw that.');
            await page.screenshot({ path: info.outputPath('tool-reply-streaming.png') });
            app.provider.mode.finishStream();
            await account.settled(jobId);
            await expect(page.locator('#chat .mes').last()).toContainText('She waves back, grinning.', { timeout: 60000 });
            await expect(preview).toHaveCount(0);
            const reply = readRoleplayChat(owned(app).scope, locator).records.at(-1);
            expect(reply.mes).toBe('She waves back, grinning.');
            expect(reply.extra.media).toHaveLength(1);
            expect(reply.extra.media[0].source).toBe('generated');
            await expect.poll(async () => (await page.evaluate(async () => (await import('/script.js')).chat.at(-1).extra?.media?.length ?? 0)), { timeout: 30000 }).toBe(1);
            await expect(page.locator('#chat .mes').last().locator('img').first()).toBeVisible();
            expect(tooled()).toHaveLength(2);
        } finally {
            app.provider.mode.finishStream?.();
            await app.release();
        }
    });

    test(`${viewport} a live preview whose connection went silent in the background catches up`, async ({ app }) => {
        app.provider.mode.streamReply = { first: 'First words', rest: ' and the finished reply.' };
        app.provider.mode.reply = { choices: [{ message: { content: 'A saved Companion note.' }, finish_reason: 'stop' }] };
        app.provider.mode.hold = 'unused-named-model';
        const account = await app.account({ phone, activeConnection: true,
            contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {}, configureSettings(saved) {
                saved.oai_settings.stream_openai = true;
                saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, separateRecentChats: false,
                    connectionProfile: 'durable', companionConcurrentWithPostGen: true } };
            } });
        if (phone) await installIPhoneSafari(account.context);
        const native = owned(app);
        await fs.mkdir(native.directories.inChatAgents, { recursive: true });
        await fs.writeFile(path.join(native.directories.inChatAgents, 'silent-note.json'), JSON.stringify({
            id: 'silent-note', name: 'Silent note', enabled: true, category: 'companion', execution: 'companion', prompt: 'Keep a note.',
        }));
        const locator = await savedChat(account, `Silent preview ${viewport}`);
        const page = await account.open({ workspace: false, readyTimeout: 120000 });
        await openChat(page, locator);
        if (phone) await applyIOSOnlyCss(page);
        await page.evaluate(() => {
            // A suspended phone tab can lose a streaming connection without any error:
            // the reader simply never hears from it again until it gives up itself.
            const original = window.fetch;
            const open = new Set();
            window.previewAttempts = 0;
            window.previewLive = () => [...open].filter(connection => !connection.silent).length;
            window.previewOpen = () => open.size;
            window.silencePreviews = () => { for (const connection of open) connection.silent = true; };
            window.fetch = async (input, init = {}) => {
                const url = typeof input === 'string' ? input : input.url;
                // Match on the parsed pathname: the observer appends its frames query,
                // and a raw-URL suffix match would miss the connection silently.
                if (!/\/api\/jobs\/[^/]+\/preview$/.test(new URL(url, window.location.href).pathname)) return original(input, init);
                window.previewAttempts += 1;
                const response = await original(input, init);
                if (!response.ok || !response.body) return response;
                const connection = { silent: false };
                const source = response.body.getReader();
                // A suspended reader, including its cancellation, need not settle when
                // fetch is aborted. The observer must abandon it independently.
                const lost = () => new Promise(() => {});
                open.add(connection);
                const body = new ReadableStream({
                    async pull(controller) {
                        try {
                            if (connection.silent) { void source.cancel().catch(() => {}); await lost(); }
                            const chunk = await source.read();
                            if (connection.silent) { void source.cancel().catch(() => {}); await lost(); }
                            if (chunk.done) { open.delete(connection); controller.close(); } else controller.enqueue(chunk.value);
                        } catch (error) { open.delete(connection); throw error; }
                    },
                    cancel() {
                        open.delete(connection);
                        void source.cancel().catch(() => {});
                        return connection.silent ? lost() : undefined;
                    },
                });
                return new Response(body, { status: response.status, headers: response.headers });
            };
        });
        const setVisibility = state => page.evaluate(state => {
            if (state === 'hidden') {
                Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
                Object.defineProperty(document, 'hidden', { configurable: true, value: true });
            } else {
                delete document.visibilityState;
                delete document.hidden;
            }
            document.dispatchEvent(new Event('visibilitychange'));
        }, state);
        const submitted = page.waitForResponse(acceptedSubmission);
        await page.locator('#send_textarea').fill('Keep writing while I check another tab.');
        await startNativeReply(page);
        const response = await submitted;
        expect(response.status(), await response.text()).toBe(202);
        const { jobId } = await response.json();
        const preview = page.locator('#neconyan-roleplay-preview');
        const status = preview.locator('[role="status"]');
        try {
            await expect(preview).toContainText('First words', { timeout: 60000 });
            await expect(status).toHaveText('Writing reply…');
            // The wrapper must be tracking the live connection right now; otherwise
            // every "no connection is open" check below would pass vacuously when a
            // matcher misses the preview request.
            await expect.poll(() => page.evaluate(() => window.previewLive()), { timeout: 5000 }).toBe(1);
            await page.evaluate(() => window.silencePreviews());
            await setVisibility('hidden');
            // A hidden page closes the preview stream and opens no new one, so a phone
            // is not kept awake receiving text nobody can see.
            await expect.poll(() => page.evaluate(() => window.previewOpen()), { timeout: 5000 }).toBe(0);
            const hiddenAttempts = await page.evaluate(() => window.previewAttempts);
            app.provider.mode.finishStream();
            await expect.poll(() => app.provider.calls.length, { timeout: 30000 }).toBe(2);
            await page.waitForTimeout(1500);
            expect(await page.evaluate(() => window.previewAttempts)).toBe(hiddenAttempts);
            await expect(preview).not.toContainText('the finished reply.');
            await expect(status).toHaveText('Writing reply…');
            // Back on the tab: the preview shows the finished text and the real stage
            // well before the silence limit would have noticed the lost connection.
            await setVisibility('visible');
            await expect(preview).toContainText('First words and the finished reply.', { timeout: 3000 });
            await expect(status).toHaveText('Running Companions…');
            // Without a tab change, silence alone reconnects, and a refused
            // reconnection is retried instead of ending the preview for good.
            let refusals = 0;
            // A pathname predicate, not a glob: a glob ending at the path would miss
            // the observer's ?frames=delta query and never refuse the reconnection.
            await page.route(routeUrl => /\/api\/jobs\/[^/]+\/preview$/.test(routeUrl.pathname), route => { refusals += 1; return route.fulfill({ status: 502, body: 'Bad gateway' }); }, { times: 1 });
            const attempts = await page.evaluate(() => window.previewAttempts);
            await page.evaluate(() => window.silencePreviews());
            await expect.poll(() => page.evaluate(() => window.previewLive()), { timeout: 15000 }).toBe(1);
            expect(refusals).toBe(1);
            expect(await page.evaluate(() => window.previewAttempts)).toBeGreaterThanOrEqual(attempts + 2);
            await expect(status).toHaveText('Running Companions…');
            expect(readRoleplayChat(native.scope, locator).records.at(-1).is_user).toBe(true);
        } finally {
            app.provider.mode.finishStream?.();
            await app.release();
        }
        await account.settled(jobId);
        await expect(page.locator('#chat .mes').last()).toContainText('First words and the finished reply.', { timeout: 30000 });
        await expect(preview).toHaveCount(0);
        const records = readRoleplayChat(native.scope, locator).records;
        expect(records.filter(row => row.mes === 'First words and the finished reply.')).toHaveLength(1);
        expect(app.provider.calls).toHaveLength(2);
    });

    test(`${viewport} Agents can be switched off during setup recovery and the Companion paw stays available`, async ({ app }, info) => {
        const agent = { id: 'controls-companion', name: 'Controls companion', enabled: true, category: 'companion',
            execution: 'companion', prompt: 'Keep a note.', companion: { displayMode: 'panel' } };
        const account = await app.account({ configureSettings(saved) {
            saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, separateRecentChats: false } };
        }, phone });
        const native = owned(app);
        await fs.mkdir(path.join(native.directories.inChatAgents, 'presets'), { recursive: true });
        await fs.writeFile(path.join(native.directories.inChatAgents, `${agent.id}.json`), JSON.stringify(agent));
        await fs.writeFile(path.join(native.directories.inChatAgents, 'presets', 'controls-recovery.json'), JSON.stringify({
            id: 'controls-recovery', name: 'Recovery before controls', version: 1, recoveryFor: 'controls', agents: [agent], globalSettings: { enabled: true },
        }));
        const page = await account.open({ workspace: false, readyTimeout: 120000 });
        await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
        const toggle = page.locator('#ica--globalEnabled');
        await expect(toggle).toHaveText('Agents On', { timeout: 30000 });
        await expect(page.locator('#ica--run-status')).toHaveText('Agent setup or library needs recovery');
        await page.evaluate(async () => (await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js')).setCompanionPanelLauncher('topbar'));
        const paw = page.locator('#ica--tracker-panel-topbar');
        await expect(paw).toBeVisible();
        await toggle.click();
        await expect(toggle).toHaveText('Agents Off');
        const saved = await page.evaluate(async () => (await import('/script.js')).saveSettings(0, { returnResult: true }));
        expect(saved).toBe(true);
        expect(JSON.parse((await account.post('/api/settings/get')).settings).extension_settings.inChatAgents.globalSettings.enabled).toBe(false);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 120000 });
        await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
        await expect(toggle).toHaveText('Agents Off', { timeout: 30000 });
        await expect(paw).toBeVisible();
        const geometry = await paw.boundingBox();
        expect(geometry.width).toBeGreaterThan(0);
        expect(geometry.height).toBeGreaterThan(0);
        expect(geometry.x).toBeGreaterThanOrEqual(0);
        expect(geometry.x + geometry.width).toBeLessThanOrEqual(phone ? 393 : 1280);
        await paw.click();
        await expect(page.locator('#ica--tracker-panel')).toHaveAttribute('aria-hidden', 'false');
        await expect(page.locator('#ica--tracker-panel')).toContainText('Controls companion');
        await expect(page.locator('[data-action="panel-regenerate-all"]')).toBeDisabled();
        expect(app.provider.calls).toHaveLength(0);
        await page.screenshot({ path: info.outputPath('agent-controls.png') });
    });

    test(`${viewport} returning to a completed workflow does not reload over a pending chat save`, async ({ app }) => {
        app.provider.mode.reply = () => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: ANSWER } }] });
        const account = await app.account({ phone, activeConnection: true });
        const native = owned(app);
        const locator = await savedChat(account, `Readback save ${viewport}`);
        const page = await account.open({ workspace: false, readyTimeout: 120000 });
        await openChat(page, locator);
        const submitted = page.waitForResponse(acceptedSubmission);
        await page.locator('#send_textarea').fill('One reply before returning to the tab.');
        await startNativeReply(page);
        const accepted = await (await submitted).json();
        await account.settled(accepted.jobId);
        await expect(page.locator('#chat .mes').last()).toContainText(ANSWER, { timeout: 30000 });
        await expect.poll(() => page.evaluate(async () => (await import('/script.js')).isGenerating()), { timeout: 30000 }).toBe(false);

        try {
            await page.evaluate(() => {
                window.readbackTestFetch = window.fetch;
                window.fetch = async (...args) => {
                    const response = await window.readbackTestFetch(...args);
                    if (String(args[0]).endsWith('/api/chats/save') && !window.readbackSaveArrived) {
                        window.readbackSaveArrived = true;
                        await new Promise(resolve => { window.releaseReadbackSave = resolve; });
                    }
                    return response;
                };
                window.pendingReadbackTestSave = import('/script.js').then(core => core.saveChatConditional({ throwOnError: true }));
            });
            await page.waitForFunction(() => window.readbackSaveArrived);
            await page.evaluate(async () => {
                const workflows = await import('/scripts/neconyan-conversation/roleplay-workflows.js');
                await Promise.all([workflows.resumeNativeRoleplayWorkflowObservation(), workflows.resumeNativeRoleplayWorkflowObservation()]);
            });
            await expect(page.locator('#chat .mes').last()).toContainText(ANSWER);
            await expect(page.locator('#toast-container').filter({ hasText: 'Could not load chat data' })).toHaveCount(0);
        } finally {
            await page.evaluate(async () => {
                window.releaseReadbackSave?.();
                await window.pendingReadbackTestSave;
                window.fetch = window.readbackTestFetch;
            });
        }
        expect(app.provider.calls).toHaveLength(1);
        // Both explicit background replacements must preserve the saved reply until the server
        // accepts and completes its replacement, including after a tab resume.
        for (const action of ['regenerate', 'swipe']) {
            let beforeSubmission;
            let releaseSubmission;
            const gate = new Promise(resolve => { releaseSubmission = resolve; });
            await page.route('**/api/roleplay/workflow/submit', async route => {
                beforeSubmission = readRoleplayChat(native.scope, locator).records.at(-1);
                await gate;
                return route.continue();
            });
            const replacement = page.waitForResponse(acceptedSubmission);
            await startNativeReply(page, action);
            try {
                await expect(page.locator('#chat [data-roleplay-replacement]')).toHaveCount(1);
                // The saved row empties at once and cannot be edited; it keeps its place until a
                // prepared replacement can take it without collapsing the chat.
                const marker = page.locator('#chat [data-roleplay-replacement]');
                const waitingReply = page.locator('#chat .mes').nth(await marker.evaluate(node =>
                    [...document.querySelectorAll('#chat .mes')].indexOf(node.nextElementSibling)));
                await expect(waitingReply).toBeVisible();
                await expect(waitingReply.locator('.mes_text')).toHaveText('...');
                await expect(waitingReply).toHaveJSProperty('inert', true);
                expect(await page.evaluate(() => window.SillyTavern.getContext().chat.at(-1).mes)).toBe(ANSWER);
            } finally {
                releaseSubmission();
            }
            const response = await replacement;
            expect(response.status(), await response.text()).toBe(202);
            const replacementJob = await terminal(account, (await response.json()).jobId);
            const children = await Promise.all((replacementJob.children ?? []).map(id => account.job(id)));
            expect(replacementJob.state, JSON.stringify({ action, error: replacementJob.error,
                children: children.map(job => ({ state: job.state, error: job.error })) })).toBe('completed');
            await expect(page.locator('#chat .mes').last()).toContainText(ANSWER, { timeout: 30000 });
            await expect.poll(() => page.evaluate(async () => (await import('/script.js')).isGenerating()), { timeout: 30000 }).toBe(false);
            expect(beforeSubmission.mes).toBe(ANSWER);
            await expect(page.locator('#chat [data-roleplay-replacement]')).toHaveCount(0);
            await page.unroute('**/api/roleplay/workflow/submit');
        }
        expect(app.provider.calls).toHaveLength(3);
    });

    test(`${viewport} replacement previews recover after refusal, cancellation and reopening`, async ({ app }) => {
        app.provider.mode.reply = { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: ANSWER } }] };
        const account = await app.account({ phone, activeConnection: true, configureSettings(saved) {
            saved.oai_settings.stream_openai = false;
        } });
        const native = owned(app);
        const locator = await savedChat(account, `Replacement recovery ${viewport}`);
        const page = await account.open({ workspace: false, readyTimeout: 120000 });
        await openChat(page, locator);
        const submitted = page.waitForResponse(acceptedSubmission);
        await page.locator('#send_textarea').fill('Write the original reply.');
        await startNativeReply(page);
        await account.settled((await (await submitted).json()).jobId);
        await expect(page.locator('#chat .mes').last()).toContainText(ANSWER, { timeout: 30000 });
        await expect.poll(() => page.evaluate(async () => (await import('/script.js')).isGenerating())).toBe(false);

        await page.evaluate(async () => { (await import('/scripts/openai.js')).oai_settings.stream_openai = true; });
        app.provider.mode.streamReply = { first: 'Replacement in progress', rest: ' is never streamed.' };
        const replacement = page.waitForResponse(acceptedSubmission);
        await startNativeReply(page, 'regenerate');
        const { jobId } = await (await replacement).json();
        const preview = page.locator('#neconyan-roleplay-preview');
        try {
            await expect(preview).toContainText('Replacement in progress', { timeout: 60000 });
            await expect(page.locator('#chat .mes').filter({ hasText: ANSWER })).toHaveCount(0);
            expect(readRoleplayChat(native.scope, locator).records.at(-1).mes).toBe(ANSWER);
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 120000 });
            await openChat(page, locator);
            await page.evaluate(async () => (await import('/scripts/neconyan-conversation/roleplay-workflows.js')).resumeNativeRoleplayWorkflowObservation());
            await expect(preview).toContainText('Replacement in progress', { timeout: 30000 });
            await expect(page.locator('#chat .mes').filter({ hasText: ANSWER })).toHaveCount(0);
            await account.post(`/api/jobs/${jobId}/cancel`);
            expect((await terminal(account, jobId)).state).toBe('cancelled');
            await expect(preview).toHaveCount(0);
            await expect(page.locator('#chat [data-roleplay-replacement]')).toHaveCount(0);
            // The cancelled replacement stays as a new swipe; the original is kept beside it.
            await expect(page.locator('#chat .mes').last()).toContainText('Replacement in progress');
            await expect.poll(() => readRoleplayChat(native.scope, locator).records.at(-1).swipes, { timeout: 30000 })
                .toEqual([ANSWER, 'Replacement in progress']);
            expect(readRoleplayChat(native.scope, locator).records.at(-1).mes).toBe('Replacement in progress');
            await expect.poll(() => page.evaluate(async () => (await import('/script.js')).isGenerating()), { timeout: 30000 }).toBe(false);
            await page.evaluate(async () => {
                const [core, { SWIPE_DIRECTION }] = await Promise.all([import('/script.js'), import('/scripts/constants.js')]);
                await core.swipe(null, SWIPE_DIRECTION.LEFT);
            });
            await expect(page.locator('#chat .mes').last()).toContainText(ANSWER);
            await page.evaluate(async () => {
                const [core, { SWIPE_DIRECTION }] = await Promise.all([import('/script.js'), import('/scripts/constants.js')]);
                await core.swipe(null, SWIPE_DIRECTION.RIGHT);
            });
            await expect(page.locator('#chat .mes').last()).toContainText('Replacement in progress');
        } finally {
            app.provider.mode.finishStream?.();
            await app.release();
        }
        await page.route('**/api/roleplay/workflow/submit', route => route.fulfill({
            status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'Test refusal' }),
        }));
        await dismissTour(page);
        const refused = page.waitForResponse(acceptedSubmission);
        await startNativeReply(page, 'swipe');
        expect((await refused).status()).toBe(400);
        await expect(page.locator('#chat [data-roleplay-replacement]')).toHaveCount(0);
        await expect(page.locator('#chat .mes').last()).toContainText('Replacement in progress');
        expect(readRoleplayChat(native.scope, locator).records.at(-1).swipes).toEqual([ANSWER, 'Replacement in progress']);
        expect(app.provider.calls).toHaveLength(2);
    });

    test(`${viewport} hidden Companions do not block a named Roleplay reply with a false capacity error`, async ({ app }, info) => {
        const agents = Array.from({ length: 31 }, (_, index) => ({ id: `capacity-${index}`, name: `Capacity ${index}`,
            enabled: true, category: 'companion', execution: 'companion', phase: 'pre', prompt: `TASK_CAPACITY_${index}`,
            conditions: { generationTypes: ['normal', 'swipe'] }, companion: { trigger: 'auto', includeWorldInfo: false } }));
        app.provider.mode.reply = () => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: ANSWER } }] });
        const account = await app.account({ phone, activeConnection: true, configureSettings(saved) {
            saved.extension_settings.character_allowed_regex = ['Another character.png'];
            saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, connectionProfile: 'durable',
                separateRecentChats: false, hiddenCompanionAgentIds: agents.slice(9).map(agent => agent.id),
                companionExecutionMode: 'parallel', companionConcurrentWithPostGen: true } };
        } });
        const native = owned(app);
        await fs.mkdir(native.directories.inChatAgents, { recursive: true });
        await Promise.all(agents.map(agent => fs.writeFile(path.join(native.directories.inChatAgents, `${agent.id}.json`), JSON.stringify(agent))));
        const locator = await savedChat(account, `Companion capacity ${viewport}`);
        const page = await account.open({ workspace: false, readyTimeout: 120000 });
        await openChat(page, locator);
        const submitted = page.waitForResponse(acceptedSubmission);
        await page.locator('#send_textarea').fill('Generate with the visible Companions.');
        await startNativeReply(page);
        const response = await submitted;
        expect(response.status(), await response.text()).toBe(202);
        const accepted = await response.json();
        await account.settled(accepted.jobId);
        await expect(page.locator('#chat .mes').last()).toContainText(ANSWER, { timeout: 30000 });
        await expect.poll(() => page.evaluate(async () => (await import('/script.js')).isGenerating()), { timeout: 30000 }).toBe(false);
        const result = readRoleplayChat(native.scope, locator).records.at(-1);
        expect(Object.keys(result.extra.inChatAgentCompanionResults).sort()).toEqual(agents.slice(0, 9).map(agent => agent.id).sort());
        expect(app.provider.calls).toHaveLength(10);
        await dismissTour(page);
        const swiped = page.waitForResponse(acceptedSubmission);
        await startNativeReply(page, 'swipe');
        const swipeResponse = await swiped;
        expect(swipeResponse.status(), await swipeResponse.text()).toBe(202);
        const swipeJob = await terminal(account, (await swipeResponse.json()).jobId);
        const children = await Promise.all((swipeJob.children ?? []).map(id => account.job(id)));
        expect(swipeJob.state, JSON.stringify(children.map(job => job.error))).toBe('completed');
        await expect.poll(() => page.evaluate(async () => (await import('/script.js')).isGenerating()), { timeout: 30000 }).toBe(false);
        await expect(page.locator('#chat .mes').last()).toContainText(ANSWER);
        const replacement = readRoleplayChat(native.scope, locator).records.at(-1);
        expect(replacement.swipes).toHaveLength(2);
        expect(Object.keys(replacement.extra.inChatAgentCompanionResults).sort()).toEqual(agents.slice(0, 9).map(agent => agent.id).sort());
        expect(app.provider.calls).toHaveLength(20);
        await page.screenshot({ path: info.outputPath('companion-capacity-reply.png') });
    });

    test(`${viewport} a named Roleplay reply from the browser completes once, closes its page and reopens without replaying`, async ({ app, browser }, info) => {
        app.provider.mode.reply = () => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: ANSWER } }] });
        const account = await app.account({ phone, activeConnection: true, configureSettings(settings) {
            settings.world_info_settings.world_info.globalSelect = ['Harbour'];
            settings.world_info_settings.world_info_budget = 100;
        } });
        await account.post('/api/worldinfo/edit', { name: 'Harbour', data: { entries: {
            1: { uid: 1, key: ['one question'], keysecondary: [], content: 'The harbour is still open.',
                order: 100, position: 0, probability: 100, useProbability: true },
        } } });
        const native = owned(app);
        const locator = await savedChat(account, `Stage9 ${viewport} reply`, {}, { world_info: 'Deleted chat lore' });
        const page = await account.open({ workspace: false });
        await openChat(page, locator);
        const submitted = page.waitForResponse(acceptedSubmission);
        await page.locator('#send_textarea').fill('Ask the server one question.');
        await startNativeReply(page);
        const response = await submitted;
        expect(response.status(), await response.text()).toBe(202);
        const accepted = await response.json();
        expect(accepted.name).toBe('roleplay.reply');
        expect(accepted.jobId).toBeTruthy();

        // The browser adopts the server's durable write by reloading the chat it owns,
        // so the answer appears without a page refresh and without a second generation.
        await expect(page.locator('#chat .mes').last()).toContainText(ANSWER, { timeout: 30000 });
        const job = await account.settled(accepted.jobId);
        expect(job.result.result.status).toBe('completed');
        expect(app.provider.calls).toHaveLength(1);
        expect(JSON.stringify(app.provider.calls[0].messages)).toContain('The harbour is still open.');

        const records = readRoleplayChat(native.scope, locator).records;
        expect(records[0].chat_metadata.world_info).toBe('Deleted chat lore');
        expect(records[1].swipes).toEqual(['Retained answer.', 'Retained alternative.']);
        expect(records[1].swipe_id).toBe(0);
        expect(records.at(-1).mes).toBe(ANSWER);
        expect(records.filter(record => record.is_user)).toHaveLength(2);

        const receipt = await (await account.context.request.get(
            `/api/roleplay/workflow/receipt?key=${encodeURIComponent(accepted.key)}`, { headers: account.headers })).json();
        expect(receipt.accepted).toBe(true);
        expect(receipt.state).toBe('closed');
        expect(receipt.result.named).toEqual({ appended: true });
        expect(receipt.jobId).toBe(accepted.jobId);

        await page.screenshot({ path: info.outputPath('completed-reply.png') });
        await page.close();
        expect(noPages(browser)).toHaveLength(0);

        // Reopening the same chat reads the receipt back; it never submits again.
        const reopened = await account.open({ workspace: false });
        await openChat(reopened, locator);
        await expect(reopened.locator('#chat .mes').last()).toContainText(ANSWER);
        expect(app.provider.calls).toHaveLength(1);
        await reopened.close();
        expect(noPages(browser)).toHaveLength(0);
    });

    test(`${viewport} a failed named Roleplay workflow keeps the saved chat and never generates a second time`, async ({ app, browser }, info) => {
        // The fixture's canned reply wins over fail mode, so clear it first.
        app.provider.mode.reply = null;
        app.provider.mode.fail = true;
        const account = await app.account({ phone, activeConnection: true });
        const native = owned(app);
        const locator = await savedChat(account, `Stage9 ${viewport} failure`);
        const page = await account.open({ workspace: false });
        await openChat(page, locator);

        const submitted = page.waitForResponse(acceptedSubmission);
        await page.locator('#send_textarea').fill('This answer cannot be produced.');
        await startNativeReply(page);
        const response = await submitted;
        expect(response.ok(), await response.text()).toBe(true);
        const accepted = await response.json();

        const job = await terminal(account, accepted.jobId);
        expect(job.state).not.toBe('completed');
        // A refused or failed paid step is never repeated automatically.
        expect(app.provider.calls).toHaveLength(1);
        await expect(page.locator('#chat .mes').last()).toContainText('This answer cannot be produced.');
        await page.screenshot({ path: info.outputPath('failed-workflow.png') });

        const records = readRoleplayChat(native.scope, locator).records;
        expect(records[1].swipes).toEqual(['Retained answer.', 'Retained alternative.']);
        expect(records.at(-1).is_user).toBe(true);
        expect(records.at(-1).mes).toBe('This answer cannot be produced.');
        expect(records).toHaveLength(4);
        await page.close();
        expect(noPages(browser)).toHaveLength(0);
    });
}
