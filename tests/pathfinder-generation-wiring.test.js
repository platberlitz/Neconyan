/* eslint-disable playwright/no-standalone-expect */
import { getChatProtocolSource, normalizeCustomApiFormat, resolveChatProtocolSource } from '../public/scripts/custom-api-format.js';
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as generationOutcome from '../public/scripts/generation-outcome.js';
import { EventEmitter } from '../public/lib/eventemitter.js';
import { event_types } from '../public/scripts/events.js';
import { resolveGenerationUiLockState, resolveGenerationUnblockState, resolveStopGenerationState } from '../public/scripts/generation-lifecycle/index.js';
import { limitGenerationProse, isGenerationLengthFinish } from '../public/scripts/generation-request-controls.js';
import { appliedRequestTemperature, normalizeRequestTemperature } from '../public/scripts/generation-temperature.js';
import { buildAssistantKnowledge, getAssistantKnowledgeBudget } from '../public/scripts/neconyan-assistant-knowledge.js';
import { isChatNavigationBlocked } from '../public/scripts/chat-navigation-flight.js';
import { mayStartReply } from '../public/scripts/startup-gate.js';
import { getPendingChatNameCommit } from '../public/scripts/chat-label.js';
import { readableBackendError } from '../public/scripts/text-backend-failures.js';
import { isSlashCommandText } from '../public/scripts/slash-commands/SlashCommandRuntimeUtils.js';
import { captureRecoveryAnchor } from '../public/scripts/held-generation-recovery.js';
import { substituteWorldInfoGreeting } from '../public/scripts/world-info-scan-chat.js';

await jest.unstable_mockModule('../public/script.js', () => ({ chat: [], getCurrentChatId: () => 'chat-a' }));
await jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/agent-store.js', () => ({ isPathfinderSubmoduleEnabled: () => true }));
await jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/profile-utils.js', () => ({ listConnectionProfiles: () => [] }));
await jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/pathfinder/pathfinder-tool-bridge.js', () => ({ getReadableBooks: () => ['Lore'] }));
await jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/pathfinder/llm-sidecar.js', () => ({ sidecarGenerate: jest.fn(), sidecarGenerateWithProfile: jest.fn() }));
await jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/pathfinder/retrieval-model.js', () => ({
    retrieveWithModel: jest.fn(), entryDecisionCandidates: () => [], waypointDecisionCandidates: () => [],
}));
await jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/pathfinder/summary-memory-store.js', () => ({ isSummaryMemoryEntry: () => false, markSummaryMemoryInjected: jest.fn() }));
const { injectPathfinderRetrieval } = await import('../public/scripts/extensions/in-chat-agents/pathfinder/sidecar-retrieval.js');

const scriptSource = readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');
const worldSource = readFileSync(new URL('../public/scripts/world-info.js', import.meta.url), 'utf8');
const runnerSource = readFileSync(new URL('../public/scripts/extensions/in-chat-agents/agent-runner.js', import.meta.url), 'utf8');

function functionSource(source, name) {
    const match = source.match(new RegExp(`^(?:export )?((?:async )?function ${name}\\([\\s\\S]*?^})`, 'm'));
    if (!match) throw new Error(`Missing function ${name}`);
    return match[1];
}

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

class FakeElement {
    hidden = false;
    attributes = {};
    style = { display: 'none' };
    classList = (() => {
        const names = new Set();
        return {
            contains: name => names.has(name),
            add: name => names.add(name),
            remove: name => names.delete(name),
        };
    })();
    setAttribute(name, value) { this.attributes[name] = String(value); }
    removeAttribute(name) { delete this.attributes[name]; }
}

