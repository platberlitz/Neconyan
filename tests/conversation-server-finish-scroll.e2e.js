// @ts-check
/* global document, Element, globalThis, PointerEvent, Touch, TouchEvent */
// A server reply finishing while the reader is scrolling must not move the words they
// are on. Conversation mode always renders through a server job, and its timeline has no
// native scroll anchoring on iOS, so the app's reader-anchor correction is the only thing
// keeping the reader's place. iOS drops a scrollTop write made mid-gesture; the correction
// is therefore held until the touch scroll stops and then applied (see timeline-render.js).
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { IPHONE_SAFARI_CONTEXT, applyIOSOnlyCss, installIPhoneSafari } from './ios-safari-emulation.js';

test.setTimeout(180000);

const TIMELINE = '#sb_conversation_timeline';
const REPLY = 'The server wrote this reply. It has a couple of sentences so the saved row is a realistic height.';

async function openConversation(app, { phone }) {
    const account = await app.account({
        phone,
        activeConnection: true,
        contextOptions: phone ? { ...IPHONE_SAFARI_CONTEXT } : {},
    });
    if (phone) await installIPhoneSafari(account.context, { standalone: false });
    const page = await account.open({ workspace: true });
    await page.evaluate(async (avatar) => {
        const { appendConversationThreadMessage } = await import('/scripts/neconyan-conversation/thread-store.js');
        const { renderConversationTimeline } = await import('/scripts/neconyan-conversation/timeline-render.js');
        const base = Date.now() - 90 * 60000;
        for (let i = 0; i < 90; i++) {
            const user = i % 2 === 0;
            const filler = i % 3 === 0 ? ' It wraps across a couple of lines so the bubbles are not all one height.' : '';
            appendConversationThreadMessage(avatar, {
                role: user ? 'user' : 'character',
                name: user ? 'You' : 'Nova',
                mes: `Probe message ${i}.${filler}`,
                send_date: base + i * 60000,
            });
        }
        renderConversationTimeline();
    }, account.avatar);
    await page.locator(TIMELINE).waitFor({ state: 'visible', timeout: 30000 });
    await page.waitForTimeout(1500);
    if (phone) {
        await applyIOSOnlyCss(page);
        // Chromium's native scroll anchoring would silently make the correction for us; iOS has
        // none, so disable it here to exercise the app's own reader-anchor restore, as on a phone.
        await page.addStyleTag({ content: `${TIMELINE}, ${TIMELINE} * { overflow-anchor: none !important; } * { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }` });
    }
    await page.waitForTimeout(300);
    return { account, page };
}

function timelineTouch(page, type) {
    return page.evaluate(({ t, sel }) => {
        const tl = document.querySelector(sel);
        try {
            const rect = tl.getBoundingClientRect();
            const touch = new Touch({ identifier: 1, target: tl, clientX: rect.left + 100, clientY: rect.top + 300 });
            tl.dispatchEvent(new TouchEvent(t, { bubbles: true, cancelable: true, touches: t === 'touchend' ? [] : [touch], changedTouches: [touch] }));
        } catch {
            const e = new Event(t, { bubbles: true });
            Object.defineProperty(e, 'touches', { value: t === 'touchend' ? [] : [{ clientY: 300 }] });
            tl.dispatchEvent(e);
        }
        // Real touchscreens follow touchstart with a touch pointerdown; touch tracking must stay touch.
        if (t === 'touchstart' && typeof PointerEvent === 'function') {
            tl.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
        }
    }, { t: type, sel: TIMELINE });
}

// iOS Safari silently ignores scrollTop writes made while a finger is on the scroller:
// the app's correction is lost unless it is retried after the gesture. Chromium applies
// every write, so swallow writes during a touch here to exercise the phone's behaviour.
function installDroppedTouchWrites(page) {
    return page.evaluate((sel) => {
        const tl = document.querySelector(sel);
        const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
        let dropped = 0;
        let dropping = false;
        Object.defineProperty(tl, 'scrollTop', {
            configurable: true,
            get: () => descriptor.get.call(tl),
            set(value) {
                if (dropping) { dropped += 1; return; }
                descriptor.set.call(tl, value);
            },
        });
        tl.addEventListener('touchstart', () => { dropping = true; }, { capture: true });
        tl.addEventListener('touchend', () => { dropping = false; }, { capture: true });
        tl.addEventListener('touchcancel', () => { dropping = false; }, { capture: true });
        globalThis.__droppedTouchWrites = () => dropped;
    }, TIMELINE);
}

