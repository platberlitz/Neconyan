/* global document, window, requestAnimationFrame, getComputedStyle */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

const EXTENSION = 'third-party/Neconyan-Terminal-UI';
const SETTINGS_KEY = 'Neconyan-Terminal-UI';
const generation = { api: 'custom', model: 'conversation-fixture', reasoning_effort: 'medium' };
// Alternating character and user lines; a null name marks the user.
const lines = [
    ['Durable Nova', 'The lamp on the desk still burns. What kept you out so late?'],
    [null, 'I took the long way home to finish the chapter.'],
    ['Durable Nova', 'Then sit down. The tea is still warm, and the night is long enough for the rest of the story.'],
    [null, 'Pour me a cup and start from the part you skipped.'],
    ['Durable Nova', 'As you wish. It begins, as most things do, with a door that should have stayed locked.'],
];

async function afterPaint(page) {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => { channel.port1.close(); channel.port2.close(); resolve(); };
        channel.port2.postMessage(0);
    })));
}

// The message action rows and the bottom chat bar, as the eye meets them.
const measure = page => page.evaluate(() => {
    const box = node => node.getBoundingClientRect();
    const round = value => Math.round(value * 100) / 100;
    const rounded = rect => ({ x: round(rect.x), y: round(rect.y), w: round(rect.width), h: round(rect.height), right: round(rect.right) });
    const visible = node => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden';
    const inside = (inner, outer) => inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5 && inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5;
    const messages = [...document.querySelectorAll('#chat .mes[mesid]')].map(row => {
        const host = row.querySelector('.mes_buttons');
        const buttons = [...host.children].filter(visible);
        return { user: row.getAttribute('is_user') === 'true', header: rounded(box(row.querySelector('.ch_name'))), host: rounded(box(host)),
            rows: new Set(buttons.map(button => Math.round(box(button).y))).size,
            buttons: buttons.map(button => {
                const label = button.querySelector('.neconyan-action-label');
                const rect = box(button);
                const style = getComputedStyle(button);
                return { text: label?.textContent.trim() ?? '', fontSize: style.fontSize, height: style.height, box: rounded(rect),
                    labelClipped: label ? !inside(box(label), rect) || label.scrollWidth > label.clientWidth + 1 : null };
            }),
            overflows: buttons.some(button => box(button).right > box(host).right + 0.5) };
    });
    const bar = document.getElementById('sb-bottom-chat-bar');
    const style = getComputedStyle(bar);
    const controls = [...bar.querySelectorAll('button:not(.sb-mobile-rail-arrow)')].filter(visible).map(node => ({ key: node.id || node.className,
        labelled: node.textContent.trim().length > 0, box: rounded(box(node)), fontSize: getComputedStyle(node).fontSize }));
    // The swipe rail only grows its scroll arrow when a row of the bar stops fitting.
    const railArrows = [...bar.querySelectorAll('.sb-mobile-rail-arrow')].filter(visible).length;
    return { messages, bar: { box: rounded(box(bar)), padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
        gap: [style.columnGap, style.rowGap], controls, rows: [...new Set(controls.map(control => control.box.y))], railArrows } };
});

// The open More menu of the last message.
const measureMoreMenu = menu => menu.evaluate(node => [...node.children]
    .filter(item => item.getClientRects().length > 0)
    .map(item => ({ title: item.title, fontSize: getComputedStyle(item).fontSize, height: getComputedStyle(item).height, overflows: item.scrollWidth > item.clientWidth + 1 })));

// Ink against what actually shows behind a control: the nearest opaque surface, then the control's own translucent fill.
const contrast = (page, rootSelector, itemSelector) => page.locator(rootSelector).evaluate(async (root, selector) => {
    const { contrastRatio } = await import('/scripts/theme-contrast.js');
    const canvas = document.createElement('canvas').getContext('2d');
    const paint = (base, fill) => {
        canvas.clearRect(0, 0, 1, 1);
        canvas.fillStyle = base;
        canvas.fillRect(0, 0, 1, 1);
        if (fill) { canvas.fillStyle = fill; canvas.fillRect(0, 0, 1, 1); }
        return [...canvas.getImageData(0, 0, 1, 1).data];
    };
    const backdrop = node => {
        for (let current = node; current; current = current.parentElement) {
            const colour = getComputedStyle(current).backgroundColor;
            if (paint(colour)[3] === 255) return colour;
        }
        return 'rgb(255, 255, 255)';
    };
    return [...root.querySelectorAll(selector)].filter(node => node.getClientRects().length > 0).map(node => {
        const style = getComputedStyle(node);
        return { key: node.title || node.id || node.className, ratio: contrastRatio(paint(style.color), paint(backdrop(node), style.backgroundColor)) };
    });
}, itemSelector);

