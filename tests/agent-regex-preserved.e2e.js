/* global document */
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test, MODEL } from './neconyan-conversation-durable-fixture.js';
import { startNativeReply } from './native-roleplay-helpers.js';

test.setTimeout(240000);
const MAIN = 'Main wrote RAWWORD, ONCE and SHOWWORD here.';
const AGENT = 'Agent wrote RAWWORD, ONCE and SHOWWORD here.';
const rule = (id, findRegex, replaceString, markdownOnly = false) => ({
    id, scriptName: id, findRegex, replaceString, placement: [2], disabled: false, markdownOnly, promptOnly: false,
    trimStrings: [], substituteRegex: 0, runOnEdit: false, minDepth: null, maxDepth: null,
});
// The second rule matches its own result, so a second pass would show up as extra words.
const rules = [rule('alter-chat', '/RAWWORD/g', 'CHANGED'), rule('not-repeatable', '/ONCE/g', 'ONCE ONCE'),
    rule('display-only', '/SHOWWORD/g', '**displayed**', true)];
const saved = author => `${author} wrote CHANGED, ONCE ONCE and SHOWWORD here.`;
const shown = author => `${author} wrote CHANGED, ONCE ONCE and displayed here.`;
const interceptor = { id: 'interceptor', name: 'Post-main interceptor', enabled: true, phase: 'pre',
    prompt: 'Revise the reply.', connectionProfile: 'interceptor',
    preProcess: { mode: 'intercept', interceptTiming: 'post-main-generation', applyMode: 'replace' } };

for (const withAgent of [false, true]) {
    test(`regex rules run once on the final reply ${withAgent ? 'after' : 'without'} a post-main intercept Agent`, async ({ app }) => {
        const { page, received } = await setup(app, { agents: withAgent ? [interceptor] : [] });
        const author = withAgent ? 'Agent' : 'Main';
        for (const route of ['browser-streaming', 'browser-whole', 'server']) {
            await test.step(route, async () => {
                received.length = 0;
                const count = await prepareRoute(app, page, route);
                if (route === 'server') await startNativeReply(page);
                else await page.evaluate(async () => { await (await import('/script.js')).Generate('normal'); });
                await expectReply(page, count, author);
                expect(received).toHaveLength(withAgent ? 1 : 0);
                if (withAgent) expect(received[0]).toContain(MAIN);
            });
        }
    });
}

test('regex rules run once whether a reviewed intercept continues or is skipped', async ({ app }) => {
    const { page, received } = await setup(app, { agents: [interceptor], review: true });
    for (const route of ['browser-streaming', 'browser-whole']) {
        for (const [button, author] of [['Continue intercept', 'Agent'], ['Skip intercept', 'Main']]) {
            await test.step(`${route}: ${button}`, async () => {
                received.length = 0;
                const count = await prepareRoute(app, page, route);
                await page.evaluate(async () => { void (await import('/script.js')).Generate('normal'); });
                await page.locator('dialog.popup[open]').getByText(button, { exact: true }).click();
                await expectReply(page, count, author);
                expect(received).toHaveLength(author === 'Agent' ? 1 : 0);
            });
        }
    }
});

async function setup(app, { agents, review = false }) {
    const received = [];
    app.provider.mode.reply = body => {
        if (body.model !== MODEL) received.push(body.messages.map(message => message.content).join('\n'));
        return { choices: [{ message: { role: 'assistant', content: body.model === MODEL ? MAIN : AGENT }, finish_reason: 'stop' }] };
    };
    const account = await app.account({ activeConnection: true, configureSettings(settings) {
        settings.extension_settings.regex = [...(settings.extension_settings.regex ?? []), ...rules];
        settings.extension_settings.connectionManager.profiles.push({ id: 'interceptor', name: 'Interceptor fixture', api: 'custom',
            mode: 'cc', model: 'interceptor-model', 'api-url': app.provider.url });
        settings.extension_settings.inChatAgents = { globalSettings: { enabled: true, separateRecentChats: false,
            connectionProfile: 'interceptor', postMainInterceptShowMessageFirst: review, trackerCompanionAutoLoopVersion: 4,
            appendAgentsExecutionMode: 'sequential', companionExecutionMode: 'parallel' } };
    } });
    const directory = path.join(app.dataRoot, 'default-user', 'InChatAgents');
    await fs.mkdir(directory, { recursive: true });
    for (const agent of agents) await fs.writeFile(path.join(directory, `${agent.id}.json`), JSON.stringify(agent));
    const page = await account.open({ workspace: false });
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, account.avatar);
    return { page, received };
}

async function prepareRoute(app, page, route) {
    const streaming = route === 'browser-streaming';
    app.provider.mode.streamEvents = streaming ? [
        { choices: [{ index: 0, delta: { content: MAIN } }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    ] : undefined;
    const count = await page.evaluate(async value => {
        const { oai_settings } = await import('/scripts/openai.js');
        oai_settings.stream_openai = value;
        const core = await import('/script.js');
        if (!await core.saveSettings(0, { returnResult: true })) throw new Error('The settings were not saved');
        return core.chat.length;
    }, streaming);
    await page.locator('#send_textarea').fill(`Question for ${route}.`);
    return count;
}

async function expectReply(page, count, author) {
    await expect.poll(() => page.evaluate(async () => {
        const { chat } = await import('/script.js');
        return [chat.length, chat.at(-1).is_user, chat.at(-1).mes, Boolean(document.body.dataset.generating)];
    }), { timeout: 90000 }).toEqual([count + 2, false, saved(author), false]);
    await expect(page.locator('#chat .mes').last().locator('.mes_text')).toHaveText(shown(author));
}
