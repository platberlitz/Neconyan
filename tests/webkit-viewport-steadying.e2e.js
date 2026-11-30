/* global document, window, WheelEvent, MutationObserver */
import { expect, test } from '@playwright/test';
import {
    getChatScrollSnapshot,
    installSyntheticLongChat,
    markManualMobileScroll,
    openReadyChat,
    waitForAnimationFrames,
    wheelChat,
} from './chat-scroll-regression-helpers.js';
import { applyIOSOnlyCss, IPHONE_SAFARI_CONTEXT, installIPhoneSafari } from './ios-safari-emulation.js';

// Written for real WebKit (`--browser=webkit`) and also run in Chromium. Linux
// WebKit is not an iPhone: touch momentum is approximated with touch events and
// direct scroll writes.
test.use({ serviceWorkers: 'block' });
test.setTimeout(180_000);

const COMPANION_EVENT = 'in_chat_agent_companion_results_updated';

async function topOf(page, selector, text = '') {
    return page.evaluate(({ selector, text }) => {
        const chat = document.querySelector('#chat');
        const element = [...chat.querySelectorAll(selector)].find(node => !text || node.textContent.includes(text));
        return element ? element.getBoundingClientRect().top - chat.getBoundingClientRect().top : null;
    }, { selector, text });
}

async function readerAt(page, fromEnd, offset) {
    return page.evaluate(({ fromEnd, offset }) => {
        const chat = document.querySelector('#chat');
        const rows = [...chat.querySelectorAll('.mes[mesid]')];
        const reading = rows[rows.length - fromEnd];
        chat.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
        chat.scrollTop += reading.querySelector('.mes_text').getBoundingClientRect().top - chat.getBoundingClientRect().top - offset;
        return reading.getAttribute('mesid');
    }, { fromEnd, offset });
}

async function touchScroll(page, phase, delta = 0) {
    await page.evaluate(({ phase, delta }) => {
        const chat = document.querySelector('#chat');
        if (phase !== 'move' || delta === 0) chat.dispatchEvent(new Event(`touch${phase}`, { bubbles: true }));
        if (delta) {
            chat.dispatchEvent(new Event('touchmove', { bubbles: true }));
            chat.scrollTop += delta;
            chat.dispatchEvent(new Event('scroll'));
        }
    }, { phase, delta });
}

async function settle(page, ms) {
    // eslint-disable-next-line playwright/no-wait-for-timeout
    await page.waitForTimeout(ms);
    await waitForAnimationFrames(page, 4);
}

async function installPreview(page) {
    await page.evaluate(async () => {
        const originalFetch = window.fetch;
        const encode = text => new TextEncoder().encode(text);
        let current = null;
        let latest = null;
        const enqueue = text => { try { current?.enqueue(encode(text)); } catch { current = null; } };
        window.sendScrollPreview = preview => { latest = preview; enqueue(`data: ${JSON.stringify({ preview })}\n\n`); };
        const keepalive = setInterval(() => enqueue(': keepalive\n\n'), 1000);
        window.fetch = (input, options) => {
            if (!String(input).includes('/api/jobs/viewport-steadying/preview')) return originalFetch(input, options);
            let own = null;
            return Promise.resolve(new Response(new ReadableStream({
                start(controller) {
                    own = controller;
                    current = controller;
                    if (latest) controller.enqueue(encode(`data: ${JSON.stringify({ preview: latest })}\n\n`));
                },
                cancel() { if (current === own) current = null; },
            }), { headers: { 'Content-Type': 'text/event-stream' } }));
        };
        const { observeRoleplayPreview } = await import('/scripts/neconyan-conversation/roleplay-preview.js');
        const stop = observeRoleplayPreview('viewport-steadying', { account: 'scroll-test', isCurrent: () => true, onTerminal: () => {} });
        window.stopScrollPreview = () => { stop(); clearInterval(keepalive); window.fetch = originalFetch; };
    });
}

async function sendPreview(page, lines) {
    const text = `A live reply.\n\n${'More words in the reply.\n\n'.repeat(lines)}`;
    await page.evaluate(value => window.sendScrollPreview({ childId: 'reply', name: 'Miso', stage: 'generating', updatedAt: Date.now(), text: value }), text);
    await expect(page.locator('#neconyan-roleplay-preview .mes_text')).toHaveText(text);
}

