/* eslint-disable playwright/no-standalone-expect -- These are Jest table-driven tests. */
import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { normalizeAgentExpressionLabel, parseAgentExpressionAnswer, resolveExpressionsAgentProfile } from '../public/scripts/extensions/expressions/expressions-agent-utils.js';
import { personaExpressionFolder, personaExpressionSelection } from '../public/scripts/extensions/expressions/persona-expressions.js';

const index = readFileSync(new URL('../public/scripts/extensions/expressions/index.js', import.meta.url), 'utf8');
const bridge = readFileSync(new URL('../public/scripts/extensions/expressions/expressions-agent.js', import.meta.url), 'utf8');
const core = readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');
function load(runtime, source, names) {
    vm.runInContext(names.map(name => source.match(new RegExp(`^(?:export )?(?:async )?function ${name}\\([\\s\\S]*?^}`, 'm'))[0].replace(/^export /, '')).join('\n'), runtime);
}

function setup() {
    const agent = { id: 'tpl-expressions-agent', enabled: true, execution: 'companion', connectionProfile: 'independent', companion: { trigger: 'auto' } };
    const chat = [];
    const settings = { expressions: { api: 4, showDefault: false, custom: [], agentAutoGenerateSprites: false } };
    const store = {
        getAgents: () => [agent], getEnabledAgents: () => agent.enabled ? [agent] : [],
        isCompanionAgent: item => item.execution === 'companion', isAgentHidden: () => !!agent.hidden,
        getCompanionConfig: item => item.companion, saveAgent: jest.fn(),
    };
    const context = { chat, characterId: 0, groupId: null, name2: 'Cat' };
    const jq = { is: () => false, hide: () => jq, show: () => jq, css: () => jq, empty: () => jq, data: () => 'Cat' };
    const runtime = vm.createContext({
        console, chat, extension_settings: settings, generation: 1, id: 'chat',
        getContext: () => context, getAgentStore: async () => store,
        getCompanionShared: async () => ({
            isExpressionsAgent: item => (item.sourceTemplateId || item.id) === 'tpl-expressions-agent',
            getActiveCompanionResults: message => message.swipe_info?.[message.swipe_id ?? 0]?.extra?.inChatAgentCompanionResults ?? message.extra?.inChatAgentCompanionResults ?? {},
        }),
        EXPRESSIONS_AGENT_TEMPLATE_ID: 'tpl-expressions-agent', normalizeAgentExpressionLabel, parseAgentExpressionAnswer,
        getChatGeneration: () => runtime.generation, getCurrentChatId: () => runtime.id,
        getMessageExpressionAvatar: message => !message?.is_user && !message?.is_system ? message?.original_avatar : null,
        getSavedMessageExpression: message => message?.extra?.neconyanExpression,
        system_message_types: { NARRATOR: 'narrator' }, isVisualNovelMode: () => false, $: () => jq,
        getExpressionsList: async () => ['joy', 'anger', 'curiosity'], getSpriteFolderName: () => 'Cat',
        validateImages: jest.fn(async () => {}), forceUpdateVisualNovelMode: async () => {},
        sendExpressionCall: jest.fn(async () => true), removeExpression: jest.fn(),
        generateAndUploadExpressionSprite: jest.fn(async () => true),
        getExpressionGenerationTarget: jest.fn(() => ({ characterName: 'Cat', characterAvatar: 'Cat.png', uploadName: 'Cat.png' })),
        setExpressionGenerationBusy: value => { runtime.inSpriteGeneration = value; },
        throwIfExpressionGenerationStopped: () => {}, isExpressionGenerationAbortError: error => error?.name === 'AbortError',
        MODULE_NAME: 'expressions', EXPRESSION_API: { agent: 4, none: 99 },
        failedSpriteFolders: new Set(),
        spriteCache: { Cat: [{ label: 'joy', files: [{ imageSrc: '/characters/Cat/joy.png' }] }] },
        inApiCall: false, inSpriteGeneration: false, processedExpressions: new WeakMap(),
    });
    vm.runInContext('const expressionRequests = new WeakMap();', runtime);
    load(runtime, core, ['followSavedExpressionCopy', 'captureExpressionTarget', 'isExpressionTargetCurrent']);
    load(runtime, bridge, ['getLatestAssistantMessage', 'getExpressionsAgent', 'getExpressionsAgentStatus', 'isExpressionsAgentAvailable', 'syncExpressionsAgentProfile', 'getAgentExpressionState']);
    load(runtime, index, ['getExpressionClassificationSnapshot', 'rememberExpressionMessage', 'seedExpressionHistory', 'needsExpression', 'getLastCharacterMessage', 'moduleWorker', 'onAgentExpressionUpdated', 'applyAgentExpressionUpdate']);
    const add = (status, content = '') => {
        const message = { name: 'Cat', original_avatar: 'Cat.png', mes: `Reply ${chat.length}`, extra: { inChatAgentCompanionResults: { [agent.id]: { status, content } } } };
        chat.push(message);
        return message;
    };
    return { runtime, agent, store, settings, chat, add };
}

