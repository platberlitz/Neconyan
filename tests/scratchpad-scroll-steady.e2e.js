/* global document, window, requestAnimationFrame, WheelEvent */
/* eslint-disable playwright/no-conditional-in-test -- Phone and desktop share one script and differ only in the reader's gesture. */
import { expect } from '@playwright/test';
import { test as base } from './neconyan-conversation-durable-fixture.js';
import { IPHONE_SAFARI_CONTEXT, applyIOSOnlyCss, installIPhoneSafari } from './ios-safari-emulation.js';

const test = base.extend({
    readyAccount: [async ({ app }, use, testInfo) => {
        const phone = testInfo.title.startsWith('phone');
        const account = await app.account({ phone, contextOptions: phone ? { ...IPHONE_SAFARI_CONTEXT } : {} });
        if (phone) await installIPhoneSafari(account.context);
        const page = await account.open({ workspace: false });
        // The tour can appear after the fixture's one skip check on slower engines.
        await page.addLocatorHandler(page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]'), async skip => {
            await skip.click();
        });
        await page.evaluate(() => document.querySelector('#neconyan-tour-coachmark [data-tour-coach-skip]:not(:disabled)')?.click());
        await use({ account, page, phone });
    }, { timeout: 180000 }],
});

const PARAGRAPH = 'The lantern swung over the garden gate while the frost crept along the hinge, and every footprint on the path pointed back towards the house nobody had opened since the winter began.';

async function open(page, phone) {
    await page.evaluate(async () => (await import('/scripts/scratchpad/index.js')).openScratchpad({ tab: 'chat' }));
    await expect(page.locator('.scratchpad-composer')).toBeVisible();
    if (phone) await applyIOSOnlyCss(page);
    return page.evaluate(async () => {
        const context = await import('/scripts/scratchpad/context.js');
        return context.wireSource(context.currentSource());
    });
}

/** A session long enough that the message list scrolls on both screen sizes. */
async function seed(account, page, phone) {
    const source = await open(page, phone);
    const messages = [];
    for (let index = 0; index < 8; index++) {
        messages.push({ role: 'user', text: `Question ${index}: what happens next at the gate?` });
        messages.push({ role: 'assistant', assistant: 'miso', assistantName: 'Miso', text: Array(3).fill(`Answer ${index}. ${PARAGRAPH}`).join('\n\n') });
    }
    await account.post('/api/scratchpad/session/import', { source, session: {
        name: 'Garden scroll', assistant: 'miso', settings: { connection: { kind: 'profile', profileId: 'durable' } }, messages,
    } });
    await open(page, phone);
    await expect(page.locator('.scratchpad-message')).toHaveCount(16);
}

async function sendHeld(app, page, text) {
    const calls = app.provider.calls.length;
    await page.locator('.scratchpad-composer').fill(text);
    const accepted = page.waitForResponse('**/api/scratchpad/send');
    await page.locator('.scratchpad-send').click();
    const response = await accepted;
    expect(response.ok(), await response.text()).toBe(true);
    await expect.poll(() => app.provider.calls.length).toBe(calls + 1);
    await expect.poll(() => Boolean(app.provider.calls.at(-1)?.finishStream)).toBe(true);
    await expect(page.locator('.scratchpad-message.is-pending .scratchpad-stream')).toContainText('Opening line.');
    return (await response.json()).job.id;
}

const geometry = page => page.locator('.scratchpad-messages').evaluate(list => ({
    top: list.scrollTop,
    gap: list.scrollHeight - list.scrollTop - list.clientHeight,
}));

/** Streams one more chunk and waits until the pending reply shows it. */
async function stream(app, page, marker) {
    app.provider.mode.writeStream(`\n\n${marker} ${PARAGRAPH}`);
    await expect(page.locator('.scratchpad-message.is-pending .scratchpad-stream')).toContainText(marker);
    // Let the pin, which waits for the next frame, run if it was going to.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 30)))));
}