// Put the reader mid-timeline and mark the first fully visible message.
async function placeReader(page) {
    return page.evaluate((sel) => {
        const tl = document.querySelector(sel);
        tl.scrollTop = Math.round(tl.scrollHeight * 0.5);
        tl.dispatchEvent(new Event('scroll', { bubbles: true }));
        const top = tl.getBoundingClientRect().top;
        const nodes = Array.from(tl.querySelectorAll('.sb-conversation-message[data-message-id]'));
        const marker = nodes.find(n => n.getBoundingClientRect().bottom > top + 120) ?? nodes[0];
        globalThis.__marker = marker;
        return {
            id: marker.getAttribute('data-message-id'),
            top: Math.round(marker.getBoundingClientRect().top * 10) / 10,
            scrollTop: tl.scrollTop,
        };
    }, TIMELINE);
}

const markerTop = page => page.evaluate(() => Math.round(globalThis.__marker.getBoundingClientRect().top * 10) / 10);
const timelineScroll = page => page.evaluate((sel) => {
    const tl = document.querySelector(sel);
    return { scrollTop: tl.scrollTop, bottom: tl.scrollHeight - tl.clientHeight - tl.scrollTop };
}, TIMELINE);

// Model the finish redraw: a message above the reader settles to a different height (the
// streamed preview gave way to the saved text), which owes the reader a scroll correction.
async function settleReplyAboveReader(page, avatar) {
    return page.evaluate(async ({ av, reply, sel }) => {
        const { getConversationThread } = await import('/scripts/neconyan-conversation/thread-store.js');
        const { renderConversationTimeline } = await import('/scripts/neconyan-conversation/timeline-render.js');
        const tl = document.querySelector(sel);
        const markerId = globalThis.__marker.getAttribute('data-message-id');
        const nodes = Array.from(tl.querySelectorAll('.sb-conversation-message[data-message-id]'));
        const idx = nodes.findIndex(n => n.getAttribute('data-message-id') === markerId);
        const target = nodes[Math.max(0, idx - 4)];
        const targetId = target.getAttribute('data-message-id');
        const messages = getConversationThread(av);
        const msg = messages.find(m => String(m.id) === targetId);
        msg.mes = `${reply} ${'And it keeps going for a while so the row is noticeably taller than before. '.repeat(6)}`;
        renderConversationTimeline();
        return { scrollTopAfter: tl.scrollTop };
    }, { av: avatar, reply: REPLY, sel: TIMELINE });
}

test('phone: a reply settling above the reader waits for the scroll to stop, then keeps their place', async ({ app }) => {
    const { account, page } = await openConversation(app, { phone: true });
    await installDroppedTouchWrites(page);
    const before = await placeReader(page);
    await timelineTouch(page, 'touchstart');
    await page.waitForTimeout(120);
    const heldTop = await markerTop(page);
    const heldScroll = await timelineScroll(page);

    await settleReplyAboveReader(page, account.avatar);
    await page.waitForTimeout(900);
    const duringTop = await markerTop(page);
    const duringScroll = await timelineScroll(page);

    await timelineTouch(page, 'touchend');
    await page.waitForTimeout(1500);
    const afterTop = await markerTop(page);
    const afterScroll = await timelineScroll(page);
    const dropped = await page.evaluate(() => globalThis.__droppedTouchWrites());

    // While the finger is down the correction is held: the scroll position does not move,
    // even though the row above changed height (the words drift, as they must until settle).
    expect(dropped, 'the correction is not written mid-gesture where iOS would drop it').toBe(0);
    expect(Math.abs(duringScroll.scrollTop - heldScroll.scrollTop)).toBeLessThanOrEqual(2);
    expect(Math.abs(duringTop - heldTop)).toBeGreaterThan(20);
    // Once the gesture ends the correction lands and the reader's words are back in place.
    expect(Math.abs(afterTop - before.top)).toBeLessThanOrEqual(3);
    expect(afterScroll.scrollTop).toBeGreaterThan(heldScroll.scrollTop + 20);
    await page.context().close();
});

test('desktop: a reply settling above the reader keeps their place', async ({ app, browserName }) => {
    test.skip(browserName !== 'chromium', 'chromium only');
    const { account, page } = await openConversation(app, { phone: false });
    const before = await placeReader(page);
    await settleReplyAboveReader(page, account.avatar);
    await page.waitForTimeout(900);
    const afterTop = await markerTop(page);
    expect(Math.abs(afterTop - before.top)).toBeLessThanOrEqual(3);
    await page.context().close();
});
