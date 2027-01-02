/* global document, window */
import { expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(220000);

test('older open order can be set aside from the paged Archive', async ({ app }) => {
    const account = await app.account({});
    const locator = { avatar: account.avatar, chat: 'Older open order', group: false };
    const read = await account.context.request.post('/api/chats/get', { headers: account.headers,
        data: { avatar_url: account.avatar, file_name: locator.chat, allow_create: true } });
    expect(read.ok()).toBe(true);
    const lease = JSON.parse(read.headers()['x-neconyan-roleplay']);
    await account.post('/api/chats/save', { avatar_url: account.avatar, file_name: locator.chat,
        chat: [{ chat_metadata: {} }, { name: 'Nova', mes: 'Nova orders soup at the harbour restaurant.', is_user: false, send_date: '2026-12-01T12:00:00.000Z' }],
        roleplay: { account: lease.account, vacancy: lease.vacancy, operationKey: randomUUID() } });
    let view = await account.post('/api/mewmory/inspect', { locator });
    view = await account.post('/api/mewmory/enabled', { locator, revision: view.revision, enabled: true });
    const source = view.sources.find(item => item.type === 'chat');
    const refs = [{ id: source.id, revision: source.revision }];
    // Author saves stand in for historical open records, without asking a model to invent them.
    for (let i = 0; i < 81; i++) {
        const record = { id: i === 0 ? 'legacy-soup' : `open-${i}`, kind: 'commitment',
            text: i === 0 ? 'Nova ordered soup at the harbour restaurant.' : `Outstanding matter ${i}`,
            status: 'active', refs, triggerTerms: i === 0 ? ['soup'] : [`matter-${i}`] };
        view = await account.post('/api/mewmory/record/save', { locator, revision: view.revision, record });
        if (i === 0) await new Promise(resolve => setTimeout(resolve, 5));
    }
    const before = await account.post('/api/mewmory/record/history', { locator, id: 'legacy-soup' });
    expect(before.current.status).toBe('active');
    const page = await account.open({ workspace: false });
    await page.evaluate(async ({ avatar, chat }) => {
        const ctx = window.SillyTavern.getContext(); await ctx.getCharacters();
        await ctx.selectCharacterById(ctx.characters.findIndex(item => item.avatar === avatar), { switchMenu: false });
        await (await import('/script.js')).openCharacterChat(chat);
        window.NeconyanShell.openTab('left', 'mewmory');
    }, locator);
    const workspace = page.locator('#mewmory-workspace');
    await workspace.getByRole('tab', { name: 'Story', exact: true }).click();
    const promises = workspace.locator('#mewmory-story-promises');
    await expect(promises).toContainText('81');
    await promises.getByRole('button', { name: 'Review all open promises' }).click();
    await expect(workspace.getByText('1–80 of 81')).toBeVisible();
    await expect(workspace.locator('.mewmory-record').filter({ hasText: 'Nova ordered soup at the harbour restaurant.' })).toHaveCount(0);
    await workspace.getByRole('button', { name: 'Next', exact: true }).click();
    const old = workspace.locator('.mewmory-record').filter({ hasText: 'Nova ordered soup at the harbour restaurant.' });
    await expect(old).toBeVisible();
    await old.getByLabel('Correction').selectOption({ label: 'Set aside' });
    await expect.poll(async () => (await account.post('/api/mewmory/record/history', { locator, id: 'legacy-soup' })).current.status).toBe('background');
    const after = await account.post('/api/mewmory/record/history', { locator, id: 'legacy-soup' });
    expect(after.current.refs).toEqual(before.current.refs);
    expect(after.current.evidenceRefs).toEqual(before.current.evidenceRefs);
    expect(after.current.triggerTerms).toEqual(before.current.triggerTerms);
    expect(after.current.text).toBe(before.current.text);
    expect(after.versions.some(version => version.record.status === 'active' && version.record.id === 'legacy-soup')).toBe(true);
    const archive = await account.post('/api/mewmory/inspect', { locator, kind: 'commitment', status: 'background' });
    expect(archive.records.find(record => record.id === 'legacy-soup')?.eligible).toBe(true);
    await workspace.getByRole('tab', { name: 'Story', exact: true }).click();
    await expect(workspace.locator('#mewmory-story-promises')).toContainText('80');
    const story = await account.post('/api/mewmory/story', { locator });
    expect(story.promises.total).toBe(80);
});

for (const phone of [true, false]) {
    test(`manual NPC source recovery and Archive destination (${phone ? 'phone' : 'desktop'})`, async ({ app }) => {
        const account = await app.account({ phone });
        const locator = { avatar: account.avatar, chat: 'Manual recovery', group: false };
        const read = await account.context.request.post('/api/chats/get', { headers: account.headers,
            data: { avatar_url: account.avatar, file_name: locator.chat, allow_create: true } });
        expect(read.ok()).toBe(true);
        const lease = JSON.parse(read.headers()['x-neconyan-roleplay']);
        await account.post('/api/chats/save', { avatar_url: account.avatar, file_name: locator.chat,
            chat: [{ chat_metadata: {} }, { name: 'Nova', mes: 'Nayuta is the tide surveyor.', is_user: false, send_date: '2026-12-01T12:00:00.000Z' }],
            roleplay: { account: lease.account, vacancy: lease.vacancy, operationKey: randomUUID() } });
        const initial = await account.post('/api/mewmory/inspect', { locator });
        const enabled = await account.post('/api/mewmory/enabled', { locator, revision: initial.revision, enabled: true });
        const originalCast = enabled.activeReferences.ids;
        expect(originalCast).toHaveLength(1);
        const page = await account.open({ workspace: false });
        await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
        await page.evaluate(async ({ avatar, chat }) => {
            const ctx = window.SillyTavern.getContext();
            await ctx.getCharacters();
            await ctx.selectCharacterById(ctx.characters.findIndex(ch => ch.avatar === avatar), { switchMenu: false });
            await (await import('/script.js')).openCharacterChat(chat);
            window.NeconyanShell.openTab('left', 'mewmory');
        }, locator);
        const workspace = page.locator('#mewmory-workspace');
        const initialMemory = await account.post('/api/mewmory/inspect', { locator });
        expect(initialMemory.activeNpcIds).toBeNull();
        expect(initialMemory.activeReferences.ids).toEqual(originalCast);
        await workspace.getByRole('tab', { name: 'Archive', exact: true }).click();
        await workspace.getByLabel('Memory type').selectOption('event');
        await workspace.getByRole('tab', { name: 'Now', exact: true }).click();
        await workspace.getByRole('button', { name: 'Add NPC reference' }).click();
        const editor = workspace.locator('#mewmory-editor');
        await editor.getByLabel('Name', { exact: true }).fill('Nayuta');
        const screenshot = fileURLToPath(new URL(`../screenshots/m151-story-memory/${phone ? 'phone' : 'desktop'}-manual-editor.png`, import.meta.url));
        await fs.mkdir(fileURLToPath(new URL('../screenshots/m151-story-memory/', import.meta.url)), { recursive: true });
        await page.screenshot({ path: screenshot });
        for (const importance of ['low', 'medium', 'high']) {
            await editor.getByLabel('Importance').selectOption(importance);
            const rejected = page.waitForResponse('**/api/mewmory/record/save');
            await editor.getByRole('button', { name: 'Save memory' }).click();
            expect((await rejected).status()).toBe(400);
            await expect(editor.getByRole('alert')).toBeVisible();
            await expect(editor.getByLabel('Name', { exact: true })).toHaveValue('Nayuta');
            await expect(editor.getByLabel('Importance')).toHaveValue(importance);
        }
        await editor.getByRole('checkbox', { name: /Message 1.*Nayuta/ }).check();
        const oldRef = (await account.post('/api/mewmory/inspect', { locator })).sources.find(source => source.type === 'chat');
        await page.evaluate(async () => {
            const script = await import('/script.js');
            script.chat[0].mes = 'Nayuta is the senior tide surveyor.';
            script.syncMesToSwipe(0);
            await script.saveChatConditional({ throwOnError: true });
        });
        // An earlier automatic choice makes a newly saved NPC visible only in the Archive.
        const { config } = await account.post('/api/mewmory/config/get');
        Object.assign(config, { autoUpdate: false, excludeHistory: false, writerTokenizer: 'cl100k_base' });
        for (const role of Object.values(config.roles)) role.enabled = false;
        Object.assign(config.roles.extractor, { enabled: true, useShared: false, endpoint: app.provider.url, model: 'extractor' });
        await account.post('/api/mewmory/config/save', { config });
        app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: JSON.stringify({
            records: [], interviews: [], activeNpcIds: originalCast,
        }) } }] };
        await account.post('/api/mewmory/process', { locator, all: true, unreadOnly: true });
        const processed = async () => (await account.post('/api/mewmory/inspect', { locator })).health.jobs.some(job => job.status === 'complete');
        await expect.poll(processed, { timeout: 60000 }).toBe(true);
        const staleSave = page.waitForResponse('**/api/mewmory/record/save');
        await editor.getByRole('button', { name: 'Save memory' }).click();
        expect((await staleSave).ok()).toBe(false);
        await expect(editor.getByRole('alert')).toBeVisible();
        await expect(editor.getByLabel('Name', { exact: true })).toHaveValue('Nayuta');
        await expect(editor.getByLabel('Importance')).toHaveValue('high');
        const updated = editor.getByRole('checkbox', { name: /Message 1.*senior tide surveyor/ });
        await expect(updated).toBeVisible();
        await expect(editor.locator('.mewmory-evidence input:checked')).toHaveCount(0);
        await updated.check();
        const success = page.waitForResponse('**/api/mewmory/record/save');
        await editor.getByRole('button', { name: 'Save memory' }).click();
        const committed = await success;
        expect(committed.ok()).toBe(true);
        const savedId = (await committed.json()).savedRecordId;
        await expect(editor).toHaveCount(0);
        await workspace.getByRole('button', { name: 'View in Archive' }).first().click();
        const saved = workspace.locator('#mewmory-saved-record');
        await expect(saved).toContainText('Nayuta');
        await expect(saved).toContainText('Based on');
        await expect(saved).toBeFocused();
        await expect(workspace.getByLabel('Memory type')).toHaveValue('event');
        const inspection = await account.post('/api/mewmory/inspect', { locator });
        const currentRef = inspection.sources.find(source => source.id === oldRef.id);
        expect(currentRef.revision).toBeGreaterThan(oldRef.revision);
        expect(inspection.activeNpcIds).toBeNull();
        expect(inspection.activeReferences.ids).toEqual(originalCast);
        const record = (await account.post('/api/mewmory/record/history', { locator, id: savedId })).current;
        expect(record.refs).toEqual([{ id: currentRef.id, revision: currentRef.revision }]);
        expect(record.evidenceRefs).toEqual(record.refs);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
        await page.evaluate(async ({ avatar, chat, savedId }) => {
            const ctx = window.SillyTavern.getContext(); await ctx.getCharacters();
            await ctx.selectCharacterById(ctx.characters.findIndex(item => item.avatar === avatar), { switchMenu: false });
            await (await import('/script.js')).openCharacterChat(chat);
            (await import('/scripts/mewmory/index.js')).openMewmoryRecord(savedId);
        }, { ...locator, savedId });
        await expect(workspace.locator('#mewmory-saved-record')).toContainText('Nayuta');
        const reloaded = (await account.post('/api/mewmory/record/history', { locator, id: savedId })).current;
        expect(reloaded.id).toBe(savedId);
        expect(reloaded.refs).toEqual(record.refs);
        const afterReload = await account.post('/api/mewmory/inspect', { locator });
        expect(afterReload.activeNpcIds).toBeNull();
        expect(afterReload.activeReferences.ids).toEqual(originalCast);
    });

    test(`older greeting opens an NPC draft (${phone ? 'phone' : 'desktop'})`, async ({ app }) => {
        const account = await app.account({ phone });
        const locator = { avatar: account.avatar, chat: 'Older introduction', group: false };
        const read = await account.context.request.post('/api/chats/get', { headers: account.headers,
            data: { avatar_url: account.avatar, file_name: locator.chat, allow_create: true } });
        const lease = JSON.parse(read.headers()['x-neconyan-roleplay']);
        const rows = Array.from({ length: 65 }, (_, index) => ({ name: 'Nova', mes: index ? `Later line ${index}.` : 'Nayuta is the tide surveyor.',
            is_user: false, send_date: '2026-12-01T12:00:00.000Z' }));
        await account.post('/api/chats/save', { avatar_url: account.avatar, file_name: locator.chat, chat: [{ chat_metadata: {} }, ...rows],
            roleplay: { account: lease.account, vacancy: lease.vacancy, operationKey: randomUUID() } });
        const initial = await account.post('/api/mewmory/inspect', { locator });
        await account.post('/api/mewmory/enabled', { locator, revision: initial.revision, enabled: true });
        const page = await account.open({ workspace: false });
        await page.evaluate(async ({ avatar, chat }) => {
            const ctx = window.SillyTavern.getContext(); await ctx.getCharacters();
            await ctx.selectCharacterById(ctx.characters.findIndex(ch => ch.avatar === avatar), { switchMenu: false });
            await (await import('/script.js')).openCharacterChat(chat);
            (await import('/scripts/mewmory/index.js')).openMessageMemories(0);
        }, locator);
        const workspace = page.locator('#mewmory-workspace');
        await workspace.locator('#mewmory-message').getByRole('button', { name: 'Add NPC reference' }).click();
        const editor = workspace.locator('#mewmory-editor');
        await expect(editor.getByRole('checkbox', { name: /Message 1.*Nayuta is the tide surveyor/i })).toBeChecked();
        await editor.getByLabel('Name', { exact: true }).fill('Nayuta');
        await editor.getByRole('button', { name: 'Save memory' }).click();
        await expect(workspace.getByRole('button', { name: 'View in Archive' }).first()).toBeVisible();
        const inspection = await account.post('/api/mewmory/inspect', { locator });
        const npc = inspection.records.find(record => record.name === 'Nayuta');
        expect(npc?.refs).toHaveLength(1);
        const original = await account.post('/api/mewmory/source/get', { locator, ref: npc.refs[0] });
        expect(original.text).toContain('Nayuta is the tide surveyor.');
    });

    test(`pending review retry and guarded dismissal (${phone ? 'phone' : 'desktop'})`, async ({ app }) => {
        const account = await app.account({ phone });
        const locator = { avatar: account.avatar, chat: 'Review needed', group: false };
        const read = await account.context.request.post('/api/chats/get', { headers: account.headers,
            data: { avatar_url: account.avatar, file_name: locator.chat, allow_create: true } });
        const lease = JSON.parse(read.headers()['x-neconyan-roleplay']);
        await account.post('/api/chats/save', { avatar_url: account.avatar, file_name: locator.chat,
            chat: [{ chat_metadata: {} }, { name: 'Nova', mes: 'Nayuta is the tide surveyor.', is_user: false, send_date: '2026-12-01T12:00:00.000Z' }],
            roleplay: { account: lease.account, vacancy: lease.vacancy, operationKey: randomUUID() } });
        const page = await account.open({ workspace: false });
        await page.evaluate(async ({ avatar, chat }) => {
            const ctx = window.SillyTavern.getContext(); await ctx.getCharacters();
            await ctx.selectCharacterById(ctx.characters.findIndex(ch => ch.avatar === avatar), { switchMenu: false });
            await (await import('/script.js')).openCharacterChat(chat);
            await (await import('/script.js')).flushPendingChatSaves({ silent: true });
        }, locator);
        const { config } = await account.post('/api/mewmory/config/get');
        config.autoUpdate = false; config.excludeHistory = false; config.writerTokenizer = 'cl100k_base';
        for (const role of Object.values(config.roles)) role.enabled = false;
        Object.assign(config.roles.extractor, { enabled: true, useShared: false, endpoint: app.provider.url, model: 'extractor' });
        await account.post('/api/mewmory/config/save', { config });
        let requests = 0;
        app.provider.mode.reply = () => ({ choices: [{ message: { role: 'assistant', content: JSON.stringify(++requests === 1
            ? { records: [{ id: 'npc:nayuta', kind: 'entity', entityId: 'npc:nayuta', name: 'Nayuta', isCharacter: true, text: 'Nayuta is the tide surveyor.' }], interviews: [], activeNpcIds: [] }
            : { records: [], interviews: [], activeNpcIds: [] }) } }] });
        const initial = await account.post('/api/mewmory/inspect', { locator });
        await account.post('/api/mewmory/enabled', { locator, revision: initial.revision, enabled: true });
        await account.post('/api/mewmory/process', { locator, all: true, unreadOnly: true });
        const inspect = () => account.post('/api/mewmory/inspect', { locator });
        await expect.poll(async () => (await inspect()).health.pendingReview, { timeout: 90000 }).toBeGreaterThan(0);
        await page.evaluate(() => window.NeconyanShell.openTab('left', 'mewmory'));
        const workspace = page.locator('#mewmory-workspace');
        const status = workspace.locator('.mewmory-heading .mewmory-status');
        const calm = count => `Messages read. ${count} unclear ${count === 1 ? 'detail' : 'details'} set aside.`;
        const reviewCount = (await inspect()).health.pendingReview;
        expect(reviewCount).toBeGreaterThan(0);
        // An unclear detail is optional, so the line under the chat's name keeps the ordinary ready dot.
        await expect(status).toHaveText(calm(reviewCount));
        await expect(status).toHaveAttribute('data-state', 'ready');
        await fs.mkdir(fileURLToPath(new URL('../screenshots/m151-story-memory/', import.meta.url)), { recursive: true });
        await page.screenshot({ path: fileURLToPath(new URL(`../screenshots/m151-story-memory/${phone ? 'phone' : 'desktop'}-pending-status.png`, import.meta.url)) });
        // A real failure still looks like one while those details wait.
        const answer = app.provider.mode.reply;
        Object.assign(app.provider.mode, { reply: null, fail: true, failStatus: 401 });
        await page.evaluate(async () => {
            await window.SillyTavern.getContext().executeSlashCommandsWithOptions('/sendas name=Nova The bell on the tide tower rings twice.');
            await (await import('/script.js')).flushPendingChatSaves({ silent: true });
        });
        await expect.poll(async () => (await inspect()).health.pending).toBeTruthy();
        await workspace.getByRole('button', { name: 'Update now', exact: true }).click();
        await expect(status).toHaveAttribute('data-state', 'error', { timeout: 90000 });
        await expect(status).toContainText('error code 401');
        expect((await inspect()).health.pendingReview).toBe(reviewCount);
        Object.assign(app.provider.mode, { reply: answer, fail: false });
        await workspace.getByRole('button', { name: 'Update now', exact: true }).click();
        await expect(status).toHaveText(calm(reviewCount), { timeout: 90000 });
        await workspace.getByRole('tab', { name: 'Settings', exact: true }).click();
        const upkeep = workspace.locator('#mewmory-settings-upkeep');
        if (!await upkeep.evaluate(element => element.open)) await upkeep.locator(':scope > summary').click();
        const title = upkeep.locator('#mewmory-unclear-title');
        const check = upkeep.getByRole('button', { name: 'Check again', exact: true }).first();
        await expect(title).toContainText('set aside');
        await expect(title).toContainText('Optional');
        await expect(check).toBeHidden();
        if (phone) await title.tap();
        else {
            await title.focus();
            await page.keyboard.press('Enter');
        }
        await expect(upkeep.getByText('Nothing is broken, and you can carry on chatting.')).toBeVisible();
        await expect(upkeep.getByText('The message it read does not clearly say this about that character.').first()).toBeVisible();
        await expect(upkeep.getByText('From message 1', { exact: true }).first()).toBeVisible();
        await upkeep.getByRole('button', { name: 'See the messages' }).first().click();
        await expect(upkeep.getByRole('button', { name: /revision/ }).first()).toBeVisible();
        await expect(check).toBeEnabled({ timeout: 90000 });
        const retryResponse = page.waitForResponse('**/api/mewmory/review/retry');
        await check.click(); expect((await retryResponse).ok()).toBe(true);
        const leave = upkeep.getByRole('button', { name: 'Leave it out', exact: true });
        await expect(leave.first()).toBeEnabled({ timeout: 90000 });
        await leave.first().click();
        await expect(upkeep.getByText(/^Leave this detail out\?/)).toBeVisible();
        await expect(upkeep.getByRole('button', { name: 'Keep it here' })).toBeFocused();
        await upkeep.getByRole('button', { name: 'Keep it here' }).click();
        await expect(upkeep.getByText(/^Leave this detail out\?/)).toHaveCount(0);
        await expect.poll(async () => (await inspect()).health.pendingReview).toBe(reviewCount);
        for (let left = reviewCount; left > 0; left--) {
            await expect(status).toHaveText(calm(left));
            await leave.first().click();
            await upkeep.locator('.mewmory-unclear-confirm').getByRole('button', { name: 'Leave it out', exact: true }).click();
            await expect.poll(async () => (await inspect()).health.pendingReview).toBe(left - 1);
        }
        await expect(title).toHaveCount(0);
        await expect(upkeep.locator(':scope > summary')).toBeFocused();
        await expect(workspace.locator('.mewmory-heading .mewmory-status')).toHaveText('Up to date');
    });
}
