/* global window, localStorage */
import { Buffer } from 'node:buffer';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

const CHOOSER = '#chat_import_file';
const sent = { send_date: 'June 3, 2025 9:14pm' };
const user = mes => ({ name: 'Sam', is_user: true, is_system: false, ...sent, mes, extra: { isSmallSys: false }, force_avatar: 'User Avatars/user-default.png' });
const reply = (name, avatar, mes, index) => ({
    name, is_user: false, is_system: false, ...sent, mes, original_avatar: avatar,
    force_avatar: `/thumbnail?type=avatar&file=${encodeURIComponent(avatar)}`,
    extra: { api: 'openai', model: 'gpt-4o', gen_id: 1748956440000 + index },
    swipe_id: 0, swipes: [mes, `${mes} (another take)`],
    swipe_info: [{ send_date: sent.send_date, extra: {} }, { send_date: sent.send_date, extra: {} }],
});
// What SillyTavern saves for /sendas, and for a generated picture that is set to be visible.
const sentAs = (name, mes, more = {}) => ({ name, is_user: false, is_system: false, ...sent, mes,
    extra: { bias: null, gen_id: 1748956450000, isSmallSys: false, api: 'manual', model: 'slash command' }, ...more });
const picture = mes => ({ name: 'SillyTavern System', is_user: false, is_system: false, ...sent, mes,
    extra: { media: [{ url: '/img/five.png', type: 'image', title: mes, source: 'generated' }], media_display: 'gallery', media_index: 0, inline_image: false } });
const narrator = mes => ({ name: 'System', is_user: false, is_system: false, ...sent, mes, extra: { type: 'narrator' }, force_avatar: 'img/five.png' });
// The header and message fields SillyTavern and SillyBunny write for group chats.
const header = { chat_metadata: { integrity: '5f0c0a52-9c0e-4f5b-9a55-5d1f6ad3b0aa', note_prompt: '', note_interval: 1, timedWorldInfo: { sticky: {}, cooldown: {} } },
    user_name: 'unused', character_name: 'unused' };
const file = (name, rows) => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(rows.map(row => JSON.stringify(row)).join('\n')) });

const twoSpeakers = (nova, mira) => [
    reply('Mira', mira, '*Mira shakes the rain off her coat.* Is the kettle on?', 0),
    reply('Durable Nova', nova, '“Always,” Nova says, sliding a mug over.', 1),
    user('I take the chair by the window.'),
    narrator('Thunder rolls over the harbour.'),
    reply('Durable Nova', nova, 'That one was close.', 2),
];
const oldTom = index => reply('Old Tom', 'Old Tom.png', 'Close? I have seen *closer*, lad.', index);

async function setup(app, phone = false) {
    const account = await app.account({ phone });
    const created = await account.context.request.post('/api/characters/create', { headers: account.headers,
        data: { ch_name: 'Mira', description: 'A sailor.', first_mes: 'Ahoy.' } });
    expect(created.ok()).toBe(true);
    const mira = await created.text();
    const page = await account.open({ workspace: false });
    await openCharacter(page, account.avatar);
    return { account, mira, page };
}

async function openCharacter(page, avatar) {
    await page.evaluate(async avatar => {
        const context = window.SillyTavern.getContext();
        await context.getCharacters();
        await (await import('/script.js')).selectCharacterById(context.characters.findIndex(item => item.avatar === avatar), { switchMenu: false });
    }, avatar);
}

async function choose(page, files) {
    await page.locator(CHOOSER).setInputFiles(files);
    await expect(page.locator(CHOOSER)).toHaveValue('');
}

const allGroups = account => account.post('/api/groups/all');
const openChat = page => page.evaluate(() => {
    const context = window.SillyTavern.getContext();
    return { groupId: context.groupId ?? null, messages: context.chat.map(message => message.mes) };
});
const pendingKeys = page => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('neconyan.pending.chat-import.')).length);

for (const phone of [false, true]) {
    test(`a SillyTavern group chat opens as a group chat on ${phone ? 'a phone' : 'desktop'}`, async ({ app }) => {
        test.setTimeout(180000);
        const { account, mira, page } = await setup(app, phone);
        const rows = [...twoSpeakers(account.avatar, mira), oldTom(3)];
        await choose(page, file('Harbour - 2025-06-03@21h14m.jsonl', [header, ...rows]));

        const groups = await allGroups(account);
        expect(groups).toHaveLength(1);
        expect(groups[0].members).toEqual([mira, account.avatar]);
        expect(groups[0].chats).toHaveLength(1);
        await expect.poll(() => openChat(page)).toEqual({ groupId: groups[0].id, messages: rows.map(row => row.mes) });
        await expect(page.locator('#chat .mes')).toHaveCount(rows.length);
        await expect(page.locator('#chat .mes .ch_name .name_text')).toHaveText(['Mira', 'Durable Nova', 'Sam', 'System', 'Durable Nova', 'Old Tom']);
        await expect(page.locator('#toast-container')).toContainText('Old Tom');
        await expect(page.locator('#shadow_select_chat_popup')).toBeHidden();
        expect(await pendingKeys(page)).toBe(0);

        await page.reload();
        await page.waitForFunction(() => window.durableFixtureAppReady === true);
        expect((await allGroups(account))[0].chat_id).toBe(groups[0].chats[0]);
        expect(app.provider.calls).toHaveLength(0);
    });
}

