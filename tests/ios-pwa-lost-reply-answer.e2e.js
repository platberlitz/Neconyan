/* global window, document, getComputedStyle */
import { expect } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { test } from './neconyan-conversation-durable-fixture.js';
import { setConfigFilePath } from '../src/util.js';
import { USER_DIRECTORY_TEMPLATE } from '../src/constants.js';
import { IPHONE_SAFARI_CONTEXT, installIPhoneSafari } from './ios-safari-emulation.js';

// An iPhone web app is suspended the moment the user switches apps, and Safari rejects whatever
// request was in flight. The server may already have taken the work, so a lost answer says
// nothing about the reply. These checks lose the answer on purpose in WebKit, Safari's engine;
// the desktop engine is not a physical iPhone, so results for one are inferred.

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { roleplayAccountStamp } = await import('../src/roleplay-store.js');
const { readRoleplayChat } = await import('../src/generation/roleplay-source.js');

test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.use({ browserName: 'webkit' });
test.setTimeout(300000);

const ANSWER = 'The server wrote this reply.';
const SUBMIT = '**/api/roleplay/workflow/submit';
const RECEIPT = '**/api/roleplay/workflow/receipt*';
const PREVIEW = '#neconyan-roleplay-preview';

function owned(app) {
    const owner = 'default-user';
    const directories = Object.fromEntries(Object.entries(USER_DIRECTORY_TEMPLATE)
        .map(([key, relative]) => [key, path.join(app.directory, 'data', owner, relative)]));
    const base = { owner, directories };
    const { accountId, dataEpoch } = roleplayAccountStamp(base);
    return { base, account: { accountId, dataEpoch }, directories, scope: { ...base, accountId, dataEpoch } };
}

async function savedChat(account, name) {
    const fields = { avatar_url: account.avatar, file_name: name };
    const source = await account.context.request.post('/api/chats/get', { headers: account.headers, data: { ...fields, allow_create: true } });
    expect(source.ok(), await source.text()).toBe(true);
    const vacancy = JSON.parse(source.headers()['x-neconyan-roleplay']);
    await account.post('/api/chats/save', { ...fields, chat: [
        { user_name: 'User', character_name: 'Durable Nova', chat_metadata: { stage9: true } },
        { name: 'Durable Nova', is_user: false, mes: 'Retained answer.', extra: {}, swipes: ['Retained answer.', 'Retained alternative.'], swipe_id: 0 },
        { name: 'User', is_user: true, mes: 'Retained question.', extra: {} },
    ], roleplay: { account: vacancy.account, vacancy: vacancy.vacancy, operationKey: randomUUID() } });
    return { group: false, avatar: account.avatar, chat: name };
}

async function openChat(page, { avatar, chat }) {
    const opened = await page.evaluate(async ({ avatar, chat }) => {
        const context = window.SillyTavern.getContext();
        const core = await import('/script.js');
        await context.getCharacters();
        await core.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        if (core.getCurrentChatId() !== chat) await core.openCharacterChat(chat);
        return core.getCurrentChatId();
    }, { avatar, chat });
    expect(opened).toBe(chat);
    await expect(page.locator('#chat .mes').first()).toContainText('Retained answer.');
}

// Keeps every error toast the page raises while a request is in flight, for checking after the toast has faded.
async function recordErrorToasts(page) {
    await page.evaluate(() => {
        const raised = window.__raisedErrorToasts = [];
        const raise = window.toastr.error.bind(window.toastr);
        window.toastr.error = (message, title, options) => {
            raised.push([String(message ?? ''), String(title ?? '')]);
            return raise(message, title, options);
        };
    });
    return () => page.evaluate(() => window.__raisedErrorToasts);
}

async function openRoleplayChat(app, name, configureSettings, { phone = true } = {}) {
    // A home-screen web app on an iPhone: the phone layout, Safari's user agent and standalone mode.
    const account = await app.account({ phone, activeConnection: true, ...(phone ? { contextOptions: IPHONE_SAFARI_CONTEXT } : {}), configureSettings });
    if (phone) await installIPhoneSafari(account.context, { standalone: true });
    const native = owned(app);
    const locator = await savedChat(account, name);
    const page = await account.open({ workspace: false, readyTimeout: 120000 });
    await openChat(page, locator);
    await fs.mkdir(path.join('..', 'screenshots'), { recursive: true });
    return { account, native, locator, page };
}