function setupPersona() {
    const state = setup();
    const { runtime, agent, chat } = state;
    agent.companion.maxTokens = 64000;
    agent.prompt = 'Read the latest assistant reply. Choose from {{availableExpressions}}. Sprites: {{availableSprites}}.';
    const runner = {
        getAutomaticCompanionAgents: jest.fn(() => agent.enabled ? [agent] : []),
        getAgentGenerationCancelRevision: () => 7,
        buildCompanionPromptMessages: jest.fn(async scoped => [{ role: 'system', content: scoped.prompt }]),
        requestPromptTransform: jest.fn(async () => ({ output: 'joy' })),
    };
    Object.assign(runtime, {
        getPersonaExpressionRunner: async () => runner,
        RESET_SPRITE_LABEL: '#reset',
        getMessageExpressionAvatar: message => message?.is_user && message.force_avatar ? `persona:${message.force_avatar}` : message?.original_avatar,
        personaExpressionFolder, personaExpressionSelection, personaExpressionRequests: new WeakSet(),
        power_user: { persona_descriptions: { 'robin.png': { description: 'A green coat.' } } },
        getSavedMessageExpression: message => message?.extra?.neconyanExpression,
        getSpritesList: jest.fn(async folder => ['joy', 'neutral'].map(label => ({ label, files: [{ imageSrc: `/characters/${folder}/${label}.png` }] }))),
        recordMessageExpression: jest.fn(async (target, src) => {
            if (!runtime.isExpressionTargetCurrent(target)) return false;
            target.message.extra.neconyanExpression = { avatar: target.avatar, src };
            return true;
        }),
    });
    load(runtime, bridge, ['classifyPersonaExpression']);
    load(runtime, index, ['applyPersonaExpression', 'applyPersonaAgentExpression', 'chooseSpriteForExpression']);
    const pending = [];
    const apply = runtime.applyPersonaAgentExpression;
    runtime.applyPersonaAgentExpression = (...args) => {
        const promise = apply(...args);
        pending.push(promise);
        return promise;
    };
    const addPersona = (avatar = 'robin.png', text = 'I am delighted!') => {
        const message = { name: 'Robin', force_avatar: avatar, is_user: true, mes: text, extra: {} };
        chat.push(message);
        return message;
    };
    return { ...state, runner, addPersona, finish: () => Promise.all(pending) };
}

