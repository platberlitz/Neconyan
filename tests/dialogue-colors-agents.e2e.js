/* global document, MutationObserver, window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

// eslint-disable-next-line playwright/no-skipped-test -- This fixture must use an explicitly disposable server.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(180000);

const extension = '/scripts/extensions/third-party/sillytavern-character-colors/src';
const NOVA = '#d96a9e';
const REPLY = `<font color="${NOVA}">"The kettle is on."</font> Nova grinned. "Sit down, I will bring the cups."`;
const POLISHED = 'POLISHED-BY-AGENT';
const SCENE = '[SCENE]Courtyard[/SCENE]';

// A Roleplay chat with Dialogue Colors on, one post-reply Agent that marks the reply it rewrites and one that
// tracks the scene in the chat metadata. `hold` names the request ('main' or 'agent') the provider keeps waiting
// until the test releases it.
async function openChat(app, { location, stream = false, hold = null }) {
    let release = () => {};
    const held = new Promise(resolve => { release = resolve; });
    let reached = () => {};
    const waiting = new Promise(resolve => { reached = resolve; });
    app.provider.mode.reply = async body => {
        const agent = body.model === 'polish-model';
        if (hold === (agent ? 'agent' : 'main')) {
            reached();
            await held;
        }
        const tracker = agent && JSON.stringify(body.messages).includes('Scene Tracker');
        const content = tracker ? SCENE : agent ? REPLY.replace('Nova grinned.', `Nova grinned. ${POLISHED}`) : REPLY;
        return { choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] };
    };
    if (stream) app.provider.mode.streamEvents = [{ choices: [{ delta: { content: REPLY } }] }];
    const account = await app.account({ activeConnection: true, configureSettings(saved) {
        saved.power_user.reply_generation_location = location;
        saved.oai_settings = { ...saved.oai_settings, stream_openai: stream };
        saved.extension_settings.connectionManager.profiles.push({ id: 'polish', name: 'polish fixture', api: 'custom', mode: 'cc', model: 'polish-model', 'api-url': app.provider.url });
        saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, separateRecentChats: false, trackerCompanionAutoLoopVersion: 4, connectionProfile: 'polish' } };
    } });
    const directory = path.join(app.dataRoot, 'default-user', 'InChatAgents');
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, 'polish.json'), JSON.stringify({
        id: 'polish', name: 'Prose Polish', enabled: true, phase: 'post', order: 0, prompt: 'Prose Polish: revise the reply.', connectionProfile: 'polish',
        postProcess: { enabled: false, promptTransformEnabled: true, promptTransformMode: 'rewrite' },
    }));
    await fs.writeFile(path.join(directory, 'tracker.json'), JSON.stringify({
        id: 'tracker', name: 'Scene Tracker', enabled: true, phase: 'post', order: 1, prompt: 'Scene Tracker: name the scene.', connectionProfile: 'polish',
        sourceTemplateId: 'tpl-scene-tracker',
        postProcess: { enabled: true, type: 'extract', extractVariable: 'scene', extractPattern: '\\[SCENE\\][\\s\\S]*?\\[/SCENE\\]',
            promptTransformEnabled: true, promptTransformMode: 'append', promptTransformMaxTokens: 64 },
    }));
    const page = await account.open({ workspace: false });
    await page.evaluate(async ({ avatar, extension, NOVA }) => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        const state = await import(`${extension}/state.js`);
        await state.runtimeState.ready;
        const { buildCharacterEntry } = await import(`${extension}/palettes.js`);
        Object.assign(state.settings, { enabled: true, coloringEngine: 'llm', completePartialColorize: true, autoColorize: false, llmAttributionCheck: false, disableToasts: true });
        (await import(`${extension}/main.js`)).syncAutomaticRuntime();
        const { key, entry } = buildCharacterEntry('Durable Nova', { color: NOVA, origin: 'manual' });
        state.setCharacterColors({ [key]: entry });
        await (await import(`${extension}/storage.js`)).saveData();
    }, { avatar: account.avatar, extension, NOVA });
    await expect(page.locator('#send_textarea')).toBeVisible();
    // Remember every toast, so a reply saved without its Agents cannot pass unnoticed once the toast fades.
    await page.evaluate(() => {
        window.dcaToasts = [];
        new MutationObserver(records => {
            for (const record of records) for (const node of record.addedNodes) {
                if (node.classList?.contains('toast')) window.dcaToasts.push({ type: node.className, text: node.textContent });
            }
        }).observe(document.body, { childList: true, subtree: true });
    });
    return { page, release, waiting, account };
}

async function colourGreeting(page) {
    return page.evaluate(async ({ NOVA }) => {
        const context = window.SillyTavern.getContext();
        const index = context.chat.findLastIndex(message => !message.is_user);
        context.chat[index].mes = `<font color="${NOVA}">"Welcome in."</font> Nova waved.\n[COLORS:Durable Nova=${NOVA}]`;
        await context.saveChat();
        return index;
    }, { NOVA });
}

// Picking a new colour for Nova makes Dialogue Colors rewrite and save every earlier reply in the chat.
async function recolourNova(page) {
    await page.evaluate(async ({ extension }) => {
        const state = await import(`${extension}/state.js`);
        const { buildCharacterEntry } = await import(`${extension}/palettes.js`);
        const { key, entry } = buildCharacterEntry('Durable Nova', { color: '#3a7bd5', origin: 'manual' });
        state.setCharacterColors({ [key]: entry });
        await (await import(`${extension}/live-colors.js`)).recolorAllMessages();
    }, { extension });
}

async function send(page) {
    await page.locator('#send_textarea').fill('Put the kettle on, please.');
    await page.locator('#send_textarea').press('Enter');
}

const lastReply = page => page.evaluate(() => window.SillyTavern.getContext().chat.at(-1)?.mes ?? '');

async function savedChat(app, account) {
    const directory = path.join(app.dataRoot, 'default-user', 'chats', account.avatar.replace(/\.png$/i, ''));
    const files = await Promise.all((await fs.readdir(directory)).filter(name => name.endsWith('.jsonl')).map(async name => {
        const file = path.join(directory, name);
        return { file, modified: (await fs.stat(file)).mtimeMs };
    }));
    const newest = files.sort((left, right) => right.modified - left.modified)[0].file;
    return (await fs.readFile(newest, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
}

async function replyJobs(account) {
    const response = await account.context.request.get('/api/jobs/list?includeDismissed=true', { headers: account.headers });
    return (await response.json()).jobs.filter(job => job.type === 'media.roleplay-workflow');
}

for (const hold of ['main', 'agent']) {
    test(`server replies still run Agents when Dialogue Colors recolours an earlier reply during the ${hold === 'main' ? 'reply' : 'Agent'}`, async ({ app }) => {
        const { page, release, waiting, account } = await openChat(app, { location: 'server', hold });
        const greeting = await colourGreeting(page);
        await send(page);
        await waiting;
        await recolourNova(page);
        const recoloured = await page.evaluate(index => window.SillyTavern.getContext().chat[index].mes, greeting);
        expect(recoloured).not.toContain(NOVA);
        release();

        await expect.poll(() => lastReply(page), { timeout: 60000 }).toContain('Sit down');
        expect(await lastReply(page)).toContain(POLISHED);
        expect(await page.evaluate(index => window.SillyTavern.getContext().chat[index].mes, greeting)).toBe(recoloured);
        expect(app.provider.calls.filter(call => call.model === 'polish-model')).toHaveLength(2);

        // The reply job finished on its own, not through the rescue that keeps a reply after a failure.
        await expect.poll(async () => (await replyJobs(account)).map(job => job.state), { timeout: 30000 }).toEqual(['completed']);
        const [job] = await replyJobs(account);
        expect(job.result?.agentsFailed).toBeFalsy();
        const toasts = await page.evaluate(() => window.dcaToasts);
        expect(toasts.filter(toast => /toast-error/.test(toast.type) || /Agents|saved/i.test(toast.text))).toEqual([]);

        // The saved chat keeps both the Agents' work and the Dialogue Colors recolour.
        const chat = await savedChat(app, account);
        const reply = chat.at(-1);
        expect(reply.mes).toContain(POLISHED);
        expect(reply.mes).toContain(SCENE);
        expect(reply.extra?.roleplay_kept_reply).toBeUndefined();
        expect(reply.extra?.generation_outcome).toBeUndefined();
        expect(chat[0].chat_metadata.agent_scene).toBe(SCENE);
        expect(chat[0].chat_metadata.variables?.agent_scene).toBe(SCENE);
        expect(chat[greeting + 1].mes).toBe(recoloured);
    });
}

for (const stream of [false, true]) {
    test(`browser replies still run Agents when Dialogue Colors fixes the reply colours (stream ${stream})`, async ({ app }) => {
        const { page } = await openChat(app, { location: 'browser', stream });
        await send(page);
        await expect.poll(() => lastReply(page), { timeout: 60000 }).toContain(POLISHED);
        // Dialogue Colors colours the quote the model left plain without dropping the Agent's change.
        await expect.poll(async () => (await lastReply(page)).match(/<font color=/g)?.length ?? 0, { timeout: 30000 }).toBe(2);
        expect(await lastReply(page)).toContain(POLISHED);
    });
}
