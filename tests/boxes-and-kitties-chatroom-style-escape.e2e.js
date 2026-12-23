/* global document, getComputedStyle */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, layoutProblems, openAccount, openMode, openWebKitAccount, press, screenshot, settle, useStyle } from './boxes-and-kitties-e2e-helpers.js';

// Leaving the Chatroom's style editor, with real key presses, on a phone (393x852, touch) and on desktop (1280x900), in
// Chromium and in WebKit (Linux, so inferred for iPhones): Escape never drops what was typed, however often it is pressed,
// only the player's own 'Leave' does, and with nothing unsaved Escape and the close button close it at once. The close
// button is big enough to press, and the style picker beside 'Edit styles' shows every name in full.

const TYPED = ' The dockers only post after midnight: "two bells", then 3 gulls & a <wink>.';

const api = (page, method, url, body) => page.evaluate(async ([m, u, b]) => {
    const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
    return createApi().call(m, u, b);
}, [method, url, body]);

/** A campaign with its Chatroom on, a custom style in the account, and the page opened. */
async function openRoom(page, phone) {
    await beginCampaign(page, { phone });
    const { active } = await api(page, 'GET', '/overview');
    const library = await api(page, 'GET', '/chatroom-styles/library');
    await api(page, 'POST', '/chatroom-styles', { revision: library.revision, name: 'Harbour radio', prompt: 'A late call-in show.', look: 'newsroom' });
    await api(page, 'PUT', `/campaigns/${active[0].id}/chatroom`, { revision: 0, enabled: true });
    const tab = page.locator(`${ROOT} ${phone ? '.bk-tab' : '.bk-room-tab'}[data-bk-tab='chatroom']`);
    await expect(tab).toBeVisible({ timeout: 30000 });
    await press(page, tab, phone);
    await expect(page.locator(`${ROOT} .bk-room-edit`)).toBeVisible();
}

const browsers = {
    chromium: async (app, phone) => {
        const { page } = await openAccount(app, { phone, activeConnection: true });
        await openMode(page);
        return { page, close: async () => {} };
    },
    webkit: async (app, phone) => {
        const { browser, page } = await openWebKitAccount(app, { phone, activeConnection: true });
        return { page, close: () => browser.close() };
    },
};

