import { createHash } from 'node:crypto';
import { canonicalPromptMedia, createPromptMediaContext } from '../public/scripts/prompt-media-policy.js';
import { formatLocaleSlots } from '../public/scripts/localization-format.js';
import { uiText } from '../public/scripts/ui-text.js';
import { getCharacterChatName, getCharacterDisplayName } from '../public/scripts/character-names.js';
/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const capabilityRegistryKey = Symbol.for('neconyan.extensionCapabilities');
const ttsSource = readFileSync(fileURLToPath(new URL('../public/scripts/extensions/tts/index.js', import.meta.url)), 'utf8');

function getFunctionSource(name) {
    const asyncStart = ttsSource.indexOf(`async function ${name}(`);
    const exportedAsyncStart = ttsSource.indexOf(`export async function ${name}(`);
    const exportedStart = ttsSource.indexOf(`export function ${name}(`);
    let start = asyncStart >= 0 ? asyncStart : ttsSource.indexOf(`function ${name}(`);
    if (exportedAsyncStart >= 0) start = ttsSource.indexOf('async function', exportedAsyncStart);
    else if (exportedStart >= 0 && (start < 0 || exportedStart < start)) start = ttsSource.indexOf('function', exportedStart);
    expect(start).toBeGreaterThanOrEqual(0);
    const bodyStart = ttsSource.indexOf('{', ttsSource.indexOf(')', ttsSource.indexOf('(', start)));
    let depth = 0;
    for (let index = bodyStart; index < ttsSource.length; index++) {
        if (ttsSource[index] === '{') depth++;
        if (ttsSource[index] === '}' && --depth === 0) return ttsSource.slice(start, index + 1);
    }
    throw new Error(`Unable to extract ${name}`);
}

function createTtsContext(values = {}) {
    return vm.createContext({
        formatLocaleSlots,
        shownError: error => error?.message ?? String(error),
        t: (strings, ...slots) => strings.reduce((text, part, index) => text + slots[index - 1] + part),
        uiText,
        ...values,
    });
}

function evaluateInContext(name, context) {
    const fn = vm.runInContext(`(${getFunctionSource(name)})`, context);
    context[name] = fn;
    return fn;
}

function evaluateFunction(name, values = {}) {
    return evaluateInContext(name, createTtsContext(values));
}

function createProviderLoadContext(providers, values = {}) {
    const appends = [];
    const settingsRoot = {
        html: jest.fn(function () { appends.length = 0; return this; }),
        append: jest.fn(function (value) { appends.push(value); return this; }),
    };
    const context = createTtsContext({
        $: jest.fn(() => settingsRoot),
        console: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        extension_settings: { tts: {} },
        initVoiceMap: jest.fn(async () => {}),
        ttsProvider: null,
        ttsProviderName: undefined,
        ttsProviders: providers,
        ...values,
    });
    evaluateInContext('loadTtsProviderInternal', context);
    return { appends, context, settingsRoot };
}

function installCapabilityRegistry(entries) {
    Object.defineProperty(globalThis, capabilityRegistryKey, {
        configurable: true,
        value: new Map(entries),
    });
}

function createEpochAwareAddAudioJob(context, audioJobQueue) {
    // Mirrors the shipped addAudioJob epoch guard: stale-epoch chunks are dropped.
    return async function addAudioJob(response, char, epoch) {
        const current = context.isTtsEpochCurrent(epoch);
        current && audioJobQueue.push({ response, char, epoch });
        return current ? { audioBlob: response, mimeType: '' } : null;
    };
}

function preparedPlaybackContext() {
    const listeners = {};
    const context = createTtsContext({
        AbortController, Blob, setTimeout, clearTimeout, console: { debug: jest.fn(), log: jest.fn(), warn: jest.fn(), error: jest.fn() },
        DEFAULT_VOICE_MARKER: '[Default Voice]',
        extension_settings: { tts: { enabled: true, auto_generation: true } },
        window: { _ttsExtensionInitialized: true }, ttsShellInitializationPromise: null,
        ttsPlaybackEpoch: 1, preparedDownloads: new Set(), ttsGenerationAbortController: null,
        ttsJobQueue: [], audioJobQueue: [], currentTtsJob: null, currentAudioJob: null,
        audioQueueProcessorReady: true, audioQueuePumpPromise: null, audioPaused: false,
        audioElement: { play: jest.fn(), addEventListener: (name, callback) => { listeners[name] = callback; } },
        getBase64Async: jest.fn(async () => 'data:audio/wav;base64,AA=='),
        resetNarrateButtonIcon: jest.fn(), cancelTtsPlay: jest.fn(),
        wrapper: { update: jest.fn() }, toastr: { error: jest.fn() },
        fetch: jest.fn(async () => ({ ok: true, blob: async () => new Blob(['audio'], { type: 'audio/wav' }) })),
    });
    for (const name of ['isTtsEpochCurrent', 'beginPlayback', 'isTtsProcessing', 'resetTtsPlayback', 'completeCurrentAudioJob', 'playAudioData', 'processAudioJobQueue', 'addAudioJob', 'playPreparedAudio']) evaluateInContext(name, context);
    return { context, listeners };
}

async function importConversationTts() {
    jest.resetModules();
    await jest.unstable_mockModule('../public/scripts/prompt-media-client.js', () => ({
        promptAttachmentHash: value => createHash('sha256').update(canonicalPromptMedia(value)).digest('hex'),
        browserPromptMediaContext: (metadata = {}) => createPromptMediaContext({}, metadata),
    }));
    await jest.unstable_mockModule('../public/script.js', () => ({ name1: 'User' }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/thread-store-utils.js', () => ({
        getConversationAttachmentSummary: jest.fn(() => '[Attachment]'),
    }));
    return import('../public/scripts/neconyan-conversation/tts.js');
}

afterEach(() => {
    delete globalThis[capabilityRegistryKey];
    delete globalThis.toastr;
    jest.restoreAllMocks();
});

