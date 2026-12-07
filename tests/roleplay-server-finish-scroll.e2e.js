/* global window, document, Element */
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { test, MODEL } from './neconyan-conversation-durable-fixture.js';
import { applyIOSOnlyCss, installIPhoneSafari, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';

/**
 * A server reply is adopted into the saved chat while the phone is still under
 * the reader's finger. Chat styles reserve room for swipe chevrons; generation
 * hides that room, and returning it above the reader moves the words being read
 * because the scroll correction cannot land until the gesture ends. The room
 * has to come back after the gesture instead.
 */

test.setTimeout(180000);

const ANSWER = 'The server wrote this reply.';
const MESSENGER_STYLE = 8;

async function seedChat(account, name, count) {
    const fields = { avatar_url: account.avatar, file_name: name };
    const source = await account.context.request.post('/api/chats/get', {
        headers: account.headers, data: { ...fields, allow_create: true },
    });
    const vacancy = JSON.parse(source.headers()['x-neconyan-roleplay']);
    const chat = [{ user_name: 'User', character_name: 'Durable Nova', chat_metadata: {} }];
    for (let index = 0; index < count; index++) {
        const text = `Message ${index}. ${'The rain kept falling over the quiet town while they talked. '.repeat(3)}`;
        chat.push(index % 2 === 0
            ? { name: 'Durable Nova', is_user: false, mes: text, extra: {}, swipes: [text], swipe_id: 0 }
            : { name: 'User', is_user: true, mes: text, extra: {} });
    }
    await account.post('/api/chats/save', { ...fields, chat,
        roleplay: { account: vacancy.account, vacancy: vacancy.vacancy, operationKey: randomUUID() } });
    return name;
}

async function openServerChat(app, { phone, messenger = false, count = 40 }) {
    const account = await app.account({ phone, activeConnection: true,
        contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {},
        configureSettings(saved) {
            saved.power_user.reply_generation_location = 'server';
            if (messenger) {
                saved.power_user.chat_display = MESSENGER_STYLE;
                saved.power_user.show_swipe_num_all_messages = true;
            }
        } });
    if (phone) await installIPhoneSafari(account.context);
    const name = await seedChat(account, `Server finish ${Date.now()}`, count);
    const page = await account.open({ workspace: false });
    await page.evaluate(async ({ avatar, chatName }) => {
        const core = await import('/script.js');
        await core.getCharacters();
        const index = core.characters.findIndex(character => character.avatar === avatar);
        core.characters[index].chat = chatName;
        await core.selectCharacterById(index, { switchMenu: false });
    }, { avatar: account.avatar, chatName: name });
    await expect(page.locator('#chat .mes[mesid]').last()).toBeVisible();
    if (phone) await applyIOSOnlyCss(page);
    return { account, page };
}

/** Ready the reader in the middle of the chat and mark the row they are reading. */
async function placeReader(page) {
    return page.evaluate(() => {
        const chat = document.querySelector('#chat');
        chat.scrollTop = Math.round(chat.scrollHeight * 0.45);
        const top = chat.getBoundingClientRect().top;
        const rows = [...chat.querySelectorAll('.mes[mesid]')];
        const marker = rows.find(row => row.getBoundingClientRect().bottom > top + 120);
        window.__marker = marker;
        return { id: marker.getAttribute('mesid'), top: Math.round(marker.getBoundingClientRect().top * 10) / 10 };
    });
}

const markerTop = page => page.evaluate(() => Math.round(window.__marker.getBoundingClientRect().top * 10) / 10);
const chromeState = page => page.evaluate(() => ({
    hideAll: document.body.classList.contains('hideAllSwipeButtons'),
    genHold: document.body.dataset.genHold ?? null,
}));

async function sendHeldReply(page, app, { answer = ANSWER, expectedCalls = 1 } = {}) {
    app.provider.mode.hold = MODEL;
    app.provider.mode.reply = { choices: [{ message: { content: answer } }] };
    const submission = page.waitForResponse(response => response.url().endsWith('/api/roleplay/workflow/submit') && response.status() !== 409);
    await page.locator('#send_textarea').fill('Finish this while I read.');
    await page.locator('#send_textarea').press('Enter');
    const accepted = await submission;
    expect(accepted.ok(), await accepted.text()).toBe(true);
    await expect(page.locator('#neconyan-roleplay-preview')).toBeVisible({ timeout: 30000 });
    await expect.poll(() => app.provider.calls.length).toBe(expectedCalls);
}

async function touch(cdp, type, x, y) {
    await cdp.send('Input.dispatchTouchEvent', type === 'touchEnd'
        ? { type, touchPoints: [] }
        : { type, touchPoints: [{ x, y, id: 1, radiusX: 4, radiusY: 4, force: 1 }] });
}

test('a finished server reply under a resting finger keeps the words in place', async ({ app, browserName }) => {
    test.skip(browserName !== 'chromium', 'A held native touch needs the Chromium DevTools protocol.');
    const { page } = await openServerChat(app, { phone: true, messenger: true });
    await sendHeldReply(page, app);
    // Sending scrolls to the bottom; read from the middle of the chat from here.
    const reader = await placeReader(page);
    expect(await chromeState(page)).toEqual({ hideAll: true, genHold: null });

    const box = await page.locator('#chat').boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height * 0.7;
    const cdp = await page.context().newCDPSession(page);
    await touch(cdp, 'touchStart', x, y);
    await page.waitForTimeout(300);

    // The reply is saved and adopted into the chat while the finger still rests.
    await app.release();
    await expect(page.locator('#chat .mes[mesid]').last().locator('.mes_text')).toHaveText(ANSWER, { timeout: 30000 });
    await expect.poll(async () => (await chromeState(page)).genHold).toBe('true');
    expect(await chromeState(page)).toEqual({ hideAll: true, genHold: 'true' });
    const duringHold = await markerTop(page);
    expect(Math.abs(duringHold - reader.top), 'the reader keeps their line while the reply lands').toBeLessThan(3);

    await touch(cdp, 'touchEnd', x, y);
    await expect.poll(async () => (await chromeState(page)).hideAll, { timeout: 15000 }).toBe(false);
    await expect.poll(async () => Math.abs(await markerTop(page) - reader.top), { timeout: 5000 }).toBeLessThan(3);
    expect(Math.abs(await markerTop(page) - reader.top), 'the words stay put after the finger lifts').toBeLessThan(3);
});

/**
 * The same hold in an engine without a DevTools touch protocol (WebKit), and a
 * second look at the deferral in Chromium. The app only reads the event type,
 * so a plain touchstart/touchend is enough to keep the gesture open.
 */
const dispatchChatTouch = (page, type) => page.evaluate(kind => {
    document.querySelector('#chat').dispatchEvent(new Event(kind, { bubbles: true }));
}, type);

test('a finished server reply under a held touch keeps the words in place in every engine', async ({ app }) => {
    const { page } = await openServerChat(app, { phone: true, messenger: true });
    await sendHeldReply(page, app);
    const reader = await placeReader(page);
    expect(await chromeState(page)).toEqual({ hideAll: true, genHold: null });

    await dispatchChatTouch(page, 'touchstart');
    await app.release();
    await expect(page.locator('#chat .mes[mesid]').last().locator('.mes_text')).toHaveText(ANSWER, { timeout: 30000 });
    await expect.poll(async () => (await chromeState(page)).genHold).toBe('true');
    expect(await chromeState(page)).toEqual({ hideAll: true, genHold: 'true' });
    expect(Math.abs(await markerTop(page) - reader.top), 'the reader keeps their line while the reply lands').toBeLessThan(3);

    await dispatchChatTouch(page, 'touchend');
    await expect.poll(async () => (await chromeState(page)).hideAll, { timeout: 15000 }).toBe(false);
    await expect.poll(async () => Math.abs(await markerTop(page) - reader.top), { timeout: 5000 }).toBeLessThan(3);
});

test('a finished server reply keeps a scrolled-up desktop reader in place', async ({ app }) => {
    const { page } = await openServerChat(app, { phone: false });
    await sendHeldReply(page, app);
    const reader = await placeReader(page);
    await app.release();
    await expect(page.locator('#chat .mes[mesid]').last().locator('.mes_text')).toHaveText(ANSWER, { timeout: 30000 });
    await expect.poll(async () => Math.abs(await markerTop(page) - reader.top), { timeout: 8000 }).toBeLessThan(3);
    await expect.poll(async () => (await chromeState(page)).genHold, { timeout: 8000 }).toBe(null);
    expect((await chromeState(page)).hideAll).toBe(false);
});

const LONG_ANSWER = Array.from({ length: 12 }, (_, index) => (
    `Paragraph ${index + 1}: The rain drummed steadily against the tall glass windows while the kettle hissed on the back burner.`
)).join('\n\n');

test('default style on a large chat: finishing a server reply mid-scroll defers top pruning and holds the reading line', async ({ app }) => {
    const { page } = await openServerChat(app, { phone: true, messenger: false, count: 120 });
    await expect(page.locator('#show_more_messages')).toBeVisible();
    await sendHeldReply(page, app, { answer: LONG_ANSWER });
    const reader = await placeReader(page);
    const firstBefore = await page.evaluate(() => document.querySelector('#chat .mes[mesid]')?.getAttribute('mesid'));

    await dispatchChatTouch(page, 'touchstart');
    await app.release();
    await expect(page.locator('#neconyan-roleplay-preview')).toHaveCount(0, { timeout: 30000 });
    await expect(page.locator('#chat .mes[mesid]').last().locator('.mes_text')).toContainText('Paragraph 12');

    // While the finger is still on the chat, top-of-window pruning must wait so the viewport never jumps down.
    const duringFirst = await page.evaluate(() => document.querySelector('#chat .mes[mesid]')?.getAttribute('mesid'));
    expect(duringFirst).toBe(firstBefore);
    expect(Math.abs(await markerTop(page) - reader.top), 'the reader keeps their line while the reply lands').toBeLessThan(3);

    await dispatchChatTouch(page, 'touchend');
    await expect.poll(
        () => page.evaluate(() => Number(document.querySelector('#chat .mes[mesid]')?.getAttribute('mesid'))),
        { timeout: 10000 },
    ).toBeGreaterThan(Number(firstBefore));
    await expect.poll(async () => Math.abs(await markerTop(page) - reader.top), { timeout: 5000 }).toBeLessThan(3);
    await expect.poll(async () => (await chromeState(page)).genHold, { timeout: 5000 }).toBe(null);
});

test('default style on a large chat: a finger on the preview clears touch state and avoids a jump when iOS drops mid-touch scroll writes', async ({ app, browserName }) => {
    test.skip(browserName !== 'chromium', 'A held native touch needs the Chromium DevTools protocol.');
    const { page } = await openServerChat(app, { phone: true, messenger: false, count: 120 });
    await expect(page.locator('#show_more_messages')).toBeVisible();

    let releaseGet;
    const getGate = new Promise(resolve => { releaseGet = resolve; });
    let intercepted = false;
    await page.route('**/api/chats/get', async route => {
        if (!intercepted) {
            intercepted = true;
            await getGate;
        }
        await route.continue();
    });

    await sendHeldReply(page, app, { answer: LONG_ANSWER });
    await app.release();
    await expect(page.locator('#neconyan-roleplay-preview .mes_text')).toContainText('Paragraph 12', { timeout: 30000 });
    await expect.poll(() => intercepted, { timeout: 30000 }).toBe(true);

    const before = await page.evaluate(() => {
        const chat = document.querySelector('#chat');
        const preview = document.querySelector('#neconyan-roleplay-preview');
        const chatTop = chat.getBoundingClientRect().top;
        chat.scrollTop += preview.getBoundingClientRect().top - chatTop - 160;
        const rect = preview.getBoundingClientRect();
        return {
            previewTop: Math.round((rect.top - chatTop) * 10) / 10,
            firstId: document.querySelector('#chat .mes[mesid]')?.getAttribute('mesid'),
            touchX: Math.round(rect.left + rect.width / 2),
            touchY: Math.round(Math.min(rect.top + 140, 500)),
        };
    });

    // Simulate iOS Safari dropping programmatic scrollTop writes while a finger is on the glass.
    await page.evaluate(() => {
        const chat = document.querySelector('#chat');
        const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
        window.__dropScrollTop = true;
        Object.defineProperty(chat, 'scrollTop', {
            configurable: true,
            get() { return desc.get.call(this); },
            set(value) {
                if (window.__dropScrollTop) return;
                desc.set.call(this, value);
            },
        });
    });

    const cdp = await page.context().newCDPSession(page);
    await touch(cdp, 'touchStart', before.touchX, before.touchY);
    await page.waitForTimeout(260);
    releaseGet();
    await expect(page.locator('#neconyan-roleplay-preview')).toHaveCount(0, { timeout: 30000 });
    await page.waitForTimeout(200);

    const underFinger = await page.evaluate(() => {
        const chat = document.querySelector('#chat');
        const saved = [...chat.querySelectorAll('.mes[mesid]')].at(-1);
        return {
            savedTop: Math.round((saved.getBoundingClientRect().top - chat.getBoundingClientRect().top) * 10) / 10,
            firstId: document.querySelector('#chat .mes[mesid]')?.getAttribute('mesid'),
        };
    });
    expect(underFinger.firstId, 'top pruning stays deferred while the finger is down').toBe(before.firstId);
    expect(Math.abs(underFinger.savedTop - before.previewTop), 'no jump from #show_more_messages or top pruning').toBeLessThan(15);

    await page.evaluate(() => {
        window.__dropScrollTop = false;
        delete document.querySelector('#chat').scrollTop;
    });
    await touch(cdp, 'touchEnd', before.touchX, before.touchY);
    await page.unroute('**/api/chats/get');

    // Lifting the finger must clear touch state even though #neconyan-roleplay-preview was detached mid-touch.
    await expect.poll(() => page.evaluate(async () => {
        const core = await import('/script.js');
        return core.isChatScrollInMotion();
    }), { timeout: 2500 }).toBe(false);
    await expect.poll(async () => (await chromeState(page)).genHold, { timeout: 2500 }).toBe(null);

    const afterLift = await page.evaluate(() => {
        const chat = document.querySelector('#chat');
        const saved = [...chat.querySelectorAll('.mes[mesid]')].at(-1);
        return Math.round((saved.getBoundingClientRect().top - chat.getBoundingClientRect().top) * 10) / 10;
    });
    expect(Math.abs(afterLift - before.previewTop)).toBeLessThan(5);
});
