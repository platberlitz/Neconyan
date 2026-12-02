/* global CSS, document, getComputedStyle, globalThis, requestAnimationFrame */
import { expect } from '@playwright/test';
import { applyIOSOnlyCss, installIPhoneSafari, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';
import { MODEL } from './neconyan-conversation-durable-fixture.js';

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

const REASONING_ACTIONS = {
    suggestion: {
        section: 'identity',
        button: 'Generate Scenario',
        reply: value => ({ first: `{"value":"${value.slice(0, 12)}`, rest: `${value.slice(12)}"}` }),
        finished: (creator, value) => expect(creator.getByLabel('Generated suggestion', { exact: true })).toHaveValue(value, { timeout: 60000 }),
    },
    interview: {
        section: 'interview',
        button: 'Ask the character',
        prepare: creator => creator.getByLabel('Ask or direct the conversation', { exact: true }).fill('What do you build?'),
        reply: value => ({ first: value.slice(0, 12), rest: value.slice(12) }),
        finished: (creator, value) => expect(creator.locator('.creator-interview-text').filter({ hasText: value })).toHaveCount(1, { timeout: 60000 }),
    },
};

/** Model reasoning keeps the live output's usual field layout: full width, with the same spacing either side. */
async function expectReasoningLook(creator) {
    const look = await creator.locator('[data-creator-live-reply]').evaluate(panel => {
        const box = node => node.getBoundingClientRect();
        const [reasoning, reply] = ['reasoning', 'text'].map(key => panel.querySelector(`[data-creator-live-field="${key}"]`).closest('.creator-field'));
        const status = box(panel.querySelector('[data-creator-live-status]'));
        return {
            display: getComputedStyle(reasoning).display,
            width: box(reasoning).width - box(reply).width,
            above: box(reasoning).top - status.bottom,
            below: box(reply).top - box(reasoning).bottom,
            rows: reasoning.querySelector('textarea').rows,
            height: box(reasoning.querySelector('textarea')).height,
        };
    });
    expect(look.display).toBe('flex');
    expect(look.width).toBe(0);
    expect(look.rows).toBe(4);
    expect(look.height).toBeGreaterThan(40);
    expect(Math.abs(look.above - look.below), `space around Model reasoning: ${JSON.stringify(look)}`).toBeLessThanOrEqual(0.5);
}

/**
 * A reply without reasoning, then one that streams reasoning. Model reasoning stays out of the live output until the
 * model sends reasoning text, then opens with its usual look while the control that started the request stays put.
 */
export async function expectReasoningOnlyWithText(app, creator, name) {
    const action = REASONING_ACTIONS[name];
    await creator.locator(`[data-creator-section="${action.section}"]`).click();
    const start = creator.getByRole('button', { name: action.button, exact: true });
    const status = creator.locator('[data-creator-live-status]');
    const reasoning = creator.getByLabel('Model reasoning', { exact: true });
    const reply = creator.getByLabel('Model reply', { exact: true });
    for (const [thought, value] of [['', 'Boats, mostly. Slow ones.'], ['Weighing the tide tables.', 'Rope, when the tide allows.']]) {
        const moment = `${name} ${thought ? 'with' : 'without'} reasoning`;
        const parts = action.reply(value);
        await action.prepare?.(creator);
        const top = await placeInView(start, 0.55);
        app.provider.mode.hold = MODEL;
        app.provider.mode.streamReply = { ...parts, ...(thought ? { reasoning: thought, holdReasoning: true } : {}) };
        await start.click();
        await expect(status).toHaveText(/^Waiting for /, { timeout: 60000 });
        await expect(reasoning, `${moment}: Model reasoning while waiting`).toBeHidden();
        await expectInPlace(start, top, `${moment} waiting`);
        await app.release();
        if (thought) {
            await expect(reasoning).toHaveValue(thought, { timeout: 60000 });
            await expect(reasoning).toBeVisible();
            await expectInPlace(start, top, `${moment} reasoning arrived`);
            await expectReasoningLook(creator);
            app.provider.mode.finishReasoning();
        }
        await expect(reply).toHaveValue(parts.first, { timeout: 60000 });
        if (!thought) await expect(reasoning, `${moment}: Model reasoning while the reply streams`).toBeHidden();
        await expectInPlace(start, top, `${moment} reply streaming`);
        app.provider.mode.finishStream();
        await action.finished(creator, value);
        await expect(reply).toHaveValue(parts.first + parts.rest);
        if (thought) await expect(reasoning).toHaveValue(thought);
        else await expect(reasoning, `${moment}: Model reasoning after the reply`).toBeHidden();
    }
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