// eslint-disable-next-line playwright/no-standalone-expect -- Comparing two captured states of one page.
const near = (value, reference, tolerance, what) => expect(Math.abs(value - reference), what).toBeLessThanOrEqual(tolerance);

// A five-line character chat in the Roleplay shell, with the Termeownal UI extension available but off.
async function openActionRowChat(app, phone) {
    const account = await app.account({ phone, activeConnection: true, seedConversation: false, configureSettings(saved) {
        // The opt-in extension loads with its UI switched off, so one page shows both states.
        const settings = saved.extension_settings;
        settings.bundledOptInProcessedExtensions = [...new Set([...(settings.bundledOptInProcessedExtensions || []), EXTENSION])];
        settings.disabledExtensions = (settings.disabledExtensions || []).filter(name => name !== EXTENSION);
        settings[SETTINGS_KEY] = { version: 4, enabled: false, palette: 'inherit', crt: false, minimal: false, topbarVisible: null, avatarVisible: true,
            avatarTint: false, chatTopbarVisible: null, bottomBarVisible: null, kittyless: null };
        saved.power_user.timestamp_model_name = true;
        saved.power_user.timestamp_reasoning_effort = true;
        saved.power_user.timestamp_model_icon = false;
    } });
    const page = await account.open({ workspace: false, readyTimeout: 60000 });
    await page.addStyleTag({ content: '#toast-container, #nn-update-toast { visibility: hidden; }' });
    await page.evaluate(async ({ avatar, lines, generation }) => {
        const core = await import('/script.js');
        window.__terminalUiCore = core;
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        const context = window.SillyTavern.getContext();
        document.querySelector('#chat').replaceChildren();
        context.chat.length = 0;
        for (const [index, [name, mes]] of lines.entries()) {
            const is_user = name === null;
            context.chat.push({ name: is_user ? 'User' : name, is_user, is_system: false, mes,
                send_date: new Date(Date.UTC(2026, 11, 4, 9, index)).toISOString(), extra: is_user ? {} : generation });
        }
        await core.printMessages();
    }, { avatar: account.avatar, lines, generation });
    await expect(page.locator('#chat .mes[mesid]')).toHaveCount(lines.length);
    return page;
}

async function setTerminalUi(page, enabled) {
    await page.locator('#sbterm-enabled').evaluate((element, value) => {
        element.checked = value;
        element.dispatchEvent(new Event('change', { bubbles: true }));
    }, enabled);
    await expect.poll(() => page.evaluate(() => document.body.classList.contains('sbterm'))).toBe(enabled);
    await afterPaint(page);
}

