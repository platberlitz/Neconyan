/* global document, window */
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { acknowledgeActiveSettings, test, MODEL } from './neconyan-conversation-durable-fixture.js';
import { createMewmoryProvider } from './mewmory-provider.js';

test.setTimeout(240000);

const KINDS = [
    { label: 'Chat Completion', textProfile: false, route: '/api/backends/chat-completions/generate',
        sentTo: body => [body.custom_url, body.model], expectSent: (chat, member) => [[chat, MODEL], [member, 'member-model']],
        profile: url => ({ id: 'member', name: 'Member line', mode: 'cc', api: 'custom', model: 'member-model', 'api-url': url }) },
    { label: 'Text Completion', textProfile: true, route: '/api/backends/text-completions/generate',
        sentTo: body => body.api_server, expectSent: (chat, member) => [chat, member],
        profile: url => ({ id: 'member', name: 'Member line', mode: 'tc', api: 'llamacpp', 'api-url': url }) },
];

/** A second provider stands in for the member's own server, so every request shows where it went. */
const memberServer = async () => {
    const server = await createMewmoryProvider();
    server.mode.reply = { choices: [{ message: { role: 'assistant', content: 'Kit answers from the member line.' }, text: 'Kit answers from the member line.' }], content: 'Kit answers from the member line.' };
    return server;
};

const groupAccount = (app, kind, member, { server = false } = {}) => app.account({ activeConnection: true, textProfile: kind.textProfile, configureSettings(saved) {
    saved.power_user.auto_swipe = false;
    saved.power_user.auto_continue = { enabled: false };
    saved.power_user.reply_generation_location = server ? 'server' : 'browser';
    // The fixture provider has no tokenizer route, so count tokens locally as the other text Roleplay tests do.
    saved.power_user.tokenizer = 1;
    saved.extension_settings.connectionManager.profiles.push(kind.profile(member.url));
} });

const createGroup = async (account, extra) => {
    const created = await account.context.request.post('/api/characters/create', { headers: account.headers,
        data: { ch_name: 'Durable Kit', description: 'Kit is a cheerful mechanic.', first_mes: 'Hello from Kit.' } });
    expect(created.ok()).toBe(true);
    const kit = await created.text();
    const probe = await account.context.request.post('/api/chats/get', { headers: account.headers,
        data: { avatar_url: account.avatar, file_name: 'Profile probe', allow_create: true } });
    const stamp = JSON.parse(probe.headers()['x-neconyan-roleplay']).account;
    const group = await account.post('/api/groups/create', { name: 'Two lines', members: [account.avatar, kit],
        activation_strategy: 1, ...extra(kit), roleplay: { account: stamp, operationKey: randomUUID() } });
    return { group, kit };
};

const savedGroup = async (account, id) => (await account.post('/api/groups/all')).find(item => item.id === id);

const openGroup = async (page, group) => {
    await page.evaluate(async id => { await (await import('/scripts/group-chats.js')).openGroupById(id); }, group.id);
    await acknowledgeActiveSettings(page);
    await expect.poll(() => page.evaluate(async () => (await import('/script.js')).flushPendingChatSaves({ silent: true })), { timeout: 15000 }).toBe(true);
};

const openCast = async (page, group) => {
    await page.getByRole('button', { name: 'Characters', exact: true }).click();
    await page.getByRole('tab', { name: 'Groups', exact: true }).click();
    await page.evaluate(async id => { (await import('/scripts/group-chats.js')).select_group_chats(id, false); }, group.id);
    const row = page.locator('#rm_group_members .sb-cast-row').filter({ hasText: 'Durable Kit' });
    await row.locator('.sb-cast-chevron').click();
    await expect(row.locator('.sb-cast-details')).toBeVisible();
    return row;
};

const replies = page => page.evaluate(async () => (await import('/script.js')).chat
    .filter(message => !message.is_user && !message.is_system).slice(-2).map(message => message.name));

/** The browser's own generation requests, so a member's request is checked where it leaves the page. */
const watchGenerations = (page, route) => {
    const sent = [];
    page.on('request', request => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === route) sent.push(request.postDataJSON());
    });
    return sent;
};