function createHost({ agentsExtension = false } = {}) {
    const events = new EventEmitter();
    const elements = {
        send_but: new FakeElement(),
        send_form: new FakeElement(),
        mes_stop: new FakeElement(),
    };
    const agentsStop = { press: () => {} };
    if (agentsExtension) {
        // Mirrors the Agents extension: a background reply shows its stop and borrows the reply's cancel.
        elements['ica--cancel-agents'] = Object.assign(new FakeElement(), { hidden: true });
    }
    const document = {
        body: { dataset: {} },
        getElementById: id => elements[id] ?? null,
        dispatchEvent(event) {
            if (event.type !== 'neconyan:roleplay-job-controls' || !elements['ica--cancel-agents']) return;
            const stop = event.detail.background ? event.detail.stop : null;
            agentsStop.press = () => stop?.();
            elements['ica--cancel-agents'].hidden = typeof stop !== 'function';
        },
    };
    const context = vm.createContext({
        ...generationOutcome,
        isChatNavigationBlocked, isSlashCommandText,
        mayStartReply, getReplyPlace: () => '',
        isChatScrolledNearBottom: () => true,
        getPendingChatNameCommit,
        captureRecoveryAnchor, releaseGenerationContext: jest.fn(), scheduleHeldGenerationRecovery: jest.fn(),
        saveChatWithHeldReply: jest.fn(async () => true), textgen_settings: {},
        // This harness runs the real host generation flow without the Neconyan
        // server lane, so the Stage 9 funnel reports that it has no named workflow.
        nativeRoleplayWorkflowFor: async () => null,
        // Natural lore activation is not under test here: no generation draws natural lore.
        getNaturalWorldInfoRequest: () => null,
        AbortController, AbortSignal, structuredClone, console,
        eventSource: events, event_types,
        resolveGenerationUiLockState, resolveGenerationUnblockState, resolveStopGenerationState,
        limitGenerationProse, isGenerationLengthFinish,
        appliedRequestTemperature, normalizeRequestTemperature,
        buildAssistantKnowledge, getAssistantKnowledgeBudget,
        activeGenerationRun: null, activeRoleplayJob: null, chatSendStartRevision: 0, agentGenerationContextProvider: null, abortController: null,
        generationChatFilter: null,
        filterGroupPromptMessages: messages => messages,
        getGroupPromptViewers: () => null,
        chatId: 'chat-a', chatGeneration: 0, agentRunId: 0, cancelRevision: 0,
        chat: [], chat_metadata: {}, characters: [{ name: 'Assistant', data: { extensions: {} } }],
        this_chid: 0, getStandaloneChat: () => null, selected_group: null, is_group_generating: false, is_send_press: false, streamingProcessor: null,
        isExecutingCommandsFromChatInput: false,
        name1: 'User', name2: 'Assistant', main_api: 'openai', online_status: 'connected', generation_started: null,
        power_user: { instruct: { enabled: false }, sysprompt: {}, context: {} },
        oai_settings: { send_if_empty: '' }, kai_settings: {}, kai_flags: {}, nai_settings: {},
        amount_gen: 100, max_context: 4096, world_info_include_names: false,
        depth_prompt_depth_default: 4, depth_prompt_role_default: 0,
        extension_settings: { note: { allowWIScan: false } },
        extension_prompts: {}, extension_prompt_types: { IN_PROMPT: 0, IN_CHAT: 1, BEFORE_PROMPT: 2 }, extension_prompt_roles: { SYSTEM: 0 },
        inject_ids: { DEPTH_PROMPT: 'depth', QUIET_PROMPT: 'quiet', STORY_STRING: 'story' },
        GENERATION_TYPE_TRIGGERS: ['normal', 'swipe', 'continue'], IGNORE_SYMBOL: Symbol('ignore'),
        wi_anchor_position: { before: 0, after: 1 }, persona_description_positions: { IN_PROMPT: 0 },
        itemizedPrompts: [], openai_messages_count: 0, kobold_horde_model: '',
        internalPromptTransformDepth: 0, isGenerationInProgress: false, pathfinderRetrievalRun: null,
        injectPathfinderRetrieval,
        document,
        Event: class {},
        CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
        HTMLElement: FakeElement,
        swipeState: 'none', SWIPE_STATE: { NONE: 'none', EDITING: 'editing' },
        unshallowCharacter: jest.fn(async () => {}), processCommands: jest.fn(async () => false),
        getBiasStrings: () => ({ messageBias: '', promptBias: '', isUserPromptBias: false }),
        hasPendingFileAttachment: () => false, shouldBatchMobileChatRendering: () => false,
        pingServer: jest.fn(async () => true),
        getCharacterCardFields: () => ({ description: '', personality: '', persona: '', scenario: '', mesExamples: '', system: '', jailbreak: '' }),
        getGroupDepthPrompts: () => [],
        getGroupMemberDepthPrompts: () => [],
        getExtensionPromptRoleByName: role => role,
        ToolManager: {
            isToolCallingSupported: () => false, canPerformToolCalls: () => false, RECURSE_LIMIT: 5,
            // Mirrors the non-streamed branches of ToolManager.hasToolCalls (public/scripts/tool-calling.js), so the reply
            // classification sees the same tool calls the production method reports.
            hasToolCalls(data) {
                const claudeCalls = Array.isArray(data?.content) ? data.content.filter(part => part.type === 'tool_use') : [];
                const googleCalls = Array.isArray(data?.responseContent?.parts) ? data.responseContent.parts.filter(part => part.functionCall) : [];
                const choice = Array.isArray(data?.choices) ? data.choices.find(item => item.index === 0) : null;
                const openAiCalls = choice && typeof choice.message === 'object' && Array.isArray(choice.message.tool_calls) ? choice.message.tool_calls : [];
                const cohereCalls = data?.message?.tool_calls ? [].concat(data.message.tool_calls) : [];
                return [openAiCalls, claudeCalls, googleCalls, cohereCalls].some(calls => calls.length > 0);
            },
        },
        getExcludedCompanionPromptIds: () => new Set(),
        selectCompanionChatHistory: () => [], consolidateCompanionChatHistory: () => ({ host: null, entries: [] }),
        buildCompanionChatHistoryBlocks: () => [], COMPANION_HISTORY_PROMPT_KEY_PREFIX: 'inchat_agent_companion_history_',
        PromptReasoning: class { removePrefix(text) { return text; } },
        getMaxPromptTokens: () => 4096, runGenerationInterceptors: jest.fn(async () => false),
        prepareMewmoryGeneration: jest.fn(async messages => ({ chat: messages, enabled: false })),
        validateMewmoryGeneration: jest.fn(),
        getGuidanceScale: () => null, parseMesExamples: () => [], buildWorldInfoScanChat: () => [], substituteWorldInfoGreeting,
        checkWorldInfo: jest.fn(async () => ({ worldInfoBefore: 'Native town lore.', worldInfoAfter: '', allActivatedEntries: new Set([{ world: 'Lore', uid: 1 }]) })),
        setOpenAIMessages: messages => messages, setOpenAIMessageExamples: messages => messages,
        addChatsPreamble: text => text, addChatsSeparator: text => text, getTokenCountAsync: async () => 0,
        renderStoryString: () => '', substituteParams: text => text, baseChatReplace: text => text,
        getAllExtensionPrompts: async () => '', getFriendlyTokenizerName: () => ({}), getPresetManager: () => null,
        getChatCompletionModel: () => 'model', isStreamingEnabled: () => false,
        sendGenerationRequest: jest.fn(async () => ({ message: 'reply' })),
        extractMessageFromData: data => data.message, extractTitleFromData: () => '', extractReasoningFromData: () => '',
        extractImagesFromData: () => [], extractReasoningSignatureFromData: () => '', extractMultiSwipes: () => [],
        cleanUpMessage: ({ getMessage }) => getMessage, getRegexedString: text => text, regex_placement: { REASONING: 0 },
        applyMainGenerationOutputInterceptors: jest.fn(async ({ text }) => ({ text, cancelled: false })),
        saveReply: jest.fn(async data => data), saveChatConditional: jest.fn(async () => {}),
        TempResponseLength: { isCustomized: () => false }, removeReasoningFromString: text => text,
        t: (strings, ...values) => String.raw({ raw: strings }, ...values),
        toastr: { error: jest.fn(), warning: jest.fn(), info: jest.fn() },
    });
    const buttons = { visible: false, generatingClass: false, background: false };
    const input = { value: '', val(value) { if (arguments.length) { input.value = value; return input; } return input.value; }, 0: { dispatchEvent() {} } };
    context.$ = selector => ({
        '#send_textarea': input,
        '#send_form': {
            addClass(name) {
                if (name !== 'sb-generating-controls') return;
                elements.send_form.classList.add(name);
                buttons.generatingClass = true;
            },
            removeClass(name) {
                if (name !== 'sb-generating-controls') return;
                elements.send_form.classList.remove(name);
                buttons.generatingClass = false;
            },
            toggleClass(name, on) { if (name === 'sb-roleplay-background') buttons.background = Boolean(on); },
        },
        '#mes_stop': { css(value) {
            if (typeof value === 'string') return elements.mes_stop.style.display;
            elements.mes_stop.style.display = value.display;
            buttons.visible = value.display !== 'none';
        } },
    }[selector]);
    for (const name of ['setGenerationProgress', 'showSwipeButtons', 'hideSwipeButtons', 'removeDepthPrompts', 'setFloatingPrompt', 'flushWIInjections', 'flushEphemeralStoppingStrings', 'addPersonaDescriptionExtensionPrompt', 'setInContextMessages', 'parseAndSaveLogprobs', 'playMessageSound', 'triggerAutoContinue']) {
        context[name] = jest.fn();
    }
    context.getCurrentChatId = () => context.chatId;
    context.getCurrentUserHandle = () => 'test-user';
    context.reportBrowserImageRefusal = () => false;
    context.isReportedImageRefusal = () => false;
    context.isReportedGenerationFailure = () => false;
    context.noteReportedGenerationFailure = () => {};
    Object.assign(context, { getChatProtocolSource, normalizeCustomApiFormat, resolveChatProtocolSource, createReasoningReplayCollector: () => ({ push: () => null }), });
    context.readableBackendError = readableBackendError;
    context.changeChatChromeForReader = mutate => mutate();
    context.refreshToolReplyGroups = () => {};
    context.chatChromeReleaseToken = 0;
    context.isChatScrollInMotion = () => false;
    context.holdSend = () => false;
    context.runWhenChatScrollSettles = callback => callback();
    context.clearStreamingProcessorIfCurrent = processor => { if (context.streamingProcessor === processor) context.streamingProcessor = null; };
    context.setExtensionPrompt = jest.fn((key, value) => { context.extension_prompts[key] = { value }; });
    context.getExtensionPrompt = async () => context.extension_prompts.pathfinder_pipeline_retrieval?.value ?? '';
    context.prepareOpenAIMessages = jest.fn(async data => [[{ role: 'system', content: data.extensionPrompts.pathfinder_pipeline_retrieval?.value ?? '' }], false]);
    const scriptFunctions = ['setAgentGenerationContextProvider', 'Generate', 'sendTextareaMessage', 'buildRecoveryContext', 'generateQuietPrompt', 'showStopButton', 'hideStopButton', 'activateSendButtons', 'deactivateSendButtons', 'stopGeneration', 'isRoleplayJobInBackground', 'syncRoleplayBackgroundControls', 'setRoleplayJobControls', 'unblockGeneration', 'getNextMessageId'];
    vm.runInContext(scriptFunctions.map(name => functionSource(scriptSource, name)).join('\n'), context);
    vm.runInContext(functionSource(worldSource, 'getWorldInfoPrompt'), context);
    vm.runInContext(functionSource(runnerSource, 'onWorldInfoActivated'), context);
    context.setAgentGenerationContextProvider(() => ({ chatId: context.chatId, runId: context.agentRunId, cancelRevision: context.cancelRevision }));
    events.on(event_types.GENERATION_STARTED, (_type, options, dryRun) => {
        if (!dryRun && !options.isAuxiliaryGeneration && !(context.selected_group && !context.is_group_generating)) {
            context.agentRunId++;
            context.isGenerationInProgress = true;
        }
    });
    events.on(event_types.GENERATION_AFTER_COMMANDS, async (type, options, dryRun) => {
        if (dryRun || type === 'quiet' || options.isAuxiliaryGeneration || (context.selected_group && !context.is_group_generating)) return;
        const result = {
            success: true, promptKey: 'pathfinder_pipeline_retrieval', mode: 'pipeline', books: ['Lore'],
            selectedEntries: [{ bookName: 'Lore', uid: 1, name: 'Town', content: 'Town lore.' }, { bookName: 'Lore', uid: 2, name: 'Forest', content: 'Forest lore.' }],
        };
        context.pathfinderRetrievalRun = {
            ...context.agentGenerationContextProvider(), result, isCurrent: () => true,
            writePrompt: context.setExtensionPrompt, nativeApplied: false,
        };
        await injectPathfinderRetrieval(result, context.setExtensionPrompt, context.extension_prompt_types, context.extension_prompt_roles);
    });
    events.on(event_types.WORLD_INFO_ACTIVATED, context.onWorldInfoActivated);
    events.on(event_types.GENERATION_STOPPED, () => { context.cancelRevision++; context.isGenerationInProgress = false; });
    events.on(event_types.GENERATION_ENDED, () => { context.isGenerationInProgress = false; });
    const emitted = jest.spyOn(events, 'emit');
    return { context, events, emitted, buttons, input, elements, agentsStop, generate: (type = 'normal', options = {}, dryRun = false) => context.Generate(type, { suppressUserMessage: true, ...options }, dryRun) };
}

