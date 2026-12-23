/* global document, window, requestAnimationFrame */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

const list = '#completion_prompt_manager_list';
const chip = (id, option) => `${list} [data-pm-identifier="${id}"] .prompt-manager-option-chip[data-option-id="${option}"]`;
const toggle = id => `${list} [data-pm-identifier="${id}"] .prompt-manager-toggle-action`;
test.setTimeout(300000);

function optionPrompt(identifier, name) {
    const option = (id, on) => ({ id, name: `${name} ${id}`, text: `${name} ${id} text.`, on });
    return {
        identifier, name, role: 'system', system_prompt: false, injection_position: 0,
        content: '{{// Options for this test.}}{{// nn-options}}{{// /nn-options}}',
        neconyan_options: { version: 1, sets: [
            { id: 'many', name: 'Many', pick: 'any', options: [option('a', true), option('b', false)] },
            { id: 'single', name: 'Single', pick: 'one', options: [option('c', true), option('d', false)] },
        ] },
    };
}

/** The bundled preset, sections included, with one options prompt halfway down its list and one at the end. */
async function openPrompts(app, phone) {
    const account = await app.account({ phone, activeConnection: true, configureSettings: settings => {
        const preset = settings.oai_settings;
        const { order } = preset.prompt_order.find(entry => String(entry.character_id) === '100001');
        preset.prompts.push(optionPrompt('test-middle', 'Middle'), optionPrompt('test-end', 'End'));
        order.splice(Math.floor(order.length / 2), 0, { identifier: 'test-middle', enabled: true });
        order.push({ identifier: 'test-end', enabled: true });
    } });
    const page = await account.open({ workspace: false });
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        const context = window.SillyTavern.getContext();
        await context.getCharacters();
        await core.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, account.avatar);
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container, #qig-setup-wizard { display: none !important; }' });
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'presets'));
    const invitation = page.getByRole('button', { name: 'Not now', exact: true });
    if (await invitation.isVisible()) await invitation.click();
    await page.getByRole('tab', { name: 'Prompts', exact: false }).click();
    await expect(page.locator(`${list} .bpt-section-row`).first()).toBeVisible();
    await expect(page.locator(chip('test-middle', 'a'))).toBeVisible();
    await expect(page.locator(chip('test-end', 'a'))).toBeVisible();
    return page;
}

/** Puts the control mid-screen, or as far up as the end of the list allows, once the list has stopped redrawing. */
async function place(page, selector) {
    await page.evaluate(selector => new Promise(resolve => {
        const listSelector = '#completion_prompt_manager_list';
        let node = document.querySelector(listSelector);
        let since = performance.now();
        const check = () => {
            const now = document.querySelector(listSelector);
            if (now !== node) [node, since] = [now, performance.now()];
            if (performance.now() - since < 1500) return requestAnimationFrame(check);
            document.querySelector(selector).scrollIntoView({ block: 'center' });
            requestAnimationFrame(() => requestAnimationFrame(resolve));
        };
        check();
    }), selector);
}

/** Records where the control is after every painted frame, until the list has been redrawn in full and 1.2 s more. */
async function record(page, selector) {
    await page.evaluate(selector => {
        const first = document.querySelector('#completion_prompt_manager_list');
        const trace = { tops: [document.querySelector(selector).getBoundingClientRect().top], lostFocus: 0, redraws: 0 };
        const channel = new MessageChannel();
        let current = first;
        let redrawnAt = 0;
        window.placeTrace = new Promise(resolve => {
            channel.port1.onmessage = () => {
                const control = document.querySelector(selector);
                const now = document.querySelector('#completion_prompt_manager_list');
                if (now !== current) {
                    current = now;
                    trace.redraws += 1;
                    redrawnAt = performance.now();
                }
                trace.tops.push(control ? control.getBoundingClientRect().top : null);
                if (window.placePressed && document.activeElement !== control) trace.lostFocus += 1;
                if (redrawnAt && window.placePressed && performance.now() - redrawnAt > 1200) return resolve(trace);
                requestAnimationFrame(() => channel.port2.postMessage(0));
            };
            requestAnimationFrame(() => channel.port2.postMessage(0));
        });
        window.placePressed = false;
    }, selector);
}

async function finish(page) {
    await page.evaluate(() => { window.placePressed = true; });
    return page.evaluate(() => window.placeTrace);
}

function expectStill(trace, start = trace.tops[0]) {
    expect(trace.redraws).toBeGreaterThan(0);
    expect(trace.tops).not.toContain(null);
    expect(Math.max(...trace.tops.map(top => Math.abs(top - start)))).toBeLessThanOrEqual(1);
    expect(trace.lostFocus).toBe(0);
}

for (const phone of [true, false]) {
    const viewport = phone ? 'phone' : 'desktop';
    test(`${viewport}: the prompt list stays where it is when something in it is turned on or off`, async ({ app }) => {
        const page = await openPrompts(app, phone);
        const press = selector => phone ? page.locator(selector).tap() : page.locator(selector).click();
        const state = selector => page.locator(selector).evaluate(node => node.getAttribute('aria-checked') ?? node.getAttribute('aria-pressed'));

        const presses = [];
        for (const id of ['test-middle', 'test-end']) {
            presses.push(
                [`${id}: option on`, chip(id, 'b'), press], [`${id}: option off`, chip(id, 'b'), press],
                [`${id}: only one`, chip(id, 'd'), press],
                [`${id}: prompt off`, toggle(id), press], [`${id}: prompt on`, toggle(id), press],
            );
        }
        const key = async selector => {
            await page.locator(selector).focus();
            await page.keyboard.press('Space');
        };
        const quick = async selector => {
            for (let count = 0; count < 3; count += 1) await press(selector);
        };
        presses.push(['option by keyboard', chip('test-middle', 'b'), key], ['prompt by keyboard', toggle('test-middle'), key],
            ['three quick presses', chip('test-end', 'b'), quick]);

        for (const [name, selector, act] of presses) {
            await test.step(name, async () => {
                await place(page, selector);
                const before = await state(selector);
                await record(page, selector);
                await act(selector);
                expectStill(await finish(page));
                expect(await state(selector)).not.toBe(before);
            });
        }

        await test.step('scrolling on right after a press is not undone', async () => {
            const selector = chip('test-middle', 'a');
            await place(page, selector);
            await record(page, selector);
            await press(selector);
            const start = await page.evaluate(selector => {
                const node = document.querySelector('#completion_prompt_manager_list');
                const scroller = [node, node.closest('.sb-shell-panel-scroller')].find(element =>
                    element.scrollHeight > element.clientHeight + 1 && /auto|scroll/.test(window.getComputedStyle(element).overflowY));
                scroller.scrollTop -= 150;
                return document.querySelector(selector).getBoundingClientRect().top;
            }, selector);
            const trace = await finish(page);
            expect(start - trace.tops[0]).toBeGreaterThan(100);
            expectStill({ ...trace, tops: trace.tops.slice(trace.tops.findIndex(top => Math.abs(top - start) <= 1)) }, start);
        });

        await test.step('a later redraw leaves the list and the keyboard position alone', async () => {
            const selector = chip('test-end', 'a');
            await place(page, selector);
            await page.locator(selector).focus();
            await record(page, selector);
            await page.evaluate(() => window.SillyTavern.getContext().promptManager.render());
            expectStill(await finish(page));
        });
    });
}