// A toast fades in, so a picture taken at once shows none of it.
async function settledToast(page) {
    await expect.poll(() => page.locator('#toast-container .toast-error').last().evaluate(el => getComputedStyle(el).opacity), { message: 'the toast is fully shown' }).toBe('1');
}

const savedAnswers = (native, locator) => readRoleplayChat(native.scope, locator).records.filter(row => row.mes?.includes(ANSWER));

// Switching back to the app. iOS itself cannot be suspended here, so the page's own way of looking for its
// work again when it becomes visible is what runs, the same one an iPhone home-screen web app runs on return.
async function switchBack(page) {
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
}

// Starts a reply on the server and reports when the whole send has finished, so a toast raised on the way is already recorded.
function nativeReplySend(page) {
    const started = page.evaluate(() => {
        const state = window.__nativeReplySend = { done: false, error: null };
        (async () => {
            const core = await import('/script.js');
            try {
                await core.Generate('normal', { skipNativeRoleplay: false });
            } catch (error) {
                state.error = error?.stack || error?.message || String(error);
            } finally {
                state.done = true;
            }
        })();
    });
    return {
        finished: async () => {
            await started;
            await page.waitForFunction(() => window.__nativeReplySend?.done === true, undefined, { timeout: 120000 });
            const error = await page.evaluate(() => window.__nativeReplySend.error);
            await page.evaluate(() => { delete window.__nativeReplySend; }).catch(() => {});
            if (error) throw new Error(error);
        },
    };
}

// The request reaches the server, which takes the job; only its answer is lost, as when the page is suspended.
async function loseTheAnswer(page) {
    let lost = null;
    await page.route(SUBMIT, async route => {
        const response = await route.fetch();
        lost = (await response.json()).jobId;
        await route.abort('failed');
    });
    return () => lost;
}

async function lostAnswerWhileTheServerWrites(app, device, phone) {
    app.provider.mode.streamReply = { first: 'The server ', rest: 'wrote this reply.' };
    const { native, locator, page } = await openRoleplayChat(app, 'Lost answer', settings => {
        settings.oai_settings.stream_openai = true;
    }, { phone });
    const lost = await loseTheAnswer(page);
    const raised = await recordErrorToasts(page);
    await page.locator('#send_textarea').fill('Start this reply while I switch apps.');
    const send = nativeReplySend(page);
    await expect.poll(() => lost(), { message: 'the server takes the reply' }).toBeTruthy();
    // The user switches back. A page that comes back looks for running jobs again, so the reply is
    // seen generating whether or not the page reported it as lost.
    await switchBack(page);
    await expect(page.locator(PREVIEW), 'the reply is generating once the user is back').toContainText('The server', { timeout: 30000 });
    await page.screenshot({ path: path.join('..', 'screenshots', `ios-pwa-lost-answer-running-${device}.png`) });
    expect(await raised(), 'no error toast while the server writes the reply').toEqual([]);
    app.provider.mode.finishStream();
    await send.finished();
    await expect(page.locator('#chat .mes').last()).toContainText(ANSWER);
    await page.screenshot({ path: path.join('..', 'screenshots', `ios-pwa-lost-answer-finished-${device}.png`) });
    const saved = await savedAnswers(native, locator);
    return { toasts: await raised(), calls: app.provider.calls.length, saved };
}

test('an iPhone web app keeps watching a reply whose answer was lost instead of reporting nothing was generated', async ({ app }) => {
    const { toasts, calls, saved } = await lostAnswerWhileTheServerWrites(app, 'phone', true);
    expect(toasts, 'no error toast for a reply the server took').toEqual([]);
    expect(saved).toHaveLength(1);
    expect(calls).toBe(1);
});

test('a desktop browser keeps watching a reply whose answer was lost instead of reporting nothing was generated', async ({ app }) => {
    // The same path in a desktop window, at the desktop size.
    const { toasts, calls, saved } = await lostAnswerWhileTheServerWrites(app, 'desktop', false);
    expect(toasts, 'no error toast for a reply the server took').toEqual([]);
    expect(saved).toHaveLength(1);
    expect(calls).toBe(1);
});