afterEach(() => jest.restoreAllMocks());

function connectionFailureHost(streaming = false) {
    const host = createHost();
    // The original empty-chat harness does not enter per-message prompt assembly.
    Object.assign(host.context, {
        projectBrowserPromptMedia: records => ({ records, decisions: [] }),
        validatePromptImageCopies: async () => {},
        promptMediaText: record => record.mes,
        resolveRegexScriptsForSnapshot: () => [],
        appendFileContent: async () => '',
        shouldRetainContextAtDepth: () => true,
        stripOocBlocksFromContext: text => text,
        stripHtmlTagsFromContext: text => text,
        hasPromptPayload: message => Boolean(message.mes),
        PromptReasoning: class {
            addToMessage(text) { return text; }
            isLimitReached() { return false; }
            removePrefix(text) { return text; }
        },
    });
    host.context.prepareComposerSend = () => {};
    host.context.discardComposerSend = () => {};
    host.context.appendComposerSendAdditions = text => text;
    host.context.sendMessageAsUser = jest.fn(async text => {
        host.context.chat.push({ name: 'User', mes: text, is_user: true, extra: {} });
    });
    host.context.isStreamingEnabled = () => streaming;
    host.context.shouldBufferMainGenerationOutput = async () => false;
    host.context.StreamingProcessor = class {
        constructor() {
            this.message = null;
            this.messageId = -1;
            this.abortController = new AbortController();
        }
        onStopStreaming() { this.abortController.abort(); }
    };
    host.context.sendStreamingRequest = jest.fn();
    const request = streaming ? host.context.sendStreamingRequest : host.context.sendGenerationRequest;
    return { ...host, request };
}