for (const [engine, launch] of Object.entries(browsers)) {
    for (const device of ['phone', 'desktop']) {
        const phone = device === 'phone';

        test(`Escape keeps what was typed in the style editor until the player leaves, on ${device} in ${engine}`, async ({ app }, info) => {
            test.setTimeout(420000);
            const { page, close } = await launch(app, phone);
            try {
                await openRoom(page, phone);
                const edit = page.locator(`${ROOT} .bk-room-edit`);
                const sheet = page.locator('dialog.bk-style-sheet');
                const ask = page.locator('dialog.bk-style-ask');
                const prompt = sheet.locator('.bk-style-prompt');
                const shut = sheet.getByRole('button', { name: 'Close the style editor' });
                const open = async () => {
                    await press(page, edit, phone);
                    await expect(sheet).toHaveJSProperty('open', true);
                    await expect(prompt).toHaveValue(/Diegetic in-universe message feed/);
                };
                const intact = async text => {
                    await expect(ask).toHaveCount(0);
                    await expect(sheet).toHaveJSProperty('open', true);
                    await expect(sheet).toBeVisible();
                    await expect(prompt).toHaveValue(text);
                };

                // Nothing unsaved: Escape closes at once, and so does the close button. No question either time.
                await open();
                const stock = await prompt.inputValue();
                await page.keyboard.press('Escape');
                await expect(sheet).toHaveCount(0);
                await expect(ask).toHaveCount(0);
                await open();
                await press(page, shut, phone);
                await expect(sheet).toHaveCount(0);
                await expect(ask).toHaveCount(0);

                // Typed and not saved: the first Escape asks, the second only answers 'Keep editing'.
                await open();
                await prompt.focus();
                await page.keyboard.press('ControlOrMeta+End');
                await page.keyboard.type(TYPED);
                const typed = await prompt.inputValue();
                expect(typed).toHaveLength(stock.length + TYPED.length);
                expect(typed).toContain(TYPED);
                await page.keyboard.press('Escape');
                await expect(ask).toContainText('Leave without saving?');
                await expect(sheet).toHaveJSProperty('open', true);
                await expect(prompt).toHaveValue(typed);
                await settle(page);
                await screenshot(page, info, `after-${device}-chatroom-styles-leave-question${engine === 'webkit' ? '-webkit' : ''}`);
                await page.keyboard.press('Escape');
                await intact(typed);
                // Pressed twice with nothing in between, and then many times: always still open with the text.
                await page.keyboard.press('Escape');
                await page.keyboard.press('Escape');
                await intact(typed);
                for (let round = 0; round < 6; round += 1) await page.keyboard.press('Escape');
                await intact(typed);

                // 'Keep editing', after Escape and after the close button.
                await page.keyboard.press('Escape');
                await press(page, ask.getByRole('button', { name: 'Keep editing' }), phone);
                await intact(typed);
                await press(page, shut, phone);
                await expect(ask).toContainText('Leave without saving?');
                await press(page, ask.getByRole('button', { name: 'Keep editing' }), phone);
                await intact(typed);

                // 'Leave' closes it, and nothing typed was saved: not on the account, and not when it opens again.
                await page.keyboard.press('Escape');
                await press(page, ask.getByRole('button', { name: 'Leave' }), phone);
                await expect(ask).toHaveCount(0);
                await expect(sheet).toHaveCount(0);
                expect((await api(page, 'GET', '/chatroom-styles/library')).platforms.filter(item => item.changed)).toEqual([]);
                await open();
                await intact(stock);
                await page.keyboard.press('Escape');
                await expect(sheet).toHaveCount(0);
            } finally {
                await close();
            }
        });
    }
}

for (const device of ['phone', 'desktop']) {
    const phone = device === 'phone';

    test(`the style editor's close button and the style picker beside 'Edit styles' fit on ${device}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const { page } = await openAccount(app, { phone, activeConnection: true });
        await openMode(page);
        await openRoom(page, phone);
        const picker = page.locator(`${ROOT} .bk-room-style`);
        // The room for a name is what the picker has left inside its padding, which holds the arrow.
        const cut = await picker.evaluate(select => {
            const style = getComputedStyle(select);
            const room = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
            const probe = select.parentNode.appendChild(document.createElement('span'));
            Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre', font: style.font, letterSpacing: style.letterSpacing });
            const names = [...select.options].map(option => {
                probe.textContent = option.textContent;
                return { name: option.textContent, over: Math.ceil(probe.getBoundingClientRect().width - room) };
            });
            probe.remove();
            return { count: names.length, cut: names.filter(item => item.over > 0) };
        });
        expect.soft(cut).toEqual({ count: 10, cut: [] });
        await picker.selectOption({ label: 'Harbour radio' });
        await expect(picker.locator('option:checked')).toHaveText('Harbour radio');
        await settle(page);
        expect.soft(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-chatroom-styles-picker`);
        await press(page, page.locator(`${ROOT} .bk-room-edit`), phone);
        const shut = page.getByRole('button', { name: 'Close the style editor' });
        await expect(shut).toBeVisible();
        const box = await shut.boundingBox();
        expect.soft(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
        expect.soft(await layoutProblems(page)).toEqual([]);
        await settle(page);
        await screenshot(page, info, `after-${device}-chatroom-styles-close`);
        for (const style of ['windows-aero', 'macos-minimal']) {
            await useStyle(page, style);
            await settle(page);
            await expect(shut).toBeVisible();
            expect(await layoutProblems(page), style).toEqual([]);
        }
    });
}
