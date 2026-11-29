/* global document, MutationObserver, window */
import { expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { test } from './neconyan-conversation-durable-fixture.js';
import { buildAgentScripts } from '../public/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/build.js';
import { THEMES } from '../public/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/themes/index.js';

const themeKey = 'third-party/Neconyan-Regex-Agent-Themes';
const shard = '**/Neconyan-Regex-Agent-Themes/src/display-proofs/*.json*';
const choice = '[CHOICES]\n1. Keep this raw choice\n2. Talk\n[/CHOICES]';
const choiceLabel = 'Fixture restored captions';
const fieldLabel = 'Fixture restored Memory Shard';

async function selectRoleplay(page, avatar) {
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        const ctx = window.SillyTavern.getContext();
        await ctx.getCharacters();
        await core.selectCharacterById(ctx.characters.findIndex(char => char.avatar === avatar), { switchMenu: false });
    }, avatar);
}

async function injectLabels(page) {
    await page.evaluate(async labels => {
        const { addLocaleData, getCurrentLocale } = await import('/scripts/i18n.js');
        addLocaleData(getCurrentLocale(), labels);
    }, {
        'scoped.regex_display.choose-your-next-action': choiceLabel,
        'scoped.regex_display.story-chronicle': fieldLabel,
    });
}

function disableTheme(saved) {
    saved.extension_settings.disabledExtensions = [...new Set([...(saved.extension_settings.disabledExtensions ?? []), themeKey])];
    saved.power_user.chat_truncation = 2;
}

test('restored frozen Regex captions recover a failed shard load and appear on old rows, swipes and direct insertions', async ({ app }) => {
    const account = await app.account({ configureSettings: disableTheme });
    const bundles = JSON.parse(await readFile(new URL('../public/scripts/extensions/in-chat-agents/templates/regex-bundles.json', import.meta.url), 'utf8'));
    const id = 'tpl-cyoa-choices';
    const scripts = buildAgentScripts(id, bundles[id], THEMES[0]).scripts;
    const seed = await account.open({ workspace: false });
    await selectRoleplay(seed, account.avatar);
    const indices = await seed.evaluate(async ({ scripts, choice }) => {
        const core = await import('/script.js');
        const { buildRegexScriptRefsForAgent } = await import('/scripts/extensions/in-chat-agents/regex-snapshot-store.js');
        const agentId = 'fixture-reverted-agent';
        const frozen = {
            regexScriptRefs: buildRegexScriptRefsForAgent(agentId, scripts),
            nativeRegexScripts: scripts.map(script => ({ agentId, script })),
        };
        const make = (mes, extra = {}) => ({ name: 'Durable Nova', mes, send_date: Date.now(), is_user: false, is_system: false, extra });
        const older = core.chat.length;
        core.chat.push(make(choice, { inChatAgents: { regexScripts: scripts } }));
        core.chat.push(make('Fixture spacer 1'), make('Fixture spacer 2'));
        const newest = core.chat.length;
        core.chat.push(make(choice, { inChatAgents: frozen }));
        const right = core.chat.length;
        core.chat.push({
            ...make('First stored swipe'),
            swipe_id: 0,
            swipes: ['First stored swipe', choice],
            swipe_info: [{ extra: {} }, { extra: { inChatAgents: frozen } }],
        });
        if (!await core.saveChatConditional()) throw new Error('The frozen fixture chat was not saved.');
        return { older, newest, right };
    }, { scripts, choice });
    await seed.close();

    const requests = [];
    await account.context.route(shard, route => {
        requests.push(route.request().url());
        if (requests.length === 1) return route.fulfill({ status: 503 });
        return route.continue();
    });
    const page = await account.open({ workspace: false });
    await injectLabels(page);
    expect(requests).toHaveLength(0);

    const cold = await page.evaluate(async ({ choice, scripts }) => {
        const core = await import('/script.js');
        return core.messageFormatting(choice, 'Durable Nova', false, false, null, {}, false, false, {
            mes: choice, extra: { inChatAgents: { regexScripts: scripts } },
        });
    }, { scripts, choice });
    expect(cold).toContain('Choose your next action');
    expect(cold).not.toContain(choiceLabel);
    expect(requests).toHaveLength(0);

    await selectRoleplay(page, account.avatar);
    const textAt = index => page.locator(`#chat .mes[mesid="${index}"] .mes_text`);
    await expect(textAt(indices.newest)).toContainText('Choose your next action');
    expect(requests).toHaveLength(1);
    await page.evaluate(async () => {
        window.firstFixtureMenus = [];
        new MutationObserver(records => {
            for (const { addedNodes } of records) for (const node of addedNodes) {
                const selector = '[data-rat-key="choices"]';
                const menus = node.matches?.(selector) ? [node] : node.querySelectorAll?.(selector) ?? [];
                for (const menu of menus) window.firstFixtureMenus.push(menu.textContent);
            }
        }).observe(document.querySelector('#chat'), { childList: true, subtree: true });
        await (await import('/script.js')).reloadCurrentChat();
    });
    await expect(textAt(indices.newest)).toContainText(choiceLabel);
    expect(requests).toHaveLength(2);
    await page.evaluate(async () => { await (await import('/script.js')).showMoreMessages(20); });
    await expect(textAt(indices.older)).toContainText(choiceLabel);
    await page.evaluate(async () => { await (await import('/script.js')).swipe_right(null, {}); });
    await expect(textAt(indices.right)).toContainText(choiceLabel);
    expect(requests).toHaveLength(2);
    const direct = await page.evaluate(async index => {
        const ctx = window.SillyTavern.getContext();
        const restored = structuredClone(ctx.chat[index]);
        const last = ctx.chat.length;
        ctx.chat.push(restored);
        ctx.addOneMessage(restored, { scroll: false });
        return { last, raw: restored.mes, first: window.firstFixtureMenus };
    }, indices.newest);
    await expect(textAt(direct.last)).toContainText(choiceLabel);
    await expect(textAt(direct.last)).toContainText('Keep this raw choice');
    expect(direct.raw).toBe(choice);
    expect(direct.first[0]).toContain(choiceLabel);
    expect(requests).toHaveLength(2);
});