function connectionLost() {
    return Object.assign(new Error('connection lost'), { code: generationOutcome.GENERATION_CONNECTION_LOST });
}

describe('initial connection failure feedback', () => {
    test.each([false, true])('shows one notice and rethrows for an explicit send (streaming %s)', async streaming => {
        const host = connectionFailureHost(streaming);
        const failure = connectionLost();
        failure.error = { message: 'generic provider error' };
        host.request.mockRejectedValueOnce(failure);
        host.input.value = 'Original prompt';
        const outcome = await host.generate('normal', { suppressUserMessage: false }).catch(error => error);
        expect(outcome.message).toBe(failure.message);
        expect(outcome).toBe(failure);
        expect(host.request).toHaveBeenCalledTimes(1);
        expect(host.context.toastr.error).toHaveBeenCalledTimes(1);
        expect(host.context.toastr.error).toHaveBeenCalledWith(
            'The connection to the server was lost. Check your connection and try again.',
            'Reply stopped', { timeOut: 10000, extendedTimeOut: 20000 },
        );
        expect(host.context.chat.at(-1).mes).toBe('Original prompt');
    });

    test.each(['Stop', 'chat change', 'new generation', 'account change'])('does not show a late notice after %s', async reason => {
        const host = connectionFailureHost();
        const started = deferred();
        const pendingReply = deferred();
        let account = 'test-user';
        host.context.getCurrentUserHandle = () => account;
        host.request.mockImplementationOnce(() => { started.resolve(); return pendingReply.promise; });
        const pending = host.generate('normal', { suppressUserMessage: false }).catch(error => error);
        await started.promise;
        if (reason === 'Stop') host.context.stopGeneration();
        if (reason === 'chat change') { host.context.chatId = 'chat-b'; host.context.chatGeneration++; }
        if (reason === 'new generation') host.context.activeGenerationRun = { controller: new AbortController(), type: 'normal' };
        if (reason === 'account change') account = 'other-user';
        const failure = connectionLost();
        pendingReply.reject(failure);
        await expect(pending).resolves.toBe(failure);
        expect(host.context.toastr.error).not.toHaveBeenCalled();
    });

    test.each([
        ['automatic', { automatic_trigger: true }],
        ['nested', { depth: 1 }],
        ['suppressed input', { suppressUserMessage: true }],
    ])('does not show the initial-send notice for %s', async (_name, options) => {
        const host = connectionFailureHost();
        const failure = connectionLost();
        host.request.mockRejectedValueOnce(failure);
        await expect(host.generate('normal', { suppressUserMessage: false, ...options })).rejects.toBe(failure);
        expect(host.request).toHaveBeenCalledTimes(1);
        expect(host.context.toastr.error).not.toHaveBeenCalled();
    });

    test('retains the provider JSON error notice', async () => {
        const host = connectionFailureHost();
        const failure = { error: { message: 'Provider unavailable' } };
        host.request.mockRejectedValueOnce(failure);
        await expect(host.generate('normal', { suppressUserMessage: false })).rejects.toBe(failure);
        expect(host.context.toastr.error).toHaveBeenCalledTimes(1);
        expect(host.context.toastr.error).toHaveBeenCalledWith('Provider unavailable', 'Text generation error', expect.any(Object));
    });

    test.each([
        ['a provider JSON error', () => ({ error: { message: 'Provider unavailable' } }), true],
        ['an error its backend reader already showed', () => Object.assign(new Error('Rate limited'), { failureShown: true }), true],
        ['a quiet backend error', () => Object.assign(new Error('Rate limited'), { failureShown: false }), false],
        ['a lost connection', () => connectionLost(), false],
    ])('tells held-reply recovery whether %s already had its notice', async (_name, makeFailure, shown) => {
        const host = connectionFailureHost();
        const failure = makeFailure();
        host.request.mockRejectedValueOnce(failure);
        await expect(host.generate('normal', { suppressUserMessage: false })).rejects.toBe(failure);
        expect(host.context.releaseGenerationContext).toHaveBeenCalledWith(expect.anything(), { failureShown: shown });
    });

    test('preserves earlier chat and a fresh draft during a non-streaming failure', async () => {
        const host = connectionFailureHost();
        const started = deferred();
        const pendingReply = deferred();
        host.context.chat.push({ name: 'Assistant', mes: 'Earlier reply', is_user: false, extra: {} });
        host.request.mockImplementationOnce(() => { started.resolve(); return pendingReply.promise; });
        host.input.value = 'Original prompt';
        const pending = host.generate('normal', { suppressUserMessage: false }).catch(error => error);
        await Promise.race([started.promise, pending.then(error => { throw error; })]);
        host.input.value = 'Fresh draft';
        const failure = connectionLost();
        pendingReply.reject(failure);
        await expect(pending).resolves.toBe(failure);
        expect(host.input.value).toBe('Fresh draft');
        expect(host.context.chat.map(message => message.mes)).toEqual(['Earlier reply', 'Original prompt']);
        expect(host.context.toastr.error).toHaveBeenCalledTimes(1);
    });

    test('does not show an initial-send notice once the stream created a message', async () => {
        const host = connectionFailureHost(true);
        host.context.StreamingProcessor = class {
            constructor() { this.message = {}; this.messageId = 1; this.abortController = new AbortController(); }
            onStopStreaming() { this.abortController.abort(); }
        };
        const failure = connectionLost();
        host.request.mockRejectedValueOnce(failure);
        await expect(host.generate('normal', { suppressUserMessage: false })).rejects.toBe(failure);
        expect(host.request).toHaveBeenCalledTimes(1);
        expect(host.context.toastr.error).not.toHaveBeenCalled();
    });
});

