/* global window, document */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

const FIRST = 'First response.';
const SECOND = 'Second response.';
// 8 px clear of the screen's edges; 140 px is the least room a start point gets for a flick to either side.
const EDGE = 8;
const ROOM = 140;
const FLICK = 260;

// A quick horizontal flick from a real finger, sent through the browser's touch input. The finger lands
// on (x, y) and travels toward `toX`.
async function flick(context, page, { x, y, toX }) {
    const client = await context.newCDPSession(page);
    try {
        await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        for (let step = 1; step <= 10; step++) {
            await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (toX - x) * step / 10, y }] });
        }
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } finally {
        await client.detach();
    }
}

// Flick from (x, y) toward `direction` without leaving the screen, and report which swipe events the
// gesture library counted. The library's `swiped` event goes to whatever the finger landed on, so the
// flick only counts when that spot is the one this case named.
async function flickFrom(context, page, { x, y, direction, startedIn }) {
    await page.evaluate(() => { window.swipeLog.events = []; window.swipeLog.startedIn = null; });
    const toX = await page.evaluate(([x, direction, flick, edge]) => direction === 'left'
        ? Math.max(x - flick, edge)
        : Math.min(x + flick, window.innerWidth - edge), [x, direction, FLICK, EDGE]);
    await flick(context, page, { x, y, toX });
    // Without this the gesture never reached the library, and an unchanged reply would prove nothing.
    await expect.poll(() => page.evaluate(() => window.swipeLog.events.length), { timeout: 10000 }).toBeGreaterThan(0);
    const log = await page.evaluate(() => window.swipeLog);
    expect(log.startedIn, 'the finger landed where this case says it does').toBe(startedIn);
    expect(log.events).toContain(`swiped-${direction}`);
}

const lastReply = page => page.locator('#chat .last_mes .mes_text').innerText().then(text => text.trim());

// Flick across the messages, where the reply must swap, and time the swap from first touch to new text.
async function flickToSwap(context, page, { direction, expected, ...point }) {
    const started = Date.now();
    await flickFrom(context, page, { ...point, direction, startedIn: 'chat' });
    await expect.poll(() => lastReply(page), { timeout: 10000 }).toBe(expected);
    return Date.now() - started;
}

// Flick from something that is not a message, give a late swap time to show up, then read the reply.
// The fixed wait is deliberate: nothing marks the moment a swap could no longer arrive, so it is timed
// from a real swap instead (see settleMs below).
async function flickAndSettle(context, page, { direction, settleMs, ...flick }) {
    await flickFrom(context, page, { ...flick, direction });
    await page.waitForTimeout(settleMs);
    return lastReply(page);
}

// A spot inside `box` that is on `within` but not on `avoid`, nearest its centre, with room to flick either
// way. It runs in the page, so every value it needs travels with it.
function freeSpot([box, within, avoid, edge, room]) {
    const low = Math.max(box.x + 2, edge + room);
    const high = Math.min(box.x + box.width - 2, window.innerWidth - edge - room);
    const centre = box.x + box.width / 2;
    const xs = [];
    for (let x = low; x <= high; x += 6) {
        xs.push(x);
    }
    xs.sort((a, b) => Math.abs(a - centre) - Math.abs(b - centre));
    for (let y = box.y + 1; y < box.y + box.height; y += 2) {
        for (const x of xs) {
            const element = document.elementFromPoint(x, y);
            if (element?.closest(within) && !element.closest(avoid)) {
                return { x, y };
            }
        }
    }
    return null;
}

test('a finger sliding along the bottom chat bar or the composer never changes the reply', async ({ app }) => {
    test.setTimeout(180000);
    const account = await app.account({ phone: true, seedConversation: false });
    const { context } = account;
    const page = await account.open({ workspace: false });
    await page.evaluate(() => {
        window.swipeLog = { events: [], startedIn: null };
        for (const type of ['swiped-left', 'swiped-right']) {
            document.addEventListener(type, () => window.swipeLog.events.push(type));
        }
        // Capture phase, so the spot the finger landed on is noted before any other touch handler acts.
        document.addEventListener('touchstart', event => {
            window.swipeLog.startedIn = event.target.closest('#chat, #sb-bottom-chat-bar, #leftSendForm')?.id
                ?? event.target.tagName;
        }, { capture: true, passive: true });
    });
    await page.evaluate(async ({ avatar, first, second }) => {
        const context = window.SillyTavern.getContext();
        await context.getCharacters();
        await context.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar));
        context.chat[0].mes = first;
        context.chat[0].swipes = [first, second];
        context.chat[0].swipe_id = 0;
        await context.saveChat();
        await context.reloadCurrentChat();
    }, { avatar: account.avatar, first: FIRST, second: SECOND });
    await expect(page.locator('#chat .last_mes .mes_text')).toContainText(FIRST);
    const messages = page.locator('#chat .mes');
    const messageCount = await messages.count();

    // Each spot comes from the live layout, so a layout change cannot retarget the test.
    const centre = box => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
    const renameBox = await page.getByRole('button', { name: 'Rename chat', exact: true }).boundingBox();
    const railBox = await page.locator('#leftSendForm').boundingBox();
    const barBox = await page.locator('#sb-bottom-chat-bar').boundingBox();
    const barSpace = await page.evaluate(freeSpot, [barBox, '#sb-bottom-chat-bar', 'button', EDGE, ROOM]);
    expect(barSpace, 'the bottom chat bar has a free spot to flick from').not.toBeNull();
    const hotbar = [
        { name: 'a button in the bottom chat bar', container: 'sb-bottom-chat-bar', point: centre(renameBox) },
        { name: 'the bottom chat bar between its buttons', container: 'sb-bottom-chat-bar', point: barSpace },
        { name: 'the composer tool rail', container: 'leftSendForm', point: centre(railBox) },
    ];
    // Empty space below the messages: a flick there is the way people compare replies.
    const chatBox = await page.locator('#chat').boundingBox();
    const chatSpace = await page.evaluate(box => {
        const x = box.x + box.width - 160;
        for (let y = box.y + box.height - 8; y > box.y; y -= 8) {
            const element = document.elementFromPoint(x, y);
            if (element?.closest('#chat') && !element.closest('.mes')) {
                return { x, y };
            }
        }
        return null;
    }, chatBox);
    expect(chatSpace, 'the chat has empty space to swipe across').not.toBeNull();

    // A swap that never comes cannot be waited for, so each flick that must change nothing gets twice as
    // long as a real swap took on this machine.
    const firstSwapMs = await flickToSwap(context, page, { ...chatSpace, direction: 'left', expected: SECOND });
    const settleMs = Math.max(500, firstSwapMs * 2);
    for (const { name, container, point } of hotbar) {
        const reply = await flickAndSettle(context, page, { ...point, direction: 'left', settleMs, startedIn: container });
        expect(reply, name).toBe(SECOND);
    }
    const secondSwapMs = await flickToSwap(context, page, { ...chatSpace, direction: 'right', expected: FIRST });
    for (const { name, container, point } of hotbar) {
        const reply = await flickAndSettle(context, page, {
            ...point, direction: 'right', settleMs: Math.max(settleMs, secondSwapMs * 2), startedIn: container });
        expect(reply, name).toBe(FIRST);
    }

    // A flick is not a tap: nothing opened and nothing was removed.
    await expect(messages).toHaveCount(messageCount);
    await expect(page.locator('dialog.popup:visible, .drawer-content.open')).toHaveCount(0);
});
