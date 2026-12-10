/* global window */
import { expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test } from './neconyan-conversation-durable-fixture.js';
import { openScratchpadContext } from './neconyan-scratchpad-context-helpers.js';

test.setTimeout(220000);

for (const phone of [true, false]) {
    test(`review, save and undo a Scratchpad NPC (${phone ? 'phone' : 'desktop'})`, async ({ app }) => {
        const account = await app.account({ phone, activeConnection: true });
        const locator = { avatar: account.avatar, chat: 'Scratchpad memory review', group: false };
        const read = await account.context.request.post('/api/chats/get', { headers: account.headers,
            data: { avatar_url: account.avatar, file_name: locator.chat, allow_create: true } });
        expect(read.ok()).toBe(true);
        const lease = JSON.parse(read.headers()['x-neconyan-roleplay']);
        const rows = Array.from({ length: 65 }, (_, index) => ({ name: 'Nova', mes: index ? `Later line ${index}.` : 'Nayuta is the new tide surveyor.',
            is_user: false, send_date: '2026-12-01T12:00:00.000Z' }));
        await account.post('/api/chats/save', { avatar_url: account.avatar, file_name: locator.chat,
            chat: [{ chat_metadata: {} }, ...rows],
            roleplay: { account: lease.account, vacancy: lease.vacancy, operationKey: randomUUID() } });
        const initial = await account.post('/api/mewmory/inspect', { locator });
        await account.post('/api/mewmory/enabled', { locator, revision: initial.revision, enabled: true });
        const page = await account.open({ workspace: false });
        await page.evaluate(async ({ avatar, chat }) => {
            const ctx = window.SillyTavern.getContext();
            await ctx.getCharacters();
            await ctx.selectCharacterById(ctx.characters.findIndex(ch => ch.avatar === avatar), { switchMenu: false });
            await (await import('/script.js')).openCharacterChat(chat);
        }, locator);
        await page.evaluate(async () => (await import('/scripts/scratchpad/index.js')).openScratchpad({ tab: 'chat' }));
        await openScratchpadContext(page, 'replies');
        await page.locator('#scratchpad-connection-miso').selectOption('durable');
        await page.getByRole('checkbox', { name: /^Stream replies/ }).uncheck();
        await page.locator('#scratchpad-context-tab-sharing').click();
        const share = page.waitForResponse('**/api/scratchpad/session/update');
        await page.getByRole('checkbox', { name: 'Mewmory', exact: true }).check();
        expect((await share).ok()).toBe(true);
        await page.getByRole('tab', { name: 'Chat', exact: true }).click();
        const fence = String.fromCharCode(96).repeat(3);
        const suggestion = { type: 'mewmory', action: 'create', kind: 'entity', name: 'Nayuta', text: 'Nayuta is the new tide surveyor.' };
        app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: `${fence}scratchpad-change\n${JSON.stringify(suggestion)}\n${fence}` } }] };
        await page.locator('.scratchpad-composer').fill('Suggest a memory for Nayuta.');
        const sent = page.waitForResponse('**/api/scratchpad/send');
        await page.locator('.scratchpad-send').click();
        const response = await sent;
        expect(response.ok()).toBe(true);
        await account.settled((await response.json()).job.id);
        const card = page.locator('.scratchpad-change').filter({ hasText: 'NPC reference' });
        await card.getByRole('button', { name: 'Review', exact: true }).click();
        const dialog = page.locator('dialog[open]');
        await expect(dialog).toContainText('Nayuta is the new tide surveyor.');
        await fs.mkdir(fileURLToPath(new URL('../screenshots/m151-story-memory/', import.meta.url)), { recursive: true });
        await page.screenshot({ path: fileURLToPath(new URL(`../screenshots/m151-story-memory/${phone ? 'phone' : 'desktop'}-scratchpad-review.png`, import.meta.url)) });
        await dialog.getByRole('button', { name: 'Save change' }).click();
        await expect(dialog.getByRole('alert')).toContainText('Choose at least one eligible source');
        await dialog.getByRole('button', { name: 'Show older messages' }).click();
        await dialog.getByRole('checkbox', { name: /Nayuta is the new tide surveyor/ }).check();
        const chat = await account.context.request.post('/api/chats/get', { headers: account.headers,
            data: { avatar_url: account.avatar, file_name: locator.chat } });
        const protectedChat = JSON.parse(chat.headers()['x-neconyan-roleplay']);
        const edited = await chat.json();
        edited[1].mes = 'Nayuta is the new tide surveyor. She introduces herself at the crossing.';
        await account.post('/api/chats/save', { avatar_url: account.avatar, file_name: locator.chat, chat: edited,
            roleplay: { account: protectedChat.account, source: protectedChat.source, operationKey: randomUUID() } });
        await dialog.getByRole('button', { name: 'Save change' }).click();
        await expect(dialog.getByRole('alert')).toBeVisible();
        const revised = dialog.getByRole('checkbox', { name: /introduces herself at the crossing/ });
        await expect(revised).not.toBeChecked();
        await revised.check();
        const saveResponse = page.waitForResponse('**/api/scratchpad/mewmory/create/save');
        await dialog.getByRole('button', { name: 'Save change' }).click();
        const savedResponse = await saveResponse;
        expect(savedResponse.ok()).toBe(true);
        const savedId = (await savedResponse.json()).record.id;
        await expect(card.getByText('Saved', { exact: true })).toBeVisible();
        await page.screenshot({ path: fileURLToPath(new URL(`../screenshots/m151-story-memory/${phone ? 'phone' : 'desktop'}-scratchpad-saved.png`, import.meta.url)) });
        const inspect = () => account.post('/api/mewmory/inspect', { locator });
        await expect.poll(async () => (await inspect()).records.some(record => record.id === savedId && record.name === 'Nayuta')).toBe(true);
        await card.getByRole('button', { name: 'View in Archive' }).click();
        await expect(page.locator('#mewmory-saved-record')).toContainText('Nayuta is the new tide surveyor.');
        await page.evaluate(async () => {
            window.NeconyanShell.closeMewmory();
            await (await import('/scripts/scratchpad/index.js')).openScratchpad({ tab: 'chat' });
        });
        await card.getByRole('button', { name: 'Undo', exact: true }).click();
        await expect(card.getByText('Undone', { exact: true })).toBeVisible();
        await expect.poll(async () => (await inspect()).records.find(record => record.name === 'Nayuta')?.status).toBe('invalidated');
    });
}
