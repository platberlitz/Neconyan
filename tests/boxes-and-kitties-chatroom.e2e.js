/* global document */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, currentTurnNumber, goToChoicesPage, layoutProblems, openAccount, openMode, press, screenshot, settle, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';

// The Chatroom's switch in the table menu (plan 10.8, 10.9) at 393x852 with touch and at 1280x900, against the
// mock provider: turned on after a plain question, one feed written for the next turn while the table stays as it
// was, turned off again with the feed kept, and offered in Simple Mode too.

const FEED = 'chatroom-style|in-world\nchatroom|Ada Marsh|Lighthouse|42|That bell has not rung in years.\nchatroom-end';
// Prose the turn takes as it is; the steps that want another format fall back to the rules' own.
const STORY = 'Wren stepped along the slick stone pier, heard the harbour bell ring twice, and spotted the chalk cipher beside the mooring ring.';

async function openMenu(page, phone) {
    const menu = page.locator(`${ROOT} .bk-menu`);
    if (!await menu.isVisible()) await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await expect(menu.locator('.bk-forfeit')).toBeVisible();
    return menu;
}

for (const device of ['phone', 'desktop']) {
    const phone = device === 'phone';

    test(`the Chatroom is turned on and off from the table menu on ${device}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const asked = [];
        const { account, page } = await openAccount(app, { phone, activeConnection: true });
        app.provider.mode.reply = body => {
            const room = JSON.stringify(body.messages ?? '').includes('Run a live audience chatroom');
            if (room) asked.push(body);
            return { choices: [{ message: { role: 'assistant', content: room ? FEED : STORY } }] };
        };
        await openMode(page);
        await beginCampaign(page, { phone });
        const id = await page.evaluate(async () => (await (await fetch('/api/boxes-and-kitties/overview')).json()).active[0].id);
        const room = async () => (await account.context.request.get(`/api/boxes-and-kitties/campaigns/${id}/chatroom`, { headers: account.headers })).json();
        const chooseOne = async () => {
            const before = await currentTurnNumber(page);
            await goToChoicesPage(page, phone);
            await press(page, page.locator(`${ROOT} .bk-plaques .bk-plaque:not([data-bk-risk='deadly'])`).first(), phone);
            await expect.poll(() => currentTurnNumber(page), { timeout: 60000 }).toBeGreaterThan(before);
            await waitForChoices(page);
        };
        await page.evaluate(() => document.documentElement.classList.add('neconyan-simple-mode'));
        let menu = await openMenu(page, phone);
        const on = menu.locator('.bk-menu-chatroom-on');
        const off = menu.locator('.bk-menu-chatroom-off');
        await expect(on).toHaveText('Turn on the Chatroom');
        await expect(off).toBeHidden();
        await on.scrollIntoViewIfNeeded();
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-chatroom-menu`);
        await press(page, on, phone);
        const dialog = page.locator('dialog.popup:has(.bk-confirm)');
        await expect(dialog.locator('h3')).toHaveText('Turn on the Chatroom?');
        await expect(dialog).toContainText('one more model call a turn');
        await settle(page);
        await screenshot(page, info, `after-${device}-chatroom-confirm`);
        await press(page, dialog.locator('.popup-button-ok'), phone);
        await expect(dialog).toHaveCount(0);
        await expect.poll(async () => (await room()).enabled).toBe(true);
        expect(asked).toHaveLength(0);
        // The switch turns at once, although the campaign itself has not moved.
        await expect(off).not.toHaveAttribute('hidden');

        await chooseOne();
        await expect.poll(async () => (await room()).feeds.length, { timeout: 30000 }).toBe(1);
        expect(asked).toHaveLength(1);
        // Nothing of the room shows on the table yet, and the story stays where it was.
        await expect(page.locator(`${ROOT} .bk-table-view`)).not.toContainText('That bell has not rung');

        menu = await openMenu(page, phone);
        await expect(menu.locator('.bk-menu-chatroom-on')).toBeHidden();
        await press(page, menu.locator('.bk-menu-chatroom-off'), phone);
        await expect.poll(async () => (await room()).enabled).toBe(false);
        expect((await room()).feeds).toHaveLength(1);
        menu = await openMenu(page, phone);
        await expect(menu.locator('.bk-menu-chatroom-on')).toBeVisible();
    });
}
