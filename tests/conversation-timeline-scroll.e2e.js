/* global document, globalThis, Touch, TouchEvent, requestAnimationFrame */
import { expect, test } from '@playwright/test';
import { openReadyChat } from './chat-scroll-regression-helpers.js';
import { IPHONE_SAFARI_CONTEXT, applyIOSOnlyCss, installIPhoneSafari } from './ios-safari-emulation.js';

// A Conversation thread longer than the 200-message render window: the reader's place must hold
// when a message arrives, and streamed text must not pull a reader who is scrolling up.
test.use({ serviceWorkers: 'block' });
test.setTimeout(300000);
test.describe.configure({ mode: 'default' });

const THREAD_LENGTH = 210;
const TIMELINE = '#sb_conversation_timeline';

async function openLongConversation(browser, device) {
    const phone = device === 'phone';
    const context = await browser.newContext(phone
        ? { ...IPHONE_SAFARI_CONTEXT, serviceWorkers: 'block' }
        : { viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
    if (phone) await installIPhoneSafari(context, { standalone: false });
    const page = await context.newPage();
    page.on('pageerror', error => console.warn(`[${device}] pageerror: ${error.message}`));
    await openReadyChat(page, { selectCharacter: false });
    const avatar = await page.evaluate(async ({ name, length }) => {
        const { getRequestHeaders, getCharacters } = await import('/script.js');
        const response = await fetch('/api/characters/create', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ ch_name: name, description: 'A patient scroll probe.' }),
        });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        const created = (await response.text()).trim();
        await getCharacters();
        const { openConversationWorkspaceForAvatar } = await import('/scripts/neconyan-conversation/chrome.js');
        openConversationWorkspaceForAvatar(created, { enable: true, showToast: false });
        const { appendConversationThreadMessage } = await import('/scripts/neconyan-conversation/thread-store.js');
        const base = Date.now() - length * 60_000;
        for (let index = 0; index < length; index++) {
            const user = index % 2 === 0;
            const filler = index % 3 === 0 ? ' It wraps across a couple of lines so the bubbles are not all one height, which is closer to a real thread.' : '';
            appendConversationThreadMessage(created, {
                role: user ? 'user' : 'character',
                name: user ? 'You' : name,
                mes: `Probe message ${index}.${filler}`,
                send_date: base + index * 60_000,
            });
        }
        const { renderConversationTimeline } = await import('/scripts/neconyan-conversation/timeline-render.js');
        renderConversationTimeline();
        return created;
    }, { name: `Scroll Probe ${device}`, length: THREAD_LENGTH });
    await expect(page.locator(TIMELINE)).toBeVisible({ timeout: 60000 });
    await page.waitForTimeout(4000);
    if (phone) await applyIOSOnlyCss(page);
    // Linux WebKit paints the full app at about 2 fps under backdrop-filter, which stretches scroll
    // events far apart; drop it so scroll timing resembles a real device. Layout is unchanged.
    await page.addStyleTag({ content: '* { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }' });
    await page.waitForTimeout(500);
    await expect.poll(() => page.locator(`${TIMELINE} .sb-conversation-message[data-message-id]`).count()).toBe(200);
    return { context, page, avatar };
}

