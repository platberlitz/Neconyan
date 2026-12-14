/* global document, getComputedStyle, window */
/* eslint-disable playwright/no-standalone-expect -- Helpers assert shared setup state. */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

async function openRoleplayChat(page, avatar) {
    await page.evaluate(async targetAvatar => {
        const ctx = window.SillyTavern.getContext();
        await ctx.getCharacters();
        const index = ctx.characters.findIndex(item => item.avatar === targetAvatar);
        if (index < 0) throw new Error(`Character not found: ${targetAvatar}`);
        await ctx.selectCharacterById(index, { switchMenu: false });
    }, avatar);
    await expect(page.locator('#chat .mes')).toHaveCount(1, { timeout: 15000 });
    await expect.poll(() => page.evaluate(() => document.body.classList.contains('neconyan-home-visible'))).toBe(false);
}

async function openGeneralScratchpadAndGenerate(page, account, promptText, expectedReply, { phone = false } = {}) {
    const scratchpad = page.locator('#neconyan-scratchpad');
    if (!await scratchpad.isVisible()) {
        if (phone) await page.locator('#sb-hamburger').click();
        await page.locator('#neconyan-workspace-rail [data-neconyan-route="scratchpad"]').click();
        await expect(scratchpad).toBeVisible({ timeout: 15000 });
    }
    await expect(page.locator('.scratchpad-source')).toHaveText('General Scratchpad');
    await page.locator('.scratchpad-composer').fill(promptText);
    const accepted = page.waitForResponse('**/api/scratchpad/send');
    await page.locator('.scratchpad-send').click();
    const response = await accepted;
    expect(response.ok(), await response.text()).toBe(true);
    const jobId = (await response.json()).job.id;
    await account.settled(jobId);
    await expect(page.locator('.scratchpad-reply').filter({ hasText: expectedReply })).toBeVisible({ timeout: 20000 });
}

test.describe('Scratchpad on Home does not reopen a closed chat', () => {
    test('desktop (1280x900): Home stays visible after General Scratchpad generates and during same-chat or Conversation-close events', async ({ app }) => {
        test.setTimeout(180000);
        const account = await app.account({ phone: false });
        const page = await account.open({ workspace: false });
        await page.setViewportSize({ width: 1280, height: 900 });

        await openRoleplayChat(page, account.avatar);

        // Send a Roleplay turn before leaving for Home.
        app.provider.mode.reply = () => ({ choices: [{ message: { role: 'assistant', content: 'Roleplay reply before Home' } }] });
        await page.locator('#send_textarea').fill('Hello in roleplay');
        await page.locator('#send_but').click();
        await expect(page.locator('#chat .mes')).toHaveCount(3, { timeout: 30000 });
        await expect.poll(() => page.evaluate(() => Boolean(document.body.dataset.generating))).toBe(false);

        // Go to Home without clearing the loaded chat, then generate in General Scratchpad.
        await page.locator('#neconyan-workspace-rail [data-neconyan-route="home"]').click();
        await expect.poll(() => page.evaluate(() => document.body.classList.contains('neconyan-home-visible'))).toBe(true);

        app.provider.mode.reply = () => ({ choices: [{ message: { role: 'assistant', content: 'General Scratchpad desktop reply' } }] });
        await openGeneralScratchpadAndGenerate(page, account, 'Quick general prompt', 'General Scratchpad desktop reply');

        await expect(page.locator('.scratchpad-source')).toHaveText('General Scratchpad');
        await expect.poll(() => page.evaluate(async () => {
            const context = await import('/scripts/scratchpad/context.js');
            return {
                homeVisible: document.body.classList.contains('neconyan-home-visible'),
                chatHidden: getComputedStyle(document.getElementById('chat')).display === 'none',
                scratchpadSource: context.currentSource().kind,
            };
        })).toEqual({
            homeVisible: true,
            chatHidden: true,
            scratchpadSource: 'general',
        });

        // A same-chat saved refresh while on Home must not conceal Home or switch Scratchpad to the chat.
        await page.evaluate(async () => {
            const ctx = window.SillyTavern.getContext();
            await ctx.eventSource.emit(ctx.eventTypes.CHAT_CHANGED, ctx.getCurrentChatId(), { sameChat: true });
        });
        await expect.poll(() => page.evaluate(async () => {
            const context = await import('/scripts/scratchpad/context.js');
            return {
                homeVisible: document.body.classList.contains('neconyan-home-visible'),
                scratchpadSource: context.currentSource().kind,
            };
        })).toEqual({
            homeVisible: true,
            scratchpadSource: 'general',
        });

        // A Conversation workspace close event while on Home must not conceal Home.
        await page.evaluate(() => {
            window.dispatchEvent(new CustomEvent('sb:conversation-workspace-state-changed', { detail: { open: false } }));
        });
        await expect.poll(() => page.evaluate(() => document.body.classList.contains('neconyan-home-visible'))).toBe(true);

        // Positive checks: explicitly opening Conversation or changing chats still conceals Home.
        await page.evaluate(() => {
            window.dispatchEvent(new CustomEvent('sb:conversation-workspace-state-changed', { detail: { open: true } }));
        });
        await expect.poll(() => page.evaluate(() => document.body.classList.contains('neconyan-home-visible'))).toBe(false);

        await page.locator('#neconyan-workspace-rail [data-neconyan-route="home"]').click();
        await expect.poll(() => page.evaluate(() => document.body.classList.contains('neconyan-home-visible'))).toBe(true);

        await page.evaluate(async () => {
            const ctx = window.SillyTavern.getContext();
            await ctx.eventSource.emit(ctx.eventTypes.CHAT_CHANGED, ctx.getCurrentChatId());
        });
        await expect.poll(() => page.evaluate(() => document.body.classList.contains('neconyan-home-visible'))).toBe(false);
    });

    test('phone (393x852): Home stays visible after General Scratchpad generates and closes', async ({ app }) => {
        test.setTimeout(180000);
        const account = await app.account({ phone: true });
        const page = await account.open({ workspace: false });
        await page.setViewportSize({ width: 393, height: 852 });

        await openRoleplayChat(page, account.avatar);

        await page.evaluate(async () => {
            await window.NeconyanShell?.showHome?.();
        });
        await expect.poll(() => page.evaluate(() => document.body.classList.contains('neconyan-home-visible'))).toBe(true);

        app.provider.mode.reply = () => ({ choices: [{ message: { role: 'assistant', content: 'General Scratchpad phone reply' } }] });
        await openGeneralScratchpadAndGenerate(page, account, 'Phone general prompt', 'General Scratchpad phone reply', { phone: true });

        await page.evaluate(async () => {
            const ctx = window.SillyTavern.getContext();
            await ctx.eventSource.emit(ctx.eventTypes.CHAT_CHANGED, ctx.getCurrentChatId(), { sameChat: true });
            window.dispatchEvent(new CustomEvent('sb:conversation-workspace-state-changed', { detail: { open: false } }));
        });

        await page.locator('.scratchpad-close').click();
        await expect(page.locator('#neconyan-scratchpad')).toBeHidden({ timeout: 10000 });
        await expect.poll(() => page.evaluate(() => ({
            homeVisible: document.body.classList.contains('neconyan-home-visible'),
            chatHidden: getComputedStyle(document.getElementById('chat')).display === 'none',
        }))).toEqual({
            homeVisible: true,
            chatHidden: true,
        });
    });
});
