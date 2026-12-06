/* global document, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { IPHONE_SAFARI_CONTEXT, applyIOSOnlyCss, installIPhoneSafari } from './ios-safari-emulation.js';

/**
 * The More menu under a message is laid out in the chat's flow, not floated.
 * These checks pin that opening it never leaves its top edge under the top bar
 * or its body hidden under the composer, on a phone and on desktop.
 */

const EDGE_INSET_PX = 8;
const LONG_CHAT_LINES = 30;
const TERMINAL_UI = { extension: 'third-party/Neconyan-Terminal-UI', settingsKey: 'Neconyan-Terminal-UI' };

async function openChat(app, phone, lines, { terminalUi = false, iphone = false } = {}) {
    const account = await app.account({ phone, activeConnection: true, seedConversation: false,
        contextOptions: iphone ? IPHONE_SAFARI_CONTEXT : {},
        configureSettings(saved) {
            if (!terminalUi) return;
            // The opt-in Termeownal UI extension loads with its UI switched off, so one page can switch it on.
            const settings = saved.extension_settings;
            settings.bundledOptInProcessedExtensions = [...new Set([...(settings.bundledOptInProcessedExtensions || []), TERMINAL_UI.extension])];
            settings.disabledExtensions = (settings.disabledExtensions || []).filter(name => name !== TERMINAL_UI.extension);
            settings[TERMINAL_UI.settingsKey] = { version: 4, enabled: false, palette: 'inherit', crt: false, minimal: false, topbarVisible: null,
                avatarVisible: true, avatarTint: false, chatTopbarVisible: null, bottomBarVisible: null, kittyless: null };
        } });
    const page = await account.open({ workspace: false, readyTimeout: 60000 });
    if (iphone) {
        // Desktop Chromium with the iPhone's user agent, touch points and home-screen flags; still Chromium underneath.
        await installIPhoneSafari(page.context());
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 60000 });
        await applyIOSOnlyCss(page);
    }
    await page.addStyleTag({ content: '#toast-container, #nn-update-toast { visibility: hidden; }' });
    await page.evaluate(async ({ avatar, lines }) => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        const context = window.SillyTavern.getContext();
        document.querySelector('#chat').replaceChildren();
        context.chat.length = 0;
        for (const [index, [name, mes]] of lines.entries()) {
            const is_user = name === null;
            context.chat.push({ name: is_user ? 'User' : name, is_user, is_system: false, mes,
                send_date: new Date(Date.UTC(2026, 11, 4, 9, index)).toISOString(), extra: is_user ? {} : { api: 'custom', model: 'x' } });
        }
        await core.printMessages();
    }, { avatar: account.avatar, lines });
    await expect(page.locator('#chat .mes[mesid]')).toHaveCount(lines.length);
    return page;
}

const shortChat = [['Durable Nova', 'Hello.']];
const longChat = Array.from({ length: LONG_CHAT_LINES }, (_, index) => [index % 2 ? null : 'Durable Nova', `Line ${index}.`]);

async function measureMenu(page) {
    return page.evaluate(() => {
        const box = node => {
            if (!node) return null;
            const rect = node.getBoundingClientRect();
            return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width, height: rect.height };
        };
        const chat = document.getElementById('chat');
        const menu = document.querySelector('#chat .extraMesButtons.visible');
        const items = menu ? [...menu.children].filter(child => child.getClientRects().length > 0) : [];
        return {
            chat: box(chat),
            topBarBottom: Math.max(...[...document.querySelectorAll('#top-bar, #sb-topbar-stack')].map(node => node.getBoundingClientRect().bottom)),
            menu: box(menu),
            items: items.map(box),
            lastItemReachable: (() => {
                if (!menu || !items.length) return false;
                const last = items.at(-1).getBoundingClientRect();
                return menu.scrollHeight - menu.clientHeight >= Math.max(0, last.bottom - menu.getBoundingClientRect().bottom - 1);
            })(),
            clamped: menu?.classList.contains('neconyan-menu-clamped') ?? null,
            scrollTop: chat.scrollTop,
            maxScrollTop: chat.scrollHeight - chat.clientHeight,
        };
    });
}

function expectInsideChat(state, what) {
    const inset = EDGE_INSET_PX - 1;
    expect(state[what].top, `${what} top stays below the chat's top edge`).toBeGreaterThanOrEqual(state.chat.top + inset);
    expect(state[what].bottom, `${what} bottom stays above the chat's bottom edge`).toBeLessThanOrEqual(state.chat.bottom - inset);
}

function expectFullyVisibleItem(state, index) {
    const item = state.items[index];
    expect(item, `menu item ${index} exists`).not.toBeNull();
    expect(item.top, `menu item ${index} top`).toBeGreaterThanOrEqual(state.chat.top);
    expect(item.bottom, `menu item ${index} bottom`).toBeLessThanOrEqual(state.chat.bottom);
    expect(item.height, `menu item ${index} keeps its full height`).toBeGreaterThan(0);
}

/** Real finger swipe inside the menu's own scroller, from the bottom edge upwards. */
async function swipeMenuUp(page) {
    const client = await page.context().newCDPSession(page);
    const box = await page.locator('#chat .extraMesButtons.visible').boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height - 24;
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let step = 1; step <= 8; step++) {
        await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - step * 40 }] });
    }
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await client.detach();
    await page.waitForTimeout(400);
}

