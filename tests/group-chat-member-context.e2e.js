import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { groupAccount, openSceneGroup, readSceneChat, textReply } from './group-chat-fixture.js';

test.setTimeout(240000);

const MEMBERS = [['Scene Kit', 'brass', 'oil'], ['Scene Mira', 'silver', 'ink'], ['Scene Nova', 'violet', 'salt'], ['Scene Oak', 'copper', 'moss']];
const note = (name, key) => `${name} keeps the ${key} key.`;
const lore = (name, word) => `${name} lore smells of ${word}.`;
const promptText = call => call.messages.map(message => message.content).join('\n');
const settled = page => expect.poll(() => page.evaluate(async () => (await import('/scripts/group-chats.js')).is_group_generating), { timeout: 30000 }).toBe(false);
const changeScene = (page, patch) => page.evaluate(async value => (await import('/scripts/group-chat-scene-ui.js')).changeGroupScene(value), patch);

async function createContextGroup(account) {
    const members = [];
    for (const [name, key, word] of MEMBERS) {
        const world = `${name} lore`;
        await account.post('/api/worldinfo/edit', { name: world, data: { entries: { 0: {
            uid: 0, key: [], keysecondary: [], comment: world, content: lore(name, word), constant: true, selective: false, order: 100, position: 0, disable: false,
        } } } });
        const response = await account.context.request.post('/api/characters/create', { headers: account.headers, data: {
            ch_name: name, description: `${name} is here.`, first_mes: `Hello from ${name}.`, world,
            depth_prompt_prompt: '{{char}} keeps the ' + key + ' key.', depth_prompt_depth: 1, depth_prompt_role: 'system',
        } });
        expect(response.ok()).toBe(true);
        members.push(await response.text());
    }
    const probe = await account.context.request.post('/api/chats/get', { headers: account.headers,
        data: { avatar_url: account.avatar, file_name: 'Context probe', allow_create: true } });
    const stamp = JSON.parse(probe.headers()['x-neconyan-roleplay']).account;
    return account.post('/api/groups/create', { name: 'Context group', members, activation_strategy: 2, disabled_members: [members[3]],
        roleplay: { account: stamp, operationKey: randomUUID() } });
}

const ownNote = name => `${name} wrote this in their own chat.`;

// Each member keeps a Character Author's Note from their solo chats.
const saveOwnNotes = (page, avatars) => page.evaluate(async entries => {
    const { extension_settings } = await import('/scripts/extensions.js');
    extension_settings.note.chara = entries.map(([avatar, prompt]) => ({
        name: `individual:${avatar.replace(/\.[^/.]+$/, '')}`, useChara: true, prompt, position: 1,
    }));
    await (await import('/script.js')).saveSettings();
}, avatars.map((avatar, index) => [avatar, ownNote(MEMBERS[index][0])]));

function expectMembers(prompt, present, absent) {
    for (const [name, key, word] of present) {
        expect(prompt).toContain(note(name, key));
        expect(prompt).toContain(lore(name, word));
        expect(prompt).toContain(ownNote(name));
    }
    for (const [name, key, word] of absent) {
        expect(prompt).not.toContain(note(name, key));
        expect(prompt).not.toContain(lore(name, word));
        expect(prompt).not.toContain(ownNote(name));
    }
}

test('each present, unmuted member brings their notes and lorebook to browser and server group turns', async ({ app }) => {
    const [kit, mira, nova, oak] = MEMBERS;
    const account = await groupAccount(app);
    const group = await createContextGroup(account);
    const page = await account.open({ workspace: false });
    await openSceneGroup(page, group);
    await saveOwnNotes(page, group.members);

    // Browser turn: Nova is away and Oak is muted, so only Kit and Mira bring their notes and books.
    await changeScene(page, { away: [group.members[2]] });
    app.provider.mode.reply = () => textReply('Kit checks the workbench.');
    await page.locator('#group_scene_open').click();
    await page.locator('.group_speaker_avatar').filter({ hasText: 'Scene Kit' }).click();
    await page.locator('#group_speaker_now').click();
    await expect.poll(async () => (await readSceneChat(page)).at(-1)?.mes, { timeout: 30000 }).toBe('Kit checks the workbench.');
    await settled(page);
    expect(app.provider.calls).toHaveLength(1);
    expectMembers(promptText(app.provider.calls[0]), [kit, mira], [nova, oak]);

    // Server turn: Nova is back, and each note still names its own member.
    await changeScene(page, { away: [] });
    app.provider.mode.reply = () => textReply('Mira files the ledger.');
    const submitted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/group/submit') && response.status() === 202);
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        void core.Generate('normal', { force_chid: core.characters.findIndex(character => character.avatar === avatar), skipNativeRoleplay: false });
    }, group.members[1]);
    await submitted;
    await expect.poll(async () => (await readSceneChat(page)).at(-1)?.mes, { timeout: 30000 }).toBe('Mira files the ledger.');
    await settled(page);
    expect(app.provider.calls).toHaveLength(2);
    expectMembers(promptText(app.provider.calls[1]), [mira, kit, nova], [oak]);
});