for (const kind of KINDS) {
    test(`${kind.label}: a member picked a saved profile in the cast and their browser replies go through it`, async ({ app }) => {
        const member = await memberServer();
        try {
            const account = await groupAccount(app, kind, member);
            const { group, kit } = await createGroup(account, kit => ({ member_models: { [kit]: 'typed-model' } }));
            const page = await account.open({ workspace: false });
            await openGroup(page, group);

            const row = await openCast(page, group);
            const select = row.locator('.group_member_connection_select');
            // A model typed before profiles existed is still shown as it was saved.
            await expect(select.locator('option:checked')).toHaveText('Typed model: typed-model');
            await expect(row.locator('.sb-cast-connection-hint')).toHaveText('This member uses this model on the chat\'s connection. Pick a profile to replace it.');
            // Both saved profiles share the chat's kind, so only that group is listed.
            await expect(select.locator('optgroup')).toHaveCount(1);
            await expect(select.locator('optgroup')).toHaveAttribute('label', `${kind.label} profiles`);
            await expect(select.locator('optgroup option')).toHaveText(['Durable fixture', 'Member line']);
            await select.selectOption('profile:member');
            await expect.poll(async () => {
                const saved = await savedGroup(account, group.id);
                return { profiles: saved.member_profiles, models: saved.member_models };
            }, { timeout: 15000 }).toEqual({ profiles: { [kit]: 'member' }, models: {} });
            await expect(row.locator('.sb-cast-meta-line')).toContainText('Member line');
            await expect(row.locator('.sb-cast-connection-hint')).toHaveText('This member\'s replies use this profile\'s API, model and key. The prompt follows the chat.');
            await page.locator('#sb_character_editor_exit').click();

            const sent = watchGenerations(page, kind.route);
            const chatCalls = app.provider.calls.length;
            await page.locator('#send_textarea').fill('Everyone, who fixed the lift?');
            await page.locator('#send_but').click();
            await expect.poll(() => replies(page), { timeout: 60000 }).toEqual(['Durable Nova', 'Durable Kit']);

            expect(sent).toHaveLength(2);
            expect(sent.map(kind.sentTo)).toEqual(kind.expectSent(app.provider.url, member.url));
            // Kit's request reached only the member's server, with the chat's prompt asking for Kit.
            expect(app.provider.calls.length - chatCalls).toBe(1);
            expect(member.calls).toHaveLength(1);
            expect(JSON.stringify(member.calls[0].messages ?? member.calls[0].prompt)).toContain('Durable Kit');
            // The chat's own connection comes back once the member's turn has finished.
            await expect.poll(() => page.evaluate(async text => {
                const { oai_settings } = await import('/scripts/openai.js');
                const { textgenerationwebui_settings: textgen } = await import('/scripts/textgen-settings.js');
                return text ? [textgen.server_urls?.llamacpp, textgen.api_server] : [oai_settings.custom_url, oai_settings.custom_model];
            }, kind.textProfile), { timeout: 15000 }).toEqual(kind.textProfile ? [app.provider.url, app.provider.url] : [app.provider.url, MODEL]);
        }
        finally { await new Promise(resolve => member.server.close(resolve)); }
    });

    test(`${kind.label}: server group turns send a member's reply through their profile`, async ({ app }) => {
        const member = await memberServer();
        try {
            const account = await groupAccount(app, kind, member, { server: true });
            const { group } = await createGroup(account, kit => ({ member_profiles: { [kit]: 'member' } }));
            const page = await account.open({ workspace: false });
            await openGroup(page, group);
            const sent = watchGenerations(page, kind.route);
            const chatCalls = app.provider.calls.length;
            await page.locator('#send_textarea').fill('Everyone, who fixed the lift?');
            await page.locator('#send_but').click();
            await expect.poll(() => replies(page), { timeout: 60000 }).toEqual(['Durable Nova', 'Durable Kit']);
            expect(sent).toHaveLength(0);
            expect(app.provider.calls.length - chatCalls).toBe(1);
            expect(member.calls).toHaveLength(1);
            expect(JSON.stringify(member.calls[0].messages ?? member.calls[0].prompt)).toContain('Durable Kit');
        }
        finally { await new Promise(resolve => member.server.close(resolve)); }
    });
}

test('a deleted member profile shows a red hint and stops that member instead of using the chat connection', async ({ app }) => {
    const member = await memberServer();
    try {
        const account = await groupAccount(app, KINDS[0], member);
        const { group } = await createGroup(account, kit => ({ member_profiles: { [kit]: 'gone' } }));
        const page = await account.open({ workspace: false });
        await openGroup(page, group);
        const row = await openCast(page, group);
        await expect(row.locator('.group_member_connection_select option:checked')).toHaveText('Missing profile');
        const hint = row.locator('.sb-cast-connection-hint');
        await expect(hint).toHaveClass(/is-blocked/);
        await expect(hint).toHaveText('This profile no longer exists, so this member\'s turns stop with an error. Pick another profile or the chat\'s connection.');
        await expect(row.locator('.group_member_connection_select')).toHaveAttribute('aria-invalid', 'true');
        await page.locator('#sb_character_editor_exit').click();

        await page.evaluate(() => {
            window.__toasts = [];
            new window.MutationObserver(records => {
                for (const node of records.flatMap(record => [...record.addedNodes])) {
                    if (node instanceof window.Element && node.matches('.toast')) window.__toasts.push(node.textContent);
                }
            }).observe(document.body, { childList: true, subtree: true });
        });
        await page.locator('#send_textarea').fill('Everyone, who fixed the lift?');
        await page.locator('#send_but').click();
        await expect.poll(() => page.evaluate(() => window.__toasts.join('\n')), { timeout: 30000 })
            .toContain('Durable Kit\'s connection profile is unavailable: The saved connection profile no longer exists.');
        await expect.poll(() => replies(page), { timeout: 30000 }).toContain('Durable Nova');
        expect(await replies(page)).not.toContain('Durable Kit');
        expect(member.calls).toHaveLength(0);
    }
    finally { await new Promise(resolve => member.server.close(resolve)); }
});