describe('Expressions Agent persona classification', () => {
    test('uses the recorded persona, its available labels and the saved agent without changing its configuration', async () => {
        const { runtime, runner, agent, addPersona, finish } = setupPersona();
        const before = structuredClone(agent);
        const message = addPersona();
        await runtime.applyPersonaExpression(0);
        await finish();
        const folder = await personaExpressionFolder('robin.png');
        expect(message.extra.neconyanExpression).toEqual({ avatar: 'persona:robin.png', src: `/characters/${folder}/joy.png` });
        const [scoped, index, type, options] = runner.buildCompanionPromptMessages.mock.calls[0];
        expect(index).toBe(0);
        expect(type).toBe('normal');
        expect(scoped.prompt).toContain('joy, neutral');
        expect(scoped.prompt).not.toContain('{{available');
        expect(scoped.prompt).toContain('persona\'s user-authored message');
        expect(scoped.companion).toMatchObject({ includePersona: false, includeCharacterCard: false, includeHistory: false });
        expect(options.extraContextSections[0].content).toContain('A green coat.');
        expect(options.extraContextSections[0].content).toContain(message.mes);
        expect(runner.requestPromptTransform).toHaveBeenCalledWith(expect.objectContaining({ connectionProfile: 'independent' }), expect.any(Array), 64000, expect.objectContaining({ cancelRevision: 7 }));
        expect(agent).toEqual(before);
        expect(runtime.sendExpressionCall).not.toHaveBeenCalled();
    });

    test('does not hold Send while the model is pending, and ignores duplicate render events', async () => {
        const { runtime, runner, addPersona, finish } = setupPersona();
        let release;
        const response = new Promise(resolve => { release = resolve; });
        runner.requestPromptTransform.mockReturnValue(response);
        addPersona();
        await runtime.applyPersonaExpression(0);
        await runtime.applyPersonaExpression(0);
        release({ output: 'joy' });
        await finish();
        expect(runner.requestPromptTransform).toHaveBeenCalledTimes(1);
        expect(runtime.recordMessageExpression).toHaveBeenCalledTimes(1);
    });

    test.each(['disabled', 'hidden', 'manual', 'inline', 'global-off', 'none', 'extension-off', 'no-sprites', 'empty', 'unrecorded', 'history'])('does not request a persona classification for %s', async kind => {
        const { runtime, runner, agent, settings, addPersona, finish } = setupPersona();
        const message = addPersona();
        if (kind === 'disabled') agent.enabled = false;
        if (kind === 'hidden') agent.hidden = true;
        if (kind === 'manual') agent.companion.trigger = 'manual';
        if (kind === 'inline') agent.execution = 'inline';
        if (kind === 'global-off') runner.getAutomaticCompanionAgents.mockReturnValue([]);
        if (kind === 'none') settings.expressions.api = 99;
        if (kind === 'extension-off') settings.disabledExtensions = ['expressions'];
        if (kind === 'no-sprites') runtime.getSpritesList.mockResolvedValue([]);
        if (kind === 'empty') message.mes = '';
        if (kind === 'unrecorded') delete message.force_avatar;
        if (kind === 'history') message.extra.neconyanExpression = { avatar: 'persona:robin.png', src: '/saved.png' };
        await runtime.applyPersonaExpression(0);
        await finish();
        expect(runner.requestPromptTransform).not.toHaveBeenCalled();
        expect(runtime.recordMessageExpression).not.toHaveBeenCalled();
    });

    test.each(['navigation', 'edit', 'delete', 'manual-selection', 'mode-change', 'disable-agent'])('discards a late result after %s', async change => {
        const { runtime, runner, agent, settings, chat, addPersona, finish } = setupPersona();
        const message = addPersona();
        runner.requestPromptTransform.mockImplementation(async () => {
            if (change === 'navigation') runtime.generation++;
            if (change === 'edit') message.mes = 'Changed';
            if (change === 'delete') chat.length = 0;
            if (change === 'manual-selection') runtime.captureExpressionTarget(message);
            if (change === 'mode-change') settings.expressions.api = 99;
            if (change === 'disable-agent') agent.enabled = false;
            return { output: 'joy' };
        });
        await runtime.applyPersonaExpression(0);
        await finish();
        expect(runner.requestPromptTransform).toHaveBeenCalledTimes(1);
        expect(runtime.recordMessageExpression).not.toHaveBeenCalled();
    });

    test('same-name personas keep separate sets when responses finish out of order', async () => {
        const { runtime, runner, addPersona, finish } = setupPersona();
        const first = addPersona();
        const second = addPersona('robin-alt.png', 'I feel calm.');
        let release;
        const response = new Promise(resolve => { release = resolve; });
        runner.requestPromptTransform.mockImplementationOnce(() => response).mockResolvedValueOnce({ output: 'neutral' });
        await runtime.applyPersonaExpression(0);
        await runtime.applyPersonaExpression(1);
        release({ output: 'joy' });
        await finish();
        expect(first.extra.neconyanExpression.src).toBe(`/characters/${await personaExpressionFolder('robin.png')}/joy.png`);
        expect(second.extra.neconyanExpression.src).toBe(`/characters/${await personaExpressionFolder('robin-alt.png')}/neutral.png`);
    });

    test('an invalid response preserves the manual default', async () => {
        const { runtime, runner, settings, addPersona, finish } = setupPersona();
        const src = `/characters/${await personaExpressionFolder('robin.png')}/neutral.png`;
        settings.expressions.personaSelections = { 'robin.png': src };
        runner.requestPromptTransform.mockResolvedValue({ output: 'anger' });
        const message = addPersona();
        await runtime.applyPersonaExpression(0);
        await finish();
        expect(message.extra.neconyanExpression.src).toBe(src);
        expect(runtime.recordMessageExpression).toHaveBeenCalledTimes(1);
    });
});

