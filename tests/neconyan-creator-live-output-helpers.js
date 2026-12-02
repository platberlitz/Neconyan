/* global CSS, document, getComputedStyle, globalThis, requestAnimationFrame */
import { expect } from '@playwright/test';
import { applyIOSOnlyCss, installIPhoneSafari, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';

/**
 * Opens a new Catelier draft that streams live output from the fixture provider.
 * `anchoring: false` emulates Safari before 27, which has no scroll anchoring. Chromium and
 * Linux WebKit anchor natively and would hide content that lands above the reader.
 */
export async function openStreamingCatelier(app, { phone = false, anchoring = true } = {}) {
    const account = await app.account({ phone, contextOptions: phone ? { ...IPHONE_SAFARI_CONTEXT } : {} });
    if (phone) await installIPhoneSafari(account.context);
    if (!anchoring) {
        await account.context.addInitScript(() => {
            const supports = CSS.supports.bind(CSS);
            CSS.supports = (property, value) => (String(property).includes('overflow-anchor') ? false : supports(property, value));
            document.addEventListener('DOMContentLoaded', () => {
                const style = document.createElement('style');
                style.textContent = '* { overflow-anchor: none !important; }';
                document.head.append(style);
            });
        });
    }
    const page = await account.open({ workspace: false });
    await page.addLocatorHandler(page.locator('#qig-setup-wizard'), () => page.evaluate(() => document.querySelector('#qig-setup-wizard')?.remove()));
    await page.getByRole('button', { name: 'Choose a character', exact: true }).click();
    await page.locator('#sb_character_tab_creator').click();
    const creator = page.locator('#sb_character_creator_panel');
    await creator.getByRole('button', { name: 'Create a character', exact: true }).click();
    await creator.getByRole('button', { name: 'Writing instructions', exact: true }).click();
    await creator.getByLabel('Connection profile', { exact: true }).selectOption('durable');
    await creator.getByLabel('Stream live output', { exact: true }).check();
    if (phone) await applyIOSOnlyCss(page, { inPlace: true });
    return { page, creator };
}

/** The control's top on screen after the next paint, where the reader sees it. */
async function screenTop(locator) {
    await locator.page().evaluate(() => new Promise(resolve => requestAnimationFrame(() => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => resolve();
        channel.port2.postMessage(0);
    })));
    return locator.evaluate(node => node.getBoundingClientRect().top);
}

/** Scrolls Catelier so the control sits `ratio` of the way down the visible area, as for a reader partway down. */
async function placeInView(locator, ratio) {
    await locator.evaluate((node, ratio) => {
        let scroller = document.scrollingElement;
        for (let parent = node.closest('.creator-content'); parent; parent = parent.parentElement) {
            if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight + 1) {
                scroller = parent;
                break;
            }
        }
        const view = scroller === document.scrollingElement ? { top: 0, height: globalThis.innerHeight } : scroller.getBoundingClientRect();
        scroller.scrollTop += node.getBoundingClientRect().top - (view.top + view.height * ratio);
    }, ratio);
    return screenTop(locator);
}

async function expectInPlace(locator, top, moment) {
    const now = await screenTop(locator);
    expect(Math.abs(now - top), `${moment}: the control moved from ${top} to ${now}`).toBeLessThanOrEqual(1);
}

/** Two field suggestions in a row: the panel opens, streams, finishes, then goes and comes back. */
export async function expectFieldSuggestionsKeepPlace(app, creator) {
    await creator.locator('[data-creator-section="identity"]').click();
    const generate = creator.getByRole('button', { name: 'Generate Scenario', exact: true });
    const top = await placeInView(generate, 0.55);
    for (const value of ['A storm-bound harbour at dusk.', 'A lighthouse at dawn.']) {
        const [first, rest] = [value.slice(0, 12), value.slice(12)];
        app.provider.mode.streamReply = { reasoning: `Considering ${value}`, holdReasoning: true, first: `{"value":"${first}`, rest: `${rest}"}` };
        await generate.click();
        await expect(creator.getByLabel('Model reasoning', { exact: true })).toHaveValue(`Considering ${value}`, { timeout: 60000 });
        await expectInPlace(generate, top, `${value} live output opened`);
        app.provider.mode.finishReasoning();
        await expect(creator.getByLabel('Model reply', { exact: true })).toHaveValue(`{"value":"${first}`, { timeout: 60000 });
        await expectInPlace(generate, top, `${value} reply streaming`);
        app.provider.mode.finishStream();
        await expect(creator.locator('[data-creator-live-status]')).toHaveText('Reply received. Review the proposal before applying it.', { timeout: 60000 });
        await expect(creator.getByLabel('Generated suggestion', { exact: true })).toHaveValue(value);
        await expectInPlace(generate, top, `${value} reply finished`);
    }
    expect(await creator.locator('[data-creator-live-reply]').evaluate(node => node === node.parentElement.firstElementChild)).toBe(true);
}

/** An interview question asked while the view still starts above the section. */
export async function expectInterviewKeepsPlace(app, creator) {
    await creator.locator('[data-creator-section="interview"]').click();
    await creator.getByLabel('Ask or direct the conversation', { exact: true }).fill('What do you build?');
    const ask = creator.getByRole('button', { name: 'Ask the character', exact: true });
    const top = await placeInView(ask, 0.55);
    app.provider.mode.streamReply = { reasoning: 'Finding the voice.', holdReasoning: true, first: 'Boats, mostly.', rest: ' Slow ones.' };
    await ask.click();
    await expect(creator.getByLabel('Model reasoning', { exact: true })).toHaveValue('Finding the voice.', { timeout: 60000 });
    await expectInPlace(ask, top, 'live output opened');
    app.provider.mode.finishReasoning();
    await expect(creator.getByLabel('Model reply', { exact: true })).toHaveValue('Boats, mostly.', { timeout: 60000 });
    await expectInPlace(ask, top, 'reply streaming');
    // The finished reply redraws the section; every painted frame keeps it on screen at the same scroll position.
    await ask.evaluate(node => {
        let scroller = document.scrollingElement;
        for (let parent = node.closest('.creator-content'); parent; parent = parent.parentElement) {
            if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight + 1) {
                scroller = parent;
                break;
            }
        }
        const frames = globalThis.catelierFrames = [];
        const record = () => {
            if (globalThis.catelierFrames !== frames) return;
            frames.push({ top: scroller.scrollTop, section: Boolean(document.querySelector('#sb_character_creator_panel .creator-interview')) });
            requestAnimationFrame(record);
        };
        requestAnimationFrame(record);
    });
    app.provider.mode.finishStream();
    await expect(creator.locator('.creator-interview-text').filter({ hasText: 'Slow ones.' })).toHaveCount(1, { timeout: 60000 });
    await screenTop(ask);
    const frames = await creator.page().evaluate(() => {
        const frames = globalThis.catelierFrames;
        globalThis.catelierFrames = null;
        return frames;
    });
    expect(frames.length).toBeGreaterThan(1);
    expect(frames.filter(frame => !frame.section), 'frames painted without the interview').toEqual([]);
    expect(frames.filter(frame => Math.abs(frame.top - frames[0].top) > 1), 'frames painted at another scroll position').toEqual([]);
}
