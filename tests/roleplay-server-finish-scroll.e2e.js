/* global window, document */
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

async function openServerChat(app, { phone, messenger = false }) {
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
    const name = await seedChat(account, `Server finish ${Date.now()}`, 40);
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

async function sendHeldReply(page, app) {
    app.provider.mode.hold = MODEL;
    app.provider.mode.reply = { choices: [{ message: { content: ANSWER } }] };
    const submission = page.waitForResponse(response => response.url().endsWith('/api/roleplay/workflow/submit') && response.status() !== 409);
    await page.locator('#send_textarea').fill('Finish this while I read.');
    await page.locator('#send_textarea').press('Enter');
    const accepted = await submission;
    expect(accepted.ok(), await accepted.text()).toBe(true);
    await expect(page.locator('#neconyan-roleplay-preview')).toBeVisible({ timeout: 30000 });
    await expect.poll(() => app.provider.calls.length).toBe(1);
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