describe('TTS Conversation integration', () => {
    test('the speech queue worker starts once when enabled and stops when disabled', () => {
        const context = createTtsContext({
            extension_settings: { tts: { enabled: false }, disabledExtensions: [] },
            ttsWorkerTimer: null,
            UPDATE_INTERVAL: 1000,
            setInterval: jest.fn().mockReturnValue(0),
            clearInterval: jest.fn(),
            wrapper: { update: jest.fn() },
        });
        evaluateInContext('stopTtsWorker', context);
        evaluateInContext('syncTtsWorker', context);
        context.syncTtsWorker();
        expect(context.setInterval).not.toHaveBeenCalled();
        context.extension_settings.tts.enabled = true;
        context.syncTtsWorker();
        context.syncTtsWorker();
        expect(context.setInterval).toHaveBeenCalledTimes(1);
        const [tick, interval] = context.setInterval.mock.calls[0];
        expect(interval).toBe(1000);
        tick();
        expect(context.wrapper.update).toHaveBeenCalledTimes(1);
        context.extension_settings.tts.enabled = false;
        context.syncTtsWorker();
        expect(context.clearInterval).toHaveBeenCalledWith(0);
        expect(context.ttsWorkerTimer).toBeNull();
        context.extension_settings.tts.enabled = true;
        context.syncTtsWorker();
        expect(context.setInterval).toHaveBeenCalledTimes(2);
        context.extension_settings.disabledExtensions.push('tts');
        context.syncTtsWorker();
        context.syncTtsWorker();
        expect(context.clearInterval).toHaveBeenCalledTimes(2);
        expect(context.ttsWorkerTimer).toBeNull();
    });

    test('saved narration queues every part in order at its admitted playback speed', async () => {
        const conversationTts = await importConversationTts();
        const { context, listeners } = preparedPlaybackContext();
        context.extension_settings.tts.playback_rate = 2;
        const playPreparedAudio = jest.fn(context.playPreparedAudio);
        installCapabilityRegistry([['tts', { playPreparedAudio }]]);
        const record = { status: 'ready', job: 'saved-job', artifact: 'first', playbackRate: 0.75,
            artifacts: [{ artifact: 'first' }, { artifact: 'second' }, { artifact: 'third' }] };
        await expect(conversationTts.playConversationNarration(record, { name: 'Nova' })).resolves.toBe(true);
        expect(context.fetch.mock.calls.map(([url]) => url)).toEqual([
            '/api/jobs/saved-job/audio/first', '/api/jobs/saved-job/audio/second', '/api/jobs/saved-job/audio/third',
        ]);
        expect(context.audioJobQueue).toHaveLength(2);
        expect(context.currentAudioJob.playbackRate).toBe(0.75);
        listeners.canplay();
        expect(context.audioElement.playbackRate).toBe(0.75);
        for (const call of playPreparedAudio.mock.calls) expect(call[1]).toMatchObject({ speaker: 'Nova', playbackRate: 0.75 });
        context.resetTtsPlayback();
    });

    test('Stop during the first saved audio part prevents any later part from downloading', async () => {
        const conversationTts = await importConversationTts();
        const { context } = preparedPlaybackContext();
        const token = context.beginPlayback();
        context.fetch.mockImplementationOnce(async () => {
            context.resetTtsPlayback();
            return { ok: true, blob: async () => new Blob(['audio'], { type: 'audio/wav' }) };
        });
        installCapabilityRegistry([['tts', { playPreparedAudio: context.playPreparedAudio }]]);
        await expect(conversationTts.playConversationNarration({ status: 'ready', job: 'saved', artifact: 'one',
            artifacts: [{ artifact: 'one' }, { artifact: 'two' }] }, { name: 'Nova' }, () => true, token)).resolves.toBe(false);
        expect(context.fetch).toHaveBeenCalledTimes(1);
        expect(context.audioJobQueue).toHaveLength(0);
        expect(context.audioElement.play).not.toHaveBeenCalled();
        token.end();
    });

    test('saved audio rejects invalid rates and a malformed playlist before fetching', async () => {
        const conversationTts = await importConversationTts();
        const { context } = preparedPlaybackContext();
        installCapabilityRegistry([['tts', { playPreparedAudio: context.playPreparedAudio }]]);
        await expect(context.playPreparedAudio('/saved/audio', { playbackRate: 0 })).resolves.toBe(false);
        await expect(context.playPreparedAudio('/saved/audio', { playbackRate: Infinity })).resolves.toBe(false);
        await expect(conversationTts.playConversationNarration({ status: 'ready', job: 'saved', artifact: 'one',
            artifacts: [{ artifact: 'one' }, {}] }, { name: 'Nova' })).resolves.toBe(false);
        expect(context.fetch).not.toHaveBeenCalled();
    });

    test('Stop invalidates the token captured before a claim and during Kokoro readiness', async () => {
        const { context } = preparedPlaybackContext();
        const token = context.beginPlayback();
        expect(context.isTtsProcessing()).toBe(true);
        context.resetTtsPlayback();
        await expect(context.playPreparedAudio('/saved/audio', { token })).resolves.toBe(false);
        expect(context.fetch).not.toHaveBeenCalled();
        token.end();
        Object.assign(context, {
            ensureTtsProviderLoaded: async () => context.resetTtsPlayback(),
            initVoiceMap: async () => {}, hasVoiceMapForSpeaker: () => true,
            processAndQueueTtsMessage: jest.fn(),
        });
        const narrate = evaluateInContext('narrateTtsMessage', context);
        await expect(narrate({ name: 'Nova', mes: 'Hello' })).resolves.toBe(false);
        expect(context.processAndQueueTtsMessage).not.toHaveBeenCalled();
        expect(context.isTtsProcessing()).toBe(false);
    });

    test('a stalled prepared download is aborted at its deadline', async () => {
        jest.useFakeTimers();
        try {
            const { context } = preparedPlaybackContext();
            context.fetch.mockImplementation((_url, { signal }) => new Promise((_resolve, reject) => {
                signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            }));
            const pending = context.playPreparedAudio('/saved/audio');
            await jest.advanceTimersByTimeAsync(30000);
            await expect(pending).resolves.toBe(false);
            expect(context.isTtsProcessing()).toBe(false);
        } finally { jest.useRealTimers(); }
    });
    /* eslint-disable playwright/no-standalone-expect -- Jest test.each callbacks are test bodies. */
    test.each(['initialisation', 'download'])('Stop during prepared %s cancels pending audio', async phase => {
        const { context } = preparedPlaybackContext();
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        if (phase === 'initialisation') context.ttsShellInitializationPromise = gate;
        else context.fetch.mockImplementationOnce(async (_url, { signal }) => {
            await gate;
            signal.throwIfAborted();
        });
        const playing = context.playPreparedAudio('/saved/audio');
        expect(context.isTtsProcessing()).toBe(true);
        context.resetTtsPlayback();
        release();
        await expect(playing).resolves.toBe(false);
        expect(context.audioElement.play).not.toHaveBeenCalled();
        expect(context.audioJobQueue).toHaveLength(0);
        expect(context.isTtsProcessing()).toBe(false);
    });

    test.each(['body', 'conversion', 'queue', 'canplay'])('visibility is rechecked after the %s wait', async phase => {
        const { context, listeners } = preparedPlaybackContext();
        let visible = true;
        if (phase === 'body') context.fetch.mockResolvedValueOnce({ ok: true, blob: async () => {
            visible = false;
            return new Blob(['audio'], { type: 'audio/wav' });
        } });
        if (phase === 'conversion') context.getBase64Async.mockImplementationOnce(async () => { visible = false; return 'data:audio/wav;base64,AA=='; });
        if (phase === 'queue') context.audioQueueProcessorReady = false;
        await context.playPreparedAudio('/saved/audio', { isStillVisible: () => visible });
        visible = false;
        if (phase === 'queue') {
            context.audioQueueProcessorReady = true;
            await context.processAudioJobQueue();
        }
        listeners.canplay?.();
        expect(context.audioElement.play).not.toHaveBeenCalled();
        expect(context.currentAudioJob).toBeNull();
        expect(context.audioJobQueue).toHaveLength(0);
    });

    /* eslint-enable playwright/no-standalone-expect */
    test('prepared playback honours automatic narration being turned off before and during download', async () => {
        const { context } = preparedPlaybackContext();
        context.extension_settings.tts.auto_generation = false;
        await expect(context.playPreparedAudio('/saved/audio')).resolves.toBe(false);
        expect(context.fetch).not.toHaveBeenCalled();
        context.extension_settings.tts.auto_generation = true;
        context.fetch.mockResolvedValueOnce({ ok: true, blob: async () => {
            context.extension_settings.tts.enabled = false;
            return new Blob(['audio'], { type: 'audio/wav' });
        } });
        await expect(context.playPreparedAudio('/saved/audio')).resolves.toBe(false);
        expect(context.audioJobQueue).toHaveLength(0);
    });

    test('uses only the activated TTS capability while preserving manual narration', async () => {
        const conversationTts = await importConversationTts();
        await expect(conversationTts.narrateConversationMessage({ role: 'character', name: 'Mona', mes: 'Hello' })).resolves.toBe(false);

        const narrateTtsMessage = jest.fn(async () => true);
        installCapabilityRegistry([['tts', { narrateTtsMessage }]]);
        const message = { role: 'partner', name: 'Mona', mes: 'Hello', extra: { partner_avatar: 'mona.png' } };

        await expect(conversationTts.narrateConversationMessage(message)).resolves.toBe(true);
        expect(narrateTtsMessage).toHaveBeenCalledWith(expect.objectContaining({
            name: 'Mona',
            mes: 'Hello',
            is_user: false,
        }), expect.objectContaining({
            manual: false,
            force: false,
            isStillVisible: null,
            propagateErrors: true,
            unrestrictedVoiceMap: true,
        }));

        await expect(conversationTts.narrateConversationMessage(message, { manual: true, force: true })).resolves.toBe(true);
        expect(narrateTtsMessage).toHaveBeenLastCalledWith(expect.any(Object), expect.objectContaining({
            manual: true,
            force: true,
            unrestrictedVoiceMap: true,
        }));
    });

    test('Conversation reports capability failures instead of silently succeeding', async () => {
        const conversationTts = await importConversationTts();
        const narrateTtsMessage = jest.fn(async () => { throw new Error('provider offline'); });
        installCapabilityRegistry([['tts', { narrateTtsMessage }]]);
        globalThis.toastr = { warning: jest.fn(), info: jest.fn() };
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

        await expect(conversationTts.narrateConversationMessage(
            { role: 'character', name: 'Mona', mes: 'Hello' },
            { manual: true },
        )).resolves.toBe(false);
        expect(warn).toHaveBeenCalled();
        expect(globalThis.toastr.warning).toHaveBeenCalled();
        expect(narrateTtsMessage).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({ propagateErrors: true }));
    });

    test('auto narration only runs for the exact visible persona, group, and branch', async () => {
        jest.resetModules();
        const branches = new Map();
        const narrateConversationMessage = jest.fn(async () => true);
        const scheduleTimelineRender = jest.fn();
        const isConversationActiveThread = jest.fn((avatar, groupId, { branchId, personaId }) => (
            avatar === 'speaker.png'
            && groupId === 'group-a'
            && branchId === 'branch-a'
            && personaId === 'persona-a'
        ));
        const getActiveConversationBranch = jest.fn((_avatar, options = {}) => {
            const id = options.branchId || 'main';
            const key = `${options.personaId}|${options.groupId}|${id}`;
            if (!branches.has(key)) {
                branches.set(key, { id, messages: [], preview: '', updatedAt: 0 });
            }
            return branches.get(key);
        });

        await jest.unstable_mockModule('../public/scripts/RossAscends-mods.js', () => ({
            getMessageTimeStamp: jest.fn(() => 'now'),
        }));
        await jest.unstable_mockModule('../public/scripts/neconyan-conversation/constants.js', () => ({
            DEFAULT_BRANCH_ID: 'main',
            MAX_THREAD_MESSAGES: 100,
            SAFE_TOAST_OPTIONS: {},
        }));
        await jest.unstable_mockModule('../public/scripts/neconyan-conversation/context.js', () => ({
            getActiveConversationBranch,
            getConversationGroupIdForAvatar: jest.fn(() => 'group-a'),
            getConversationPersonaId: jest.fn(() => 'persona-a'),
            getConversationStore: jest.fn(() => ({ reminders: [] })),
            getConversationThreadStore: jest.fn(() => ({ activeBranchId: 'branch-a' })),
            getCurrentCharAvatar: jest.fn(() => 'speaker.png'),
            getCurrentCharName: jest.fn(() => 'Speaker'),
            parsePositiveInt: jest.fn(value => Number(value) || 0),
            persistConversationStore: jest.fn(),
        }));
        await jest.unstable_mockModule('../public/scripts/neconyan-conversation/notifications.js', () => ({
            isConversationActiveThread,
        }));
        await jest.unstable_mockModule('../public/scripts/neconyan-conversation/render-scheduler.js', () => ({
            scheduleTimelineRender,
        }));
        await jest.unstable_mockModule('../public/scripts/neconyan-conversation/settings-store.js', () => ({
            getConversationSessionMarker: jest.fn(() => 0),
            resetFollowupCount: jest.fn(),
            setConversationSessionMarker: jest.fn(),
            setLastUserActivity: jest.fn(),
        }));
        await jest.unstable_mockModule('../public/scripts/neconyan-conversation/typing.js', () => ({
            stripPreviewText: jest.fn(value => String(value || '').trim()),
        }));
        await jest.unstable_mockModule('../public/scripts/neconyan-conversation/thread-store-utils.js', () => ({
            getConversationAttachmentLabels: jest.fn(() => []),
            getConversationAttachmentSummary: jest.fn(() => ''),
            getConversationFileAttachments: jest.fn(() => []),
            getConversationMediaAttachments: jest.fn(() => []),
            getConversationMediaDisplay: jest.fn(() => ''),
            getConversationMediaIndex: jest.fn(() => 0),
            getConversationPromptMediaAttachments: jest.fn(() => []),
            hasConversationMessageContent: jest.fn(() => true),
            normalizeConversationStoredMessage: jest.fn(message => message),
            resolveConversationReminderBranchId: jest.fn(() => 'branch-a'),
            safeParseThread: jest.fn(messages => messages),
        }));
        await jest.unstable_mockModule('../public/scripts/neconyan-conversation/tts.js', () => ({
            narrateConversationMessage,
        }));

        const { appendConversationThreadMessage } = await import('../public/scripts/neconyan-conversation/thread-store.js');
        appendConversationThreadMessage('speaker.png', { mes: 'other persona', role: 'character' }, {
            branchId: 'branch-a',
            groupId: 'group-a',
            personaId: 'persona-b',
        });
        appendConversationThreadMessage('speaker.png', { mes: 'other group', role: 'character' }, {
            branchId: 'branch-a',
            groupId: 'group-b',
            personaId: 'persona-a',
        });
        appendConversationThreadMessage('speaker.png', { mes: 'other branch', role: 'character' }, {
            branchId: 'branch-b',
            groupId: 'group-a',
            personaId: 'persona-a',
        });

        const visibleMessage = appendConversationThreadMessage('speaker.png', { mes: 'visible', role: 'character' }, {
            branchId: 'branch-a',
            groupId: 'group-a',
            personaId: 'persona-a',
        });
        expect(narrateConversationMessage).toHaveBeenCalledTimes(1);
        expect(narrateConversationMessage).toHaveBeenCalledWith(visibleMessage, { isStillVisible: expect.any(Function) });
        expect(scheduleTimelineRender).toHaveBeenCalledTimes(1);

        // The revalidation callback tracks live thread identity, not a stale value.
        const { isStillVisible } = narrateConversationMessage.mock.calls[0][1];
        expect(isStillVisible()).toBe(true);
        isConversationActiveThread.mockReturnValue(false);
        expect(isStillVisible()).toBe(false);
    });

    test('narrate revalidates visibility immediately before enqueue; manual Speak is unaffected', async () => {
        const context = createTtsContext({
            DEFAULT_VOICE_MARKER: '[Default Voice]',
            console: { warn: jest.fn() },
            ensureTtsProviderLoaded: jest.fn(async () => {}),
            extension_settings: { tts: { enabled: true, auto_generation: true, narrate_user: true } },
            hasVoiceMapForSpeaker: jest.fn(() => true),
            initVoiceMap: jest.fn(async () => {}),
            processAndQueueTtsMessage: jest.fn(),
            resetTtsPlayback: jest.fn(),
            toastr: { info: jest.fn(), warning: jest.fn() },
            ttsShellInitializationPromise: Promise.resolve(),
            ttsPlaybackEpoch: 1,
            isTtsEpochCurrent: epoch => epoch === 1,
            window: { _ttsExtensionInitialized: true },
            wrapper: { update: jest.fn(async () => {}) },
        });
        const narrateTtsMessage = evaluateInContext('narrateTtsMessage', context);
        context.beginPlayback = () => null;
        const message = { name: 'Mona', mes: 'Hello' };

        let visible = true;
        context.initVoiceMap.mockImplementationOnce(async () => { visible = false; });
        await expect(narrateTtsMessage(message, { isStillVisible: () => visible })).resolves.toBe(false);
        expect(context.processAndQueueTtsMessage).not.toHaveBeenCalled();

        // Manual Speak ignores visibility revalidation entirely.
        await expect(narrateTtsMessage(message, { manual: true, isStillVisible: () => false })).resolves.toBe(true);
        expect(context.resetTtsPlayback).toHaveBeenCalledTimes(1);
        expect(context.processAndQueueTtsMessage).toHaveBeenCalledTimes(1);

        await expect(narrateTtsMessage(message, { isStillVisible: () => true })).resolves.toBe(true);
        expect(context.processAndQueueTtsMessage).toHaveBeenCalledTimes(2);
        // Auto narration retried provider readiness on each call instead of failing permanently.
        expect(context.ensureTtsProviderLoaded).toHaveBeenCalledTimes(3);
    });

    test('provider loads run in order and A -> B -> A ends on A without reusing the stale A promise', async () => {
        const createQueue = evaluateFunction('createTtsProviderLoadQueue');
        const releases = [];
        const events = [];
        const queue = createQueue(async provider => {
            events.push(`start:${provider}`);
            await new Promise(resolve => releases.push(resolve));
            events.push(`end:${provider}`);
            return provider;
        });

        const firstA = queue('A');
        expect(queue('A')).toBe(firstA);
        const b = queue('B');
        const secondA = queue('A');
        expect(secondA).not.toBe(firstA);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(events).toEqual(['start:A']);

        releases.shift()();
        await firstA;
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(events).toEqual(['start:A', 'end:A', 'start:B']);
        releases.shift()();
        await b;
        await new Promise(resolve => setTimeout(resolve, 0));
        releases.shift()();
        await secondA;
        expect(events).toEqual(['start:A', 'end:A', 'start:B', 'end:B', 'start:A', 'end:A']);
    });

    test('serialized provider queue continues after a failed load', async () => {
        const createQueue = evaluateFunction('createTtsProviderLoadQueue');
        const queue = createQueue(async provider => {
            if (provider === 'broken') throw new Error('broken');
            return provider;
        });

        await expect(queue('broken')).rejects.toThrow('broken');
        await expect(queue('working')).resolves.toBe('working');
    });

    test('built-in provider names stay synchronous while their modules load only when selected', async () => {
        class EdgeProvider {}
        const imported = [];
        const context = createTtsContext({
            TTS_PROVIDER_MODULES: {
                Edge: async () => { imported.push('Edge'); return EdgeProvider; },
                'OpenAI Compatible': async () => { imported.push('OpenAI Compatible'); return class OpenAICompatibleProvider {}; },
                Broken: async () => ({}),
            },
            _ttsProviders: null,
            lazyTtsProviderLoaders: new WeakSet(),
        });
        evaluateInContext('createLazyTtsProviderLoader', context);
        const getTtsProviders = evaluateInContext('getTtsProviders', context);
        const providers = getTtsProviders();

        expect(Object.keys(providers)).toEqual(['Edge', 'OpenAI Compatible', 'Broken']);
        expect(imported).toEqual([]);
        expect(providers.Edge).toEqual(expect.any(Function));
        await expect(providers.Edge()).resolves.toBe(EdgeProvider);
        expect(imported).toEqual(['Edge']);
        await expect(providers.Broken()).rejects.toThrow('TTS provider Broken did not load.');
    });

    test('selecting a built-in provider awaits only its loader', async () => {
        class SelectedProvider {
            settingsHtml = '<div>selected</div>';
            async loadSettings() {}
        }
        const imported = [];
        const loaders = new WeakSet();
        const selectedLoader = async () => { imported.push('Selected'); return SelectedProvider; };
        const otherLoader = async () => { imported.push('Other'); return class OtherProvider {}; };
        loaders.add(selectedLoader);
        loaders.add(otherLoader);
        const { appends, context, settingsRoot } = createProviderLoadContext({
            Selected: selectedLoader,
            Other: otherLoader,
        }, { lazyTtsProviderLoaders: loaders });

        const instance = await context.loadTtsProviderInternal('Selected');

        expect(instance).toBeInstanceOf(SelectedProvider);
        expect(context.ttsProvider).toBe(instance);
        expect(context.ttsProviderName).toBe('Selected');
        expect(imported).toEqual(['Selected']);
        expect(settingsRoot.html).toHaveBeenCalledWith('');
        expect(appends).toEqual(['<div>selected</div>']);
        expect(context.initVoiceMap).toHaveBeenCalledTimes(1);
    });

    test('a failed provider module load leaves the previous provider intact and can be retried', async () => {
        class RetryProvider {
            settingsHtml = '<div>retry</div>';
            async loadSettings() {}
        }
        let attempts = 0;
        const loaders = new WeakSet();
        const loader = async () => {
            attempts += 1;
            if (attempts === 1) throw new Error('provider module failed');
            return RetryProvider;
        };
        loaders.add(loader);
        const previousProvider = { dispose: jest.fn() };
        const { context, settingsRoot } = createProviderLoadContext({ Flaky: loader }, {
            extension_settings: { tts: { Flaky: {} } },
            lazyTtsProviderLoaders: loaders,
            ttsProvider: previousProvider,
            ttsProviderName: 'Previous',
        });

        await expect(context.loadTtsProviderInternal('Flaky')).rejects.toThrow('provider module failed');
        expect(attempts).toBe(1);
        expect(context.ttsProvider).toBe(previousProvider);
        expect(context.ttsProviderName).toBe('Previous');
        expect(previousProvider.dispose).not.toHaveBeenCalled();
        expect(settingsRoot.html).not.toHaveBeenCalled();

        const instance = await context.loadTtsProviderInternal('Flaky');
        expect(attempts).toBe(2);
        expect(instance).toBeInstanceOf(RetryProvider);
        expect(context.ttsProvider).toBe(instance);
        expect(context.ttsProviderName).toBe('Flaky');
        expect(previousProvider.dispose).toHaveBeenCalledTimes(1);
    });

    test('third-party registration accepts a class, keeps its name synchronous, and rejects collisions', () => {
        class ThirdPartyProvider {}
        const appends = [];
        const option = {
            textContent: null,
            value: null,
            attributes: {},
            val(value) { this.value = value; return this; },
            text(value) { this.textContent = value; return this; },
            attr(name, value) { this.attributes[name] = value; return this; },
        };
        const providerSelect = {
            append: jest.fn(value => { appends.push(value); return providerSelect; }),
        };
        const context = createTtsContext({
            $: jest.fn(selector => selector === '<option />' ? option : providerSelect),
            console: { info: jest.fn(), error: jest.fn() },
            extension_settings: { tts: { currentProvider: 'Third Party' } },
            loadTtsProvider: jest.fn(async () => {}),
            ttsProviders: { Edge: async () => class EdgeProvider {} },
        });
        const register = evaluateInContext('registerTtsProvider', context);

        expect(() => register('', ThirdPartyProvider)).toThrow('is not a valid string');
        expect(() => register('Third Party', {})).toThrow('is not a valid provider class');
        expect(() => register('Edge', ThirdPartyProvider)).toThrow('is already registered');
        register('Third Party', ThirdPartyProvider);
        expect(context.ttsProviders['Third Party']).toBe(ThirdPartyProvider);
        expect(appends.map(entry => [entry.value, entry.textContent])).toEqual([['Third Party', 'Third Party']]);
        expect(option.attributes['data-i18n-ignore']).toBe('');
        expect(context.loadTtsProvider).toHaveBeenCalledWith('Third Party');
        expect(() => register('Third Party', ThirdPartyProvider)).toThrow('is already registered');
    });

    test('lazy imports follow interleaved selections in serialized order', async () => {
        const imported = [];
        const context = createTtsContext({ lazyTtsProviderLoaders: new WeakSet() });
        evaluateInContext('createLazyTtsProviderLoader', context);
        const loaders = {
            A: context.createLazyTtsProviderLoader('A', async () => { imported.push('A'); return class AProvider {}; }),
            B: context.createLazyTtsProviderLoader('B', async () => { imported.push('B'); return class BProvider {}; }),
        };
        const createQueue = evaluateInContext('createTtsProviderLoadQueue', context);
        const queue = createQueue(async provider => (await loaders[provider]()).name);

        const firstA = queue('A');
        const b = queue('B');
        const secondA = queue('A');

        await expect(Promise.all([firstA, b, secondA])).resolves.toEqual(['AProvider', 'BProvider', 'AProvider']);
        expect(imported).toEqual(['A', 'B', 'A']);
    });

    test('provider modules are not statically imported by the TTS extension entrypoint', () => {
        const providerModules = [...ttsSource.matchAll(/^\s{4}(?:'([^']+)'|([A-Za-z0-9]+)): \(\) => import\('\.\/([^']+)\.js'\)/gm)];
        const names = providerModules.map(([, quoted, plain]) => quoted || plain);
        const files = providerModules.map(([, , , file]) => file);

        expect(names).toHaveLength(27);
        expect(new Set(names).size).toBe(27);
        expect(new Set(files).size).toBe(27);
        expect(names).toEqual(expect.arrayContaining(['Edge', 'ElevenLabs', 'OpenAI', 'OpenAI Compatible', 'System']));
        expect(ttsSource).not.toMatch(/^import\s+\{[^}]*Provider[^}]*\}\s+from\s+'\.\/(?:edge|elevenlabs|silerotts|gpt-sovits[^']*|system|novel|openai[^']*|xtts|vits|gsvi|sbvits2|alltalk|cosyvoice|speecht5|azure|google-[^']*|chatterbox|kokoro|tts-webui|pollinations|minimax|electronhub|chutes|volcengine)\.js';?$/m);
    });

    test('voice-map requests coalesce unrestricted and speaker flags without dropping either', async () => {
        const createInitializer = evaluateFunction('createTtsVoiceMapInitializer', { Set, Array, String, Boolean });
        let releaseFirst;
        const firstGate = new Promise(resolve => { releaseFirst = resolve; });
        const calls = [];
        const request = createInitializer(async (unrestricted, speakers) => {
            calls.push([unrestricted, [...speakers].sort()]);
            if (calls.length === 1) await firstGate;
        });

        const restricted = request(false, ['Mona']);
        expect(request(true, ['Rin'])).toBe(restricted);
        await Promise.resolve();
        expect(calls).toEqual([[false, ['Mona']]]);
        releaseFirst();
        await restricted;
        expect(calls).toEqual([[false, ['Mona']], [true, ['Rin']]]);

        const failingRequest = createInitializer(async () => { throw new Error('voices failed'); });
        await expect(failingRequest(false)).rejects.toThrow('voices failed');
    });

    test('unrestricted voice maps include the persona and requested speakers with multivoice expansion', () => {
        const context = createTtsContext({
            DEFAULT_VOICE_MARKER: '[Default Voice]',
            extension_settings: { tts: { multi_voice_enabled: true } },
            getCharacterChatName,
            getContext: () => ({
                characters: [{ name: 'Roleplay' }],
                groupId: null,
                name1: 'Traveler',
                name2: 'Roleplay',
            }),
            onlyUnique: (value, index, array) => array.indexOf(value) === index,
        });
        evaluateInContext('expandCharactersForMultiVoice', context);
        const getCharacters = evaluateInContext('getCharacters', context);

        const names = getCharacters(true, ['Mona']);
        expect(names).toContain('[Default Voice]');
        expect(names).toContain('Traveler ("Quotes")');
        expect(names).toContain('Mona ("Quotes")');
        expect(names).toContain('Mona (*Text inside asterisks*)');
        expect(names).toContain('Mona (Other text)');

        context.extension_settings.tts.multi_voice_enabled = false;
        const plain = getCharacters(true, ['Mona']);
        expect(plain).toEqual(expect.arrayContaining(['[Default Voice]', 'Roleplay', 'Traveler', 'Mona']));
    });

    test('voice map rows use the Character name the chat shows and keep voices saved under the Display name', async () => {
        const kris = { name: 'Kris | The One Who Purrs', avatar: 'kris.png', data: { nickname: 'Kris' } };
        const lyra = { name: 'Lyra', avatar: 'lyra.png', data: {} };
        const provider = { checkReady: async () => {}, fetchTtsVoiceObjects: async () => [{ name: 'Alto' }, { name: 'Bass' }] };
        const chat = { characters: [kris, lyra], groupId: null, groups: [{ id: 'g', members: ['kris.png', 'lyra.png'] }], name1: 'Traveler', name2: 'Kris' };
        const context = createTtsContext({
            DEFAULT_VOICE_MARKER: '[Default Voice]',
            DISABLED_VOICE_MARKER: 'disabled',
            LOCALIZED_DISABLED_VOICE_LABELS: new Set(),
            MULTI_VOICE_SUFFIXES: [' ("Quotes")', ' (*Text inside asterisks*)', ' (Other text)'],
            $: () => ({ empty() {} }),
            Object, Set,
            VoiceMapEntry: class { constructor(name, voiceId) { Object.assign(this, { name, voiceId }); } addUI() {} },
            extension_settings: { tts: { enabled: true, multi_voice_enabled: false, Mock: { voiceMap: { 'Kris | The One Who Purrs': 'Alto' } } } },
            getCharacterChatName,
            getCharacterDisplayName,
            getContext: () => chat,
            onlyUnique: (value, index, array) => array.indexOf(value) === index,
            setTtsStatus: () => {},
            ttsProvider: provider,
            ttsProviderName: 'Mock',
            updateVoiceMap: () => {},
            voiceMapEntries: [],
        });
        for (const name of ['expandCharactersForMultiVoice', 'normalizeSavedVoiceId', 'findSavedVoiceMapKey']) evaluateInContext(name, context);
        const getCharacters = evaluateInContext('getCharacters', context);
        const initVoiceMapInternal = evaluateInContext('initVoiceMapInternal', context);
        const rows = async () => {
            await initVoiceMapInternal(false, [], provider, 'Mock');
            return Object.fromEntries(context.voiceMapEntries.map(entry => [entry.name, entry.voiceId]));
        };

        // Messages carry the Character name, so solo, group and unrestricted rows must too.
        expect(getCharacters(false)).toEqual(['[Default Voice]', 'Traveler', 'Kris']);
        expect(getCharacters(true)).toEqual(['[Default Voice]', 'Kris', 'Lyra', 'Traveler']);
        chat.groupId = 'g';
        expect(getCharacters(false)).toEqual(['[Default Voice]', 'Traveler', 'Kris', 'Lyra']);
        chat.groupId = null;

        // A voice saved before the card had a Character name still reaches the Character name row.
        expect(await rows()).toEqual({ '[Default Voice]': 'disabled', Traveler: '[Default Voice]', Kris: 'Alto' });
        const saved = context.extension_settings.tts.Mock.voiceMap;
        saved.Kris = 'Bass';
        expect((await rows()).Kris).toBe('Bass');

        context.extension_settings.tts.multi_voice_enabled = true;
        delete saved.Kris;
        saved['Kris | The One Who Purrs ("Quotes")'] = 'Bass';
        expect(await rows()).toMatchObject({ 'Kris ("Quotes")': 'Bass', 'Kris (*Text inside asterisks*)': '[Default Voice]' });

        // Two cards sharing a Character name give no single older entry to borrow.
        chat.characters = [kris, { name: 'Kris the Second', avatar: 'kris2.png', data: { nickname: 'Kris' } }];
        expect((await rows())['Kris ("Quotes")']).toBe('[Default Voice]');
    });

    test('speaker mapping resolves expanded multivoice keys and gates enqueue', () => {
        const context = createTtsContext({
            DEFAULT_VOICE_MARKER: '[Default Voice]',
            DISABLED_VOICE_MARKER: 'disabled',
            extension_settings: { tts: { multi_voice_enabled: false } },
            voiceMap: {},
        });
        evaluateInContext('resolveSpeakerVoiceMapEntry', context);
        const hasVoiceMapForSpeaker = evaluateInContext('hasVoiceMapForSpeaker', context);

        expect(hasVoiceMapForSpeaker('Mona')).toBe(false);
        context.voiceMap.Mona = '[Default Voice]';
        expect(hasVoiceMapForSpeaker('Mona')).toBe(false);
        context.voiceMap['[Default Voice]'] = 'voice-default';
        expect(hasVoiceMapForSpeaker('Mona')).toBe(true);

        context.extension_settings.tts.multi_voice_enabled = true;
        expect(hasVoiceMapForSpeaker('Rin')).toBe(false);
        context.voiceMap['Rin ("Quotes")'] = 'voice-dialogue';
        context.voiceMap['Rin (*Text inside asterisks*)'] = 'voice-action';
        context.voiceMap['Rin (Other text)'] = 'voice-other';
        expect(hasVoiceMapForSpeaker('Rin')).toBe(true);
        // Plain-name lookups (e.g. /speak) resolve through the expanded key.
        expect(context.resolveSpeakerVoiceMapEntry('Rin')).toBe('voice-other');
    });

    function createMutexQueueScenario(SimpleMutex) {
        // Mirrors processTtsQueue(): each worker pass drains one job, then must
        // wake itself up again while SimpleMutex is still marked busy.
        return async function runScenario(scheduleWakeupFactory) {
            const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
            const processed = [];
            const ttsJobQueue = ['job1', 'job2'];
            let scheduleWakeup;
            const wrapper = new SimpleMutex(async () => {
                const job = ttsJobQueue.shift();
                await Promise.resolve();
                job && processed.push(job);
                ttsJobQueue.length > 0 && scheduleWakeup();
            });
            scheduleWakeup = scheduleWakeupFactory(wrapper);
            await wrapper.update();
            await delay(15);
            return processed;
        };
    }

    test('queue wakeup survives real SimpleMutex release timing where a microtask is swallowed', async () => {
        const { SimpleMutex } = await import('../public/scripts/util/SimpleMutex.js');
        const runScenario = createMutexQueueScenario(SimpleMutex);

        // A microtask wakeup runs before SimpleMutex clears isBusy and is dropped.
        const microtaskResult = await runScenario(wrapper => () => queueMicrotask(() => void wrapper.update()));
        expect(microtaskResult).toEqual(['job1']);

        // The shipped macrotask wakeup observes the released mutex and drains the queue.
        const macrotaskResult = await runScenario(wrapper => {
            const context = createTtsContext({ setTimeout, wrapper });
            return evaluateInContext('scheduleTtsQueueWakeup', context);
        });
        expect(macrotaskResult).toEqual(['job1', 'job2']);
    });

    test('epoch guards discard late chunks and every started job gets one terminal event', async () => {
        const emitted = [];
        const audioJobQueue = [];
        const context = createTtsContext({
            AbortController,
            AbortSignal,
            Promise,
            Symbol,
            addAudioJob: undefined,
            audioJobQueue,
            completeTtsJob: jest.fn(),
            currentTtsJob: { id: 7 },
            eventSource: { emit: jest.fn(async (event, payload) => { emitted.push([event, payload]); }) },
            event_types: { TTS_JOB_STARTED: 'started', TTS_AUDIO_READY: 'ready', TTS_JOB_COMPLETE: 'complete' },
            extension_settings: { rvc: { enabled: false } },
            isTtsProcessing: () => false,
            processAudioJobQueue: jest.fn(async () => {}),
            ttsGenerationAbortController: null,
            ttsPlaybackEpoch: 1,
            ttsProvider: null,
        });
        context.globalThis = context;
        evaluateInContext('isTtsEpochCurrent', context);
        context.addAudioJob = createEpochAwareAddAudioJob(context, audioJobQueue);
        evaluateInContext('pumpAsyncTtsResponses', context);
        const tts = evaluateInContext('tts', context);

        // Success path: single response, terminal success, provider got an abort signal.
        let providerSignal = null;
        context.ttsProvider = {
            generateTts: jest.fn(async (_text, _voice, _key, signal) => {
                providerSignal = signal;
                return 'chunk';
            }),
        };
        await tts('hello', 'voice-1', 'Mona');
        expect(providerSignal).toBeInstanceOf(AbortSignal);
        expect(audioJobQueue).toHaveLength(1);
        expect(context.completeTtsJob).toHaveBeenCalledTimes(1);
        expect(emitted.filter(([event]) => event === 'complete')).toEqual([
            ['complete', expect.objectContaining({ status: 'success' })],
        ]);

        // Cancellation path: reset (epoch bump) between generator chunks.
        emitted.length = 0;
        audioJobQueue.length = 0;
        context.completeTtsJob.mockClear();
        let releaseSecond;
        const secondGate = new Promise(resolve => { releaseSecond = resolve; });
        async function* chunks() {
            yield 'first';
            await secondGate;
            yield 'second';
        }
        context.ttsProvider = { generateTts: jest.fn(async () => chunks()) };
        const cancelled = tts('hello again', 'voice-1', 'Mona');
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(audioJobQueue).toHaveLength(1);
        context.ttsPlaybackEpoch = 2;
        context.currentTtsJob = null;
        context.ttsGenerationAbortController?.abort();
        releaseSecond();
        await cancelled;

        expect(audioJobQueue).toHaveLength(1);
        expect(context.completeTtsJob).not.toHaveBeenCalled();
        expect(emitted.filter(([event]) => event === 'complete')).toEqual([
            ['complete', expect.objectContaining({ status: 'cancelled' })],
        ]);
    });

    test('a failed provider job still emits exactly one terminal failure event', async () => {
        const emitted = [];
        const context = createTtsContext({
            AbortController,
            AbortSignal,
            Promise,
            Symbol,
            addAudioJob: async () => null,
            completeTtsJob: jest.fn(),
            currentTtsJob: { id: 3 },
            eventSource: { emit: jest.fn(async (event, payload) => { emitted.push([event, payload]); }) },
            event_types: { TTS_JOB_STARTED: 'started', TTS_AUDIO_READY: 'ready', TTS_JOB_COMPLETE: 'complete' },
            extension_settings: { rvc: { enabled: false } },
            ttsGenerationAbortController: null,
            ttsPlaybackEpoch: 1,
            ttsProvider: { generateTts: jest.fn(async () => { throw new Error('provider exploded'); }) },
        });
        context.globalThis = context;
        evaluateInContext('isTtsEpochCurrent', context);
        evaluateInContext('pumpAsyncTtsResponses', context);
        const tts = evaluateInContext('tts', context);

        await expect(tts('text', 'voice', 'Mona')).rejects.toThrow('provider exploded');
        expect(emitted.filter(([event]) => event === 'complete')).toEqual([
            ['complete', expect.objectContaining({ status: 'error' })],
        ]);
        expect(context.completeTtsJob).not.toHaveBeenCalled();
    });

    function narrationQueue(ttsImpl) {
        const context = createTtsContext({
            Error, TypeError,
            console: { debug: jest.fn(), log: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
            toastr: { error: jest.fn(), info: jest.fn() },
            safeClone: value => structuredClone(value),
            extension_settings: { tts: { enabled: true, narrate_by_paragraphs: true, multi_voice_enabled: false } },
            power_user: { allow_name2_display: true },
            DEFAULT_VOICE_MARKER: '[Default Voice]', DISABLED_VOICE_MARKER: 'disabled',
            voiceMap: { Mona: 'mona-voice' },
            ttsProvider: { getVoice: jest.fn(async name => ({ voice_id: name })) },
            ttsJobQueue: [], currentTtsJob: null, audioPaused: false,
            substituteParams: text => text,
            filterTtsAsterisks: text => text,
            localizeMessage: text => text,
            parseMessageSegments: text => text.split('|').map(part => ({ type: 'other', text: part.trim() })),
            completeTtsJob: jest.fn(() => { context.currentTtsJob = null; }),
            scheduleTtsQueueWakeup: jest.fn(),
            resetTtsPlayback: jest.fn(),
            getContext: () => ({ chat: [] }),
        });
        context.tts = jest.fn(async text => {
            await ttsImpl(text);
            context.currentTtsJob = null;
        });
        for (const name of ['createTtsBatch', 'getTtsQueueErrorMessage', 'isTtsConnectionError', 'settleTtsQueueFailure', 'processAndQueueTtsMessage', 'processTtsQueue', 'playFullConversation']) {
            evaluateInContext(name, context);
        }
        const drain = async () => {
            for (let pass = 0; pass < 50 && (context.ttsJobQueue.length || context.currentTtsJob); pass++) {
                await context.processTtsQueue();
            }
        };
        return { context, drain, spoken: () => context.tts.mock.calls.map(([text]) => text) };
    }

    test('a voice provider that cannot be reached is reported once per message and the rest of it is dropped', async () => {
        const { context, drain, spoken } = narrationQueue(async () => { throw new TypeError('Failed to fetch'); });
        context.processAndQueueTtsMessage({ name: 'Mona', mes: 'One | Two\nThree | Four' }, 4);
        context.processAndQueueTtsMessage({ name: 'Mona', mes: 'Later' }, 5);

        await drain();

        // The first part fails; the rest of message 4 is not tried. Message 5 is its own request.
        expect(spoken()).toEqual(['One', 'Later']);
        expect(context.toastr.error.mock.calls).toEqual([['Failed to fetch'], ['Failed to fetch']]);
        expect(context.ttsJobQueue).toEqual([]);
    });

    test('reading a whole conversation stops at the first unreachable provider, with one notice', async () => {
        const { context, drain, spoken } = narrationQueue(async () => { throw new Error('HTTP 503: Service Unavailable'); });
        context.getContext = () => ({ chat: [{ name: 'Mona', mes: 'First' }, { name: 'Mona', mes: 'Second' }, { name: 'Mona', mes: 'Third' }] });

        context.playFullConversation();
        await drain();

        expect(spoken()).toEqual(['First']);
        expect(context.toastr.error).toHaveBeenCalledTimes(1);
    });

    test('a failure that is not about the connection is shown once and the other parts still play', async () => {
        const { context, drain, spoken } = narrationQueue(async text => {
            if (text !== 'Three') throw new Error('HTTP 400: Voice not allowed');
        });
        context.processAndQueueTtsMessage({ name: 'Mona', mes: 'One | Two\nThree' }, 4);

        await drain();

        expect(spoken()).toEqual(['One', 'Two', 'Three']);
        expect(context.toastr.error.mock.calls).toEqual([['HTTP 400: Voice not allowed']]);
        expect(context.console.warn).toHaveBeenCalledWith('Text to speech failed again:', expect.any(Error));
    });

    test.each([
        [new TypeError('Failed to fetch'), true],
        [new TypeError('NetworkError when attempting to fetch resource.'), true],
        [new Error('HTTP 429: Too Many Requests'), true],
        [new Error('HTTP 502: Bad Gateway'), true],
        [Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' }), true],
        [new Error('HTTP 401: Unauthorized'), false],
        [new TypeError('Cannot read properties of undefined'), false],
        ['Mona not in voicemap. Configure character in extension settings voice map', false],
    ])('%s counts as a connection failure: %s', (error, expected) => {
        const { context } = narrationQueue(async () => {});
        expect(context.isTtsConnectionError(error)).toBe(expected);
    });

    test('missing voice shows one toast with data-i18n-ignore, schedules wakeup, and lets other speakers play', async () => {
        const { context, drain, spoken } = narrationQueue(async () => {});
        const toastHandles = [];
        context.voiceMap = { Mona: 'mona-voice', Vera: 'vera-voice', Rin: 'rin-voice' };
        context.ttsProvider.getVoice = jest.fn(async name => {
            if (name === 'mona-voice') return { voice_id: null };
            if (name === 'vera-voice') return undefined;
            return { voice_id: 'rin-voice' };
        });
        context.toastr.error = jest.fn(() => {
            const attr = jest.fn();
            const find = jest.fn(() => ({ attr }));
            toastHandles.push({ find, attr });
            return { find };
        });

        context.processAndQueueTtsMessage({ name: 'Mona', mes: 'One | Two\nThree' }, 4);
        context.processAndQueueTtsMessage({ name: 'Vera', mes: 'Missing object' }, 5);
        context.processAndQueueTtsMessage({ name: 'Rin', mes: 'Still speaks' }, 6);

        // First pass splits Mona's unsegmented message into queued segment jobs.
        await context.processTtsQueue();

        // Isolate the first segmented missing-voice pass to verify wakeup & cleanup directly.
        context.scheduleTtsQueueWakeup.mockClear();
        await context.processTtsQueue();
        expect(context.scheduleTtsQueueWakeup).toHaveBeenCalledTimes(1);
        expect(context.currentTtsJob).toBeNull();

        await drain();

        expect(context.toastr.error.mock.calls).toEqual([
            ['The voice chosen for Mona could not be found. Check the text to speech settings.'],
            ['The voice chosen for Vera could not be found. Check the text to speech settings.'],
        ]);
        expect(toastHandles).toHaveLength(2);
        for (const handle of toastHandles) {
            expect(handle.find).toHaveBeenCalledWith('.toast-message');
            expect(handle.attr).toHaveBeenCalledWith('data-i18n-ignore', '');
        }
        expect(context.console.error).toHaveBeenCalledWith('Unable to attain voiceId for Mona');
        expect(context.console.error).toHaveBeenCalledWith('Unable to attain voiceId for Vera');
        expect(context.console.warn).toHaveBeenCalledWith(
            'Text to speech failed again:',
            'The voice chosen for Mona could not be found. Check the text to speech settings.',
        );
        expect(context.currentTtsJob).toBeNull();
        expect(context.ttsJobQueue).toEqual([]);
        expect(spoken()).toEqual(['Still speaks']);
    });

    test('playFullConversation deduplicates missing-voice notice across the conversation batch', async () => {
        const { context, drain, spoken } = narrationQueue(async () => {});
        context.voiceMap = { Mona: 'mona-voice', Rin: 'rin-voice' };
        context.ttsProvider.getVoice = jest.fn(async name => (name === 'mona-voice' ? { voice_id: null } : { voice_id: 'rin-voice' }));
        context.getContext = () => ({
            chat: [
                { name: 'Mona', mes: 'First' },
                { name: 'Mona', mes: 'Second' },
                { name: 'Rin', mes: 'Third' },
            ],
        });

        context.playFullConversation();
        await drain();

        expect(context.toastr.error.mock.calls).toEqual([
            ['The voice chosen for Mona could not be found. Check the text to speech settings.'],
        ]);
        expect(context.console.warn).toHaveBeenCalledWith(
            'Text to speech failed again:',
            'The voice chosen for Mona could not be found. Check the text to speech settings.',
        );
        expect(spoken()).toEqual(['Third']);
    });

    test('fresh manual or automatic request gets a new batch and reports missing voice once again', async () => {
        const { context, drain } = narrationQueue(async () => {});
        context.ttsProvider.getVoice = jest.fn(async () => ({ voice_id: null }));

        context.processAndQueueTtsMessage({ name: 'Mona', mes: 'One | Two' }, 1, { manual: false });
        await drain();

        context.processAndQueueTtsMessage({ name: 'Mona', mes: 'Three' }, 2, { manual: true });
        await drain();

        expect(context.toastr.error.mock.calls).toEqual([
            ['The voice chosen for Mona could not be found. Check the text to speech settings.'],
            ['The voice chosen for Mona could not be found. Check the text to speech settings.'],
        ]);
    });

    test('capability registration happens at activation start, before shell/provider work finishes', () => {
        const initStart = ttsSource.indexOf('export function init()');
        const registerCallIndex = ttsSource.indexOf('registerTtsCapability();', initStart);
        const shellAssignIndex = ttsSource.indexOf('ttsShellInitializationPromise = initializeTtsExtension()', initStart);
        expect(registerCallIndex).toBeGreaterThan(initStart);
        expect(shellAssignIndex).toBeGreaterThan(registerCallIndex);
        // Provider load failures are non-fatal for shell initialization.
        // Disabled TTS must not download a provider module during cold start.
        expect(ttsSource).toMatch(/if \(extension_settings\.tts\.enabled\) \{\s*ttsProviderReadinessPromise = loadTtsProvider\(extension_settings\.tts\.currentProvider\);/);
        expect(ttsSource).toContain('void ttsProviderReadinessPromise.catch(');
        // Direct import of the QIG entrypoint stays banned in the shared registry world.
        expect(ttsSource).toContain('registerExtensionCapability(\'tts\'');
    });

    test('enabling TTS loads the provider deferred during cold start', async () => {
        const control = {
            is: jest.fn(() => true),
            toggleClass: jest.fn(),
        };
        const context = createTtsContext({
            $: jest.fn(() => control),
            console: { warn: jest.fn() },
            ensureTtsProviderLoaded: jest.fn(async () => {}),
            extension_settings: { tts: { enabled: false } },
            saveSettingsDebounced: jest.fn(),
            updateUiAudioPlayState: jest.fn(),
            syncTtsWorker: jest.fn(),
        });
        evaluateInContext('onEnableClick', context);

        context.onEnableClick();
        await Promise.resolve();

        expect(context.extension_settings.tts.enabled).toBe(true);
        expect(context.ensureTtsProviderLoaded).toHaveBeenCalledTimes(1);
        expect(context.saveSettingsDebounced).toHaveBeenCalledTimes(1);
    });

    test('/speak loads a deferred provider before building the voice map', async () => {
        const order = [];
        const context = createTtsContext({
            audioElement: { src: '' },
            ensureTtsProviderLoaded: jest.fn(async () => { order.push('provider'); }),
            extension_settings: { tts: { enabled: true } },
            initVoiceMap: jest.fn(async () => {
                order.push('voice-map');
                throw new Error('stop after voice map');
            }),
        });
        evaluateInContext('onNarrateText', context);

        await expect(context.onNarrateText({}, 'Hello.')).rejects.toThrow('stop after voice map');
        expect(order).toEqual(['provider', 'voice-map']);
    });
});
