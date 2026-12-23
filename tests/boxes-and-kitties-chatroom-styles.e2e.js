/* global document, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { layoutProblems, openAccount, openMode, press, screenshot, settle } from './boxes-and-kitties-e2e-helpers.js';
import { BUILDER, buildFile, importBuild, openBuild, openTab } from './boxes-and-kitties-builder-e2e-fixture.js';
import { FEEDS, STORY, openRoom } from './boxes-and-kitties-chatroom-e2e-fixture.js';

// The Chatroom's style editor at 393x852 with touch and at 1280x900, against the mock provider: a style made, played,
// changed and deleted, a platform's prompt changed and reset, and the same editor opened from a campaign build.

for (const device of ['phone', 'desktop']) {
    const phone = device === 'phone';

    test(`a Chatroom style is made, played, changed and deleted, and a platform prompt changed and reset, on ${device}`, async ({ app }, info) => {
        test.setTimeout(420000);
        const shot = name => screenshot(page, info, `after-${device}-chatroom-styles-${name}`);
        const asked = [];
        // Exercise four successive feeds before the end of the first act.
        const { page, id, call, tab, room } = await openRoom(app, phone, 'standard');
        app.provider.mode.reply = body => {
            const text = JSON.stringify(body.messages ?? '');
            const isRoom = text.includes('Run a live audience chatroom');
            if (isRoom) asked.push(text);
            return { choices: [{ message: { role: 'assistant', content: isRoom ? `chatroom-style|mixed\n${FEEDS.newsroom.slice(0, -1).join('\n')}\nchatroom-end` : STORY } }] };
        };
        const files = [];
        page.on('request', request => { if (/room-styles\.js|room-feed\.js|table-chatroom\.js|-chatroom\.css|chatroom-styles/.test(request.url())) files.push(new URL(request.url()).pathname.split('/').pop()); });
        const play = async () => {
            const { state } = await call('GET', `/campaigns/${id}`);
            const card = state.choices.offered.find(choice => choice.risk !== 'deadly');
            await call('POST', `/campaigns/${id}/choose`, { seq: state.seq, choiceId: card.id });
            await expect.poll(async () => (await call('GET', `/campaigns/${id}/chatroom`)).feeds.at(-1)?.turn ?? 0, { timeout: 60000 }).toBe(state.turn);
        };
        await call('PUT', `/campaigns/${id}/chatroom`, { revision: 0, enabled: true });
        await expect(tab).toBeVisible();
        expect(files).toEqual([]);
        await press(page, tab, phone);
        await expect(room.locator('.bk-room-edit')).toBeVisible();
        expect(files.sort()).toEqual(['neconyan-boxes-and-kitties-chatroom.css', 'room-feed.js', 'table-chatroom.js']);

        // Platform prompts: a change is sent with the next feed, and goes back to stock.
        await press(page, room.locator('.bk-room-edit'), phone);
        const sheet = page.locator('dialog.bk-style-sheet');
        const ask = page.locator('dialog.bk-style-ask');
        const prompt = sheet.locator('.bk-style-prompt');
        await expect(prompt).toHaveValue(/Diegetic in-universe message feed/);
        expect(files).toContain('room-styles.js');
        await prompt.fill('Only the dockers post tonight. PLATFORM-MARK');
        await expect(sheet.locator('.bk-style-pill')).toHaveText('Unsaved');
        if (phone) {
            await prompt.focus();
            await page.evaluate(() => {
                Object.defineProperty(window.visualViewport, 'height', { configurable: true, get: () => 480 });
                window.visualViewport.dispatchEvent(new window.Event('resize'));
            });
            await expect(sheet).toHaveAttribute('data-sb-keyboard-adjusted', 'true');
            await expect.poll(() => prompt.evaluate(node => document.activeElement === node && node.closest('dialog').getBoundingClientRect().bottom <= 480)).toBe(true);
            await page.evaluate(() => { delete window.visualViewport.height; window.visualViewport.dispatchEvent(new window.Event('resize')); });
        }
        // Escape asks before it drops anything, however often it is pressed.
        await page.keyboard.press('Escape');
        await expect(ask).toContainText('Leave without saving?');
        await page.keyboard.press('Escape');
        await expect(ask).toHaveCount(0);
        await expect(prompt).toHaveValue('Only the dockers post tonight. PLATFORM-MARK');
        await press(page, sheet.locator('.bk-style-save'), phone);
        await expect(sheet.locator('.bk-style-pill')).toHaveText('Changed');
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await shot('changed-prompt');
        await press(page, sheet.getByRole('button', { name: 'Close the style editor' }), phone);
        await expect(sheet).toHaveCount(0);
        await expect(room.locator('.bk-room-edit')).toBeFocused();
        await play();
        expect(asked.at(-1)).toContain('PLATFORM-MARK');
        await press(page, room.locator('.bk-room-edit'), phone);
        await press(page, sheet.locator('.bk-style-reset'), phone);
        await settle(page);
        await shot('reset-question');
        await press(page, ask.locator('.bk-style-yes'), phone);
        await expect(sheet.locator('.bk-style-pill')).toHaveText('Stock');
        await expect(prompt).toHaveValue(/Diegetic in-universe message feed/);

        // A style of the player's own, with its look tried on, used at once.
        await press(page, sheet.getByRole('tab', { name: 'Your styles' }), phone);
        await expect(sheet).toContainText('the Chatroom Agent keeps its own');
        await press(page, sheet.locator('.bk-style-new'), phone);
        await sheet.getByLabel('Name').fill('Harbour radio');
        await prompt.fill('A late call-in show with one tired host. STYLE-MARK');
        await sheet.getByLabel('Look', { exact: true }).selectOption('newsroom');
        await expect(sheet.locator('.bk-style-preview .bk-room-feed')).toHaveAttribute('data-bk-room-style', 'newsroom');
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        const uneven = await sheet.locator('.bk-style-pair').evaluate(node => { const [a, b] = [...node.children].map(child => child.getBoundingClientRect()); return Math.abs(a.width - b.width) + Math.abs(a.height - b.height); });
        expect(uneven).toBeLessThan(1);
        await shot('new-style');
        await sheet.locator('.bk-style-preview').scrollIntoViewIfNeeded();
        await settle(page);
        await shot('look-preview');
        await press(page, sheet.locator('.bk-style-use'), phone);
        await expect(sheet).toHaveCount(0);
        const choice = room.locator('.bk-room-style');
        await expect(choice.locator('option:checked')).toHaveText('Harbour radio');
        await play();
        expect(asked.at(-1)).toContain('STYLE-MARK');
        expect(asked.at(-1)).not.toContain('PLATFORM-MARK');
        const feeds = room.locator('.bk-room-feed');
        await expect(feeds).toHaveCount(2, { timeout: 30000 });
        await expect(feeds.nth(0)).toHaveAttribute('data-bk-room-style', 'in-world');
        await expect(feeds.nth(1)).toHaveAttribute('data-bk-room-style', 'newsroom');

        // A new name shows in the list; earlier feeds keep their look when the style's changes.
        await press(page, room.locator('.bk-room-edit'), phone);
        await sheet.getByLabel('Name').fill('Night radio');
        await sheet.getByLabel('Look', { exact: true }).selectOption('reddit');
        await press(page, sheet.locator('.bk-style-save'), phone);
        await expect(sheet.locator('.bk-style-status')).toHaveText('Saved.');
        await press(page, sheet.locator('.bk-style-back'), phone);
        await expect(sheet.locator('.bk-style-item')).toContainText('Night radio');
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await shot('list');
        await expect(choice.locator('option:checked')).toHaveText('Night radio');
        await expect(feeds.nth(1)).toHaveAttribute('data-bk-room-style', 'newsroom');

        // Deleting asks, and the room says it is back on In-World until another is picked.
        await press(page, sheet.locator('.bk-style-item'), phone);
        await press(page, sheet.locator('.bk-style-delete'), phone);
        await expect(ask).toContainText('Rooms and builds that use \'Night radio\' go back to In-World.');
        await settle(page);
        await shot('delete-question');
        await press(page, ask.locator('.bk-style-yes'), phone);
        await expect(sheet.locator('.bk-style-empty')).toBeVisible();
        await press(page, sheet.getByRole('button', { name: 'Close the style editor' }), phone);
        await expect(room.locator('.bk-room-missing')).toHaveText('The style this room used was deleted, so it uses In-World until you pick another.');
        await expect(choice.locator('option:checked')).toHaveText('Deleted style');
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await shot('missing-note');
        await play();
        await expect(feeds.nth(2)).toHaveAttribute('data-bk-room-style', 'in-world', { timeout: 30000 });
        await choice.selectOption('reddit');
        await expect(room.locator('.bk-room-missing')).toBeHidden();
        await play();
        await expect(feeds.nth(3)).toHaveAttribute('data-bk-room-style', 'reddit', { timeout: 30000 });

        // Simple Mode: neither the choice nor the editor; the room itself carries on, reload included.
        await page.goto(`/boxes-and-kitties?campaign=${id}`);
        await expect(tab).toBeVisible({ timeout: 60000 });
        await page.evaluate(() => document.documentElement.classList.add('neconyan-simple-mode'));
        await press(page, tab, phone);
        await expect(feeds).toHaveCount(4);
        await expect(choice).toBeHidden();
        await expect(room.locator('.bk-room-edit')).toBeHidden();
        await expect(room.getByLabel('Respond to the chatroom')).toBeVisible();
    });

    test(`a campaign build opens the same style editor and uses a style from it on ${device}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const { page } = await openAccount(app, { phone, activeConnection: true });
        await openMode(page);
        const files = [];
        page.on('request', request => { if (/room-styles\.js/.test(request.url())) files.push(request.url()); });
        const title = `Radio Court ${device}`;
        const made = await importBuild(page, buildFile(title, { complete: true }));
        await openBuild(page, title, phone);
        await openTab(page, 'party', phone);
        await press(page, page.locator(`${BUILDER} [data-bk-bld-card='chatroom'] .bk-bld-open`), phone);
        await press(page, page.locator(`${BUILDER} [data-bk-bld-field='setup.chatroom.enabled']`), phone);
        await expect(page.locator(`${BUILDER} .bk-bld-room-edit`)).toBeVisible();
        expect(files).toEqual([]);
        await press(page, page.locator(`${BUILDER} .bk-bld-room-edit`), phone);
        const sheet = page.locator('dialog.bk-style-sheet');
        await press(page, sheet.getByRole('tab', { name: 'Your styles' }), phone);
        await press(page, sheet.locator('.bk-style-new'), phone);
        await sheet.getByLabel('Name').fill('Harbour radio');
        await sheet.locator('.bk-style-prompt').fill('A late call-in show with one tired host.');
        await expect(sheet.locator('.bk-style-use')).toHaveText('Use in this build');
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-party-chatroom-editor`);
        await press(page, sheet.locator('.bk-style-use'), phone);
        await expect(sheet).toHaveCount(0);
        await expect(page.locator(`${BUILDER} [data-bk-bld-field='setup.chatroom.style'] option:checked`)).toHaveText('Harbour radio');
        await expect.poll(async () => (await (await page.request.get(`/api/boxes-and-kitties/builds/${made.id}`)).json()).build.setup.chatroom.style, { timeout: 15000 }).toMatch(/^custom:/);
    });
}