for (const phone of [true, false]) {
    const viewport = phone ? 'phone' : 'desktop';

    test(`Termeownal UI keeps message actions on one row and the chat bar at the host size on ${viewport}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const page = await openActionRowChat(app, phone);

        const capture = async () => {
            await afterPaint(page);
            const state = await measure(page);
            const lastMessage = page.locator('#chat .mes[mesid]').last();
            await lastMessage.locator('.extraMesButtonsHint').click();
            await expect(lastMessage.locator('.extraMesButtons')).toHaveClass(/\bvisible\b/);
            await afterPaint(page);
            state.more = await measureMoreMenu(lastMessage.locator('.extraMesButtons'));
            await lastMessage.locator('.extraMesButtonsHint').click();
            await expect(lastMessage.locator('.extraMesButtons')).not.toHaveClass(/\bvisible\b/);
            return state;
        };
        const off = await capture();
        await setTerminalUi(page, true);
        const on = await capture();
        const contrastOn = { actions: await contrast(page, '#chat', '.mes_buttons > .neconyan-labelled-control'), bar: await contrast(page, '#sb-bottom-chat-bar', 'button') };
        await info.attach('terminal-ui-controls', { body: JSON.stringify({ viewport, off, on, contrast: contrastOn }, null, 2), contentType: 'application/json' });

        // The model label and the Reasoning Effort pill are part of what the rows have to hold.
        expect(off.messages.map(message => message.user)).toEqual(lines.map(([name]) => name === null));
        expect(off.messages.every(message => message.buttons.length >= 4)).toBe(true);
        expect(off.bar.controls.map(control => control.key)).toContain('sb-reasoning-effort-button');

        for (const [index, message] of on.messages.entries()) {
            const host = off.messages[index];
            expect(message.rows, `message ${index} rows`).toBe(1);
            expect(message.overflows, `message ${index} overflows its row`).toBe(false);
            expect(message.buttons.map(button => button.text)).toEqual(host.buttons.map(button => button.text));
            for (const [position, button] of message.buttons.entries()) {
                expect(button.fontSize, `message ${index} icon size`).toBe(host.buttons[position].fontSize);
                expect(button.height, `message ${index} button height`).toBe(host.buttons[position].height);
                expect(button.labelClipped, `message ${index} clipped label`).toBe(false);
            }
            near(message.host.h, host.host.h, 0.5, `message ${index} action row height`);
            // The terminal type adds a little of its own heading spacing, never a wrapped line.
            expect(message.header.h, `message ${index} header height`).toBeLessThanOrEqual(host.header.h + 6);
        }
        expect(on.more.map(item => item.title)).toEqual(off.more.map(item => item.title));
        for (const [index, item] of on.more.entries()) {
            expect(item.fontSize, `More menu item ${index} icon size`).toBe(off.more[index].fontSize);
            expect(item.height, `More menu item ${index} height`).toBe(off.more[index].height);
            expect(item.overflows, `More menu item ${index} overflows`).toBe(false);
        }

        // Termeownal draws a hairline above the bar. Its type is monospace, so labelled controls may differ a little in width;
        // height, icon control size, font size, spacing and row placement follow the host bar.
        near(on.bar.box.h, off.bar.box.h, 1, 'bar height');
        expect(on.bar.padding).toEqual(off.bar.padding);
        expect(on.bar.gap).toEqual(off.bar.gap);
        expect(on.bar.controls.map(control => control.key)).toEqual(off.bar.controls.map(control => control.key));
        for (const [index, control] of on.bar.controls.entries()) {
            const host = off.bar.controls[index];
            expect(control.labelled, `${control.key} carries a label`).toBe(host.labelled);
            expect(control.box.h, `${control.key} height`).toBe(host.box.h);
            // A labelled control is as wide as its monospace text; an icon control is sized by the host alone.
            near(control.box.w, host.box.w, Number(control.labelled) * 4, `${control.key} width`);
            expect(control.fontSize, `${control.key} font size`).toBe(host.fontSize);
        }
        expect(on.bar.rows.length).toBe(off.bar.rows.length);
        for (const [index, y] of on.bar.rows.entries()) near(y - on.bar.box.y, off.bar.rows[index] - off.bar.box.y, 1, `bar row ${index} position`);
        expect(on.bar.railArrows, 'bar rows fit without a scroll arrow').toBe(0);
        for (const [group, samples] of Object.entries(contrastOn)) {
            expect(samples.length, `${group} contrast samples`).toBeGreaterThan(0);
            expect(Math.min(...samples.map(sample => sample.ratio)), `${group} label contrast`).toBeGreaterThanOrEqual(4.5);
        }
    });
}

for (const phone of [true, false]) {
    const viewport = phone ? 'phone' : 'desktop';

    test(`Termeownal UI keeps a More menu open when it is opened as the chat loads on ${viewport}`, async ({ app }) => {
        test.setTimeout(180000);
        const page = await openActionRowChat(app, phone);
        const focus = () => page.evaluate(() => ({ ...window.__chatOpenFocus, active: document.activeElement?.id }));

        // Opening a chat focuses the composer a moment later, with a click that also closes open menus.
        // Let the focus that belongs to this opening land first, so the count below holds only later ones.
        await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe('send_textarea');
        await page.evaluate(() => {
            window.__chatOpenFocus = { composerClicks: 0 };
            document.getElementById('send_textarea').addEventListener('click', () => { window.__chatOpenFocus.composerClicks++; }, { capture: true });
        });
        // Reload the chat and tap More straight after. The tap is sent from inside the page in the same
        // step as the reload, because on a slow runner a trip back to the test runner outlasts that moment.
        await page.evaluate(async () => {
            await window.__terminalUiCore.getChat({ switchMenu: false });
            const hint = [...document.querySelectorAll('#chat .mes[mesid]')].at(-1).querySelector('.extraMesButtonsHint');
            // The events a tap sends.
            hint.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true }));
            hint.click();
        });
        const menu = page.locator('#chat .mes[mesid]').last().locator('.extraMesButtons');
        await expect(menu).toHaveClass(/\bvisible\b/);
        await page.waitForTimeout(1000);
        await expect(menu).toHaveClass(/\bvisible\b/);
        expect(await focus(), 'the composer focus stood back').toMatchObject({ composerClicks: 0 });

        // Without any input the composer still receives the focus and its click.
        await page.evaluate(() => { window.__chatOpenFocus.composerClicks = 0; });
        await page.evaluate(async () => { await window.__terminalUiCore.getChat({ switchMenu: false }); });
        await expect.poll(() => page.evaluate(() => window.__chatOpenFocus.composerClicks)).toBe(1);
        expect((await focus()).active).toBe('send_textarea');
    });
}