for (const device of ['desktop', 'phone']) {
    test.describe(`${device} Conversation timeline scroll`, () => {
        let session;

        test.beforeAll(async ({ browser }) => {
            // A cold full-app load in Linux WebKit runs at a few frames per second.
            test.setTimeout(300000);
            session = await openLongConversation(browser, device);
        });

        test.afterAll(async () => {
            await session?.context.close();
        });

        test('a reader above the bottom keeps their place when a message arrives', async () => {
            const { page, avatar } = session;
            const result = await page.evaluate(async (avatar) => {
                const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve()));
                const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
                const timeline = document.querySelector('#sb_conversation_timeline');
                const findNode = () => Array.from(timeline.querySelectorAll('.sb-conversation-message[data-message-id]'))
                    .find(node => node.textContent.includes('Probe message 150.'));
                const offsetOf = node => node.getBoundingClientRect().top - timeline.getBoundingClientRect().top;
                timeline.scrollTop += offsetOf(findNode()) - 120;
                await frame();
                await frame();
                await wait(300);
                const before = offsetOf(findNode());
                const scrollBottomBefore = timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight;
                const { appendConversationThreadMessage } = await import('/scripts/neconyan-conversation/thread-store.js');
                const { renderConversationTimeline } = await import('/scripts/neconyan-conversation/timeline-render.js');
                appendConversationThreadMessage(avatar, { role: 'character', name: 'Probe', mes: 'x' });
                renderConversationTimeline();
                const immediate = offsetOf(findNode());
                await frame();
                await frame();
                await wait(400);
                return { before, immediate, after: offsetOf(findNode()), scrollBottomBefore };
            }, avatar);
            console.log(`[${device}] R5 reader offset ${JSON.stringify(result)} drift=${(result.after - result.before).toFixed(1)}px`);
            expect(result.scrollBottomBefore).toBeGreaterThan(150);
            expect(Math.abs(result.immediate - result.before)).toBeLessThanOrEqual(2);
            expect(Math.abs(result.after - result.before)).toBeLessThanOrEqual(2);
        });

        test('streamed text does not pull a reader who is scrolling up', async () => {
            const { page, avatar } = session;
            await page.evaluate(async (avatar) => {
                const { getSettings, saveSettings } = await import('/scripts/neconyan-conversation/settings-store.js');
                const { getTypingParticipantMap } = await import('/scripts/neconyan-conversation/typing.js');
                const { moveConversationTimelineWindowToLatest, renderConversationTimeline } = await import('/scripts/neconyan-conversation/timeline-render.js');
                saveSettings(avatar, { ...getSettings(avatar), streaming: true });
                const participant = { avatar, name: 'Probe', text: 'Streaming reply begins' };
                getTypingParticipantMap(avatar, { create: true }).set(avatar, participant);
                globalThis.__probeChunk = () => {
                    participant.text += ' and then a few more streamed words arrive';
                    renderConversationTimeline();
                };
                moveConversationTimelineWindowToLatest();
                renderConversationTimeline();
            }, avatar);
            await page.waitForTimeout(800);
            const distance = () => page.evaluate(() => {
                const timeline = document.querySelector('#sb_conversation_timeline');
                return timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight;
            });
            expect(await distance()).toBeLessThanOrEqual(2);

            const trace = [];
            const wheelSteps = [];
            if (device === 'desktop') {
                const box = await page.locator(TIMELINE).boundingBox();
                await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
                for (let step = 0; step < 10; step++) {
                    await page.mouse.wheel(0, -60);
                    await page.waitForTimeout(40);
                    const afterWheel = Math.round(await distance());
                    await page.evaluate(() => globalThis.__probeChunk());
                    await page.waitForTimeout(60);
                    await page.evaluate(() => globalThis.__probeChunk());
                    await page.waitForTimeout(120);
                    const afterChunks = Math.round(await distance());
                    wheelSteps.push([afterWheel, afterChunks]);
                    trace.push(afterChunks);
                }
            } else {
                // Mobile WebKit has no wheel: a touch drag plus momentum, written as scrollTop steps between touch events.
                const steps = await page.evaluate(async () => {
                    const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve()));
                    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
                    const timeline = document.querySelector('#sb_conversation_timeline');
                    const rect = timeline.getBoundingClientRect();
                    const gap = () => Math.round(timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight);
                    const touchEvent = (type, y) => {
                        try {
                            const touch = new Touch({ identifier: 1, target: timeline, clientX: rect.left + 100, clientY: y });
                            timeline.dispatchEvent(new TouchEvent(type, {
                                bubbles: true,
                                cancelable: true,
                                touches: type === 'touchend' ? [] : [touch],
                                changedTouches: [touch],
                            }));
                        } catch {
                            const event = new Event(type, { bubbles: true });
                            Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [{ clientY: y }] });
                            timeline.dispatchEvent(event);
                        }
                    };
                    const out = [];
                    let y = rect.top + 200;
                    touchEvent('touchstart', y);
                    for (let move = 0; move < 6; move++) {
                        y += 25;
                        touchEvent('touchmove', y);
                        timeline.scrollTop -= 25;
                        await frame();
                        globalThis.__probeChunk();
                        await wait(30);
                        out.push(gap());
                    }
                    touchEvent('touchend', y);
                    // Momentum: the scroll keeps moving after the finger lifts while chunks keep arriving.
                    for (let glide = 0; glide < 12; glide++) {
                        timeline.scrollTop -= 30;
                        await frame();
                        if (glide % 2 === 0) globalThis.__probeChunk();
                        await wait(40);
                        out.push(gap());
                    }
                    return out;
                });
                trace.push(...steps);
            }
            await page.waitForTimeout(500);
            const settled = await distance();
            await page.evaluate(() => globalThis.__probeChunk());
            await page.waitForTimeout(500);
            const afterLateChunk = await distance();
            console.log(`[${device}] S5 distance-from-bottom trace ${JSON.stringify(trace)} wheel=${JSON.stringify(wheelSteps)} settled=${Math.round(settled)} afterLateChunk=${Math.round(afterLateChunk)}`);
            await page.evaluate(async (avatar) => {
                const { getTypingParticipantMap } = await import('/scripts/neconyan-conversation/typing.js');
                const { renderConversationTimeline } = await import('/scripts/neconyan-conversation/timeline-render.js');
                getTypingParticipantMap(avatar, { create: true }).delete(avatar);
                delete globalThis.__probeChunk;
                renderConversationTimeline();
            }, avatar);
            for (let index = 1; index < trace.length; index++) {
                expect(trace[index], `pulled down at step ${index}: ${JSON.stringify(trace)}`).toBeGreaterThanOrEqual(trace[index - 1] - 2);
            }
            for (const [afterWheel, afterChunks] of wheelSteps) {
                expect(afterChunks, `streamed chunks pulled the reader down: ${JSON.stringify(wheelSteps)}`).toBeGreaterThanOrEqual(afterWheel - 2);
            }
            expect(settled).toBeGreaterThan(300);
            expect(afterLateChunk).toBeGreaterThanOrEqual(settled - 2);
        });
    });
}
