/* global document, window, requestAnimationFrame */
/* eslint-disable playwright/no-conditional-in-test -- Phone and desktop share one test script. */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { applyIOSOnlyCss, installIPhoneSafari, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';
import { openContextDrawer, openScratchpadContext } from './neconyan-scratchpad-context-helpers.js';

async function openScratchpad(page) {
    await page.evaluate(async () => (await import('/scripts/scratchpad/index.js')).openScratchpad({ tab: 'chat' }));
    await expect(page.locator('.scratchpad-composer')).toBeEnabled();
}

for (const phone of [false, true]) {
    test(`${phone ? 'phone' : 'desktop'} lorebook entry buttons keep the Context view still`, async ({ app }) => {
        test.setTimeout(180000);
        const size = phone ? 'phone' : 'desktop';
        const account = await app.account({ phone, contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {} });
        if (phone) await installIPhoneSafari(account.context, { standalone: true });

        const bookName = `Scroll Lore ${size}`;
        const entries = {};
        for (let uid = 0; uid < 24; uid++) {
            entries[uid] = { uid, comment: `Entry ${uid}`, key: [`keyword${uid}`], content: `Lore text number ${uid}.` };
        }
        await account.post('/api/worldinfo/edit', { name: bookName, data: { entries } });

        const page = await account.open({ workspace: false });
        const created = await account.context.request.post('/api/characters/create', {
            headers: account.headers,
            data: { ch_name: `Scroll Keeper ${size}`, description: 'Keeps notes.', first_mes: 'Hello there.', world: bookName },
        });
        expect(created.ok(), await created.text()).toBe(true);
        const avatar = await created.text();
        await page.evaluate(async avatar => {
            const context = window.SillyTavern.getContext();
            await context.getCharacters();
            await context.selectCharacterById(context.characters.findIndex(item => item.avatar === avatar), { switchMenu: false });
        }, avatar);
        await expect(page.locator('#chat .mes_text').first()).toContainText('Hello there.');

        await openScratchpad(page);
        await openScratchpadContext(page, 'sharing');
        if (phone) await applyIOSOnlyCss(page);
        const drawer = await openContextDrawer(page, 'lore');
        const book = drawer.locator('details.scratchpad-lore-book').first();
        await expect(book).toBeVisible();
        if (!await book.evaluate(element => element.open)) await book.locator('summary').click();
        const panel = page.locator('#scratchpad-panel-context');

        for (const [index, choice] of [[12, 'Always'], [12, 'Never'], [14, 'Always'], [12, 'Auto']]) {
            const entry = () => drawer.locator('.scratchpad-lore-entry').filter({ hasText: `Entry ${index}` }).first();
            const button = () => entry().getByRole('button', { name: choice, exact: true });
            await button().evaluate(element => {
                const scroller = document.getElementById('scratchpad-panel-context');
                const box = element.getBoundingClientRect();
                const frame = scroller.getBoundingClientRect();
                scroller.scrollTop += box.top - frame.top - frame.height / 2;
            });
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const before = await button().evaluate(element => ({ top: element.getBoundingClientRect().top, scroll: document.getElementById('scratchpad-panel-context').scrollTop, page: document.scrollingElement.scrollTop }));
            await button().click();
            await expect(button()).toHaveAttribute('aria-pressed', 'true');
            await page.waitForTimeout(800);
            const after = await button().evaluate(element => ({ top: element.getBoundingClientRect().top, scroll: document.getElementById('scratchpad-panel-context').scrollTop, page: document.scrollingElement.scrollTop }));
            expect(Math.abs(after.top - before.top), `${choice} on Entry ${index}: ${JSON.stringify({ before, after })}`).toBeLessThanOrEqual(2);
            expect(after.page).toBe(before.page);
            await expect(panel).toBeVisible();
        }

        const everyEntry = drawer.getByRole('checkbox', { name: 'Share every entry' });
        await expect(everyEntry).not.toBeChecked();
        await expect(drawer.locator('.scratchpad-lore-entry').filter({ hasText: 'Entry 5' }).first()).toContainText('Not shared right now');
        await everyEntry.evaluate(element => {
            const scroller = document.getElementById('scratchpad-panel-context');
            const box = element.getBoundingClientRect();
            const frame = scroller.getBoundingClientRect();
            scroller.scrollTop += box.top - frame.top - frame.height / 2;
        });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const before = await everyEntry.evaluate(element => element.getBoundingClientRect().top);
        await everyEntry.check();
        await expect(drawer.getByRole('checkbox', { name: 'Share every entry' })).toBeChecked();
        await expect(drawer.locator('summary').first()).toContainText('Every entry');
        await expect(drawer.locator('.scratchpad-lore-entry').filter({ hasText: 'Entry 5' }).first()).toContainText('Shared: every entry is on');
        await expect(drawer.locator('.scratchpad-lore-entry').filter({ hasText: 'Entry 14' }).first()).toContainText('Shared: set to Always');
        await expect(drawer.locator('.scratchpad-lore-entry.is-included')).toHaveCount(24);
        await page.waitForTimeout(800);
        const after = await drawer.getByRole('checkbox', { name: 'Share every entry' }).evaluate(element => element.getBoundingClientRect().top);
        expect(Math.abs(after - before), `Share every entry: ${before} -> ${after}`).toBeLessThanOrEqual(2);

        const source = await page.evaluate(async () => {
            const context = await import('/scripts/scratchpad/context.js');
            return context.wireSource(context.currentSource());
        });
        await expect.poll(async () => (await account.post('/api/scratchpad/bucket', { source })).bucket.sessions[0]?.settings?.include?.allLore).toBe(true);
    });
}
