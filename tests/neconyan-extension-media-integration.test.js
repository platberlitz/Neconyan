/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as generation from '../public/scripts/extensions/quick-image-gen/lib/generation.js';
import { GenerationRunManager, snapshotGenerationRunSettings, snapshotGenerationSettings } from '../public/scripts/extensions/quick-image-gen/lib/generation-run.js';
import { materializeAndValidateProviderOutput, readConstrainedNumber } from '../public/scripts/extensions/quick-image-gen/lib/client-orchestration.js';
import { normalizeProviderResult } from '../public/scripts/extensions/quick-image-gen/lib/provider-contract.js';
import { getProviderNegativePrompt } from '../public/scripts/extensions/quick-image-gen/lib/provider-capabilities.js';
import { buildTextAIRequestMessages } from '../public/scripts/extensions/quick-image-gen/lib/prompt-pipeline.js';
import { MAX_IMAGE_BYTES } from '../public/scripts/extensions/quick-image-gen/lib/security.js';
import { coerceSettingsFieldValue } from '../public/scripts/extensions/quick-image-gen/lib/settings-transfer.js';
import { getCharacterChatName, getCharacterDisplayName } from '../public/scripts/character-names.js';
import { assistantPrefillWasSkipped } from '../public/scripts/assistant-prefill.js';

const capabilityRegistryKey = Symbol.for('neconyan.extensionCapabilities');
const qigSource = readFileSync(fileURLToPath(new URL('../public/scripts/extensions/quick-image-gen/index.js', import.meta.url)), 'utf8');
const bridgeSource = readFileSync(fileURLToPath(new URL('../public/scripts/extensions/expressions/expression-sprite-bridge.js', import.meta.url)), 'utf8');

function getFunctionSource(name) {
    const asyncStart = qigSource.indexOf(`async function ${name}(`);
    const start = asyncStart >= 0 ? asyncStart : qigSource.indexOf(`function ${name}(`);
    expect(start).toBeGreaterThanOrEqual(0);
    const paramsStart = qigSource.indexOf('(', start);
    let parenDepth = 0;
    let bodyStart = -1;
    for (let index = paramsStart; index < qigSource.length; index++) {
        if (qigSource[index] === '(') parenDepth++;
        if (qigSource[index] === ')') {
            parenDepth--;
            if (parenDepth === 0) {
                bodyStart = qigSource.indexOf('{', index);
                break;
            }
        }
    }
    let braceDepth = 0;
    for (let index = bodyStart; index < qigSource.length; index++) {
        if (qigSource[index] === '{') braceDepth++;
        if (qigSource[index] === '}' && --braceDepth === 0) return qigSource.slice(start, index + 1);
    }
    throw new Error(`Unable to extract ${name}`);
}

function createQigContext(values = {}) {
    const context = vm.createContext({
        AbortController,
        AbortSignal,
        Array,
        Boolean,
        DOMException,
        Error,
        Map,
        Number,
        Object,
        Promise,
        Set,
        String,
        Symbol,
        WeakSet,
        clearTimeout,
        getCharacterChatName,
        getCharacterDisplayName,
        assistantPrefillWasSkipped,
        setTimeout,
        ...values,
    });
    return context;
}

function evaluateInContext(name, context) {
    const fn = vm.runInContext(`(${getFunctionSource(name)})`, context);
    context[name] = fn;
    return fn;
}

function evaluateFunction(name, values = {}) {
    return evaluateInContext(name, createQigContext(values));
}

function installCapabilityRegistry(entries) {
    Object.defineProperty(globalThis, capabilityRegistryKey, {
        configurable: true,
        value: new Map(entries),
    });
}

async function importConversationMedia({ characters, currentAvatar, state, render } = {}) {
    jest.resetModules();
    await jest.unstable_mockModule('../public/script.js', () => ({
        characters,
        default_user_avatar: 'user.png',
        getThumbnailUrl: jest.fn((_type, avatar) => avatar),
        getThumbnailUrlForViewport: jest.fn((_type, avatar) => avatar),
    }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/constants.js', () => ({
        DEFAULT_SETTINGS: { image_gen_prompt_template: '{{char}} in {{scene}}: {{appearance}}' },
        MAX_STACKED_PARTICIPANT_AVATARS: 4,
    }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/context.js', () => ({
        getActiveConversationBranch: jest.fn(() => null),
        getConversationGroupById: jest.fn(() => null),
        getConversationGroupIdForAvatar: jest.fn(() => null),
        getConversationPersonaId: jest.fn(() => 'persona-a'),
        getCurrentCharacter: jest.fn(() => characters.find(character => character.avatar === currentAvatar) || null),
        getCurrentCharAvatar: jest.fn(() => currentAvatar),
        getCurrentCharName: jest.fn(() => characters.find(character => character.avatar === currentAvatar)?.name || 'Character'),
    }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/partners.js', () => ({
        parseAvatarList: jest.fn(() => []),
    }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/shared-helpers.js', () => ({
        formatPromptText: jest.fn(value => String(value)),
    }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/render-scheduler.js', () => ({
        scheduleTimelineRender: render,
    }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/schedule.js', () => ({
        getCurrentActivityFromSchedule: jest.fn(() => ({ status: 'online' })),
        getStoredSchedule: jest.fn(() => null),
    }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/settings-store.js', () => ({
        getSettings: jest.fn(() => ({})),
    }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/state.js', () => ({
        conversationState: state,
    }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/thread-store.js', () => ({
        getConversationThread: jest.fn(() => []),
    }));
    await jest.unstable_mockModule('../public/scripts/i18n.js', () => ({ t: strings => strings.join(''), translate: text => text }));
    return import('../public/scripts/neconyan-conversation/media.js');
}