test('a cold restored Companion card uses default theme proof before its first visible render', async ({ app }) => {
    const account = await app.account({ configureSettings: disableTheme });
    const source = JSON.parse(await readFile(new URL('../public/scripts/extensions/in-chat-agents/templates/memory-shard-companion.json', import.meta.url), 'utf8'));
    const regexScripts = buildAgentScripts(source.id, source.regexScripts, THEMES[0]).scripts;
    const agent = {
        id: 'fixture-saved-regex-companion', name: 'Fixture saved companion',
        enabled: true, execution: 'companion', category: 'companion', prompt: 'Record a note.',
        companion: { displayMode: 'card', format: 'markdown' }, regexScripts,
    };
    const content = '# MEMORY SHARD: FIXTURE-01\n\n## Current Snapshot\n- Çevre: Keep my value';
    const seed = await account.open({ workspace: false });
    await selectRoleplay(seed, account.avatar);
    const index = await seed.evaluate(async ({ agent, content }) => {
        const core = await import('/script.js');
        await (await import('/scripts/extensions/in-chat-agents/agent-store.js')).saveAgent(agent);
        const index = core.chat.length;
        core.chat.push({
            name: 'Durable Nova', mes: 'Reply for the saved companion.', send_date: Date.now(), is_user: false, is_system: false,
            extra: { inChatAgentCompanionResults: { [agent.id]: { content, format: 'markdown', status: 'done' } } },
        });
        if (!await core.saveChatConditional()) throw new Error('The companion fixture chat was not saved.');
        return index;
    }, { agent, content });
    await seed.close();
    const requested = [];
    await account.context.route(shard, route => {
        requested.push(route.request().url());
        return route.continue();
    });
    const page = await account.open({ workspace: false });
    await injectLabels(page);
    expect(requested.filter(url => url.includes('memory-shard-hero.json?'))).toHaveLength(1);
    await selectRoleplay(page, account.avatar);
    const card = page.locator(`#chat .mes[mesid="${index}"] .ica--companion-card`);
    await expect(card).toHaveCount(1);
    if (!await card.locator('.ica--companion-body').isVisible()) await card.locator('summary').click();
    await expect(card.locator('.ica--companion-body')).toContainText(fieldLabel);
    await expect(card.locator('[class$="-kv-k"]')).toHaveText('Çevre');
    const saved = await page.evaluate(async ({ index, agentId }) => {
        const core = await import('/script.js');
        const { getAgentById } = await import('/scripts/extensions/in-chat-agents/agent-store.js');
        return { content: core.chat[index].extra.inChatAgentCompanionResults[agentId].content,
            scripts: getAgentById(agentId).regexScripts.map(item => [item.id, item.findRegex, item.replaceString]) };
    }, { index, agentId: agent.id });
    expect(saved).toEqual({ content, scripts: regexScripts.map(item => [item.id, item.findRegex, item.replaceString]) });
});