/** Starts the reader's gesture: a finger held on the list on phones, a wheel flick still gliding on desktop. */
async function startGesture(page, phone) {
    await page.locator('.scratchpad-messages').evaluate((list, phone) => {
        if (phone) {
            list.dispatchEvent(new Event('touchstart', { bubbles: true }));
            return;
        }
        // A trackpad glide: wheel input and the scroll steps it causes keep arriving.
        let step = 0;
        const glide = () => {
            step += 1;
            list.dispatchEvent(new WheelEvent('wheel', { deltaY: step % 2 ? -1 : 1, bubbles: true }));
            list.scrollTop -= step % 2 ? 1 : -1;
        };
        glide();
        window.scratchpadGlide = setInterval(glide, 40);
    }, phone);
}

async function endGesture(page, phone) {
    await page.locator('.scratchpad-messages').evaluate((list, phone) => {
        if (phone) list.dispatchEvent(new Event('touchend', { bubbles: true }));
        else clearInterval(window.scratchpadGlide);
    }, phone);
}

for (const phone of [true, false]) {
    const size = phone ? 'phone' : 'desktop';

    test(`${size} Scratchpad streaming waits for the reader's scroll before following, and redraws keep their place`, async ({ app, readyAccount }) => {
        test.setTimeout(240000);
        const { account, page } = readyAccount;
        await seed(account, page, phone);
        app.provider.mode.streamReply = { first: 'Opening line.', rest: '\n\nClosing line.' };
        const jobId = await sendHeld(app, page, 'Describe the gate again, slowly.');
        const list = page.locator('.scratchpad-messages');

        // A still reader at the bottom follows the reply.
        await list.evaluate(node => { node.scrollTop = node.scrollHeight; });
        await stream(app, page, 'Chunk one.');
        await expect.poll(async () => (await geometry(page)).gap).toBeLessThan(2);

        // Moving near the bottom: the reply grows, but the list must not be pulled to the bottom under the gesture.
        await list.evaluate(node => { node.scrollTop = node.scrollHeight - node.clientHeight - 40; });
        await startGesture(page, phone);
        const held = await geometry(page);
        await stream(app, page, 'Chunk two.');
        const during = await geometry(page);
        expect(Math.abs(during.top - held.top), JSON.stringify({ held, during })).toBeLessThanOrEqual(2);
        expect(during.gap).toBeGreaterThan(40);

        // Once the gesture ends, a reader still near the bottom is followed again.
        await list.evaluate(node => { node.scrollTop = node.scrollHeight - node.clientHeight - 30; });
        await endGesture(page, phone);
        await stream(app, page, 'Chunk three.');
        await expect.poll(async () => (await geometry(page)).gap).toBeLessThan(2);

        // A reader up in the conversation keeps their message in place when the finished reply redraws the list,
        // even though a message above them comes back shorter than it was drawn.
        const reading = await list.evaluate(node => {
            const rows = [...node.querySelectorAll(':scope > [data-message-id]')];
            const target = rows[6];
            node.scrollTop += target.getBoundingClientRect().top - node.getBoundingClientRect().top - 20;
            const spacer = document.createElement('div');
            spacer.className = 'scroll-steady-spacer';
            spacer.style.height = '300px';
            rows[1].append(spacer);
            return target.dataset.messageId;
        });
        const offset = () => list.evaluate((node, id) => {
            const row = node.querySelector(`:scope > [data-message-id="${id}"]`);
            return row ? row.getBoundingClientRect().top - node.getBoundingClientRect().top : null;
        }, reading);
        // Native scroll anchoring keeps the reader in place as the spacer appears; settle that first.
        await list.evaluate(node => { const row = node.querySelectorAll(':scope > [data-message-id]')[6]; node.scrollTop += row.getBoundingClientRect().top - node.getBoundingClientRect().top - 20; });
        const before = await offset();
        // WebKit scrolls in whole pixels.
        expect(Math.abs(before - 20)).toBeLessThanOrEqual(2);
        app.provider.calls.at(-1).finishStream();
        await account.settled(jobId);
        await expect(page.locator('.scratchpad-message.is-pending')).toHaveCount(0);
        await expect(page.locator('.scroll-steady-spacer')).toHaveCount(0);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const after = await offset();
        expect(Math.abs(after - before), JSON.stringify({ before, after })).toBeLessThanOrEqual(2);
    });
}