afterEach(() => {
    delete globalThis[capabilityRegistryKey];
    delete globalThis.toastr;
    delete globalThis.document;
    jest.restoreAllMocks();
});

describe('Conversation extension media integration', () => {
    test('Conversation media no longer renders pictures from the page', async () => {
        const qig = { ensureReady: jest.fn(), generateScopedImage: jest.fn() };
        installCapabilityRegistry([['quick-image-gen', qig]]);
        const state = { imageGenerationActive: false, imageGenerationAbortController: null };
        const media = await importConversationMedia({
            characters: [{ name: 'Conversation', avatar: 'conversation.png' }],
            currentAvatar: 'conversation.png',
            state,
            render: jest.fn(),
        });

        expect(media.generateConversationImage).toBeUndefined();
        expect(media.buildCharacterImagePrompt).toBeUndefined();
        expect(media.getCharacterImageDetails).toBeUndefined();
        expect(media.getCharacterForAvatar('conversation.png')?.name).toBe('Conversation');
        expect(qig.ensureReady).not.toHaveBeenCalled();
        expect(qig.generateScopedImage).not.toHaveBeenCalled();
        expect(state).toEqual({ imageGenerationActive: false, imageGenerationAbortController: null });
    });

    test('scoped context is immutable, explicit, and never exposes roleplay chat/group globals', () => {
        const roleplay = { name: 'Roleplay', avatar: 'roleplay.png' };
        const target = { name: 'Target', avatar: 'target.png', data: { extensions: { sd_character_prompt: { positive: 'target tags' } } } };
        const baseContext = {
            characterId: 0,
            characters: [roleplay, target],
            chat: [{ mes: 'roleplay history' }],
            chatId: 'roleplay-chat',
            group: { id: 'roleplay-group' },
            groupId: 'roleplay-group',
            groups: [{ id: 'roleplay-group' }],
            name1: 'Traveler',
            name2: 'Roleplay',
            persona: 'persona text',
        };
        const context = createQigContext({
            getContext: () => baseContext,
            normalizeContextLookupValue: value => String(value || '').toLowerCase(),
            snapshotGenerationSettings: value => JSON.parse(JSON.stringify(value)),
        });
        evaluateInContext('getContextCharactersList', context);
        evaluateInContext('freezeContextSnapshot', context);
        const createContext = evaluateInContext('createScopedCharacterGenerationContext', context);

        const scopedContext = createContext({ avatar: target.avatar, character: target });
        expect(scopedContext).toMatchObject({
            characterId: '1',
            chatId: '',
            group: null,
            groupId: null,
            name1: 'Traveler',
            name2: 'Target',
            persona: 'persona text',
            __qigScopedCharacter: true,
            __qigCharacterAvatar: 'target.png',
        });
        expect(scopedContext.chat).toEqual([]);
        expect(Object.isFrozen(scopedContext)).toBe(true);
        expect(Object.isFrozen(scopedContext.characters)).toBe(true);
        expect(Object.isFrozen(scopedContext.characters['1'])).toBe(true);
        // The scoped character is a snapshot: mutating the live roleplay object later
        // cannot leak into an in-flight scoped run.
        expect(scopedContext.characters['1']).not.toBe(target);
        expect(baseContext).toMatchObject({ characterId: 0, groupId: 'roleplay-group', name2: 'Roleplay' });
    });

    test('image prompts name a character by its Character name and card labels keep the Display name', () => {
        const kris = {
            name: 'Kris | The One Who Purrs',
            avatar: 'kris.png',
            description: 'A ginger cat.',
            data: { name: 'Kris | The One Who Purrs', nickname: 'Kris', description: 'A ginger cat.' },
        };
        const baseContext = { characterId: 0, characters: [kris], name1: 'Traveler', name2: 'Kris' };
        const context = createQigContext({
            getContext: () => baseContext,
            snapshotGenerationSettings: value => JSON.parse(JSON.stringify(value)),
        });
        for (const name of ['normalizeContextLookupValue', 'normalizeCardScopeKey', 'normalizeScopeLabel', 'formatCardScopeFallbackLabel',
            'uniqueStringList', 'truncateForContext', 'getCharacterCardTags', 'getContextCharactersList', 'getCharacterEntryById',
            'getCurrentCharacterEntry', 'getCurrentCardScopeInfo', 'freezeContextSnapshot']) {
            evaluateInContext(name, context);
        }
        const createContext = evaluateInContext('createScopedCharacterGenerationContext', context);
        const resolveProfile = evaluateInContext('resolveChatProfileContext', context);

        expect(context.getContextCharactersList(baseContext).map(entry => entry.name)).toEqual(['Kris']);
        expect(createContext({ avatar: 'kris.png' }).name2).toBe('Kris');
        expect(createContext({ characterName: 'Kris | The One Who Purrs' }).name2).toBe('Kris');
        expect(resolveProfile(baseContext)).toMatchObject({ charNames: ['Kris'], primaryCharName: 'Kris', charDescCombined: 'Kris: A ginger cat.' });
        expect(context.getCurrentCardScopeInfo(baseContext).cardLabel).toBe('Kris | The One Who Purrs');
    });

    test('scoped character settings use explicit target records without touching roleplay settings', () => {
        const charSettings = { target: { style: 'target-style', width: 768 } };
        const charRefImages = { target: { proxyRefImages: ['target-private.png'] } };
        const buildSettings = evaluateFunction('getScopedCharacterGenerationSettings', {
            applyCharScopedStateToGenerationSettings(settings, state) {
                if (!state) return;
                for (const key of ['style', 'width', 'height', 'proxyRefImages']) {
                    if (Object.hasOwn(state, key)) settings[key] = Array.isArray(state[key]) ? [...state[key]] : state[key];
                }
            },
            charRefImages,
            charSettings,
            charSettingsBaseState: { style: 'global-style', proxyRefImages: ['global.png'] },
            charSettingsOverrideApplied: true,
            clearCharacterReferenceSettings(settings) {
                settings.proxyRefImages = [];
                settings.customApiRefImages = [];
                settings.nanobananaRefImages = [];
                settings.nanogptRefImages = [];
                settings.localRefImage = '';
            },
            cloneCharScopedState: jest.fn(() => ({})),
            defaultSettings: {},
            getCharacterProviderReferences: (record, provider) => record?.[`${provider}RefImages`] || [],
            getScopedCharacterStoreValue: store => store.target,
            hasCharacterReferenceOverrides: record => Object.keys(record || {}).length > 0,
            normalizeCharacterReferenceRecord: record => record || {},
        });
        const roleplaySettings = {
            provider: 'proxy',
            style: 'roleplay-style',
            width: 512,
            proxyRefImages: ['roleplay-private.png'],
        };

        const scoped = buildSettings(roleplaySettings, { __qigScopedCharacter: true });
        expect(scoped).toEqual(expect.objectContaining({
            style: 'target-style',
            width: 768,
            proxyRefImages: ['target-private.png'],
        }));
        expect(roleplaySettings.proxyRefImages).toEqual(['roleplay-private.png']);

        delete charRefImages.target;
        const withoutTargetReference = buildSettings(roleplaySettings, { __qigScopedCharacter: true });
        expect(withoutTargetReference.proxyRefImages).toEqual([]);
    });

    test('QIG readiness follows complete initialization and propagates failure', async () => {
        let rejectInitialization;
        const initialization = new Promise((_resolve, reject) => { rejectInitialization = reject; });
        const ensureReady = evaluateFunction('ensureQuickImageGenReady', {
            quickImageGenInitializationPromise: initialization,
        });
        let settled = false;
        const readiness = ensureReady(0).finally(() => { settled = true; });
        await Promise.resolve();
        expect(settled).toBe(false);

        rejectInitialization(new Error('initialization failed'));
        await expect(readiness).rejects.toThrow('initialization failed');
    });

    test('scoped run snapshots preserve queued review revisions without reading roleplay context', () => {
        const settings = { reviewBeforeGenerate: true, style: 'global' };
        const scoped = { __qigScopedCharacter: true, chat: [] };
        const filters = [{ name: 'scoped filter' }];
        const context = createQigContext({
            getSettings: () => settings,
            getContext: jest.fn(),
            getScopedCharacterGenerationSettings: jest.fn(value => ({ ...value, style: 'scoped' })),
            getActiveFilters: jest.fn(() => filters),
            resolveContextualFilter: jest.fn(filter => filter),
            snapshotGenerationRunSettings,
            snapshotGenerationSettings,
            transientGenerationSettingsState: { current: null },
            reviewDisableRevision: 3,
            activeGenerationRun: null,
        });
        const snapshot = evaluateInContext('getGenerationSettingsForRun', context);
        const shouldReview = evaluateInContext('shouldReviewPrompt', context);
        const queued = snapshot(scoped);
        expect(queued).toMatchObject({ style: 'scoped', __qigReviewDisableRevision: 3, __qigActiveContextualFilters: filters });
        expect(queued.__qigActiveContextualFilters).not.toBe(filters);
        expect(context.getScopedCharacterGenerationSettings).toHaveBeenCalledWith(settings, scoped);
        expect(context.getActiveFilters).toHaveBeenCalledWith(scoped);
        expect(context.resolveContextualFilter).toHaveBeenCalledWith(filters[0], scoped);
        expect(shouldReview(queued)).toBe(true);

        context.reviewDisableRevision++;
        context.transientGenerationSettingsState.current = { value: queued };
        const resumed = snapshot(scoped);
        expect(resumed.__qigReviewDisableRevision).toBe(3);
        expect(shouldReview(resumed)).toBe(false);
        context.transientGenerationSettingsState.current = null;
        expect(shouldReview(snapshot(scoped))).toBe(true);
        expect(context.getContext).not.toHaveBeenCalled();
        expect(settings).toEqual({ reviewBeforeGenerate: true, style: 'global' });
    });

    test('Text AI override preserves the explicit context, request role, history and prefill', async () => {
        const scoped = { ConnectionManagerRequestService: {}, chat: [] };
        const settings = { llmOverrideProfileId: 'scoped-profile', llmOverrideMaxTokens: 100 };
        const history = [{ role: 'user', content: 'scoped history' }];
        const context = createQigContext({
            getContext: jest.fn(),
            buildOverrideChatHistory: jest.fn(() => history),
            buildTextAIRequestMessages,
            sendIsolatedConnectionManagerRequest: jest.fn(async () => 'answer'),
            runWithInternalLLMRequest: (_label, task) => task(),
            runSerializedTextAITask: task => task(),
            extractLLMResponseDetails: text => ({ text }),
            plural: () => 'chat message',
            log: jest.fn(),
        });
        const signal = new AbortController().signal;
        const callOverride = evaluateInContext('callOverrideLLM', context);
        await expect(callOverride('instruction', 'system context', signal, {
            settings, context: scoped, role: 'system', assistantPrefill: 'prefix',
        })).resolves.toBe('answer');
        expect(context.buildOverrideChatHistory).toHaveBeenCalledWith(settings, scoped);
        expect(context.sendIsolatedConnectionManagerRequest).toHaveBeenCalledWith(expect.objectContaining({
            service: scoped.ConnectionManagerRequestService,
            context: scoped,
            profileId: 'scoped-profile',
            signal,
            maxTokens: 100,
            messages: [
                { role: 'system', content: 'system context' },
                { role: 'system', content: 'instruction' },
                ...history,
                { role: 'assistant', content: 'prefix', prefill: true },
            ],
        }));
        expect(context.getContext).not.toHaveBeenCalled();
    });

    test('Text AI override sends 32000 tokens when no limit is saved', async () => {
        const scoped = { ConnectionManagerRequestService: {}, chat: [] };
        const context = createQigContext({
            LLM_OVERRIDE_MAX_TOKENS_DEFAULT: 32000,
            getContext: jest.fn(),
            buildOverrideChatHistory: jest.fn(() => []),
            buildTextAIRequestMessages,
            sendIsolatedConnectionManagerRequest: jest.fn(async () => 'answer'),
            runWithInternalLLMRequest: (_label, task) => task(),
            runSerializedTextAITask: task => task(),
            extractLLMResponseDetails: text => ({ text }),
            plural: () => 'chat message',
            log: jest.fn(),
        });
        const callOverride = evaluateInContext('callOverrideLLM', context);
        await callOverride('instruction', '', new AbortController().signal, {
            settings: { llmOverrideProfileId: 'scoped-profile' }, context: scoped,
        });
        expect(context.sendIsolatedConnectionManagerRequest).toHaveBeenCalledWith(expect.objectContaining({ maxTokens: 32000 }));
    });

    test('imported Text AI token limits keep values up to 64000', () => {
        expect(coerceSettingsFieldValue('llmOverrideMaxTokens', 32000)).toBe(32000);
        expect(coerceSettingsFieldValue('llmOverrideMaxTokens', 64000)).toBe(64000);
        expect(coerceSettingsFieldValue('llmOverrideMaxTokens', 64001)).toBe(64000);
        expect(coerceSettingsFieldValue('llmOverrideMaxTokens', 49)).toBe(50);
    });

    test('saved Text AI token limits survive load normalization up to 64000', () => {
        const context = createQigContext({
            readConstrainedNumber,
            defaultSettings: {
                width: 512, height: 512, steps: 20, cfgScale: 7, seed: -1,
                proxySteps: 20, proxyCfg: 7, proxySeed: -1, proxyTimeout: 600,
                proxyComfyTimeout: 300, proxyChatImageMaxTokens: 16384,
                llmOverrideMaxTokens: 32000, llmOverrideChatDepth: 0,
                batchCount: 1, hostedTimeout: 300,
            },
            SIZE_MIN: 64, SIZE_MAX: 2048, SIZE_STEP: 64, SEED_MAX: 0xffffffff,
            PROXY_CHAT_IMAGE_MAX_TOKENS_MIN: 1, PROXY_CHAT_IMAGE_MAX_TOKENS_MAX: 65536,
            LLM_OVERRIDE_MAX_TOKENS_MIN: 50,
            LLM_OVERRIDE_MAX_TOKENS_MAX: 64000,
        });
        const normalize = evaluateInContext('normalizeGenerationNumericSettings', context);
        const settings = { llmOverrideMaxTokens: 32000 };
        normalize(settings);
        expect(settings.llmOverrideMaxTokens).toBe(32000);
        settings.llmOverrideMaxTokens = 64001;
        normalize(settings);
        expect(settings.llmOverrideMaxTokens).toBe(64000);
    });

    test('multi-result finalization handles {images} payloads, picks the first success, and releases extras', async () => {
        const released = [];
        const context = createQigContext({
            attachResultFailures: (results, failures) => {
                results.failures = failures;
                return results;
            },
            collectSequentialResults: async (items, task) => {
                const results = [];
                const errors = [];
                for (const [index, item] of items.entries()) {
                    try {
                        const value = await task(item, index);
                        if (value != null) results.push(value);
                    } catch (error) {
                        errors.push({ index, error });
                    }
                }
                return { results, errors };
            },
            finalizeGeneratedEntry: jest.fn(async result => {
                if (result.url === 'broken.png') throw new Error('finalization failed');
                return { url: `final-${result.url}` };
            }),
            getProviderModelId: () => 'model-1',
            getResultFailures: () => [],
            normalizeProviderResult: result => (Array.isArray(result?.images)
                ? result.images.map(image => ({ url: image.url }))
                : [{ url: result.url }]),
            rememberRegenerationReferences: jest.fn(),
            releaseTransientProviderResult: value => released.push(value),
        });
        evaluateInContext('finalizeGeneratedResults', context);
        const finalizeFirst = evaluateInContext('finalizeFirstExternalResult', context);

        const providerResult = { images: [{ url: 'broken.png' }, { url: 'good.png' }, { url: 'extra.png' }] };
        const options = { commitGuard: jest.fn() };
        await expect(finalizeFirst(providerResult, 'prompt', 'negative', { provider: 'proxy' }, options))
            .resolves.toEqual({ url: 'final-good.png' });
        // The unused successful sibling was released; the winner was retained.
        expect(released).toContainEqual({ url: 'final-extra.png' });
        expect(released).not.toContainEqual({ url: 'final-good.png' });
    });

    test('external runs are serialized, cancellation-safe, and cancel the matching Comfy prompt', async () => {
        const context = createQigContext({
            activeExternalGenerationRun: null,
            externalGenerationTail: Promise.resolve(),
            nextExternalGenerationRunId: 1,
            activeGenerationRun: null,
            hideStatus: jest.fn(),
            log: jest.fn(),
        });
        const cancelledPrompts = [];
        context.cancelTrackedComfyPromptOnce = jest.fn(tracked => {
            cancelledPrompts.push(tracked.promptId);
            return Promise.resolve({ cancelled: true });
        });
        evaluateInContext('getAbortError', context);
        evaluateInContext('abortExternalGenerationRun', context);
        evaluateInContext('assertExternalGenerationRun', context);
        const enqueue = evaluateInContext('enqueueExternalGeneration', context);

        const order = [];
        let releaseFirst;
        const firstGate = new Promise(resolve => { releaseFirst = resolve; });
        let firstRun;
        let secondRun;

        const first = enqueue(async run => {
            firstRun = run;
            order.push('first:start');
            run.comfyPrompt = { promptId: 'prompt-1' };
            await firstGate;
            if (run.signal.aborted) throw context.getAbortError(run.signal);
            return 'first';
        });
        const second = enqueue(async run => {
            secondRun = run;
            order.push('second:start');
            return 'second';
        });

        await new Promise(resolve => setTimeout(resolve, 0));
        expect(order).toEqual(['first:start']);
        expect(context.activeExternalGenerationRun).toBe(firstRun);

        // Aborting the first run cancels its exact Comfy prompt and cannot clear
        // the second run's active state.
        context.abortExternalGenerationRun(firstRun);
        releaseFirst();
        await expect(first).rejects.toThrow();
        await expect(second).resolves.toBe('second');
        expect(order).toEqual(['first:start', 'second:start']);
        expect(cancelledPrompts).toEqual(['prompt-1']);
        expect(secondRun.id).toBeGreaterThan(firstRun.id);
        expect(context.activeExternalGenerationRun).toBeNull();

        // Late completion of the stale run cannot clear a newer active run either.
        context.activeExternalGenerationRun = { id: 99 };
        expect(() => context.assertExternalGenerationRun(firstRun)).toThrow();
        expect(context.activeExternalGenerationRun).toEqual({ id: 99 });
    });

    test('an edit chosen in the PixAI dialog never reaches another feature\'s run', async () => {
        const generator = jest.fn(async () => ({ url: '/user/images/test.png' }));
        const edit = { mode: 'inpaint' };
        const context = createQigContext({
            ...generation,
            activeGenerationRun: null,
            activeExternalGenerationRun: null,
            externalGenerationTail: Promise.resolve(),
            nextExternalGenerationRunId: 1,
            pendingPixaiEdit: edit,
            providerGenerators: { pixai: generator },
            PROVIDERS: { pixai: { name: 'PixAI' } },
            HOSTED_PROVIDER_IDS: new Set(),
            normalizeProviderResult,
            getProviderNegativePrompt,
            materializeAndValidateProviderOutput,
            normalizeProviderImageSource: source => source,
            verifyRenderableImage: jest.fn(async () => {}),
            releaseTransientBlobUrl: jest.fn(),
            getProviderModelId: () => 'test-model',
            hideStatus: jest.fn(),
        });
        for (const name of ['getAbortError', 'abortExternalGenerationRun', 'assertExternalGenerationRun', 'accountInlineGenerationOutput', 'releaseTransientProviderResult']) {
            evaluateInContext(name, context);
        }
        const enqueue = evaluateInContext('enqueueExternalGeneration', context);
        const generate = evaluateInContext('generateForProvider', context);

        await enqueue(run => generate('a lighthouse', '', { provider: 'pixai' }, run.signal, { externalRun: run }));
        expect(generator.mock.calls[0][4]).not.toHaveProperty('pixaiEdit');

        const interactive = new GenerationRunManager().start({}, { outputBudget: { count: 0, bytes: 0, error: null } });
        context.activeGenerationRun = interactive;
        await generate('a lighthouse', '', { provider: 'pixai' }, interactive.signal, {});
        expect(generator.mock.calls[1][4]).toHaveProperty('pixaiEdit', edit);
    });

    test('cancelling an external A1111 run interrupts only a server that is working on it', async () => {
        const interrupts = [];
        const context = createQigContext({
            activeGenerationRun: null,
            activeExternalGenerationRun: null,
            externalGenerationTail: Promise.resolve(),
            nextExternalGenerationRunId: 1,
            localCancellationBarriers: new Map(),
            corsFetch: jest.fn(async (url, options) => { interrupts.push([url, options.method]); return { ok: true }; }),
            log: jest.fn(),
            hideStatus: jest.fn(),
        });
        for (const name of ['getAbortError', 'interruptA1111Server', 'abortExternalGenerationRun']) evaluateInContext(name, context);
        const enqueue = evaluateInContext('enqueueExternalGeneration', context);

        const submitted = new AbortController();
        await expect(enqueue(async run => {
            expect(run.a1111InterruptUrl).toBe('');
            run.a1111InterruptUrl = 'http://127.0.0.1:7860';
            submitted.abort();
            expect(context.localCancellationBarriers.has('http://127.0.0.1:7860')).toBe(true);
            throw context.getAbortError(run.signal);
        }, submitted.signal)).rejects.toMatchObject({ name: 'AbortError' });
        expect(interrupts).toEqual([['http://127.0.0.1:7860/sdapi/v1/interrupt', 'POST']]);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(context.localCancellationBarriers.size).toBe(0);

        // Nothing submitted yet, or the interrupt option is off: the shared server is left alone.
        const waiting = new AbortController();
        await expect(enqueue(async run => {
            waiting.abort();
            throw context.getAbortError(run.signal);
        }, waiting.signal)).rejects.toMatchObject({ name: 'AbortError' });
        expect(interrupts).toHaveLength(1);

        const local = getFunctionSource('genLocal');
        const mark = local.indexOf('if (options.externalRun && s.a1111InterruptServer === true) options.externalRun.a1111InterruptUrl = baseUrl;');
        expect(mark).toBeGreaterThan(-1);
        expect(mark).toBeLessThan(local.indexOf('let res = await postA1111(requestPayload);'));
        expect(local.slice(local.lastIndexOf('finally {'))).toContain('options.externalRun.a1111InterruptUrl = ""');
    });

    test('a finished external run takes its progress bubble with it, unless Quick Image Gen is busy', async () => {
        const context = createQigContext({
            activeGenerationRun: null,
            activeExternalGenerationRun: null,
            externalGenerationTail: Promise.resolve(),
            nextExternalGenerationRunId: 1,
            hideStatus: jest.fn(),
        });
        evaluateInContext('getAbortError', context);
        evaluateInContext('abortExternalGenerationRun', context);
        const enqueue = evaluateInContext('enqueueExternalGeneration', context);
        await enqueue(async () => 'done');
        expect(context.hideStatus).toHaveBeenCalledTimes(1);
        context.activeGenerationRun = { id: 1 };
        await enqueue(async () => 'done');
        expect(context.hideStatus).toHaveBeenCalledTimes(1);
    });

    test('tracked Comfy prompt cancellation is deduplicated per prompt', async () => {
        const cancelTrackedComfyPrompt = jest.fn(async () => ({ cancelled: true }));
        const cancelOnce = evaluateFunction('cancelTrackedComfyPromptOnce', { cancelTrackedComfyPrompt });
        const tracked = { promptId: 'prompt-9' };

        const first = cancelOnce(tracked);
        const second = cancelOnce(tracked);
        expect(second).toBe(first);
        await first;
        expect(cancelTrackedComfyPrompt).toHaveBeenCalledTimes(1);
        await expect(cancelOnce({ promptId: '' })).resolves.toEqual(expect.objectContaining({ cancelled: false }));
    });

    test('provider submissions enforce active owners and independent external and interactive output budgets', async () => {
        const manager = new GenerationRunManager();
        const interactive = manager.start({}, { outputBudget: { count: 0, bytes: 0, error: null } });
        const outputs = [];
        const generator = jest.fn(async (_prompt, _negative, _settings, _signal, options) => {
            const output = options.reserveOutput(0);
            outputs.push(output);
            generation.accountGenerationOutputBytes(output, 64);
            return { url: '/user/images/test.png' };
        });
        const context = createQigContext({
            ...generation,
            activeGenerationRun: interactive,
            activeExternalGenerationRun: null,
            externalGenerationTail: Promise.resolve(),
            nextExternalGenerationRunId: 1,
            providerGenerators: { local: generator },
            PROVIDERS: { local: { name: 'Local' } },
            HOSTED_PROVIDER_IDS: new Set(),
            normalizeProviderResult,
            getProviderNegativePrompt,
            materializeAndValidateProviderOutput,
            normalizeProviderImageSource: source => source,
            verifyRenderableImage: jest.fn(async () => {}),
            releaseTransientBlobUrl: jest.fn(),
            getProviderModelId: () => 'test-model',
            hideStatus: jest.fn(),
        });
        for (const name of ['getAbortError', 'abortExternalGenerationRun', 'assertExternalGenerationRun', 'accountInlineGenerationOutput', 'releaseTransientProviderResult']) {
            evaluateInContext(name, context);
        }
        const enqueue = evaluateInContext('enqueueExternalGeneration', context);
        const generate = evaluateInContext('generateForProvider', context);
        const settings = { provider: 'local', localType: 'a1111' };
        const submit = (run, options = {}) => generate('portrait', '', settings, run.signal, options);
        let firstRun;
        await enqueue(async run => {
            firstRun = run;
            await expect(submit(run, { externalRun: run })).resolves.toMatchObject({ url: '/user/images/test.png' });
            expect(generator).toHaveBeenLastCalledWith('portrait', '', settings, run.signal, expect.objectContaining({ externalRun: run }));
            expect(outputs[0].budget).toBe(run.context.outputBudget);
            expect(run.context.outputBudget).toEqual({ count: 1, bytes: 64, error: null });
            expect(interactive.context.outputBudget).toEqual({ count: 0, bytes: 0, error: null });

            // A live external signal alone, or a forged owner borrowing the UI signal, is insufficient.
            await expect(submit(run)).rejects.toMatchObject({ name: 'AbortError' });
            await expect(submit(interactive, { externalRun: { ...run, signal: interactive.signal } })).rejects.toMatchObject({ name: 'AbortError' });
            await expect(submit(interactive, { externalRun: run })).rejects.toMatchObject({ name: 'AbortError' });
            expect(generator).toHaveBeenCalledTimes(1);
            await submit(interactive);
            expect(interactive.context.outputBudget).toEqual({ count: 1, bytes: 64, error: null });

            for (let index = 1; index < generation.MAX_BATCH_COUNT; index++) await submit(run, { externalRun: run });
            expect(run.context.outputBudget.count).toBe(generation.MAX_BATCH_COUNT);
            const submissions = generator.mock.calls.length;
            await expect(submit(run, { externalRun: run })).rejects.toMatchObject({ code: 'GENERATION_OUTPUT_LIMIT' });
            expect(generator).toHaveBeenCalledTimes(submissions);
        });
        const submissions = generator.mock.calls.length;
        await expect(submit(firstRun, { externalRun: firstRun })).rejects.toMatchObject({ name: 'AbortError' });
        expect(generator).toHaveBeenCalledTimes(submissions);

        await enqueue(async run => {
            expect(run.context.outputBudget).not.toBe(firstRun.context.outputBudget);
            expect(run.context.outputBudget).toEqual({ count: 0, bytes: 0, error: null });
            generator.mockImplementationOnce(async (_prompt, _negative, _settings, _signal, options) => {
                generation.accountGenerationOutputBytes(options.reserveOutput(0), MAX_IMAGE_BYTES);
                return { url: '/user/images/large.png' };
            });
            await submit(run, { externalRun: run });
            expect(run.context.outputBudget).toEqual({ count: 1, bytes: MAX_IMAGE_BYTES, error: null });
            await expect(submit(run, { externalRun: run })).rejects.toMatchObject({ code: 'GENERATION_OUTPUT_LIMIT' });
        });
        expect(generator).toHaveBeenCalledTimes(submissions + 1);

        const parent = new AbortController();
        await enqueue(async run => {
            parent.abort(new DOMException('Parent cancelled', 'AbortError'));
            await expect(submit(run, { externalRun: run })).rejects.toThrow('Parent cancelled');
            expect(run.context.outputBudget.count).toBe(0);
        }, parent.signal);
        expect(context.activeExternalGenerationRun).toBeNull();
        expect(context.activeGenerationRun).toBe(interactive);

        manager.finish(interactive);
        context.activeGenerationRun = manager.start({}, { outputBudget: { count: 0, bytes: 0, error: null } });
        await expect(submit(interactive)).rejects.toMatchObject({ name: 'AbortError' });
        manager.cancel();
        await expect(submit(context.activeGenerationRun)).rejects.toMatchObject({ name: 'AbortError' });
        context.activeGenerationRun = null;
        await expect(submit(interactive)).rejects.toMatchObject({ name: 'AbortError' });
        expect(generator).toHaveBeenCalledTimes(submissions + 1);
    });

    test('the sprite bridge uses only the activated QIG capability', async () => {
        jest.resetModules();
        globalThis.document = { getElementById: jest.fn(() => null) };
        const bridge = await import('../public/scripts/extensions/expressions/expression-sprite-bridge.js');

        // Without an activated capability the bridge declines instead of importing QIG.
        await expect(bridge.generateExpressionSpriteSheet(['joy'], { characterName: 'Mona' })).resolves.toBeNull();

        const qig = {
            ensureReady: jest.fn(async () => {}),
            getSettingsSnapshot: jest.fn(() => ({ negativePrompt: 'blurry' })),
            generateImage: jest.fn(async () => ({ url: 'sprite.png' })),
        };
        installCapabilityRegistry([['quick-image-gen', qig]]);

        await expect(bridge.generateExpressionSpriteSheet(['joy'], { characterName: 'Mona' })).resolves.toEqual({ imageUrl: 'sprite.png', grid: { columns: 1, rows: 1 } });
        expect(qig.generateImage).toHaveBeenCalledWith(
            expect.stringContaining('Mona'),
            expect.stringContaining('blurry'),
            expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );

        const sheet = await bridge.generateExpressionSpriteSheet(['joy', 'anger'], { characterName: 'Mona' });
        expect(sheet).toEqual({ imageUrl: 'sprite.png', grid: { columns: 2, rows: 1 } });

        // Stop aborts the in-flight capability signal.
        let capturedSignal = null;
        qig.generateImage.mockImplementationOnce(async (_prompt, _negative, { signal }) => {
            capturedSignal = signal;
            await new Promise(resolve => setTimeout(resolve, 5));
            if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
            return { url: 'late.png' };
        });
        const pending = bridge.generateExpressionSpriteSheet(['sad'], { characterName: 'Mona' });
        await Promise.resolve();
        expect(bridge.stopExpressionSpriteGeneration()).toBe(true);
        await expect(pending).rejects.toThrow('Aborted');
        expect(capturedSignal?.aborted).toBe(true);
    });

    test('no module imports the QIG entrypoint directly and lifecycle hooks are wired', async () => {
        expect(bridgeSource).not.toContain('quick-image-gen/index.js');
        expect(bridgeSource).toContain('extension-capabilities.js');

        // Canonical capability is registered at module scope with a clean unregister on disable.
        expect(qigSource).toContain('registerExtensionCapability(extensionName, quickImageGenCapability)');
        expect(qigSource).toContain('export function deactivate()');
        expect(qigSource).toContain('unregisterQuickImageGenCapability?.();');

        const qigManifest = JSON.parse(readFileSync(fileURLToPath(new URL('../public/scripts/extensions/quick-image-gen/manifest.json', import.meta.url)), 'utf8'));
        expect(qigManifest.hooks?.disable).toBe('deactivate');
        const ttsManifest = JSON.parse(readFileSync(fileURLToPath(new URL('../public/scripts/extensions/tts/manifest.json', import.meta.url)), 'utf8'));
        expect(ttsManifest.hooks?.activate).toBe('init');
        expect(ttsManifest.hooks?.disable).toBe('deactivate');
    });

    test('shared capability registry unregisters only its own registration', async () => {
        jest.resetModules();
        const registry = await import('../public/scripts/neconyan-conversation/extension-capabilities.js');

        const first = { id: 1 };
        const second = { id: 2 };
        const unregisterFirst = registry.registerExtensionCapability('demo', first);
        expect(registry.getExtensionCapability('demo')).toBe(first);

        registry.registerExtensionCapability('demo', second);
        // The stale unregister is a no-op once a newer registration replaced it.
        unregisterFirst();
        expect(registry.getExtensionCapability('demo')).toBe(second);
    });
});