test('an iPhone web app still reports a reply the server never took as nothing generated', async ({ app }) => {
    const { native, locator, page } = await openRoleplayChat(app, 'Never arrived', () => {});
    // The request never reaches the server, so the server has nothing to show for it.
    await page.route(SUBMIT, route => route.abort('failed'));
    const raised = await recordErrorToasts(page);
    await page.locator('#send_textarea').fill('This request will not reach the server.');
    await nativeReplySend(page).finished();
    const toasts = await raised();
    expect(toasts, 'the server said twice that it took nothing').toHaveLength(1);
    expect(toasts[0][1]).toBe('Nothing was generated');
    await expect(page.locator('#toast-container .toast-error')).toContainText('Nothing was generated');
    await settledToast(page);
    await page.screenshot({ path: path.join('..', 'screenshots', 'ios-pwa-refused-phone.png') });
    await expect(page.locator(PREVIEW)).toHaveCount(0);
    expect(await savedAnswers(native, locator)).toHaveLength(0);
    expect(app.provider.calls).toHaveLength(0);
});

test('an iPhone web app reports a reply the server could not be asked about as not confirmed, never as nothing generated', async ({ app }) => {
    const { native, locator, page } = await openRoleplayChat(app, 'Unreachable', () => {});
    // Neither the request nor the question about it gets through.
    await page.route(SUBMIT, route => route.abort('failed'));
    await page.route(RECEIPT, route => route.abort('failed'));
    const raised = await recordErrorToasts(page);
    await page.locator('#send_textarea').fill('Start this reply while Neconyan is unreachable.');
    await nativeReplySend(page).finished();
    expect(await raised()).toEqual([[expect.stringContaining('Neconyan could not confirm whether this reply started.'), 'Reply not confirmed']]);
    await expect(page.locator('#toast-container .toast-error')).toContainText('Reply not confirmed');
    await settledToast(page);
    await page.screenshot({ path: path.join('..', 'screenshots', 'ios-pwa-not-confirmed-phone.png') });
    await expect(page.locator(PREVIEW)).toHaveCount(0);
    expect(await savedAnswers(native, locator)).toHaveLength(0);
    expect(app.provider.calls).toHaveLength(0);
});

const CONVERSATION_SUBMIT = '**/api/neconyan-conversation/reply/submit';
const CONVERSATION_TIMELINE = '#sb_conversation_timeline';

test('an iPhone web app keeps a Conversation reply whose answer was lost instead of reporting it as not sent', async ({ app }) => {
    // A home-screen web app on an iPhone in Conversation mode.
    const account = await app.account({ phone: true, contextOptions: IPHONE_SAFARI_CONTEXT });
    await installIPhoneSafari(account.context, { standalone: true });
    app.provider.mode.reply = { choices: [{ message: { content: 'Plain reply.' } }] };
    const page = await account.open({ readyTimeout: 120000 });
    await fs.mkdir(path.join('..', 'screenshots'), { recursive: true });
    // The request reaches the server, which takes the job; only its answer is lost, as when the page is suspended.
    let answers = 0;
    let lost = null;
    await page.route(CONVERSATION_SUBMIT, async route => {
        if (answers++ > 0) return route.continue();
        const response = await route.fetch();
        lost = (await response.json()).job?.id;
        await route.abort('failed');
    });
    const raised = await recordErrorToasts(page);
    const question = 'Reply while I switch apps.';
    await page.locator('#sb_conversation_input').fill(question);
    await page.locator('#sb_conversation_send').click();
    await expect.poll(() => lost, { message: 'the server takes the reply' }).toBeTruthy();
    await account.settled(lost);
    // The user switches back. A page that comes back reads the finished reply in, whether or not
    // it reported the send as lost.
    await switchBack(page);
    await expect(page.locator(CONVERSATION_TIMELINE), 'the reply is there once the user is back').toContainText('Plain reply.', { timeout: 30000 });
    await page.screenshot({ path: path.join('..', 'screenshots', 'ios-pwa-conversation-lost-answer-phone.png') });
    expect(await raised(), 'no error toast for a reply the server took').toEqual([]);
    await expect(page.locator('#sb_conversation_input')).toHaveValue('');
    // The same request was asked about again, so nothing was sent twice.
    expect(answers).toBe(2);
    const messages = (await account.branch()).messages;
    expect(messages.filter(message => message.role === 'user' && message.mes === question)).toHaveLength(1);
    expect(app.provider.calls).toHaveLength(1);
    expect(await raised()).toEqual([]);
});