describe('Expressions Agent lifecycle', () => {
    test('QIG sharing resolves the current profile without overwriting the independent profile', async () => {
        const { agent, settings, runtime, store } = setup();
        expect(resolveExpressionsAgentProfile(agent, settings)).toBe('independent');
        settings.expressions.agentUseQigLlmProfile = true;
        settings['quick-image-gen'] = { llmOverrideEnabled: true, llmOverrideProfileId: 'shared-a' };
        expect(resolveExpressionsAgentProfile(agent, settings)).toBe('shared-a');
        settings['quick-image-gen'].llmOverrideProfileId = 'shared-b';
        expect(resolveExpressionsAgentProfile(agent, settings)).toBe('shared-b');
        settings.expressions.agentUseQigLlmProfile = false;
        expect(resolveExpressionsAgentProfile(agent, settings)).toBe('independent');
        await runtime.syncExpressionsAgentProfile();
        expect(agent.connectionProfile).toBe('independent');
        expect(store.saveAgent).not.toHaveBeenCalled();
    });

    test.each(['disabled', 'inline', 'hidden', 'manual'])('%s agents are not reported as ready', async state => {
        const { agent, runtime } = setup();
        if (state === 'disabled') agent.enabled = false;
        if (state === 'inline') agent.execution = 'inline';
        if (state === 'hidden') agent.hidden = true;
        if (state === 'manual') agent.companion.trigger = 'manual';
        expect((await runtime.getExpressionsAgentStatus()).status).toBe(state);
        expect(await runtime.isExpressionsAgentAvailable()).toBe(false);
    });

    test.each(['error', 'cancelled', 'pending'])('an earlier %s classification does not block a later completed reply', async status => {
        const { runtime, add } = setup();
        const old = add(status);
        const next = add('done', 'joy');
        await runtime.moduleWorker();
        expect(runtime.sendExpressionCall).toHaveBeenCalledWith('Cat', 'joy', expect.objectContaining({ target: expect.objectContaining({ message: next }) }));
        expect(Boolean(runtime.needsExpression(old))).toBe(status === 'pending');
    });

    test.each([[], [{ label: 'joy', files: [{}] }]].map(sprites => [sprites]))('missing sprites are generated even with an empty or incomplete sprite set', async sprites => {
        const { runtime, add, settings } = setup();
        settings.expressions.agentAutoGenerateSprites = true;
        runtime.spriteCache.Cat = sprites;
        add('done', 'anger');
        await runtime.moduleWorker();
        await Promise.resolve();
        expect(runtime.generateAndUploadExpressionSprite).toHaveBeenCalledTimes(1);
        expect(runtime.generateAndUploadExpressionSprite).toHaveBeenCalledWith('anger', 'Cat', expect.objectContaining({ generationTarget: { characterName: 'Cat', characterAvatar: 'Cat.png', uploadName: 'Cat.png' } }));
        await runtime.moduleWorker();
        expect(runtime.generateAndUploadExpressionSprite).toHaveBeenCalledTimes(1);
    });

    test('a folder that could not be read never starts an automatic draw', async () => {
        const { runtime, add, settings } = setup();
        settings.expressions.agentAutoGenerateSprites = true;
        delete runtime.spriteCache.Cat;
        runtime.failedSpriteFolders.add('Cat');
        add('done', 'anger');
        await runtime.moduleWorker();
        expect(runtime.generateAndUploadExpressionSprite).not.toHaveBeenCalled();
    });

    test('a missing sprite waits for an occupied generation slot instead of being forgotten', async () => {
        const { runtime, add, settings } = setup();
        settings.expressions.agentAutoGenerateSprites = true;
        runtime.inSpriteGeneration = true;
        const message = add('done', 'anger');
        await runtime.moduleWorker();
        expect(runtime.generateAndUploadExpressionSprite).not.toHaveBeenCalled();
        expect(runtime.needsExpression(message)).toBeTruthy();
        runtime.inSpriteGeneration = false;
        await runtime.moduleWorker();
        expect(runtime.generateAndUploadExpressionSprite).toHaveBeenCalledTimes(1);
    });

    test('delayed automatic generation keeps the classified author when a later speaker is present', async () => {
        const { runtime, add, settings } = setup();
        settings.expressions.agentAutoGenerateSprites = true;
        const original = add('done', 'anger');
        const later = add('pending');
        later.name = 'Another character';
        later.original_avatar = 'Other.png';
        await runtime.moduleWorker();
        expect(runtime.getExpressionGenerationTarget).toHaveBeenCalledWith('Cat', original);
    });

    test.each([['without', 'error', ''], ['with', 'done', 'anger']])('a saved copy that replaces a reply %s an Agent label during the wait is settled in the same pass', async (_label, status, content) => {
        const { runtime, chat, add, settings } = setup();
        settings.expressions.agentAutoGenerateSprites = true;
        const original = add(status, content);
        const copy = structuredClone(original);
        const read = runtime.getAgentExpressionState;
        // A server reply refreshing the same chat swaps the message for its saved copy while the label is read.
        runtime.getAgentExpressionState = async (...args) => {
            const state = await read(...args);
            chat[0] = copy;
            return state;
        };
        await runtime.moduleWorker();
        expect(runtime.needsExpression(copy)).toBeFalsy();
        // The copy equals the original field for field, so check which object each step was given.
        const sent = runtime.sendExpressionCall.mock.calls.map(([folder, label, options]) => [folder, label, options.target.message === copy]);
        const generated = runtime.getExpressionGenerationTarget.mock.calls.map(([folder, message]) => [folder, message === copy]);
        // With a label the sprite is shown, generated, then shown again.
        expect({ sent, generated }).toEqual(content ? { sent: [['Cat', content, true], ['Cat', content, true]], generated: [['Cat', true]] } : { sent: [], generated: [] });
        const calls = runtime.sendExpressionCall.mock.calls.length;
        runtime.getAgentExpressionState = jest.fn(read);
        await runtime.moduleWorker();
        expect(runtime.getAgentExpressionState).not.toHaveBeenCalled();
        expect(runtime.sendExpressionCall).toHaveBeenCalledTimes(calls);
    });

    test('loaded history stays untouched until its saved classification actually changes', async () => {
        const { runtime, agent, add } = setup();
        const message = add('done', 'joy');
        runtime.seedExpressionHistory();
        await runtime.moduleWorker();
        const update = jest.fn(() => runtime.moduleWorker());
        await runtime.onAgentExpressionUpdated({ messageIndex: 0, agentId: agent.id }, update);
        expect(update).not.toHaveBeenCalled();
        message.extra.inChatAgentCompanionResults[agent.id] = { status: 'done', content: 'anger' };
        await runtime.onAgentExpressionUpdated({ messageIndex: 0, agentId: agent.id }, update);
        expect(update).toHaveBeenCalledTimes(1);
        expect(runtime.sendExpressionCall).toHaveBeenCalledWith('Cat', 'anger', expect.any(Object));
    });

    test('an upload finishing after navigation does not redraw the new chat sprite list', async () => {
        const { runtime } = setup();
        let finish;
        runtime.fetch = () => new Promise(resolve => { finish = resolve; });
        runtime.getRequestHeaders = () => ({});
        runtime.fetchImagesNoCache = jest.fn();
        runtime.toastr = { error: jest.fn() };
        load(runtime, index, ['handleFileUpload']);
        const upload = runtime.handleFileUpload('/upload', { get: () => 'Cat' });
        runtime.generation++;
        finish({ ok: true, json: async () => ({}) });
        await expect(upload).resolves.toEqual({});
        expect(runtime.validateImages).not.toHaveBeenCalled();
        expect(runtime.fetchImagesNoCache).not.toHaveBeenCalled();
    });
});