test('group history loads a default theme shard and leaves a CSS-only edit with the original marker raw', async ({ app }) => {
    const account = await app.account({ configureSettings: disableTheme });
    const probe = await account.context.request.post('/api/chats/get', {
        headers: account.headers, data: { avatar_url: account.avatar, file_name: 'Group proof fixture', allow_create: true },
    });
    const roleplay = JSON.parse(probe.headers()['x-neconyan-roleplay']).account;
    const group = await account.post('/api/groups/create', { name: 'Frozen theme fixture', members: [account.avatar],
        activation_strategy: 1, roleplay: { account: roleplay, operationKey: randomUUID() } });
    const bundles = JSON.parse(await readFile(new URL('../public/scripts/extensions/in-chat-agents/templates/regex-bundles.json', import.meta.url), 'utf8'));
    const id = 'tpl-cyoa-choices';
    const scripts = buildAgentScripts(id, bundles[id], THEMES[0]).scripts;
    const edited = scripts.map(script => script.replaceString.includes('Choose your next action')
        ? { ...script, replaceString: script.replaceString.replace('color:', 'outline:none;color:') } : script);
    const openGroup = page => page.evaluate(async groupId =>
        (await import('/scripts/group-chats.js')).openGroupById(groupId), group.id);
    const seed = await account.open({ workspace: false });
    await openGroup(seed);
    const indices = await seed.evaluate(async ({ scripts, edited, choice }) => {
        const core = await import('/script.js');
        const { saveGroupChat, selected_group, waitForQueuedGroupChatSaves } = await import('/scripts/group-chats.js');
        await waitForQueuedGroupChatSaves();
        const index = core.chat.length;
        for (const regexScripts of [scripts, edited]) core.chat.push({
            name: 'Durable Nova', mes: choice, send_date: Date.now(), is_user: false, is_system: false,
            extra: { inChatAgents: { regexScripts } },
        });
        await saveGroupChat(selected_group, false);
        return [index, index + 1];
    }, { scripts, edited, choice });
    await seed.close();
    const requests = [];
    await account.context.route(shard, route => { requests.push(route.request().url()); return route.continue(); });
    const page = await account.open({ workspace: false });
    await injectLabels(page);
    await openGroup(page);
    await expect(page.locator(`#chat .mes[mesid="${indices[0]}"] .mes_text`)).toContainText(choiceLabel);
    const custom = page.locator(`#chat .mes[mesid="${indices[1]}"] .mes_text`);
    await expect(custom).toContainText('Choose your next action');
    await expect(custom).not.toContainText(choiceLabel);
    expect(requests).toHaveLength(1);
});
