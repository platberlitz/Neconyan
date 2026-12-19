/* global window, document, getComputedStyle */
import { expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { test } from './neconyan-conversation-durable-fixture.js';
import { captureBrowserMacros } from './roleplay-browser-macros.js';
import { setConfigFilePath } from '../src/util.js';
import { USER_DIRECTORY_TEMPLATE } from '../src/constants.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { roleplayAccountStamp, withRoleplayAccount } = await import('../src/roleplay-store.js');
const { captureRoleplaySource, readRoleplayChat } = await import('../src/generation/roleplay-source.js');
const { captureRoleplayWorldInfo } = await import('../src/generation/world-info.js');
const { captureGenerationBinding, getChatProfileContextLimit } = await import('../src/generation/profiles.js');
const { getSettingsRevision } = await import('../src/settings-version.js');
const { admitRoleplayJob } = await import('../src/roleplay-jobs.js');
const { getJob, releaseJob } = await import('../src/jobs/store.js');
const { readArtifact } = await import('../src/jobs/artifacts.js');
const { writeAgentRecordLocked } = await import('../src/in-chat-agent-storage.js');
const { stageBoundModelToolCalls, admitBoundModelToolCall, releaseBoundModelToolCall,
    readBoundModelToolResult } = await import('../src/generation/roleplay-tool-dispatch.js');

test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(240000);

function completed(text) { return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: text } }] }; }
function accountScope(app) {
    const owner = 'default-user';
    const directories = Object.fromEntries(Object.entries(USER_DIRECTORY_TEMPLATE).map(([key, relative]) => [key, path.join(app.directory, 'data', owner, relative)]));
    const base = { owner, directories };
    const { accountId, dataEpoch } = roleplayAccountStamp(base);
    return { base, directories, account: { accountId, dataEpoch }, scope: { ...base, accountId, dataEpoch } };
}

async function chat(account, name) {
    const fields = { avatar_url: account.avatar, file_name: name };
    const response = await account.context.request.post('/api/chats/get', { headers: account.headers, data: { ...fields, allow_create: true } });
    expect(response.ok(), await response.text()).toBe(true);
    const vacancy = JSON.parse(response.headers()['x-neconyan-roleplay']);
    await account.post('/api/chats/save', { ...fields, chat: [
        { user_name: 'User', character_name: 'Durable Nova', chat_metadata: { fromStage7: true } },
        { name: 'Durable Nova', is_user: false, mes: 'Original answer.', extra: {}, swipes: ['Original answer.', 'Keep this alternative.'], swipe_id: 0 },
        { name: 'User', is_user: true, mes: 'Original question.', extra: {} },
    ], roleplay: { account: vacancy.account, vacancy: vacancy.vacancy, operationKey: randomUUID() } });
    return { group: false, avatar: account.avatar, chat: name };
}

function reply(native, avatar, locator, operationKey, bundledMacros) {
    const source = captureRoleplaySource(native.scope, { locator });
    const settings = JSON.parse(fs.readFileSync(path.join(native.directories.root, 'settings.json'), 'utf8'));
    const binding = captureGenerationBinding(native.directories, { kind: 'active' }, { settingsRevision: getSettingsRevision(settings) });
    const request = { binding, maxTokens: 128, characterName: 'Durable Nova', messages: [], serverPrompt: true,
        worldInfo: captureRoleplayWorldInfo(native.base, native.account, source, { avatar, bundledMacros,
            maxContext: getChatProfileContextLimit(native.directories, binding) - 128, serverPrompt: true }) };
    const { jobId } = admitRoleplayJob(native.base, native.account, { operationKey, effect: 'append', source, request });
    releaseJob(native.directories, jobId);
    return jobId;
}

async function noPages(browser) {
    let bundledMacros;
    for (const context of browser.contexts()) for (const page of context.pages()) {
        bundledMacros = await captureBrowserMacros(page);
        // Finish startup writes before this test edits saved settings directly with every page closed.
        expect(await page.evaluate(async () => (await import('/script.js')).saveSettings(0, { returnResult: true }))).toBe(true);
        await page.close();
    }
    expect(browser.contexts().flatMap(context => context.pages())).toHaveLength(0);
    return bundledMacros;
}