test.describe('More menu stays inside the chat area', () => {
    test.setTimeout(180000);

    test('phone: a short chat opened at once keeps its first items clear of the top bar', async ({ app }) => {
        const page = await openChat(app, true, shortChat);
        const hint = page.locator('#chat .mes[mesid]').last().locator('.extraMesButtonsHint');
        await hint.tap();
        await expect(page.locator('#chat .extraMesButtons.visible')).toHaveCount(1);

        const opened = await measureMenu(page);
        expectInsideChat(opened, 'menu');
        expect(opened.clamped, 'a menu taller than the phone chat area scrolls inside').toBe(true);
        expect(opened.menu.height).toBeGreaterThan(400);
        expect(opened.menu.top).toBeGreaterThanOrEqual(opened.topBarBottom);
        expectFullyVisibleItem(opened, 0);
        expectFullyVisibleItem(opened, 1);
        expect(opened.items.length).toBeGreaterThan(5);
        expect(opened.scrollTop, 'the chat scrolls only as far as the menu needs').toBeLessThan(opened.maxScrollTop);

        await page.waitForTimeout(800);
        const settled = await measureMenu(page);
        expect(settled.scrollTop, 'no delayed pin moves the chat afterwards').toBe(opened.scrollTop);
        expectInsideChat(settled, 'menu');
        expect(settled.menu.top).toBeGreaterThanOrEqual(settled.topBarBottom);
        expectFullyVisibleItem(settled, 0);

        const hit = await page.evaluate(() => {
            const first = document.querySelector('#chat .extraMesButtons.visible').children[0];
            const rect = first.getBoundingClientRect();
            return first.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
        });
        expect(hit, 'the first item is the topmost control at its centre, so a tap reaches it').toBe(true);

        await swipeMenuUp(page);
        const swiped = await measureMenu(page);
        expect(swiped.chat.top, 'swiping inside the menu leaves the chat where it is').toBe(opened.chat.top);
        expect(swiped.scrollTop).toBe(opened.scrollTop);
        expectFullyVisibleItem(swiped, swiped.items.length - 1);

        await page.keyboard.press('Escape');
        await expect(page.locator('#chat .extraMesButtons.visible')).toHaveCount(0);
        expect(await page.evaluate(() => document.querySelector('#chat .extraMesButtons').classList.contains('neconyan-menu-clamped'))).toBe(false);
    });

    test('phone: a message near the bottom of a long chat opens its menu above the composer', async ({ app }) => {
        const page = await openChat(app, true, longChat);
        await page.waitForTimeout(2500);
        await page.locator('#chat .mes[mesid]').last().locator('.extraMesButtonsHint').tap();
        await expect(page.locator('#chat .extraMesButtons.visible')).toHaveCount(1);

        const state = await measureMenu(page);
        expectInsideChat(state, 'menu');
        expectFullyVisibleItem(state, 0);
        expect(state.clamped).toBe(true);
    });

    test('desktop: the menu fits without a height limit and stays inside the chat', async ({ app }) => {
        const page = await openChat(app, false, longChat);
        await page.waitForTimeout(2500);
        const before = await measureMenu(page);
        await page.locator('#chat .mes[mesid]').last().locator('.extraMesButtonsHint').click();
        await expect(page.locator('#chat .extraMesButtons.visible')).toHaveCount(1);

        const state = await measureMenu(page);
        expect(state.clamped, 'the desktop menu is shorter than the chat area').toBe(false);
        expectInsideChat(state, 'menu');
        expect(state.items.length).toBeGreaterThan(5);
        expect(state.menu.width, 'menu width is unchanged').toBeGreaterThan(500);
        expect(state.menu.height, 'menu height is the full grid').toBeGreaterThan(200);
        expect(state.menu.height).toBeLessThan(400);
        for (const index of [0, state.items.length - 1]) {
            expectFullyVisibleItem(state, index);
        }
        expect(state.scrollTop, 'the chat shows the whole menu').toBeGreaterThan(before.scrollTop);
    });

    test('phone, Termeownal UI on: the menu stays inside the chat area', async ({ app }) => {
        const page = await openChat(app, true, shortChat, { terminalUi: true });
        await page.locator('#sbterm-enabled').evaluate((element) => {
            element.checked = true;
            element.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await expect.poll(() => page.evaluate(() => document.body.classList.contains('sbterm'))).toBe(true);
        await page.locator('#chat .mes[mesid]').last().locator('.extraMesButtonsHint').tap();
        await expect(page.locator('#chat .extraMesButtons.visible')).toHaveCount(1);

        const state = await measureMenu(page);
        expectInsideChat(state, 'menu');
        expect(state.menu.top).toBeGreaterThanOrEqual(state.topBarBottom);
        expectFullyVisibleItem(state, 0);
    });

    test('iPhone Safari emulation: the menu stays below the top bar and inside the chat area', async ({ app }) => {
        const page = await openChat(app, true, shortChat, { iphone: true });
        expect(await page.evaluate(() => document.body.classList.contains('safari'))).toBe(true);
        await page.locator('#chat .mes[mesid]').last().locator('.extraMesButtonsHint').tap();
        await expect(page.locator('#chat .extraMesButtons.visible')).toHaveCount(1);

        const state = await measureMenu(page);
        expectInsideChat(state, 'menu');
        expect(state.menu.top).toBeGreaterThanOrEqual(state.topBarBottom);
        expectFullyVisibleItem(state, 0);
        expectFullyVisibleItem(state, 1);
    });
});