describe('Pathfinder integration with the real extracted host generation flow', () => {
    test('a reopened server reply owns Send and Stop until it settles, while commands remain usable', async () => {
        const host = createHost();
        const cancel = jest.fn();
        host.context.setRoleplayJobControls('accepted-reply', cancel);
        host.context.activateSendButtons();
        expect(host.context.is_send_press).toBe(true);
        expect(host.buttons.visible).toBe(true);
        await host.generate();
        expect(host.context.sendGenerationRequest).not.toHaveBeenCalled();
        host.input.value = '/is-generating';
        await host.generate('normal', { suppressUserMessage: false });
        expect(host.context.processCommands).toHaveBeenCalledWith('/is-generating');
        expect(host.context.stopGeneration()).toBe(true);
        expect(cancel).toHaveBeenCalledTimes(1);
        expect(host.context.is_send_press).toBe(true);
        host.context.setRoleplayJobControls(null);
        expect(host.context.is_send_press).toBe(false);
        expect(host.buttons.visible).toBe(false);
        expect(host.emitted).not.toHaveBeenCalled();
    });

    test('a server reply running Companions swaps Stop for the Agents stop and keeps Send locked until it settles', async () => {
        const host = createHost({ agentsExtension: true });
        const cancel = jest.fn();
        host.context.setRoleplayJobControls('companion-reply', cancel);
        expect(host.buttons.visible).toBe(true);
        expect(host.elements['ica--cancel-agents'].hidden).toBe(true);

        host.context.setRoleplayJobControls('companion-reply', cancel, { background: true });
        expect(host.buttons.visible).toBe(false);
        expect(host.buttons.background).toBe(true);
        expect(host.elements['ica--cancel-agents'].hidden).toBe(false);
        expect(host.elements.send_but.attributes['aria-disabled']).toBe('true');
        expect(host.context.is_send_press).toBe(true);

        host.input.value = 'The next turn';
        await host.context.sendTextareaMessage();
        await host.generate('normal', { suppressUserMessage: false });
        expect(host.context.toastr.info).toHaveBeenCalledTimes(1);
        expect(host.context.sendGenerationRequest).not.toHaveBeenCalled();

        host.agentsStop.press();
        expect(cancel).toHaveBeenCalledTimes(1);

        host.context.setRoleplayJobControls(null);
        expect(host.context.is_send_press).toBe(false);
        expect(host.buttons.background).toBe(false);
        expect(host.elements['ica--cancel-agents'].hidden).toBe(true);
        expect(host.elements.send_but.attributes['aria-disabled']).toBeUndefined();
        expect(host.emitted).not.toHaveBeenCalled();
    });

    test('a background server reply keeps the full Stop when the Agents extension is absent', () => {
        const host = createHost();
        const cancel = jest.fn();
        host.context.setRoleplayJobControls('companion-reply', cancel, { background: true });
        expect(host.buttons.visible).toBe(true);
        expect(host.buttons.background).toBe(false);
        expect(host.elements.send_but.attributes['aria-disabled']).toBeUndefined();
        expect(host.context.stopGeneration()).toBe(true);
        expect(cancel).toHaveBeenCalledTimes(1);
    });

    test('tags the actual native scan and removes only its activated entries before prompt assembly', async () => {
        const host = createHost();
        await host.generate();
        expect(host.context.checkWorldInfo).toHaveBeenCalledTimes(1);
        const native = host.emitted.mock.calls.find(([event]) => event === event_types.WORLD_INFO_ACTIVATED);
        expect(native[2]).toEqual({ chatId: 'chat-a', runId: 1, cancelRevision: 0 });
        expect(host.context.prepareOpenAIMessages.mock.calls[0][0].worldInfoBefore).toBe('Native town lore.');
        const prompt = host.context.sendGenerationRequest.mock.calls[0][1].prompt[0].content;
        expect(prompt).not.toContain('Town lore.');
        expect(prompt).toContain('Forest lore.');
        expect(host.emitted.mock.calls.filter(([event]) => event === event_types.GENERATION_ENDED)).toHaveLength(1);
        expect(host.context.activeGenerationRun).toBeNull();
    });

    test.each([
        ['aborted interceptor', host => host.context.runGenerationInterceptors.mockResolvedValueOnce(true)],
        ['no connection', host => { host.context.online_status = 'no_connection'; }],
    ])('emits one terminal event for %s, including before the Stop button becomes visible', async (_name, setup) => {
        const host = createHost();
        setup(host);
        await host.generate('normal', { suppressUserMessage: false });
        expect(host.emitted.mock.calls.filter(([event]) => event === event_types.GENERATION_ENDED)).toHaveLength(1);
        expect(host.context.is_send_press).toBe(false);
        expect(host.context.sendGenerationRequest).not.toHaveBeenCalled();
        expect(host.context.activeGenerationRun).toBeNull();
    });

    test.each(['composer', 'Generate'])('%s runs a command without replacing the active reply or emitting generation events', async source => {
        const host = createHost();
        const run = { context: { chatId: 'chat-a' } };
        const controller = new AbortController();
        host.context.activeGenerationRun = run;
        host.context.abortController = controller;
        host.context.is_send_press = true;
        host.input.value = ' /echo hello';
        if (source === 'composer') await host.context.sendTextareaMessage();
        else await host.generate('normal', { suppressUserMessage: false });
        expect(host.context.processCommands).toHaveBeenCalledWith(' /echo hello');
        expect(host.context.activeGenerationRun).toBe(run);
        expect(host.context.abortController).toBe(controller);
        expect(host.context.is_send_press).toBe(true);
        expect(host.context.sendGenerationRequest).not.toHaveBeenCalled();
        expect(host.emitted).not.toHaveBeenCalled();
    });

    test('cleans up a prompt preparation exception that occurs before the API error handler', async () => {
        const host = createHost();
        host.context.checkWorldInfo.mockRejectedValueOnce(new Error('scan failed'));
        await expect(host.generate()).rejects.toThrow('scan failed');
        expect(host.emitted.mock.calls.filter(([event]) => event === event_types.GENERATION_ENDED)).toHaveLength(1);
        expect(host.buttons.visible).toBe(false);
        expect(host.context.activeGenerationRun).toBeNull();
    });

    test('creates the abort controller before start listeners and honours Stop while the busy UI is still unset', async () => {
        const host = createHost();
        const started = deferred();
        const release = deferred();
        host.events.on(event_types.GENERATION_STARTED, async () => { started.resolve(); await release.promise; });
        const pending = host.generate();
        await started.promise;
        expect(host.context.is_send_press).toBe(false);
        expect(host.context.stopGeneration()).toBe(true);
        expect(host.context.abortController.signal.aborted).toBe(true);
        release.resolve();
        await pending;
        expect(host.context.processCommands).not.toHaveBeenCalled();
        expect(host.emitted.mock.calls.filter(([event]) => event === event_types.GENERATION_ENDED)).toHaveLength(0);
        expect(host.context.activeGenerationRun).toBeNull();
    });

    test('uses the current cancellation revision when explicit Stop follows agent cancellation', async () => {
        const host = createHost();
        const started = deferred();
        const release = deferred();
        const stopped = jest.fn();
        host.events.on(event_types.GENERATION_STOPPED, stopped);
        host.events.on(event_types.GENERATION_AFTER_COMMANDS, async () => { started.resolve(); await release.promise; });
        const pending = host.generate();
        await started.promise;
        host.context.cancelRevision++;
        host.context.stopGeneration();
        expect(stopped).toHaveBeenCalledWith({ chatId: 'chat-a', runId: 1, cancelRevision: 1 });
        release.resolve();
        await pending;
    });

    test.each(['Stop', 'chat change', 'new generation'])('does not continue past pending retrieval after %s', async reason => {
        const host = createHost();
        const started = deferred();
        const release = deferred();
        host.events.on(event_types.GENERATION_AFTER_COMMANDS, async () => { started.resolve(); await release.promise; });
        const pending = host.generate();
        await started.promise;
        const cancel = {
            Stop: () => host.context.stopGeneration(),
            'chat change': async () => { host.context.chatId = 'chat-b'; host.context.chatGeneration++; await host.events.emit(event_types.CHAT_CHANGED); },
            'new generation': () => { host.context.activeGenerationRun = { controller: new AbortController(), type: 'normal' }; },
        };
        await cancel[reason]();
        host.context.chat_metadata = {};
        host.context.extension_prompts = { sentinel: { value: 'new chat' } };
        release.resolve();
        await pending;
        expect(host.context.chat_metadata).toEqual({});
        expect(host.context.extension_prompts).toEqual({ sentinel: { value: 'new chat' } });
        expect(host.context.checkWorldInfo).not.toHaveBeenCalled();
        expect(host.context.sendGenerationRequest).not.toHaveBeenCalled();
    });

    test('rejects a late native activation from a replaced run and leaves the new prompt untouched', async () => {
        const host = createHost();
        const started = deferred();
        const release = deferred();
        host.context.checkWorldInfo.mockImplementationOnce(async () => { started.resolve(); return release.promise; });
        const pending = host.generate();
        await started.promise;
        host.context.agentRunId++;
        host.context.pathfinderRetrievalRun.runId = host.context.agentRunId;
        host.context.pathfinderRetrievalRun.nativeApplied = false;
        host.context.extension_prompts = { sentinel: { value: 'new run' } };
        release.resolve({ worldInfoBefore: '', worldInfoAfter: '', allActivatedEntries: new Set([{ world: 'Lore', uid: 1 }]) });
        await pending;
        expect(host.context.pathfinderRetrievalRun.nativeApplied).toBe(false);
        expect(host.context.extension_prompts).toEqual({ sentinel: { value: 'new run' } });
        expect(host.context.sendGenerationRequest).not.toHaveBeenCalled();
    });

    test('awaits a group child without its outer wrapper ending or cancelling that child', async () => {
        const host = createHost();
        host.context.selected_group = 'group';
        const childStarted = deferred();
        const releaseChild = deferred();
        host.context.sendGenerationRequest.mockImplementationOnce(async () => { childStarted.resolve(); await releaseChild.promise; return { message: 'group reply' }; });
        host.context.generateGroupWrapper = jest.fn(async (_auto, type, options) => {
            host.context.is_group_generating = true;
            try { return await host.generate(type, options); }
            finally { host.context.is_group_generating = false; }
        });
        const pending = host.generate();
        await childStarted.promise;
        expect(host.emitted.mock.calls.filter(([event]) => event === event_types.GENERATION_ENDED)).toHaveLength(0);
        expect(host.context.abortController.signal.aborted).toBe(false);
        releaseChild.resolve();
        const result = await pending;
        expect(String(result)).toBe('group reply');
        expect(host.context.checkWorldInfo).toHaveBeenCalledTimes(1);
        expect(host.emitted.mock.calls.filter(([event]) => event === event_types.GENERATION_ENDED)).toHaveLength(1);
    });

    test('does not tag a dry preview or let it end the active generation', async () => {
        const host = createHost();
        const parent = { controller: new AbortController(), type: 'normal' };
        host.context.activeGenerationRun = parent;
        host.context.is_send_press = true;
        await host.generate('normal', {}, true);
        expect(host.context.activeGenerationRun).toBe(parent);
        expect(host.context.is_send_press).toBe(true);
        expect(host.emitted.mock.calls.filter(([event]) => event === event_types.WORLD_INFO_ACTIVATED || event === event_types.GENERATION_ENDED)).toHaveLength(0);
        expect(host.context.sendGenerationRequest).not.toHaveBeenCalled();
    });

    test('cleans transient agent and pathfinder prompts after an idle dry preview while keeping companion history', async () => {
        const host = createHost();
        host.context.buildCompanionChatHistoryBlocks = () => [{
            key: 'inchat_agent_companion_history_keeper',
            content: 'kept companion history',
            position: 0,
            depth: 0,
            scan: false,
            role: 0,
            name: null,
        }];
        host.events.on(event_types.GENERATION_AFTER_COMMANDS, (_type, _options, dryRun) => {
            if (!dryRun) return;
            host.context.extension_prompts.inchat_agent_pre = { value: 'transient pre-gen' };
            host.context.extension_prompts.inchat_agent_companion_tracker = { value: 'transient companion feedback' };
            host.context.extension_prompts.pathfinder_sidecar_retrieval = { value: 'transient pathfinder' };
        });
        await host.generate('normal', {}, true);
        expect(host.context.extension_prompts.inchat_agent_pre).toBeUndefined();
        expect(host.context.extension_prompts.inchat_agent_companion_tracker).toBeUndefined();
        expect(host.context.extension_prompts.pathfinder_sidecar_retrieval).toBeUndefined();
        expect(host.context.extension_prompts.inchat_agent_companion_history_keeper).toEqual({
            value: 'kept companion history',
        });
    });

    test('keeps nested quiet scans untagged and preserves the main controller and terminal lifecycle', async () => {
        const host = createHost();
        const started = deferred();
        const release = deferred();
        host.events.on(event_types.GENERATION_AFTER_COMMANDS, async type => {
            if (type !== 'quiet') { started.resolve(); await release.promise; }
        });
        const pending = host.generate();
        await started.promise;
        const mainController = host.context.abortController;
        await host.context.generateQuietPrompt({ quietPrompt: 'helper', skipWIAN: true });
        const native = host.emitted.mock.calls.find(([event]) => event === event_types.WORLD_INFO_ACTIVATED);
        expect(native).toHaveLength(2);
        expect(host.context.pathfinderRetrievalRun.nativeApplied).toBe(false);
        expect(host.context.abortController).toBe(mainController);
        expect(host.emitted.mock.calls.filter(([event]) => event === event_types.GENERATION_ENDED)).toHaveLength(0);
        release.resolve();
        await pending;
        expect(host.emitted.mock.calls.filter(([event]) => event === event_types.GENERATION_ENDED)).toHaveLength(1);
    });

    test.each([
        ['failure', request => request.mockRejectedValueOnce(new Error('quiet failed'))],
        ['empty response', request => request.mockResolvedValueOnce(null)],
    ])('does not stop the main generation on a nested quiet %s', async (_name, setup) => {
        const host = createHost();
        const started = deferred();
        const release = deferred();
        host.events.on(event_types.GENERATION_AFTER_COMMANDS, async type => {
            if (type !== 'quiet') { started.resolve(); await release.promise; }
        });
        const main = host.generate();
        await started.promise;
        const mainController = host.context.abortController;
        setup(host.context.sendGenerationRequest);
        await host.context.generateQuietPrompt({ quietPrompt: 'helper' }).catch(() => undefined);
        expect(mainController.signal.aborted).toBe(false);
        expect(host.context.abortController).toBe(mainController);
        expect(host.context.is_send_press).toBe(false);
        expect(host.emitted.mock.calls.filter(([event]) => event === event_types.GENERATION_ENDED || event === event_types.GENERATION_STOPPED)).toHaveLength(0);
        release.resolve();
        await main;
    });

    test('does not let a late quiet failure stop a newer main request', async () => {
        const host = createHost();
        const oldStarted = deferred();
        const oldRelease = deferred();
        host.events.on(event_types.GENERATION_AFTER_COMMANDS, async type => {
            if (type !== 'quiet' && host.context.agentRunId === 1) { oldStarted.resolve(); await oldRelease.promise; }
        });
        const old = host.generate();
        await oldStarted.promise;
        const quietStarted = deferred();
        const quietResponse = deferred();
        const nextStarted = deferred();
        const nextResponse = deferred();
        host.context.sendGenerationRequest.mockImplementationOnce(() => { quietStarted.resolve(); return quietResponse.promise; })
            .mockImplementationOnce(() => { nextStarted.resolve(); return nextResponse.promise; });
        const quiet = host.context.generateQuietPrompt({ quietPrompt: 'helper' }).catch(error => error);
        await quietStarted.promise;
        const next = host.generate();
        await nextStarted.promise;
        const nextController = host.context.abortController;
        quietResponse.reject(new Error('quiet failed'));
        await expect(quiet).resolves.toMatchObject({ message: 'quiet failed' });
        oldRelease.resolve();
        await old;
        expect(nextController.signal.aborted).toBe(false);
        expect(host.context.abortController).toBe(nextController);
        expect(host.context.is_send_press).toBe(true);
        expect(host.emitted.mock.calls.filter(([event]) => event === event_types.GENERATION_ENDED || event === event_types.GENERATION_STOPPED)).toHaveLength(0);
        nextResponse.resolve({ message: 'new reply' });
        await next;
    });

    test('preserves a recursive tool pass result without duplicate terminal events', async () => {
        const host = createHost();
        Object.assign(host.context.ToolManager, {
            canPerformToolCalls: () => true,
            hasToolCalls: data => Boolean(data.tool),
            invokeFunctionTools: jest.fn(async data => ({ invocations: data.tool ? [{}] : [], stealthCalls: [] })),
            saveFunctionToolInvocations: jest.fn(async () => {}),
        });
        host.context.sendGenerationRequest.mockResolvedValueOnce({ message: 'tool plan', tool: true }).mockResolvedValueOnce({ message: 'final reply' });
        const result = await host.generate();
        expect(String(result)).toBe('final reply');
        expect(host.context.sendGenerationRequest).toHaveBeenCalledTimes(2);
        expect(host.context.ToolManager.invokeFunctionTools.mock.calls[0][1]).toEqual(expect.objectContaining({ isCurrent: expect.any(Function), signal: expect.any(AbortSignal) }));
        expect(host.context.ToolManager.invokeFunctionTools.mock.calls[0][1].isCurrent()).toBe(false);
        expect(host.context.sendGenerationRequest.mock.calls[1][2].signal).toBe(host.context.sendGenerationRequest.mock.calls[0][2].signal);
        expect(host.emitted.mock.calls.filter(([event]) => event === event_types.GENERATION_ENDED)).toHaveLength(1);
    });

    test('preserves a recursive streaming tool result while the successor owns completion', async () => {
        const host = createHost();
        let streamIndex = 0;
        host.context.StreamingProcessor = class {
            constructor() {
                this.abortController = new AbortController();
                [this.result, this.toolCalls] = [['tool plan', [{}]], ['final stream', []]][streamIndex++];
                this.reasoningHandler = { reasoning: '' };
                this.isFinished = true;
            }
            async generate() { return this.result; }
            isEmptyReply() { return !this.result; }
            async finalizeIntermediaryMessage() {}
            async onFinishStreaming() { host.context.unblockGeneration('normal'); }
            onStopStreaming() { this.abortController.abort(); this.isStopped = true; }
        };
        host.context.isStreamingEnabled = () => true;
        host.context.shouldBufferMainGenerationOutput = async () => false;
        host.context.sendStreamingRequest = jest.fn(async () => () => {});
        Object.assign(host.context.ToolManager, {
            canPerformToolCalls: () => true,
            hasToolCalls: data => data.length > 0,
            invokeFunctionTools: jest.fn(async () => ({ invocations: [{}], stealthCalls: [] })),
            saveFunctionToolInvocations: jest.fn(async () => {}),
        });
        const result = await host.generate();
        expect(String(result)).toBe('final stream');
        expect(result.fromStream).toBe(true);
        expect(host.context.sendStreamingRequest).toHaveBeenCalledTimes(2);
        expect(host.context.ToolManager.invokeFunctionTools.mock.calls[0][1]).toEqual(expect.objectContaining({ isCurrent: expect.any(Function), signal: expect.any(AbortSignal) }));
        expect(host.context.ToolManager.invokeFunctionTools.mock.calls[0][1].isCurrent()).toBe(false);
        expect(host.emitted.mock.calls.filter(([event]) => event === event_types.GENERATION_ENDED)).toHaveLength(1);
    });
});