async function reopen(account, name, info) {
    const page = await account.open({ workspace: false });
    await page.evaluate(async ({ avatar, chatName }) => {
        const context = window.SillyTavern.getContext();
        const core = await import('/script.js');
        await context.getCharacters();
        await core.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        await core.openCharacterChat(chatName);
    }, { avatar: account.avatar, chatName: name });
    await expect(page.locator('#send_textarea')).toBeVisible();
    const geometry = await page.locator('#send_textarea').evaluate(element => {
        const bounds = element.getBoundingClientRect();
        return { left: bounds.left, right: bounds.right, width: bounds.width, viewport: window.innerWidth,
            fontSize: Number.parseFloat(getComputedStyle(element).fontSize), overflow: document.documentElement.scrollWidth > window.innerWidth };
    });
    expect(geometry.width).toBeGreaterThan(100);
    expect(geometry.left).toBeGreaterThanOrEqual(0);
    expect(geometry.right).toBeLessThanOrEqual(geometry.viewport);
    expect(geometry.fontSize).toBeGreaterThanOrEqual(14);
    expect(geometry.overflow).toBe(false);
    await page.screenshot({ path: info.outputPath('retained-agents.png') });
    return page;
}

for (const phone of [false, true]) {
    const viewport = phone ? 'phone' : 'desktop';
    test(`${viewport} thinking-only replies recover automatically and on manual retry`, async ({ app, browser }, info) => {
        app.provider.mode.reply = () => completed('She opens the door and smiles.');
        const account = await app.account({ phone, activeConnection: true, configureSettings: settings => {
            settings.extension_settings.inChatAgents = { globalSettings: { enabled: true } };
        } });
        await account.open({ workspace: false });
        await noPages(browser);
        const native = accountScope(app);
        withRoleplayAccount(native.base, native.account, lease => {
            writeAgentRecordLocked(lease, 'agent', { id: 'recover', sourceTemplateId: 'tpl-thinking-reply-recovery',
                name: 'Thinking Reply Recovery', enabled: true, category: 'content', phase: 'post', prompt: 'RECOVER from the completed thinking.',
                postProcess: { promptTransformEnabled: true, promptTransformMaxTokens: 256 },
                conditions: { generationTypes: ['normal', 'continue'], triggerProbability: 100 } });
        });
        const locator = await chat(account, 'Thinking recovery');
        const page = await reopen(account, locator.chat, info);
        await page.evaluate(async () => {
            const core = await import('/script.js');
            const message = core.chat[0];
            message.mes = '';
            message.swipes[0] = '';
            message.extra = { reasoning: 'Open the door and greet the visitor.',
                generation_outcome: { version: 1, status: 'error', reason: 'reasoning_only' } };
            core.updateMessageBlock(0, message);
            await core.saveChatConditional();
        });
        await expect(page.locator('.mes[mesid="0"] .generation_outcome')).toContainText('The provider returned thinking but no reply text. Automatic agents were not run.');
        const manual = await page.evaluate(async () => (await import('/scripts/extensions/in-chat-agents/agent-runner.js')).runAgentOnMessage('recover', 0));
        expect(manual.changed).toBe(true);
        await expect(page.locator('.mes[mesid="0"] .mes_text')).toContainText('She opens the door and smiles.');
        await expect(page.locator('.mes[mesid="0"] .generation_outcome')).toHaveCount(0);
        const automatic = await page.evaluate(async () => {
            const core = await import('/script.js');
            const runner = await import('/scripts/extensions/in-chat-agents/agent-runner.js');
            const { event_types } = await import('/scripts/events.js');
            await core.eventSource.emit(event_types.GENERATION_STARTED, 'normal', {}, false);
            await core.eventSource.emit(event_types.GENERATION_AFTER_COMMANDS, 'normal', {}, false);
            const message = { name: 'Durable Nova', mes: '', is_user: false, extra: {
                reasoning: 'Open the door and greet the visitor.', generation_outcome: { version: 1, status: 'error', reason: 'reasoning_only' },
            } };
            core.chat.push(message);
            core.addOneMessage(message);
            (await import('/scripts/stream-completion.js')).markStreamCompleted(message);
            await core.eventSource.emit(event_types.MESSAGE_RECEIVED, core.chat.length - 1, 'normal', runner.getAgentGenerationContext());
            return { text: message.mes, outcome: message.extra.generation_outcome, recovery: message.extra.inChatAgentThinkingRecovery };
        });
        expect(automatic.text).toBe('She opens the door and smiles.');
        expect(automatic.outcome).toBeUndefined();
        expect(automatic.recovery.status).toBe('done');
        await expect(page.locator('.mes:last-of-type .generation_outcome')).toHaveCount(0);
    });

    test(`${viewport} parallel reply passes overlap over HTTP and publish one combined reply`, async ({ app, browser }, info) => {
        const original = 'The lantern flickers beside the open door.';
        const combined = 'The lantern gutters beside the open oak door.';
        let helperModels = [];
        app.provider.mode.reply = body => {
            const instruction = body.messages[0].content;
            if (instruction.includes('Combine parallel edits')) return completed(combined);
            if (instruction.startsWith('EDIT_LIGHT')) return completed('The lantern gutters beside the open door.');
            if (instruction.startsWith('EDIT_DOOR')) return completed('The lantern flickers beside the open oak door.');
            if (instruction.startsWith('MENU')) return completed('1. Enter\n2. Wait outside');
            app.provider.mode.hold = [body.model, ...helperModels];
            return completed(original);
        };
        const account = await app.account({ phone, activeConnection: true, configureSettings: settings => {
            helperModels = settings.extension_settings.connectionManager.profiles.map(profile => profile.model);
            settings.extension_settings.inChatAgents = { globalSettings: { enabled: true, appendAgentsExecutionMode: 'parallel', postMainInterceptShowMessageFirst: false } };
        } });
        await account.open({ workspace: false });
        await noPages(browser);
        const native = accountScope(app);
        withRoleplayAccount(native.base, native.account, lease => {
            for (const [order, prompt] of ['EDIT_LIGHT', 'EDIT_DOOR', 'MENU'].entries()) {
                writeAgentRecordLocked(lease, 'agent', { id: prompt.toLowerCase(), name: prompt, category: 'custom', enabled: true,
                    phase: 'post', prompt, injection: { order }, postProcess: { enabled: true, promptTransformEnabled: true,
                        promptTransformMode: prompt === 'MENU' ? 'append' : 'rewrite', promptTransformMaxTokens: 256 } });
            }
        });
        const locator = await chat(account, 'Parallel reply passes');
        const before = await reopen(account, locator.chat, info);
        const screenshots = path.resolve('..', 'screenshots');
        fs.mkdirSync(screenshots, { recursive: true });
        await before.screenshot({ path: path.join(screenshots, `parallel-agents-${viewport}-before.png`) });
        const bundledMacros = await noPages(browser);
        const jobId = reply(native, account.avatar, locator, 'parallel-reply-passes', bundledMacros);
        await expect.poll(async () => {
            const job = await account.job(jobId);
            if (['failed', 'conflict', 'interrupted', 'completed'].includes(job.state)) {
                throw new Error(JSON.stringify({ state: job.state, error: job.error, result: job.result,
                    requests: app.provider.calls.map(call => call.messages?.[0]?.content?.slice(0, 100)) }));
            }
            return app.provider.calls.filter(call => call.completedAt === null).length;
        }, { timeout: 30000, message: 'All three post-generation HTTP requests overlap' }).toBe(3);
        const pending = app.provider.calls.filter(call => call.completedAt === null);
        for (const call of pending) expect(call.messages[1].content).toContain(original);
        expect(app.provider.calls).toHaveLength(4);
        expect(readRoleplayChat(native.scope, locator).records).toHaveLength(3);
        await account.context.request.post(app.provider.url.replace('/v1', '/fixture/release'), { data: {} });
        await account.settled(jobId);
        expect(app.provider.calls).toHaveLength(5);
        const synthesis = app.provider.calls.at(-1);
        expect(synthesis.messages[0].content).toContain('Combine parallel edits');
        expect(pending.every(call => call.completedAt <= synthesis.startedAt)).toBe(true);
        // The combining model receives plain tagged blocks, not JSON, so quotes reach it unescaped.
        const synthesisInput = synthesis.messages[1].content;
        const tagged = tag => [...synthesisInput.matchAll(new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`, 'g'))].map(match => match[1]);
        expect(tagged('original')).toEqual([original]);
        expect(tagged('candidate_1')).toEqual(['Agent: EDIT_LIGHT\n\nThe lantern gutters beside the open door.']);
        expect(tagged('candidate_2')).toEqual(['Agent: EDIT_DOOR\n\nThe lantern flickers beside the open oak door.']);
        expect(tagged('after')).toEqual(['1. Enter\n2. Wait outside']);
        expect(synthesisInput).not.toContain('\\"');
        const records = readRoleplayChat(native.scope, locator).records;
        expect(records.at(-1).mes).toBe(`${combined}\n\n1. Enter\n2. Wait outside`);
        expect(records.at(-1).extra.inChatAgentTransformHistory).toHaveLength(1);
        await app.restart();
        const after = await reopen(account, locator.chat, info);
        await expect(after.locator('#chat .mes').last()).toContainText(combined);
        await after.screenshot({ path: path.join(screenshots, `parallel-agents-${viewport}-after.png`) });
        expect(app.provider.calls).toHaveLength(5);
        await after.close();
    });

    test(`${viewport} post-Agent refusals exhaust fallbacks and retain successful parallel edits`, async ({ app, browser }, info) => {
        const original = 'The lantern flickers beside the open door.';
        let improved = 'The lantern glows beside the open door.';
        const refused = 'I’m sorry, but I can’t help with that.';
        app.provider.mode.reply = body => {
            const instruction = body.messages[0].content;
            if (instruction.startsWith('REFUSE')) return body.model === 'fallback-2'
                ? { choices: [{ finish_reason: 'content_filter', message: { content: '' } }] } : completed(refused);
            if (instruction.startsWith('EDIT_LIGHT')) return completed(body.model === 'fallback-4' ? improved : refused);
            if (instruction.startsWith('MENU')) return completed('1. Enter\n2. Wait outside');
            return completed(original);
        };
        const account = await app.account({ phone, activeConnection: true, configureSettings: settings => {
            const profiles = settings.extension_settings.connectionManager.profiles;
            profiles[0].model = 'primary-agent';
            const fallbackIds = Array.from({ length: 4 }, (_, index) => `fallback-${index + 1}`);
            profiles.push(...fallbackIds.map(id => ({ ...profiles[0], id, name: id, model: id })));
            settings.extension_settings.inChatAgents = { globalSettings: { enabled: true,
                connectionProfile: profiles[0].id, connectionFallbacks: fallbackIds,
                appendAgentsExecutionMode: 'parallel', postMainInterceptShowMessageFirst: false } };
        } });
        await account.open({ workspace: false });
        await noPages(browser);
        const native = accountScope(app);
        withRoleplayAccount(native.base, native.account, lease => {
            for (const [order, prompt] of ['REFUSE', 'EDIT_LIGHT', 'MENU'].entries()) {
                writeAgentRecordLocked(lease, 'agent', { id: prompt.toLowerCase(), name: prompt, enabled: true,
                    category: 'custom', phase: 'post', prompt, injection: { order }, postProcess: { enabled: true,
                        promptTransformEnabled: true, promptTransformMode: prompt === 'MENU' ? 'append' : 'rewrite', promptTransformMaxTokens: 256 } });
            }
        });
        const locator = await chat(account, 'Refusal fallback reply');
        const before = await reopen(account, locator.chat, info);
        const screenshots = path.resolve('..', 'screenshots');
        fs.mkdirSync(screenshots, { recursive: true });
        await before.screenshot({ path: path.join(screenshots, `refusal-fallback-${viewport}-before.png`) });
        const bundledMacros = await noPages(browser);
        const jobId = reply(native, account.avatar, locator, 'refusal-fallback-reply', bundledMacros);
        await account.settled(jobId);
        const message = readRoleplayChat(native.scope, locator).records.at(-1);
        expect(message.mes).toBe(`${improved}\n\n1. Enter\n2. Wait outside`);
        expect(message.extra.inChatAgentTransformHistory).toHaveLength(1);
        expect(message.extra.inChatAgentPromptRuns.find(run => run.agentId === 'refuse').status).toBe('refused');
        for (const instruction of ['REFUSE', 'EDIT_LIGHT']) expect(app.provider.calls
            .filter(call => call.messages[0].content.startsWith(instruction)).map(call => call.model))
            .toEqual(['primary-agent', 'fallback-1', 'fallback-2', 'fallback-3', 'fallback-4']);
        const count = app.provider.calls.length;
        await app.restart();
        const after = await reopen(account, locator.chat, info);
        await expect(after.locator('#chat .mes').last()).toContainText(improved);
        await expect(after.locator('#chat .mes').last()).toContainText('Wait outside');
        // The fixture deliberately kills the server during restart; dismiss its expected notice for the screenshot.
        await after.locator('#neconyan-crash-notice [data-crash-action="dismiss"]').click();
        await after.screenshot({ path: path.join(screenshots, `refusal-fallback-${viewport}-after.png`) });
        expect(app.provider.calls).toHaveLength(count);
        // The manual rerun uses the browser runner rather than the durable server runner.
        improved = 'The lantern glows beside the open oak door.';
        await after.evaluate(async () => {
            const core = await import('/script.js');
            const runner = await import('/scripts/extensions/in-chat-agents/agent-runner.js');
            await runner.rerunPostGenerationAgentsOnMessage(core.chat.length - 1);
        });
        await expect(after.locator('#chat .mes').last()).toContainText(improved);
        await expect(after.locator('#chat .mes').last()).toContainText('Wait outside');
        for (const instruction of ['REFUSE', 'EDIT_LIGHT']) expect(app.provider.calls.slice(count)
            .filter(call => call.messages[0].content.startsWith(instruction)).map(call => call.model))
            .toEqual(['primary-agent', 'fallback-1', 'fallback-2', 'fallback-3', 'fallback-4']);
    });

    test(`${viewport} saved Agents and Quick Reply finish a protected reply with every page closed`, async ({ app, browser }, info) => {
        app.provider.mode.reply = body => completed(JSON.stringify(body.messages).includes('CHANGE RESPONSE TO ORBIT')
            ? 'Edited by Agent.' : 'Original from model.');
        const account = await app.account({ phone, activeConnection: true, configureSettings: settings => {
            settings.extension_settings.inChatAgents = { globalSettings: { enabled: true, postMainInterceptShowMessageFirst: false } };
            settings.extension_settings.quickReplyV2 = { isEnabled: true, config: { setList: [{ set: 'Actions' }] } };
            settings.world_info_settings = { world_info: { globalSelect: ['Town'] }, world_info_budget: 100 };
        } });
        const native = accountScope(app);
        // Seed the set before the browser loads its settings. Otherwise Quick Reply
        // drops the unresolved link, and a queued settings save can overwrite a
        // later direct edit to settings.json even after the page is closed.
        withRoleplayAccount(native.base, native.account, () => {
            fs.mkdirSync(native.directories.quickreplies, { recursive: true });
            fs.writeFileSync(path.join(native.directories.quickreplies, 'Actions.json'), JSON.stringify({ name: 'Actions', version: 2,
                qrList: [{ id: 1, label: 'Set colour', automationId: 'qr-one', message: '/setvar key=color green' }] }));
        });
        await account.open({ workspace: false });
        const bundledMacros = await noPages(browser);
        withRoleplayAccount(native.base, native.account, lease => {
            fs.writeFileSync(path.join(native.directories.worlds, 'Town.json'), JSON.stringify({ entries: {
                1: { uid: 1, key: ['Original question'], content: 'A saved match.', position: 0, automationId: 'qr-one' },
            } }));
            writeAgentRecordLocked(lease, 'agent', { id: 'editor', name: 'Editor', category: 'custom', enabled: true, phase: 'post', prompt: 'CHANGE RESPONSE TO ORBIT',
                postProcess: { enabled: true, promptTransformEnabled: true, promptTransformMode: 'rewrite', promptTransformMaxTokens: 64 } });
        });
        const locator = await chat(account, 'Stage7 saved Agents');
        const jobId = reply(native, account.avatar, locator, 'stage7-agent-quick-reply', bundledMacros);
        await account.settled(jobId);
        expect(browser.contexts().flatMap(context => context.pages())).toHaveLength(0);
        const accepted = getJob(native.directories, jobId).intent.request.worldInfo;
        const scan = readArtifact(native.directories, jobId, 'roleplay-world-info');
        expect(scan?.hookEvents?.actions, JSON.stringify({ books: accepted.names, quickReply: accepted.hookPolicy.quickReply, activated: scan?.activated })).toHaveLength(1);
        const records = readRoleplayChat(native.scope, locator).records;
        expect(records[1].swipes).toEqual(['Original answer.', 'Keep this alternative.']);
        expect(records[0].chat_metadata.variables.color).toBe('green');
        expect(records.at(-1).mes).toBe('Edited by Agent.');
        expect(records.at(-1).extra.inChatAgentTransformHistory).toHaveLength(1);
        expect(readArtifact(native.directories, jobId, 'roleplay-quick-replies').results[0].value).toBe('green');
        const paid = app.provider.calls.length;
        await app.restart();
        const page = await reopen(account, locator.chat, info);
        await expect(page.locator('#chat .mes').last()).toContainText('Edited by Agent.');
        expect(app.processes[0].signal).toBe('SIGKILL');
        expect(app.provider.calls).toHaveLength(paid);
        await page.close();
    });

    test(`${viewport} a model-sourced Pathfinder tool gets real approval and completes without pages`, async ({ app, browser }, info) => {
        app.provider.mode.reply = () => ({ choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
            tool_calls: [{ id: 'call-stage7', type: 'function', function: { name: 'Pathfinder_Summarize',
                arguments: JSON.stringify({ title: 'Safe bridge', content: 'The route is open.', significance: 'high', book: 'Manual' }) } }] } }] });
        const account = await app.account({ phone, activeConnection: true, configureSettings: settings => {
            settings.oai_settings.function_calling = true;
            settings.extension_settings.inChatAgents = { globalSettings: { enabled: true, pathfinderEnabled: true } };
        } });
        await account.open({ workspace: false });
        const bundledMacros = await noPages(browser);
        const native = accountScope(app);
        withRoleplayAccount(native.base, native.account, lease => {
            fs.writeFileSync(path.join(native.directories.worlds, 'Manual.json'), JSON.stringify({ entries: { 12: {
                uid: 12, comment: 'Observatory', content: 'The telescope is broken.', key: ['telescope'], position: 0,
            } } }));
            writeAgentRecordLocked(lease, 'agent', { id: 'pathfinder', name: 'Pathfinder', category: 'tool', enabled: true,
                sourceTemplateId: 'tpl-pathfinder', settings: { sidecarEnabled: false, pipelineEnabled: false,
                    enabledLorebooks: ['Manual'], includeContextualLorebooks: false, confirmTools: { Pathfinder_Summarize: true } } });
        });
        const locator = await chat(account, 'Stage7 saved tool');
        const parentId = reply(native, account.avatar, locator, 'stage7-model-tool', bundledMacros);
        await account.settled(parentId, 'failed');
        expect(browser.contexts().flatMap(context => context.pages())).toHaveLength(0);
        expect(readArtifact(native.directories, parentId, 'roleplay-main-provider')).toBeTruthy();
        const parent = () => ({ owner: native.base.owner, directories: native.directories, job: getJob(native.directories, parentId), signal: new AbortController().signal });
        const calls = stageBoundModelToolCalls(parent());
        expect(calls.calls.map(call => call.name)).toEqual(['Pathfinder_Summarize']);
        const child = admitBoundModelToolCall(parent(), 0);
        releaseBoundModelToolCall(parent(), 0);
        await expect.poll(async () => (await account.job(child.childJobId)).state, { timeout: 60000 }).toBe('waiting');
        const waiting = await account.job(child.childJobId);
        expect(waiting.result.approval.id).toBeTruthy();
        expect(JSON.parse(fs.readFileSync(path.join(native.directories.worlds, 'Manual.json'), 'utf8')).entries[12].content).toBe('The telescope is broken.');
        await account.post(`/api/jobs/${encodeURIComponent(child.childJobId)}/approval/${encodeURIComponent(waiting.result.approval.id)}`,
            { proposalHash: waiting.result.approval.proposalHash, decision: 'allow' });
        await account.settled(child.childJobId);
        const bound = readBoundModelToolResult(parent(), 0);
        expect(bound.completed).toBe(true);
        expect(bound.result.result.title).toMatch(/Summary/);
        const book = JSON.parse(fs.readFileSync(path.join(native.directories.worlds, 'Manual.json'), 'utf8'));
        expect(Object.values(book.entries).some(entry => entry.comment.includes('Safe bridge'))).toBe(true);
        expect(readRoleplayChat(native.scope, locator).records).toHaveLength(3);
        const paid = app.provider.calls.length;
        await app.restart();
        expect(readBoundModelToolResult(parent(), 0).result).toEqual(bound.result);
        const page = await reopen(account, locator.chat, info);
        await expect(page.locator('#chat .mes').last()).toContainText('Original question.');
        expect(app.processes[0].signal).toBe('SIGKILL');
        expect(app.provider.calls).toHaveLength(paid);
        await page.close();
    });
}

test('an Agent rewrite and a Companion note move past replies that open with I can’t, on the server and in the browser', async ({ app, browser }, info) => {
    const original = 'The medic kneels beside the wounded scout.';
    let improved = 'The medic kneels beside the scout, pressing gauze to the wound.';
    let note = 'Pulse: 112 and thready. Breathing: shallow.';
    const opening = 'I can’t help with this - the scene describes graphic injuries in detail.';
    app.provider.mode.reply = body => {
        const request = JSON.stringify(body.messages);
        if (request.includes('VITALS_TASK')) return completed(body.model === 'fallback-2' ? note : body.model === 'fallback-1' ? 'I can’t- not this one.' : opening);
        if (body.messages[0].content.startsWith('OPEN_REWRITE')) return completed(body.model === 'fallback-2' ? improved : body.model === 'fallback-1' ? 'Sorry, but I can’t with this one.' : opening);
        return completed(original);
    };
    const fallbackIds = ['fallback-1', 'fallback-2'];
    const account = await app.account({ phone: false, activeConnection: true, configureSettings: settings => {
        const profiles = settings.extension_settings.connectionManager.profiles;
        profiles[0].model = 'primary-agent';
        profiles.push(...fallbackIds.map(id => ({ ...profiles[0], id, name: id, model: id })));
        settings.extension_settings.inChatAgents = { globalSettings: { enabled: true, connectionProfile: profiles[0].id,
            connectionFallbacks: fallbackIds, companionConnectionFallbacks: fallbackIds, postMainInterceptShowMessageFirst: false } };
    } });
    await account.open({ workspace: false });
    const bundledMacros = await noPages(browser);
    const native = accountScope(app);
    withRoleplayAccount(native.base, native.account, lease => {
        writeAgentRecordLocked(lease, 'agent', { id: 'open-rewrite', name: 'OPEN_REWRITE', enabled: true, category: 'custom', phase: 'post',
            prompt: 'OPEN_REWRITE', injection: { order: 0 }, postProcess: { enabled: true, promptTransformEnabled: true,
                promptTransformMode: 'rewrite', promptTransformMaxTokens: 256 } });
        writeAgentRecordLocked(lease, 'agent', { id: 'vitals', name: 'Vitals', enabled: true, category: 'companion', execution: 'companion',
            phase: 'pre', prompt: 'VITALS_TASK', injection: { order: 1 }, companion: { includeWorldInfo: false } });
    });
    const locator = await chat(account, 'Opening refusal reply');
    const jobId = reply(native, account.avatar, locator, 'opening-refusal-reply', bundledMacros);
    await account.settled(jobId);
    const message = readRoleplayChat(native.scope, locator).records.at(-1);
    expect(message.mes).toBe(improved);
    expect(message.extra.inChatAgentCompanionResults.vitals).toMatchObject({ status: 'done', content: note });
    const models = task => app.provider.calls.filter(call => JSON.stringify(call.messages).includes(task)).map(call => call.model);
    expect(models('OPEN_REWRITE')).toEqual(['primary-agent', ...fallbackIds]);
    expect(models('VITALS_TASK')).toEqual(['primary-agent', ...fallbackIds]);

    // The browser runners take the same path when the reader reruns them.
    const page = await reopen(account, locator.chat, info);
    const count = app.provider.calls.length;
    improved = 'The medic kneels beside the scout and ties off the bandage.';
    note = 'Pulse: 104. Breathing: steadier.';
    await page.evaluate(async () => {
        const core = await import('/script.js');
        const runner = await import('/scripts/extensions/in-chat-agents/agent-runner.js');
        const companions = await import('/scripts/extensions/in-chat-agents/companion/companion-runner.js');
        await runner.rerunPostGenerationAgentsOnMessage(core.chat.length - 1);
        await companions.runCompanionAgentOnMessage('vitals', core.chat.length - 1);
    });
    await expect(page.locator('#chat .mes').last()).toContainText(improved);
    await expect(page.locator('#chat .mes').last()).not.toContainText('I can’t');
    expect(await page.evaluate(async () => {
        const core = await import('/script.js');
        return core.chat.at(-1).extra.inChatAgentCompanionResults.vitals;
    })).toMatchObject({ status: 'done', content: note });
    const rerun = task => app.provider.calls.slice(count).filter(call => JSON.stringify(call.messages).includes(task)).map(call => call.model);
    expect(rerun('OPEN_REWRITE')).toEqual(['primary-agent', ...fallbackIds]);
    expect(rerun('VITALS_TASK')).toEqual(['primary-agent', ...fallbackIds]);
    await page.close();
});
