/* global window */
import { expect } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from './neconyan-conversation-durable-fixture.js';
import { startNativeReply } from './native-roleplay-helpers.js';

test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(240000);

const ANSWER = 'The server wrote this reply.';
const REVISED = 'The server wrote this revised reply.';

async function savedChat(account, name) {
    const fields = { avatar_url: account.avatar, file_name: name };
    const source = await account.context.request.post('/api/chats/get', { headers: account.headers, data: { ...fields, allow_create: true } });
    const vacancy = JSON.parse(source.headers()['x-neconyan-roleplay']);
    await account.post('/api/chats/save', { ...fields, chat: [
        { user_name: 'User', character_name: 'Durable Nova', chat_metadata: {} },
        { name: 'Durable Nova', is_user: false, mes: 'Retained answer.', extra: {}, swipes: ['Retained answer.'], swipe_id: 0 },
        { name: 'User', is_user: true, mes: 'Retained question.', extra: {} },
    ], roleplay: { account: vacancy.account, vacancy: vacancy.vacancy, operationKey: randomUUID() } });
    return { group: false, avatar: account.avatar, chat: name };
}

test('the Agent changes icon appears on the server draft while a Companion is still running', async ({ app }) => {
    app.provider.mode.hold = ['note-held'];
    app.provider.mode.reply = body => {
        const content = body.model === 'post-held' ? REVISED : body.model === 'note-held' ? 'A note.' : ANSWER;
        return { choices: [{ message: { content }, finish_reason: 'stop' }] };
    };
    const account = await app.account({ phone: false, activeConnection: true, configureSettings(saved) {
        saved.power_user.message_token_count_enabled = true;
        for (const [id, model] of [['post', 'post-held'], ['note', 'note-held']]) {
            saved.extension_settings.connectionManager.profiles.push({ id, name: `${id} fixture`, api: 'custom', mode: 'cc',
                model, 'api-url': app.provider.url });
        }
        saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, separateRecentChats: false,
            connectionProfile: 'durable', companionConcurrentWithPostGen: true } };
    } });
    const agents = path.join(app.dataRoot, 'default-user', 'InChatAgents');
    await fs.mkdir(agents, { recursive: true });
    await fs.writeFile(path.join(agents, 'post.json'), JSON.stringify({
        id: 'post', name: 'Post Gen', enabled: true, phase: 'post', prompt: 'Revise the reply.', connectionProfile: 'post',
        postProcess: { enabled: false, promptTransformEnabled: true },
    }));
    await fs.writeFile(path.join(agents, 'note.json'), JSON.stringify({
        id: 'note', name: 'Note', enabled: true, category: 'companion', execution: 'companion', prompt: 'Keep a note.', connectionProfile: 'note',
    }));
    const locator = await savedChat(account, 'Agent changes draft');
    const page = await account.open({ workspace: false, readyTimeout: 120000 });
    await page.evaluate(async ({ avatar, chat }) => {
        const context = window.SillyTavern.getContext();
        const core = await import('/script.js');
        await context.getCharacters();
        await core.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        if (core.getCurrentChatId() !== chat) await core.openCharacterChat(chat);
    }, locator);
    await expect(page.locator('#chat .mes').first()).toContainText('Retained answer.');

    const submitted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/workflow/submit') && response.status() !== 409);
    await page.locator('#send_textarea').fill('Write the reply.');
    await startNativeReply(page);
    const { jobId } = await (await submitted).json();
    await expect.poll(() => app.provider.calls.some(call => call.model === 'note-held' && call.completedAt === null), { timeout: 60000 }).toBe(true);

    const draft = page.locator('#neconyan-roleplay-preview[data-roleplay-draft]');
    await expect(draft.locator('.mes_text')).toContainText(REVISED, { timeout: 60000 });
    await expect(draft.locator('.agent-transform-badge')).toBeVisible();
    expect(app.provider.calls.some(call => call.model === 'note-held' && call.completedAt === null)).toBe(true);

    await draft.locator('.agent-transform-badge').click();
    const popup = page.locator('dialog.popup:visible .ica-transform-history');
    await expect(popup).toContainText('Post-Generation Changes');
    await expect(popup.locator('.ica-transform-history-entry')).toHaveCount(1);
    await expect(popup.locator('.ica-undo-btn, .ica-redo-btn')).toHaveCount(0);
    await page.locator('dialog.popup:visible .popup-button-ok').click();
    await expect(popup).toHaveCount(0);

    await app.release();
    await account.settled(jobId);
    const saved = page.locator('#chat .mes[mesid]').last();
    await expect(saved).toContainText(REVISED);
    await saved.locator('.agent-transform-badge').click();
    await expect(page.locator('dialog.popup:visible .ica-transform-history .ica-undo-btn')).toHaveCount(1);
});