test('group and ordinary files chosen together each go to the right place', async ({ app }) => {
    test.setTimeout(180000);
    const { account, mira, page } = await setup(app);
    const solo = [{ user_name: 'Sam', character_name: 'Durable Nova', chat_metadata: {} }, user('Just us.'),
        { name: 'Durable Nova', is_user: false, mes: 'Just us.', extra: {} }, sentAs('Mira', 'And one /sendas line.', { original_avatar: mira })];
    const headerless = [oldTom(0), user('Who let you in?')];
    await choose(page, [file('First.jsonl', [header, ...twoSpeakers(account.avatar, mira)]), file('Solo.jsonl', solo), file('No header.jsonl', headerless)]);

    const groups = (await allGroups(account)).sort((a, b) => Number(a.id) - Number(b.id));
    expect(groups.map(group => group.members)).toEqual([[mira, account.avatar], [account.avatar]]);
    expect(groups.map(group => group.chats.length)).toEqual([1, 1]);
    await expect.poll(() => openChat(page)).toEqual({ groupId: groups[1].id, messages: headerless.map(row => row.mes) });
    const soloChats = await account.post('/api/characters/chats', { avatar_url: account.avatar });
    expect(JSON.stringify(soloChats)).toContain('And one /sendas line.');
});

for (const [label, post] of [
    ['a /sendas line from a name with no card', sentAs('Harbourmaster', 'Closed until morning!')],
    ['a visible picture', picture('A lantern-lit harbour in the rain')],
]) {
    test(`a group chat holding ${label} still opens as a group chat`, async ({ app }) => {
        test.setTimeout(180000);
        const { account, mira, page } = await setup(app);
        const rows = [...twoSpeakers(account.avatar, mira), post];
        await choose(page, file('Harbour extras.jsonl', [header, ...rows]));

        const groups = await allGroups(account);
        expect(groups).toHaveLength(1);
        expect(groups[0].members).toEqual([mira, account.avatar]);
        await expect.poll(() => openChat(page)).toEqual({ groupId: groups[0].id, messages: rows.map(row => row.mes) });
        await expect(page.locator('#chat .mes').last().locator('.ch_name .name_text')).toHaveText(post.name);
    });
}

test('a lost answer, a reload and a second try still make one group with one chat', async ({ app }) => {
    test.setTimeout(240000);
    const { account, mira, page } = await setup(app);
    const upload = file('Lost answer.jsonl', [header, ...twoSpeakers(account.avatar, mira)]);
    const route = '**/api/chats/group/import';
    await page.route(route, async item => { await item.fetch(); await item.abort('failed'); });
    await choose(page, upload);
    await expect(page.locator('#toast-container')).toContainText('Choose the same file again');
    expect(await allGroups(account)).toHaveLength(1);
    await page.close();

    const again = await account.open({ workspace: false });
    await openCharacter(again, mira);
    await choose(again, upload);
    const groups = await allGroups(account);
    expect(groups).toHaveLength(1);
    expect(groups[0].chats).toHaveLength(1);
    await expect.poll(async () => (await openChat(again)).groupId).toBe(groups[0].id);
    expect(await pendingKeys(again)).toBe(0);
});

test('a refused import leaves no empty group behind', async ({ app }) => {
    test.setTimeout(180000);
    const { account, mira, page } = await setup(app);
    await page.route('**/api/chats/group/import', item => item.fulfill({ status: 400,
        headers: { 'X-Neconyan-Import-Unaccepted': '1' }, json: { error: true } }));
    await choose(page, file('Refused.jsonl', [header, ...twoSpeakers(account.avatar, mira)]));
    await expect(page.locator('#toast-container')).toContainText('could not be imported');
    expect(await allGroups(account)).toEqual([]);
    expect((await openChat(page)).groupId).toBeNull();
    expect(await pendingKeys(page)).toBe(0);
});

test('with a group already open, the chat joins that group as before', async ({ app }) => {
    test.setTimeout(180000);
    const { account, mira, page } = await setup(app);
    const upload = file('Joins.jsonl', [header, ...twoSpeakers(account.avatar, mira)]);
    await account.post('/api/groups/create', { name: 'Harbour', members: [account.avatar, mira], chat_id: '', chats: [] });
    await page.evaluate(async () => {
        await window.SillyTavern.getContext().getCharacters();
        const group = window.SillyTavern.getContext().groups[0];
        await (await import('/scripts/group-chats.js')).openGroupById(group.id, { switchMenu: false });
    });
    const before = await allGroups(account);
    await choose(page, upload);
    const after = await allGroups(account);
    expect(after).toHaveLength(1);
    expect(after[0].chats).toHaveLength(before[0].chats.length + 1);
});