for (const phone of [false, true]) {
    test.describe(`viewport steadying on ${phone ? 'iPhone' : 'desktop'}`, () => {
        test.use(phone ? IPHONE_SAFARI_CONTEXT : { viewport: { width: 1280, height: 900 } });

        test.beforeEach(async ({ page, context }) => {
            if (phone) await installIPhoneSafari(context);
            await openReadyChat(page);
            if (phone) await applyIOSOnlyCss(page);
            await installSyntheticLongChat(page, { messageCount: 30 });
            await settle(page, 2800);
        });

        test.afterEach(async ({ page }) => {
            await page.evaluate(async () => {
                window.stopScrollPreview?.();
                const { setRoleplayJobControls } = await import('/script.js');
                setRoleplayJobControls(null);
            }).catch(() => {});
        });

        for (const offset of [10, -300]) {
            test(`an earlier note finishing in the same reply keeps the later note being read in place (${offset}px)`, async ({ page }) => {
                const index = await page.evaluate(async event => {
                    const context = window.SillyTavern.getContext();
                    const messageIndex = context.chat.length - 1;
                    const message = context.chat[messageIndex];
                    const now = new Date().toISOString();
                    message.is_user = false;
                    message.name = 'Miso';
                    delete message.swipe_info;
                    message.extra = {
                        ...(message.extra || {}),
                        inChatAgentCompanionResults: {
                            a: { agentName: 'A Companion', status: 'pending', content: '', updatedAt: now },
                            b: { agentName: 'B Companion', status: 'done', content: 'Later note line.\n\n'.repeat(40), updatedAt: now },
                        },
                    };
                    await context.eventSource.emit(event, { messageIndex });
                    return messageIndex;
                }, COMPANION_EVENT);
                const selector = `.mes[mesid="${index}"] .ica--companion-card`;
                await expect(page.locator(selector)).toHaveCount(2);
                await page.evaluate(({ selector, offset }) => {
                    const chat = document.querySelector('#chat');
                    const card = [...chat.querySelectorAll(selector)].find(node => node.textContent.includes('B Companion'));
                    chat.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
                    chat.scrollTop += card.getBoundingClientRect().top - chat.getBoundingClientRect().top - offset;
                }, { selector, offset });
                await settle(page, 400);
                const before = await topOf(page, selector, 'B Companion');

                await page.evaluate(async ({ event, messageIndex }) => {
                    const context = window.SillyTavern.getContext();
                    const { updateCompanionResult } = await import('/scripts/extensions/in-chat-agents/companion/companion-runner.js');
                    updateCompanionResult(context.chat[messageIndex], 'a', { status: 'done', content: 'Earlier note line.\n\n'.repeat(20) });
                    await context.eventSource.emit(event, { messageIndex });
                }, { event: COMPANION_EVENT, messageIndex: index });
                await settle(page, 1500);

                expect(Math.abs(await topOf(page, selector, 'B Companion') - before)).toBeLessThanOrEqual(1);
            });
        }

        test('hiding the swipe controls while a reply generates keeps a reader higher up in place (Messenger)', async ({ page }) => {
            await page.evaluate(() => document.body.classList.add('flatchat', 'nnchat', 'nnchat-messenger'));
            await settle(page, 2500);
            const id = await readerAt(page, 14, 120);
            await settle(page, 400);
            const selector = `.mes[mesid="${id}"] .mes_text`;
            const before = await topOf(page, selector);

            await page.evaluate(async () => (await import('/script.js')).deactivateSendButtons());
            await settle(page, 400);
            const during = await topOf(page, selector);
            await page.evaluate(async () => (await import('/script.js')).activateSendButtons());
            await settle(page, 800);

            expect(Math.abs(during - before)).toBeLessThanOrEqual(1);
            expect(Math.abs(await topOf(page, selector) - before)).toBeLessThanOrEqual(1);
        });

        test('a reader at the end stays at the end when the swipe controls come back (Messenger)', async ({ page }) => {
            await page.evaluate(() => document.body.classList.add('flatchat', 'nnchat', 'nnchat-messenger'));
            await settle(page, 2500);
            await page.evaluate(() => {
                const chat = document.getElementById('chat');
                chat.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true }));
                chat.scrollTop = chat.scrollHeight;
                chat.dispatchEvent(new Event('scroll'));
            });
            await settle(page, 400);
            expect((await getChatScrollSnapshot(page)).bottomDelta).toBeLessThanOrEqual(2);

            await page.evaluate(async () => (await import('/script.js')).deactivateSendButtons());
            await settle(page, 400);
            const during = await getChatScrollSnapshot(page);
            await page.evaluate(async () => (await import('/script.js')).activateSendButtons());
            await settle(page, 800);
            const after = await getChatScrollSnapshot(page);

            expect(during.bottomDelta).toBeLessThanOrEqual(2);
            expect(after.bottomDelta).toBeLessThanOrEqual(2);
        });

        test('a server reply preview leaves a reader who scrolled up a little where they are', async ({ page }) => {
            await installPreview(page);
            await sendPreview(page, 12);
            await waitForAnimationFrames(page, 8);
            const start = await getChatScrollSnapshot(page);
            if (phone) {
                await markManualMobileScroll(page, start.scrollTop - 80);
            } else {
                await page.mouse.move(640, 400);
                await wheelChat(page, -80);
            }
            await settle(page, phone ? 2000 : 800);
            const scrolled = await getChatScrollSnapshot(page);
            expect(scrolled.bottomDelta).toBeGreaterThan(40);

            await sendPreview(page, 18);
            await settle(page, 800);
            const after = await getChatScrollSnapshot(page);
            expect(Math.abs(after.scrollTop - scrolled.scrollTop)).toBeLessThanOrEqual(1);
        });

        for (const [input, edge] of (phone ? ['touch'] : ['wheel']).flatMap(input => [[input, false], [input, true]])) {
            const where = edge ? 'just above the screen, growing past its top edge,' : 'above the reader';
            test(`content ${where} during a ${input} scroll does not slide the page`, async ({ page }) => {
                const ids = await page.evaluate(() => {
                    const chat = document.querySelector('#chat');
                    const rows = [...chat.querySelectorAll('.mes[mesid]')];
                    const reading = rows[rows.length - 10];
                    chat.scrollTop += reading.querySelector('.mes_text').getBoundingClientRect().top - chat.getBoundingClientRect().top - 300;
                    return { reading: reading.getAttribute('mesid'), above: rows[rows.length - 14].getAttribute('mesid') };
                });
                await settle(page, 400);
                const measure = () => page.evaluate(id => {
                    const chat = document.querySelector('#chat');
                    const text = chat.querySelector(`.mes[mesid="${id}"] .mes_text`);
                    return { top: text.getBoundingClientRect().top - chat.getBoundingClientRect().top, scrollTop: chat.scrollTop };
                }, ids.reading);
                const before = await measure();
                // The reader's own travel, measured around each input step so a
                // correction by the app is never counted as the reader's scrolling.
                let travel = 0;
                const step = delta => page.evaluate(({ input, delta }) => {
                    const chat = document.querySelector('#chat');
                    const start = chat.scrollTop;
                    if (input === 'touch') chat.dispatchEvent(new Event('touchmove', { bubbles: true }));
                    else chat.dispatchEvent(new WheelEvent('wheel', { deltaY: delta, bubbles: true }));
                    chat.scrollTop += delta;
                    const moved = chat.scrollTop - start;
                    chat.dispatchEvent(new Event('scroll'));
                    return moved;
                }, { input, delta });

                if (input === 'touch') await touchScroll(page, 'start');
                for (let index = 0; index < 6; index++) {
                    travel += await step(-15);
                    if (index === 2) {
                        await page.evaluate(({ id, edge }) => {
                            const chat = document.querySelector('#chat');
                            const chatTop = chat.getBoundingClientRect().top;
                            // The last row wholly above the screen grows until its end sits 150px past the top edge.
                            const row = edge
                                ? [...chat.querySelectorAll('.mes[mesid]')].filter(mes => mes.querySelector('.mes_block').getBoundingClientRect().bottom <= chatTop).pop()
                                : chat.querySelector(`.mes[mesid="${id}"]`);
                            const gap = edge ? chatTop - row.querySelector('.mes_block').getBoundingClientRect().bottom : 0;
                            const box = document.createElement('div');
                            box.style.height = `${edge ? Math.ceil(gap) + 150 : 300}px`;
                            row.querySelector('.mes_text').prepend(box);
                            if (edge && row.querySelector('.mes_block').getBoundingClientRect().bottom <= chatTop) throw new Error('row did not cross the top edge');
                        }, { id: ids.above, edge });
                    }
                    // eslint-disable-next-line playwright/no-wait-for-timeout
                    await page.waitForTimeout(60);
                }
                if (input === 'touch') await touchScroll(page, 'end');
                await settle(page, 3500);
                const after = await measure();

                // What moved the text, apart from the reader's own scrolling.
                expect(travel).toBeLessThan(-80);
                const drift = (after.top - before.top) + travel;
                expect(Math.abs(drift)).toBeLessThanOrEqual(1);
            });
        }

        test('a note finishing on an older message waits for a touch scroll to stop, then keeps the reader in place', async ({ page }) => {
            const ids = await page.evaluate(() => {
                const chat = document.querySelector('#chat');
                const rows = [...chat.querySelectorAll('.mes[mesid]')];
                return { reading: rows[rows.length - 6].getAttribute('mesid'), above: rows[rows.length - 10].getAttribute('mesid') };
            });
            await page.evaluate(async ({ event, above }) => {
                const context = window.SillyTavern.getContext();
                const message = context.chat[Number(above)];
                message.is_user = false;
                message.name = 'Miso';
                message.extra = {
                    ...(message.extra || {}),
                    inChatAgentCompanionResults: { a: { agentName: 'A Companion', status: 'pending', content: '', updatedAt: new Date().toISOString() } },
                };
                await context.eventSource.emit(event, { messageIndex: Number(above) });
            }, { event: COMPANION_EVENT, above: ids.above });
            await expect(page.locator(`.mes[mesid="${ids.above}"] .ica--companion-card`)).toHaveCount(1);
            await readerAt(page, 6, 200);
            await settle(page, 400);
            const selector = `.mes[mesid="${ids.reading}"] .mes_text`;
            const scrollTopBefore = (await getChatScrollSnapshot(page)).scrollTop;
            const before = await topOf(page, selector);

            await page.evaluate(above => {
                // Note when the finished note reaches the page; on a slow runner the
                // touch can outlast the bounded wait, which is allowed.
                const row = document.querySelector(`.mes[mesid="${above}"]`);
                window.viewportSteadyingRedrawAt = null;
                const observer = new MutationObserver(() => {
                    if (row.textContent.includes('A finished note line.')) {
                        window.viewportSteadyingRedrawAt = performance.now();
                        observer.disconnect();
                    }
                });
                observer.observe(row, { childList: true, subtree: true, characterData: true });
            }, ids.above);
            await touchScroll(page, 'start');
            await touchScroll(page, 'move', -10);
            const startedAt = await page.evaluate(async ({ event, above }) => {
                const context = window.SillyTavern.getContext();
                const { updateCompanionResult } = await import('/scripts/extensions/in-chat-agents/companion/companion-runner.js');
                const now = performance.now();
                updateCompanionResult(context.chat[Number(above)], 'a', { status: 'done', content: 'A finished note line.\n\n'.repeat(15) });
                await context.eventSource.emit(event, { messageIndex: Number(above) });
                return now;
            }, { event: COMPANION_EVENT, above: ids.above });
            await settle(page, 300);
            await touchScroll(page, 'move', -10);
            const releasedAt = await page.evaluate(() => performance.now());
            await touchScroll(page, 'end');
            await expect(page.locator(`.mes[mesid="${ids.above}"] .ica--companion-card`)).toContainText('A finished note line.', { timeout: 10_000 });
            await settle(page, 600);

            // Not redrawn while the finger was down, unless the bounded 6 s wait ran out.
            const redrawAt = await page.evaluate(() => window.viewportSteadyingRedrawAt);
            expect(redrawAt >= releasedAt || redrawAt - startedAt >= 5_900).toBe(true);

            // The reader moved the page down by their own 20px; the note's growth above them is compensated.
            expect(Math.abs((await topOf(page, selector)) - (before + 20))).toBeLessThanOrEqual(1);
            expect((await getChatScrollSnapshot(page)).scrollTop).toBeGreaterThan(scrollTopBefore);
        });
    });
}