describe('Expressions while the chat is still being written', () => {
    function classifierSetup() {
        const state = setup();
        const { runtime, settings } = state;
        settings.expressions.api = 1;
        settings.expressions.fallback_expression = 'neutral';
        settings.expressions.promptType = 'raw';
        Object.assign(runtime, {
            EXPRESSION_API: { agent: 4, none: 99, llm: 1 },
            is_send_press: false,
            isAgentWorkPending: jest.fn(() => false),
            getExpressionLabel: jest.fn(async () => 'joy'),
        });
        return state;
    }

    test.each(['a reply or Roleplay job', 'Agents'])('a classifier waits while %s may still save the chat', async busy => {
        const { runtime, add } = classifierSetup();
        const message = add('done');
        if (busy === 'Agents') runtime.isAgentWorkPending.mockReturnValue(true);
        else runtime.is_send_press = true;
        await runtime.moduleWorker();
        expect(runtime.getExpressionLabel).not.toHaveBeenCalled();
        expect(runtime.needsExpression(message)).toBeTruthy();

        runtime.is_send_press = false;
        runtime.isAgentWorkPending.mockReturnValue(false);
        await runtime.moduleWorker();
        expect(runtime.getExpressionLabel).toHaveBeenCalledTimes(1);
        expect(runtime.sendExpressionCall).toHaveBeenCalledWith('Cat', 'joy', expect.objectContaining({ target: expect.objectContaining({ message }) }));
        expect(runtime.needsExpression(message)).toBeFalsy();
    });

    test('a stopped classification is quiet and leaves the message for the next poll', async () => {
        const { runtime, add } = classifierSetup();
        const debug = jest.spyOn(console, 'debug').mockImplementation(() => {});
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const message = add('done');
            runtime.getExpressionLabel.mockRejectedValueOnce(new DOMException('Stopped', 'AbortError'));
            await runtime.moduleWorker();
            expect(runtime.sendExpressionCall).not.toHaveBeenCalled();
            expect(warn).not.toHaveBeenCalled();
            expect(runtime.needsExpression(message)).toBeTruthy();
        } finally {
            debug.mockRestore();
            warn.mockRestore();
        }
    });

    function labelSetup(request) {
        const { runtime, settings } = classifierSetup();
        const listeners = new Set();
        Object.assign(runtime, {
            toastr: { error: jest.fn(), warning: jest.fn() }, t: strings => strings[0],
            sampleClassifyText: text => text, waitUntilCondition: async () => true, online_status: 'connected',
            getExpressionsList: async () => ['joy', 'neutral'], getCustomLlmPrompt: () => 'Pick one.', getLlmPrompt: async () => 'Pick one.',
            eventSource: { on: (_, listener) => listeners.add(listener), removeListener: (_, listener) => listeners.delete(listener) },
            event_types: { TEXT_COMPLETION_SETTINGS_READY: 'ready' }, onTextGenSettingsReady: () => {},
            PROMPT_TYPE: { raw: 'raw', full: 'full' }, generateRaw: jest.fn(request), parseLlmResponse: response => response,
            isFalseBoolean: value => value === 'false',
        });
        load(runtime, index, ['getExpressionLabel', 'classifyCallback']);
        return { runtime, settings };
    }

    test('a stopped LLM classification shows no error and gives no fallback guess', async () => {
        const { runtime } = labelSetup(async () => { throw new DOMException('Stopped', 'AbortError'); });
        const debug = jest.spyOn(console, 'debug').mockImplementation(() => {});
        try {
            await expect(runtime.getExpressionLabel('I am thrilled!', 1)).rejects.toMatchObject({ name: 'AbortError' });
            await expect(runtime.classifyCallback({ api: 'llm' }, 'I am thrilled!')).resolves.toBe('');
            expect(runtime.toastr.error).not.toHaveBeenCalled();
        } finally {
            debug.mockRestore();
        }
    });

    test('a classifier that fails still reports it and falls back', async () => {
        const { runtime } = labelSetup(async () => { throw new Error('Provider rejected the request'); });
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
            await expect(runtime.getExpressionLabel('I am thrilled!', 1)).resolves.toBe('neutral');
            expect(runtime.toastr.error).toHaveBeenCalledTimes(1);
        } finally {
            error.mockRestore();
        }
    });

    function recordSetup() {
        const chat = [];
        const timers = [];
        const runtime = vm.createContext({
            console, chat, generation: 1, is_send_press: false,
            getChatGeneration: () => runtime.generation, getCurrentChatId: () => 'chat',
            getMessageExpressionAvatar: message => message?.original_avatar ?? null,
            getSavedMessageExpression: message => message?.extra?.neconyanExpression,
            ensureSwipes: () => {}, renderMessageExpression: () => {}, document: { querySelector: () => null },
            writeMessageExpression: (message, avatar, src) => {
                message.extra.neconyanExpression = { avatar, src };
                return true;
            },
            isAgentWorkPending: jest.fn(() => false),
            saveChatConditional: jest.fn(async () => true),
            toastr: { error: jest.fn() },
            setTimeout: (callback, delay) => timers.push({ callback, delay }),
            clearTimeout: () => {},
        });
        vm.runInContext('const expressionRequests = new WeakMap(); const unsavedExpressions = new WeakSet(); const deferredExpressionSaves = new Set(); let deferredExpressionSaveTimer = null; const DEFERRED_EXPRESSION_SAVE_MS = 1000;', runtime);
        load(runtime, core, ['followSavedExpressionCopy', 'captureExpressionTarget', 'isExpressionTargetCurrent', 'saveDeferredExpressions', 'recordMessageExpression']);
        const add = () => {
            const message = { name: 'Cat', original_avatar: 'Cat.png', mes: `Reply ${chat.length}`, extra: {} };
            chat.push(message);
            return runtime.captureExpressionTarget(message);
        };
        const runTimer = async () => {
            const timer = timers.shift();
            await timer.callback();
            return timer.delay;
        };
        return { runtime, timers, add, runTimer };
    }

    test('an expression shown during a reply or Agents is saved once they finish, not under them', async () => {
        const { runtime, timers, add, runTimer } = recordSetup();
        runtime.is_send_press = true;
        await expect(runtime.recordMessageExpression(add(), '/characters/Cat/joy.png')).resolves.toBe(true);
        await runtime.recordMessageExpression(add(), '/characters/Cat/anger.png');
        expect(runtime.saveChatConditional).not.toHaveBeenCalled();
        expect(timers).toHaveLength(2);
        timers.shift();

        runtime.is_send_press = false;
        runtime.isAgentWorkPending.mockReturnValue(true);
        expect(await runTimer()).toBe(1000);
        expect(runtime.saveChatConditional).not.toHaveBeenCalled();

        runtime.isAgentWorkPending.mockReturnValue(false);
        await runTimer();
        expect(runtime.saveChatConditional).toHaveBeenCalledTimes(1);
        expect(timers).toHaveLength(0);
    });

    test('a held-back expression is dropped when the chat changes, and an idle chat saves at once', async () => {
        const { runtime, timers, add, runTimer } = recordSetup();
        runtime.is_send_press = true;
        await runtime.recordMessageExpression(add(), '/characters/Cat/joy.png');
        runtime.is_send_press = false;
        runtime.generation++;
        await runTimer();
        expect(runtime.saveChatConditional).not.toHaveBeenCalled();

        await runtime.recordMessageExpression(add(), '/characters/Cat/joy.png');
        expect(runtime.saveChatConditional).toHaveBeenCalledTimes(1);
        expect(timers).toHaveLength(0);
    });
});
