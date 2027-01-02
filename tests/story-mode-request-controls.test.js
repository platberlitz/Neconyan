/* global globalThis */
import { getChatProtocolSource, normalizeCustomApiFormat, resolveChatProtocolSource } from '../public/scripts/custom-api-format.js';
import { createHash } from 'node:crypto';
import { canonicalPromptMedia, createPromptMediaContext, promptImageCopyDescriptor, promptMediaText, selectPromptMedia } from '../public/scripts/prompt-media-policy.js';
import { formatPromptReasoning } from '../public/scripts/reasoning-prompt-format.js';
/* eslint-disable playwright/no-standalone-expect -- Jest test.each tables are not Playwright tests. */
import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { withStoryProviders } from './story-studio-providers.js';
import { captureRoleRoute } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/routing.js';
import { EventEmitter } from 'node:events';
import vm from 'node:vm';
import * as generationOutcome from '../public/scripts/generation-outcome.js';
import { recordRequestFailure, requestText, watchTextBackend } from '../public/scripts/text-backend-failures.js';
import { rememberGroupSpeaker, restoreGroupSpeaker } from '../public/scripts/group-chat-speakers.js';
import { parse } from 'acorn';
import { applyGenerationRequestControls, isGenerationLengthFinish, limitGenerationProse, reasoningOnlyWarningKind, requestUsesReasoning } from '../public/scripts/generation-request-controls.js';
import { createChatGenerationParameters } from '../public/scripts/chat-provider-parameters.js';
import { bindChatInputSettings } from '../public/scripts/chat-input-capabilities.js';
import { resolveChatTokenizerModel } from '../public/scripts/chat-prompt-tokens.js';
import { cleanGeneratedText, normalizeContentText as normalizeContentTextPure, createRawPrompt as createRawPromptPure, extractMessageFromData as extractMessageFromDataPure, extractJsonFromData as extractJsonFromDataPure } from '../public/scripts/generation-format.js';
import { textgen_types, createTextProviderParameters, replaceMacrosInList as replaceListMacros } from '../public/scripts/text-provider-parameters.js';
import { resolveChatReasoningEffort } from '../public/scripts/chat-request-controls.js';
import { getNativeReasoningRoute } from '../public/scripts/chat-reasoning-capabilities.js';
import { buildChatCompletionSamplerMetadata, filterChatCompletionSamplingParameters, applyClaudeModelParameterConstraints, applyKimiK3ModelParameterConstraints, isKimiK3Model } from '../public/scripts/openai-model-capabilities.js';
import { resolveGenerationOutputBufferState, resolveGenerationUnblockState, resolveStopGenerationState } from '../public/scripts/generation-lifecycle/index.js';
import { event_types } from '../public/scripts/events.js';
import { withPromptChat, promptChatOr } from '../public/scripts/prompt-chat-view.js';
import { OVERSWIPE_BEHAVIOR, SWIPE_DIRECTION, SWIPE_SOURCE, SWIPE_STATE } from '../public/scripts/constants.js';
import { buildAssistantKnowledge, getAssistantKnowledgeBudget } from '../public/scripts/neconyan-assistant-knowledge.js';
import { combineRoleplayTextPrompt } from '../public/scripts/roleplay-text-format.js';
import { isChatNavigationBlocked } from '../public/scripts/chat-navigation-flight.js';
import { finishStartup, mayStartReply, waitBeforeStart } from '../public/scripts/startup-gate.js';
import { getPendingChatNameCommit } from '../public/scripts/chat-label.js';
import { isSlashCommandText } from '../public/scripts/slash-commands/SlashCommandRuntimeUtils.js';
import { collectGenerationStream } from '../public/scripts/generation-stream-result.js';
import * as generationTemperature from '../public/scripts/generation-temperature.js';
import { regexFromString, replaceWithRegex } from '../public/scripts/regex-utils.js';
import { preserveRelationshipQuotePair } from '../public/scripts/relationship-tracker-quotes.js';
import * as chatRequestConnection from '../public/scripts/chat-request-connection.js';

const sources = Object.fromEntries(['script.js', 'scripts/openai.js', 'scripts/reasoning.js', 'scripts/stream-completion.js', 'scripts/neconyan-conversation/roleplay-workflows.js', 'scripts/custom-request.js', 'scripts/generation-format.js', 'scripts/group-chats.js', 'scripts/utils.js', 'scripts/sentence-boundaries.js', 'scripts/st-context.js', 'scripts/sse-stream.js', 'scripts/textgen-settings.js', 'scripts/extensions/regex/engine.js', 'scripts/logprobs.js'].map(file => {
    const source = readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8');
    return [file, { source, ast: parse(source, { ecmaVersion: 'latest', sourceType: 'module' }) }];
}));

// Like the host lifecycle tests, run real declarations without booting the browser application.
function load(context, file, names) {
    const { source, ast } = sources[file];
    for (const name of names) {
        const node = ast.body.map(node => node.declaration ?? node)
            .find(node => node.id?.name === name || node.declarations?.some(item => item.id.name === name));
        if (!node) throw new Error(`Missing declaration: ${name}`);
        vm.runInContext(source.slice(node.start, node.end), context);
    }
}

function makeRuntime({ api = 'openai', model = 'gpt-4o', stream = false, buffer = false, composer = '' } = {}) {
    const eventSource = new EventEmitter();
    eventSource.emit = jest.fn(async (name, ...args) => {
        for (const listener of eventSource.rawListeners(name)) await listener(...args);
    });
    eventSource.emitAndWait = eventSource.emit;
    eventSource.makeFirst = (name, handler) => eventSource.prependListener(name, handler);
    const textarea = { value: composer, dispatchEvent: jest.fn() };
    const element = { isConnected: true, getAttribute: () => '0', querySelector: () => ({ isConnected: true }) };
    const dom = {
        0: textarea,
        val: jest.fn(value => {
            if (value === undefined) return textarea.value;
            textarea.value = value;
            return dom;
        }),
        trigger: jest.fn(),
    };
    const context = vm.createContext({
        getChatProtocolSource, normalizeCustomApiFormat, resolveChatProtocolSource, createReasoningReplayCollector: () => ({ push: () => null }),
        ...generationOutcome,
        ...generationTemperature,
        ...chatRequestConnection,
        rememberGroupSpeaker, restoreGroupSpeaker,
        renderGenerationOutcome: jest.fn(),
        StreamingThinkingIndicator: class { update() {} clear() {} },
        captureRecoveryAnchor: () => ({}), releaseGenerationContext: jest.fn(), scheduleHeldGenerationRecovery: jest.fn(),
        setCardScriptMessageStreaming: jest.fn(),
        scheduleCardScriptReconcile: jest.fn(),
        isChatNavigationBlocked,
        mayStartReply, getReplyPlace: () => '',
        getPendingChatNameCommit,
        combineRoleplayTextPrompt, formatPromptReasoning,
        // This harness runs the host generation flow without the Neconyan server
        // lane, so the Stage 9 funnel reports that it has no named workflow.
        willRunNativeRoleplayWorkflow: (type, options) => type === 'continue' && options.skipNativeRoleplay === false && !options.suppressUserMessage,
        nativeRoleplayWorkflowFor: async () => null,
        nativeOperationsReady: () => false,
        AbortController, AbortSignal, DOMException, Event, MessageEvent, TextDecoderStream, TransformStream, structuredClone,
        console: { log: jest.fn(), info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn(), trace: jest.fn() },
        main_api: api,
        name1: 'User', name2: 'Story', this_chid: 0,
        getStandaloneChat: () => null, selected_group: null, is_group_generating: false, is_send_press: false,
        menu_type: 'character_edit', online_status: model,
        characters: [{ name: 'Story', avatar: 'story.png', chat: 'story', data: { extensions: {} } }],
        chat: [{ name: 'Story', mes: 'Existing prose. ', extra: {}, is_user: false }],
        chat_metadata: {}, generationChatFilter: null, pendingGeneratedMessageExtra: null,
        generation_started: null, abortController: null, streamingProcessor: null,
        activeGenerationRun: null, activeRoleplayJob: null, agentGenerationContextProvider: null, chatGeneration: 1,
        getCurrentChatId: () => 'story',
        getCurrentUserHandle: () => 'test-user',
        reportBrowserImageRefusal: () => false,
        isReportedImageRefusal: () => false,
        amount_gen: 8192, max_context: 32768, kobold_horde_model: '',
        openai_messages_count: 1, itemizedPrompts: [], extension_prompts: {},
        power_user: {
            instruct: { enabled: false }, sysprompt: { enabled: false }, context: {},
            reasoning: { prefix: '<think>', suffix: '</think>', separator: '\n', auto_parse: true, add_to_prompts: false },
            auto_continue: { enabled: true, target_length: 1, allow_chat_completions: true },
            streaming_fps: 30, trim_spaces: false, message_token_count_enabled: false,
        },
        oai_settings: {
            chat_completion_source: 'openai', openai_model: model, custom_model: model, openai_max_tokens: 8192,
            stream_openai: stream, show_thoughts: true, reasoning_effort: 'none', continue_postfix: '',
            send_if_empty: '', custom_reasoning_param_format: 'openai', custom_reasoning_param_name: 'reasoning_effort',
        },
        textgen_settings: { type: 'llamacpp' },
        textgen_types: { LLAMACPP: 'llamacpp', OLLAMA: 'ollama', OPENROUTER: 'openrouter' },
        kai_settings: { preset_settings: 'gui' }, kai_flags: {}, horde_settings: {},
        nai_settings: { preset_settings_novel: 'preset', model_novel: 'erato' },
        novelai_settings: [{}], novelai_setting_names: { preset: 0 },
        extension_settings: { note: {} }, extension_prompt_types: { IN_CHAT: 1, IN_PROMPT: 0, BEFORE_PROMPT: 2, NONE: -1 },
        extension_prompt_roles: { SYSTEM: 0 }, depth_prompt_depth_default: 4, depth_prompt_role_default: 'system',
        persona_description_positions: { IN_PROMPT: 0 },
        inject_ids: { DEPTH_PROMPT: 'depth', STORY_STRING: 'story', QUIET_PROMPT: 'quiet' },
        world_info_include_names: true, wi_anchor_position: { before: 0 },
        GENERATION_TYPE_TRIGGERS: ['continue', 'quiet', 'normal'], IGNORE_SYMBOL: 'ignore',
        system_message_types: { NARRATOR: 'narrator', GENERIC: 'generic', EMPTY: 'empty' },
        IN_CHAT_AGENT_TRANSFORM_HISTORY_KEY: 'transforms', IN_CHAT_AGENT_PRE_GENERATION_INTERCEPT_HISTORY_KEY: 'intercepts',
        NOTE_MODULE_NAME: 'note', MIN_LENGTH: 16, selected_custom_endpoint_preset: null,
        regex_placement: { REASONING: 1, USER_INPUT: 2, AI_OUTPUT: 3 },
        CHAT_RENDER_LIFECYCLE_ROUTE: { STREAM_PROGRESS: 'stream' },
        scrollLock: false, scrollLockImmunityUntil: 0,
        document: { querySelector: selector => selector === '#send_textarea' ? textarea : element },
        HTMLElement: class {},
        $: () => dom, chatElement: { find: () => ({}) },
        eventSource, event_types,
        resolveGenerationOutputBufferState, resolveGenerationUnblockState, resolveStopGenerationState, isSlashCommandText,
        applyGenerationRequestControls, isGenerationLengthFinish, limitGenerationProse, reasoningOnlyWarningKind,
        createChatGenerationParameters, normalizeContentTextPure, createRawPromptPure, cleanGeneratedText, extractMessageFromDataPure, extractJsonFromDataPure,
        createTextProviderParameters, replaceListMacros,
        resolveChatReasoningEffort, getNativeReasoningRoute,
        modelReasoningRouteBySource: new Map(),
        buildAssistantKnowledge, getAssistantKnowledgeBudget,
        buildChatCompletionSamplerMetadata, filterChatCompletionSamplingParameters,
        modelSamplerMetadataBySource: new Map(), nanoGptModelList: [], model_list: [],
        applyClaudeModelParameterConstraints, applyKimiK3ModelParameterConstraints, isKimiK3Model,
        getLinkApiRequestFormat: () => 'openai',
        getRequestHeaders: () => ({}), usageHeaders: () => ({}),
        getCharacterCardFields: () => Object.fromEntries(['description', 'personality', 'persona', 'scenario', 'mesExamples', 'system', 'jailbreak', 'charDepthPrompt', 'creatorNotes'].map(key => [key, ''])),
        getGroupDepthPrompts: () => [], getGroupMemberDepthPrompts: () => [], getExtensionPromptRoleByName: () => 0,
        getExcludedCompanionPromptIds: () => new Set(), hasCompanionChatHistoryForHiddenHost: () => false,
        selectCompanionChatHistory: () => [], consolidateCompanionChatHistory: () => ({ host: null, entries: [] }),
        buildCompanionChatHistoryBlocks: () => [], COMPANION_HISTORY_PROMPT_KEY_PREFIX: 'inchat_agent_companion_history_',
        resolveRegexScriptsForSnapshot: () => [], shouldRetainContextAtDepth: () => true,
        stripHtmlTagsFromContext: value => value, stripOocBlocksFromContext: value => value,
        getRegexedString: value => value, appendFileContent: async () => '',
        hasPromptPayload: message => Boolean(message.mes || message.extra?.reasoning),
        getMaxPromptTokens: () => 24576, getMaxResponseTokens: () => 8192,
        runGenerationInterceptors: jest.fn(async () => false),
        getGuidanceScale: () => null, parseMesExamples: () => [],
        getWorldInfoPrompt: async () => ({ worldInfoString: '', worldInfoBefore: '', worldInfoAfter: '', worldInfoExamples: [], worldInfoDepth: [] }),
        buildWorldInfoScanChat: messages => messages,
        getNaturalWorldInfoRequest: () => null, pendingNaturalReplyLore: null,
        getExtensionPrompt: async () => '', renderStoryString: () => '', doChatInject: async () => [],
        formatMessageHistoryItem: message => message.mes + '\n',
        getTokenCountAsync: jest.fn(async () => 0),
        getTokenCount: jest.fn(() => { throw new Error('Synchronous token counting is forbidden in controlled streams'); }),
        getCustomStoppingStrings: () => [], getStoppingStrings: () => [], getGroupNames: () => [], getGroupSpeakerStopStrings: stops => stops, shouldTrimGroupMarkdownNames: () => false, isGroupEnsembleActive: () => false,
        filterGroupPromptMessages: messages => messages, getGroupPromptViewers: () => null, getGroupMessageAudience: () => null, isGroupNarratorActive: () => false,
        substituteParams: value => value, baseChatReplace: value => value,
        extractMessageBias: () => '', getEffectivePromptBias: () => '',
        PREFILL_SKIPPED_FIELD: 'assistant_prefill_skipped', PREFILL_SKIPPED_EVENT: 'neconyan_assistant_prefill_skipped',
        showAssistantPrefillSkippedToast: jest.fn(),
        REASONING_STEP_DOWN_REQUEST_FIELD: 'reasoning_effort_step_down', noticeReasoningStepDown: jest.fn(), readReasoningStepDownHeader: () => null,
        shiftDownByOne: value => value - 1, shiftUpByOne: value => value + 1,
        adjustNovelInstructionPrompt: value => value,
        getAllExtensionPrompts: async () => '', getFriendlyTokenizerName: () => ({ tokenizerName: 'test' }),
        prepareMewmoryGeneration: jest.fn(async messages => ({ chat: messages, enabled: false })),
        validateMewmoryGeneration: jest.fn(),
        getPresetManager: () => ({ getSelectedPresetName: () => 'preset' }),
        isStreamingEnabled: () => stream, isHordeGenerationNotAllowed: () => false, pingServer: async () => true,
        hasPendingFileAttachment: () => false, shouldBatchMobileChatRendering: () => false,
        prepareOpenAIMessages: async ({ messages }) => [messages, false],
        setOpenAIMessages: messages => messages.map(message => ({ role: message.is_user ? 'user' : 'assistant', content: message.mes })),
        setOpenAIMessageExamples: () => [],
        createRawPrompt: (prompt, rawApi) => rawApi === 'openai' ? [{ role: 'user', content: prompt }] : prompt,
        getTextGenGenerationData: jest.fn(async (prompt, maxTokens) => {
            const data = { prompt, model, max_new_tokens: maxTokens, max_tokens: maxTokens, n_predict: maxTokens, num_predict: maxTokens, include_reasoning: true };
            await eventSource.emit(event_types.TEXT_COMPLETION_SETTINGS_READY, data);
            return data;
        }),
        getNovelGenerationData: (prompt, settings, maxLength) => ({ input: prompt, model: 'erato', max_length: maxLength }),
        cleanUpMessage: ({ getMessage }) => getMessage,
        extractMultiSwipes: () => [], extractTitleFromData: () => '', extractImagesFromData: () => [], extractReasoningSignatureFromData: () => null,
        getGeneratingApi: () => api, getGeneratingModel: () => model, getCurrentReasoningEffort: () => '',
        getMessageTimeStamp: () => '2026-09-05',
        updateMessageTokenAccounting: async message => ({ outputTokens: 0, reasoningTokens: message.extra?.reasoning_tokens ?? 0 }),
        saveChatConditional: jest.fn(async () => true),
        noteInterruptedToolReply() {}, refreshToolReplyGroups() {},
        getPositiveTokenCount: value => Number(value) || 0,
        formatGenerationTimer: () => ({}), messageFormatting: value => value,
        balanceStreamingMarkdown: value => value,
        Stopwatch: class { async tick(callback) { await callback(); } },
        getStreamingUpdateInterval: value => value,
        delay: async () => {},
        toastr: { error: jest.fn(), warning: jest.fn(), info: jest.fn() }, t: strings => strings.join(''),
        REVERSE_PROXY_SUPPORTED_SOURCES: [], openai_max_stop_strings: 4,
        ToolManager: {
            RECURSE_LIMIT: 5, isToolCallingSupported: () => false, canPerformToolCalls: () => false,
            hasToolCalls: () => false, registerFunctionToolsOpenAI: async () => {},
            invokeFunctionTools: async () => ({ invocations: [], stealthCalls: [] }),
            parseToolCalls: () => {}, saveFunctionToolInvocations: jest.fn(async () => {}),
        },
    });
    context.promptMediaText = promptMediaText;
    context.promptImageCopyDescriptor = promptImageCopyDescriptor;
    context.validatePromptImageCopies = async copies => { if (copies.length) throw new Error('Derivative needs a host fixture'); };
    context.projectBrowserPromptMedia = (records, metadata = context.chat_metadata) => selectPromptMedia(records,
        createPromptMediaContext({ power_user: context.power_user, extension_settings: context.extension_settings },
            metadata, context.oai_settings, { backend: context.main_api === 'openai' ? 'chat' : 'text' }),
        { hash: value => createHash('sha256').update(canonicalPromptMedia(value)).digest('hex') });
    for (const name of ['unshallowCharacter', 'removeDepthPrompts', 'setExtensionPrompt', 'deleteItemizedPromptForMessage', 'removeLastMessage', 'requestMobileChatBottomPin', 'hideSwipeButtons', 'showSwipeButtons', 'setFloatingPrompt', 'flushWIInjections', 'flushEphemeralStoppingStrings', 'addPersonaDescriptionExtensionPrompt', 'setInContextMessages', 'setGenerationProgress', 'showStopButton', 'parseAndSaveLogprobs', 'playMessageSound', 'processImageAttachment', 'addOneMessage', 'statMesProcess', 'saveLogprobsForActiveMessage', 'appendMediaToMessage', 'addCopyToCodeBlocks', 'updateSwipeCounter', 'applyStreamingVisibleWrite', 'scrollStartedStreamingMessageThroughLifecycle', 'scrollChatToBottom', 'checkQuotaError', 'checkModerationError', 'tryParseStreamingError']) {
        context[name] = jest.fn();
    }
    for (const name of ['shouldReduceStreamingDomWork', 'shouldGuardMobileChatScroll', 'shouldPinMobileChatToBottom', 'isAndroidStreamingPlatform', 'shouldUsePlainTextStreamingPreview', 'isChatRenderLifecycleRolloutEnabled', 'isHiddenReasoningModel']) {
        context[name] = () => false;
    }
    context.recordProviderFailure = jest.fn();
    context.watchTextBackend = watchTextBackend;
    context.recordRequestFailure = recordRequestFailure;
    context.requestText = requestText;
    context.providerFailureText = message => message;
    context.activateSendButtons = jest.fn(() => { context.is_send_press = false; });
    context.textgenerationwebui_settings = context.textgen_settings;
    context.deactivateSendButtons = jest.fn(() => { context.is_send_press = true; });
    context.executeSlashCommandsOnChatInput = jest.fn();
    context.sendMessageAsUser = jest.fn(async text => { context.chat.push({ mes: text, is_user: true, extra: {} }); });
    context.prepareComposerSend = () => {};
    context.discardComposerSend = () => {};
    context.appendComposerSendAdditions = text => text;
    context.sendSystemMessage = jest.fn();
    context.parseChatCompletionLogprobs = () => null;

    load(context, 'scripts/utils.js', ['escapeRegex', 'trimSpaces']);
    load(context, 'scripts/openai.js', ['chat_completion_sources', 'reasoning_effort_types', 'verbosity_levels', 'getChatReasoningRoute', 'getReasoningEffort', 'getVerbosity', 'shouldRequestReasoning', 'getChatCompletionModel', 'getChatCompletionSamplerMetadata', 'createGenerationParameters', 'sendOpenAIRequest', 'readChatCompletionStream', 'getStreamingReply']);
    load(context, 'scripts/sse-stream.js', ['EventSourceStream']);
    context.getEventSourceStream = vm.runInContext('() => new EventSourceStream()', context);
    context.appendAutoAppendReasoningInstruction = messages => messages;
    load(context, 'scripts/generation-format.js', ['extractProviderReasoning', 'extractProviderReasoningSignature']);
    load(context, 'scripts/reasoning.js', ['ReasoningType', 'ReasoningState', 'PromptReasoning', 'ReasoningHandler', 'parseReasoningFromString', 'extractReasoningFromData']);
    context.getReasoningParseTemplates = () => [context.power_user.reasoning];
    vm.runInContext('ReasoningHandler.prototype.updateDom = () => {};', context);
    // The completion-marker helpers are the real declarations from their own modules, loaded like the rest of the host code.
    load(context, 'scripts/stream-completion.js', ['completedMessages', 'markStreamCompleted', 'unmarkStreamCompleted', 'isStreamCompleted', 'setContinuationEmptyMarker', 'setGenerationToolTurnMarker', 'setFreshReasoningMarker']);
    load(context, 'scripts/reasoning.js', ['setReasoningUnclosedMarker']);
    load(context, 'script.js', ['setGenerationFinishMarker', 'hasReplacementReply', 'leavesMoreTagsOpen']);
    load(context, 'script.js', ['Generate', 'buildRecoveryContext', 'StreamingProcessor', 'sendGenerationRequest', 'requestBackendJson', 'sendStreamingRequest', 'getGenerateUrl', 'saveReply', 'getNextMessageId', 'getBiasStrings', 'processCommands', 'extractMessageFromData', 'normalizeContentText', 'stringifyUnknown', 'shouldBufferMainGenerationOutput', 'applyMainGenerationOutputInterceptors', 'unblockGeneration', 'clearStreamingProcessorIfCurrent', 'shouldAutoContinue', 'triggerAutoContinue', 'syncMesToSwipe', 'stopGeneration', 'generateRaw', 'generateRawData', 'generateQuietPrompt', 'TempResponseLength', 'addChatsPreamble', 'addChatsSeparator', 'consumePendingGeneratedMessageExtra']);
    context.removeReasoningFromString = text => context.parseReasoningFromString(text)?.content ?? text;

    const requests = [];
    context.reply = 'New prose. ';
    context.reasoning = '';
    context.chunks = [];
    load(context, 'script.js', ['saveChatWithHeldReply']);
    context.setGenerationContext = jest.fn();
    context.fetchResumable = jest.fn(async (url, init) => {
        const body = JSON.parse(init.body);
        requests.push({ url, body, signal: init.signal });
        return { ok: true, json: async () => {
            if (api === 'openai') return { choices: [{ message: { content: context.reply, reasoning_content: context.reasoning } }] };
            if (api === 'kobold') return { results: [{ text: context.reply }] };
            if (api === 'novel') return { output: context.reply };
            return { choices: [{ text: context.reply }], thinking: context.reasoning };
        } };
    });
    context.generateHorde = jest.fn(async (prompt, data, signal) => {
        requests.push({ body: data, signal });
        return { text: context.reply };
    });
    if (stream) {
        // Mock only the provider transport; execute the actual stream processor and finalisation.
        const transport = jest.fn(async (data, signal, options) => {
            requests.push({ body: data, signal, options });
            return async function* () {
                for (const chunk of context.chunks) {
                    if (signal.aborted) throw signal.reason;
                    yield { swipes: [], toolCalls: [], state: {}, ...chunk };
                }
            };
        });
        context.generateTextGenWithStreaming = transport;
        context.generateKoboldWithStreaming = transport;
        context.generateNovelWithStreaming = transport;
    }
    if (buffer) eventSource.on(event_types.GENERATION_OUTPUT_BUFFERING_DECISION, data => { data.hasPostMainInterceptors = true; });
    return { context, requests, textarea, dom, eventSource, StreamingProcessor: vm.runInContext('StreamingProcessor', context) };
}

describe('request-local output controls', () => {
    test.each(['openai', 'textgenerationwebui'])('%s helpers use request-local temperature, including zero', async api => {
        const { context, requests } = makeRuntime({ api });
        context.oai_settings.temp_openai = 0.9;
        for (const temperature of [0, 0.4]) {
            await context.generateRaw({ prompt: 'Only this task', api, responseLength: 128, temperature });
        }
        expect(requests.map(request => request.body.temperature)).toEqual([0, 0.4]);
        expect(context.oai_settings.temp_openai).toBe(0.9);
    });

    test.each(['openai', 'textgenerationwebui'])('raw %s helpers emit auxiliary events and receive only their supplied context', async api => {
        const { context, requests, eventSource } = makeRuntime({ api });
        load(context, 'script.js', ['createRawPrompt']);
        const promptEvents = [];
        eventSource.on(event_types.GENERATE_AFTER_COMBINE_PROMPTS, data => promptEvents.push(data));
        eventSource.on(event_types.CHAT_COMPLETION_PROMPT_READY, data => promptEvents.push(data));
        const settingsEvents = [];
        eventSource.on(event_types.CHAT_COMPLETION_SETTINGS_READY, (_data, request) => settingsEvents.push(request));
        await context.generateRawData({ prompt: [{ role: 'user', content: 'Only this task' }], responseLength: 100 });
        expect(JSON.stringify(requests[0].body)).toContain('Only this task');
        expect(JSON.stringify(requests[0].body)).not.toContain('Existing prose');
        expect(promptEvents).toHaveLength(1);
        expect(promptEvents[0]).toMatchObject({ type: 'quiet', isAuxiliaryGeneration: true });
        expect(settingsEvents.every(event => event.isAuxiliaryGeneration && event.type === 'quiet')).toBe(true);
        expect(requests[0].body).not.toHaveProperty('generationContext');
        expect(requests[0].body).not.toHaveProperty('isAuxiliaryGeneration');
    });

    test.each(['textgenerationwebui', 'kobold', 'novel'])('quiet %s streams keep their errors out of toasts, ordinary ones do not', async api => {
        const { context, requests, StreamingProcessor } = makeRuntime({ api, stream: true });
        context.streamingProcessor = new StreamingProcessor('quiet', false, new Date(), '', {}, {});
        await context.sendStreamingRequest('quiet', { prompt: 'Only this task' });
        context.streamingProcessor = new StreamingProcessor('normal', false, new Date(), '', {}, {});
        await context.sendStreamingRequest('normal', { prompt: 'Only this task' });
        expect(requests.map(request => request.options)).toEqual([{ quiet: true }, { quiet: false }]);
    });

    test('a raw helper that streams text completion is quiet', async () => {
        const { context, requests } = makeRuntime({ api: 'textgenerationwebui', stream: true });
        load(context, 'script.js', ['createRawPrompt']);
        context.collectGenerationStream = collectGenerationStream;
        context.chunks = [{ text: 'Short answer' }];
        await context.generateRawData({ prompt: 'Only this task', responseLength: 64, onChunk: () => {} });
        expect(requests[0].options).toEqual({ quiet: true });
    });

    test.each([
        ['an aborted signal', () => { const controller = new AbortController(); controller.abort(); return { signal: controller.signal }; }],
        ['a stop event', context => { context.fetchResumable = jest.fn(async (url, init) => new Promise((resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
            context.eventSource.emit(context.event_types.GENERATION_STOPPED);
        })); return {}; }],
    ])('a raw helper cancelled by %s rejects as an AbortError', async (_name, arrange) => {
        const { context, eventSource } = makeRuntime({ api: 'textgenerationwebui' });
        load(context, 'script.js', ['createRawPrompt']);
        context.eventSource = eventSource;
        context.event_types = event_types;
        const options = arrange(context);
        const error = await context.generateRawData({ prompt: 'Only this task', responseLength: 64, ...options }).catch(caught => caught);
        expect(error?.name).toBe('AbortError');
    });

    test.each([undefined, 0, -1, NaN, Infinity, '160'])('leaves presets alone for an inactive limit: %s', maxOutputTokens => {
        const preset = { max_tokens: 8192, max_new_tokens: 8192 };
        expect(applyGenerationRequestControls(preset, { maxOutputTokens })).toBe(preset);
    });

    test('caps all consumed response fields, not context or thinking fields, without mutating the input', () => {
        const preset = { max_tokens: 8192, max_completion_tokens: 8192, max_new_tokens: 8192, max_length: 8192, n_predict: 8192, num_predict: -1, options: { num_predict: 8192 }, min_tokens: 300, max_context_length: 32768, include_reasoning: true, thinking: { type: 'disabled' } };
        const limited = applyGenerationRequestControls(preset, { maxOutputTokens: 160 });
        for (const field of ['max_tokens', 'max_completion_tokens', 'max_new_tokens', 'max_length', 'n_predict', 'num_predict', 'min_tokens']) expect(limited[field]).toBe(160);
        expect(limited.options.num_predict).toBe(160);
        expect(limited.max_context_length).toBe(32768);
        expect(limited.thinking).toEqual({ type: 'disabled' });
        expect(preset.max_tokens).toBe(8192);
        expect(preset.options.num_predict).toBe(8192);
    });

    test.each([
        { model: 'gpt-4o', include_reasoning: true },
        { model: 'gpt-4o', include_reasoning: true, reasoning_effort: 'high' },
        { model: 'gpt-5.1', max_completion_tokens: 8192, reasoning_effort: 'none' },
        { model: 'qwen3', thinking: { type: 'disabled', budget_tokens: 4096 } },
        { model: 'qwen3', think: false },
        { model: 'grok-4-fast-non-reasoning' },
        { model: 'ordinary', max_completion_tokens: 8192 },
    ])('does not invent a reasoning allowance for %j', data => {
        expect(requestUsesReasoning(data)).toBe(false);
        expect(applyGenerationRequestControls({ max_tokens: 8192, ...data }, { maxOutputTokens: 160 }).max_tokens).toBe(160);
    });

    test.each([
        { model: 'openai/o3', max_completion_tokens: 8192 },
        { model: 'gpt-5.1', reasoning_effort: 'high' },
        { model: 'gpt-6-astra' },
        { model: '[openai]o3' },
        { model: '[openai]gpt-5.4', reasoning_effort: 'high' },
        { model: 'deepseek-reasoner', reasoning_effort: 'none' },
        { model: 'deepseek-ai/DeepSeek-R1' },
        { model: 'moonshot/kimi-k3' },
        { model: 'moonshot/kimi-k2-thinking', reasoning_effort: 'none' },
        { model: 'gemini-2.0-flash-thinking-exp', reasoning_effort: 'none' },
        { model: 'smol-google/gemini-4-neon' },
        { model: 'gemini-4-carbon', reasoning_effort: 'none' },
        { model: 'google/gemini-4-hydrogen', reasoning_effort: 'auto' },
        { model: 'qwen3-32b' },
        { model: 'ordinary', thinking: { type: 'enabled', budget_tokens: 4096 } },
        { model: 'ordinary', thinking: { type: 'adaptive' } },
        { model: 'ordinary', reasoning: { max_tokens: 4096 } },
    ])('keeps the total reasoning allowance for %j', data => {
        const preset = { max_tokens: 8192, ...data };
        expect(requestUsesReasoning(preset)).toBe(true);
        expect(applyGenerationRequestControls(preset, { maxOutputTokens: 160 })).toBe(preset);
        expect(applyGenerationRequestControls(preset, { responseLength: 64, preserveReasoningBudget: true })).toBe(preset);
    });

    test.each(['[o3]gpt-4o', '[route/o3:fast]gpt-4o', '[gpt-5.4]gpt-4o'])('does not read reasoning models from tags in %s', model => {
        expect(requestUsesReasoning({ model })).toBe(false);
    });

    describe('native DeepSeek v4-pro explicit None', () => {
        const v4 = (extra = {}) => ({ chat_completion_source: 'deepseek', model: 'deepseek-v4-pro', max_tokens: 4000, ...extra });
        const controls = { maxOutputTokens: 500, responseLength: 300, preserveReasoningBudget: true };

        test.each(['none', 'None'])('classifies native v4-pro with effort %j as non-reasoning', effort => {
            expect(requestUsesReasoning(v4({ reasoning_effort: effort }))).toBe(false);
        });

        const unchanged = [
            ['effort unsent', v4()],
            ['effort undefined', v4({ reasoning_effort: undefined })],
            ['effort high', v4({ reasoning_effort: 'high' })],
            ['reverse proxy', v4({ reasoning_effort: 'none', reverse_proxy: 'https://proxy.invalid' })],
            ['unlisted v4 id', v4({ reasoning_effort: 'none', model: 'deepseek-v4-future' })],
            ['v4-flash effort high', v4({ reasoning_effort: 'high', model: 'deepseek-v4-flash' })],
            ['v4-flash behind a proxy', v4({ reasoning_effort: 'none', model: 'deepseek-v4-flash', reverse_proxy: 'https://proxy.invalid' })],
            ['mixed-case Flash id', v4({ reasoning_effort: 'none', model: 'DeepSeek-V4-Flash' })],
            ['mixed-case id', v4({ reasoning_effort: 'none', model: 'DeepSeek-V4-Pro' })],
            ['suffixed id', v4({ reasoning_effort: 'none', model: 'deepseek-v4-pro-0601' })],
            ['no source', { model: 'deepseek-v4-pro', reasoning_effort: 'none' }],
            ['custom source', v4({ chat_completion_source: 'custom', reasoning_effort: 'none' })],
            ['explicit enabled thinking', v4({ reasoning_effort: 'none', thinking: { type: 'enabled', budget_tokens: 2048 } })],
        ];

        test.each(unchanged)('still classifies as reasoning: %s', (_label, data) => {
            expect(requestUsesReasoning(data)).toBe(true);
        });

        test('applies the cap and response length when thinking is off on the wire', () => {
            const data = v4({ reasoning_effort: 'none' });
            const result = applyGenerationRequestControls(data, controls);
            expect(result.max_tokens).toBe(300);
            expect(Object.keys(result)).toEqual(Object.keys(data));
            expect(applyGenerationRequestControls(data, { maxOutputTokens: 500 }).max_tokens).toBe(500);
            expect(data.max_tokens).toBe(4000);
        });

        test.each(unchanged)('returns the same request object: %s', (_label, data) => {
            expect(applyGenerationRequestControls(data, controls)).toBe(data);
        });

        test.each(['deepseek-v4-flash', 'deepseek-flash'])('classifies native %s with effort None as non-reasoning', model => {
            expect(requestUsesReasoning(v4({ reasoning_effort: 'none', model }))).toBe(false);
        });

        test('applies the cap and response length to native v4-flash when None turns thinking off', () => {
            const data = v4({ reasoning_effort: 'none', model: 'deepseek-v4-flash' });
            expect(applyGenerationRequestControls(data, controls).max_tokens).toBe(300);
            expect(data.max_tokens).toBe(4000);
        });

        test('an explicit reasoning argument still overrides the classifier', () => {
            const data = v4({ reasoning_effort: 'none' });
            expect(applyGenerationRequestControls(data, { maxOutputTokens: 500, reasoning: true })).toBe(data);
        });

        test.each([
            ['deepseek-v4-pro', false],
            ['deepseek-v4-flash', false],
            ['deepseek-flash', false],
            ['deepseek-v4-future', true],
        ])('classifies the real builder output for %s', async (model, expected) => {
            const settings = { chat_completion_source: 'deepseek', reasoning_effort: 'none', temp_openai: 1, freq_pen_openai: 0, pres_pen_openai: 0, top_p_openai: 1, typical_p_openai: 1, n: 1 };
            const { generate_data: data } = await createChatGenerationParameters(settings, model, 'normal', [{ role: 'user', content: 'Hello' }], {
                appendReasoning: messages => messages,
                userName: 'User',
                characterName: 'Character',
                getGroupNames: () => [],
                getLogitBias: async () => ({}),
                getStoppingStrings: () => [],
                getIncludeReasoning: () => false,
                getReasoningEffort: metadata => resolveChatReasoningEffort(settings, model, undefined, metadata),
                getVerbosity: () => undefined,
                canPerformToolCalls: () => false,
                registerTools: async () => {},
                reverseProxySources: ['deepseek'],
                validateReverseProxy: () => {},
                getAssistantPrefill: () => '',
                getServiceTier: async () => undefined,
                getSamplerMetadata: () => undefined,
            });
            expect(data.reasoning_effort).toBe('none');
            expect(getNativeReasoningRoute(data).reverseProxy).toBe('');
            expect(requestUsesReasoning(data)).toBe(expected);
        });
    });

    describe('native DeepSeek Flash with no effort on the wire', () => {
        const flash = (extra = {}) => ({ chat_completion_source: 'deepseek', max_tokens: 4000, ...extra });
        const controls = { maxOutputTokens: 500, responseLength: 300, preserveReasoningBudget: true };

        describe.each(['deepseek-v4-flash', 'deepseek-flash'])('%s', model => {
            test.each([
                ['effort unset', flash({ model })],
                ['effort undefined', flash({ model, reasoning_effort: undefined })],
                ['effort empty', flash({ model, reasoning_effort: '' })],
                ['effort auto', flash({ model, reasoning_effort: 'auto' })],
                ['effort high', flash({ model, reasoning_effort: 'high' })],
                ['effort max', flash({ model, reasoning_effort: 'max' })],
                ['None behind a reverse proxy', flash({ model, reasoning_effort: 'none', reverse_proxy: 'https://proxy.invalid' })],
                ['mixed-case id, effort unset', flash({ model: model.replace('deepseek', 'DeepSeek') })],
            ])('classifies as reasoning: %s', (_label, data) => {
                expect(requestUsesReasoning(data)).toBe(true);
            });

            test('keeps native None as non-reasoning', () => {
                expect(requestUsesReasoning(flash({ model, reasoning_effort: 'none' }))).toBe(false);
            });
        });

        test('matches the accepted DeepSeek-V4-Flash precedent for a mixed-case id with None', () => {
            expect(requestUsesReasoning(flash({ model: 'DeepSeek-Flash', reasoning_effort: 'none' }))).toBe(true);
        });

        test.each([
            ['suffixed id on deepseek', flash({ model: 'deepseek-flash-0601' })],
            ['OpenRouter id', { chat_completion_source: 'openrouter', model: 'deepseek/deepseek-flash', max_tokens: 4000 }],
            ['no source', { model: 'deepseek-flash', max_tokens: 4000 }],
        ])('leaves other ids as non-reasoning with an unset effort: %s', (_label, data) => {
            expect(requestUsesReasoning(data)).toBe(false);
        });

        test.each([
            ['thinking disabled', flash({ model: 'deepseek-flash', thinking: { type: 'disabled' } })],
            ['enable_thinking false', flash({ model: 'deepseek-flash', enable_thinking: false })],
        ])('explicit off still wins: %s', (_label, data) => {
            expect(requestUsesReasoning(data)).toBe(false);
        });

        test('does not apply the cap or response length while default thinking runs', () => {
            const data = flash({ model: 'deepseek-flash' });
            expect(applyGenerationRequestControls(data, controls)).toBe(data);
        });
    });

    test('ordinary helper responseLength can exceed the preset while a prose cap never raises it', () => {
        const preset = { model: 'gpt-4o', max_tokens: 128, include_reasoning: true };
        expect(applyGenerationRequestControls(preset, { responseLength: 1024, preserveReasoningBudget: true }).max_tokens).toBe(1024);
        expect(applyGenerationRequestControls(preset, { maxOutputTokens: 160 }).max_tokens).toBe(128);
    });

    test('uses known local or Horde models when the request has no model field', () => {
        const preset = { max_length: 8192 };
        expect(applyGenerationRequestControls(preset, { maxOutputTokens: 160, model: 'deepseek-r1' })).toBe(preset);
        expect(applyGenerationRequestControls(preset, { maxOutputTokens: 160, model: ['ordinary', 'deepseek-r1'] })).toBe(preset);
        expect(applyGenerationRequestControls({ ...preset, model: 'ordinary' }, { maxOutputTokens: 160, model: 'deepseek-r1' }).max_length).toBe(160);
    });

    test('separates completed, partial and multiple inline thinking blocks', () => {
        const { context } = makeRuntime();
        const limit = text => limitGenerationProse(text, 2, context.power_user.reasoning, '', true);
        expect(limit('<think>' + 'reasoning '.repeat(100))).toMatchObject({ text: '', limited: false });
        expect(limit('<thi')).toMatchObject({ text: '', limited: false });
        expect(limit('<thinking>one</thinking>abcd<think>two</think>efgh-more')).toEqual({ text: 'abcdefgh', reasoning: 'one\n\ntwo', limited: true, unclosed: false });
        expect(limit('abc\uD83D\uDE00xxxx')).toMatchObject({ text: 'abc\uD83D\uDE00xxx', limited: true });
        expect(limitGenerationProse('abc\uD83D\uDE00', 1, context.power_user.reasoning).text).toBe('abc');
    });

    test('advertises the exact integration capability on the context object', () => {
        expect(sources['scripts/st-context.js'].source).toContain('generationSupportsRequestControls: true');
    });

    test('length metadata ignores absent or malformed choices and secondary swipes', () => {
        for (const data of [null, {}, { choices: {} }, { choices: [null] }, { choices: [{ index: 1, finish_reason: 'length' }] }]) {
            expect(isGenerationLengthFinish(data)).toBe(false);
        }
        expect(isGenerationLengthFinish({ delta: { stop_reason: 'max_tokens' } })).toBe(true);
        expect(isGenerationLengthFinish({ candidates: [{ finishReason: 'MAX_TOKENS' }] })).toBe(true);
    });

    test('reasoning-only warning names a provider length stop instead of a finished reply', () => {
        expect(reasoningOnlyWarningKind({ lengthStop: true })).toBe('length');
        expect(reasoningOnlyWarningKind({ lengthStop: false })).toBe('reasoning');
        expect(reasoningOnlyWarningKind()).toBe('reasoning');
    });
});

describe('one-request temperature on Generate', () => {
    const quietContinue = { suppressUserMessage: true, suppressAutoContinue: true };
    const sentTemperatures = eventSource => {
        const sent = [];
        eventSource.on(event_types.GENERATION_AFTER_COMMANDS, (_type, options) => sent.push(Object.hasOwn(options, 'temperature') ? options.temperature : 'none'));
        return sent;
    };

    // The Text Completion fixture builder sends no saved temperature of its own.
    test.each([
        ['openai', false, 0.9], ['textgenerationwebui', false, undefined], ['textgenerationwebui', true, undefined],
    ])('%s continue (stream %s) sends the temperature for that request only', async (api, stream, saved) => {
        const { context, requests, eventSource } = makeRuntime({ api, stream });
        context.chunks = [{ text: 'New prose. ' }];
        context.oai_settings.temp_openai = 0.9;
        context.textgen_settings.temp = 0.8;
        const sent = sentTemperatures(eventSource);
        await context.Generate('continue', { ...quietContinue, temperature: 0 });
        await context.Generate('continue', quietContinue);
        expect(requests).toHaveLength(2);
        expect(requests[0].body.temperature).toBe(0);
        expect(requests[1].body.temperature).toBe(saved);
        expect(sent).toEqual([0, 'none']);
        // Nothing saved changed: the override lived on one request body.
        expect(context.oai_settings.temp_openai).toBe(0.9);
        expect(context.textgen_settings.temp).toBe(0.8);
    });

    test.each([2.5, -0.1, '0.5', Number.NaN])('a temperature the server would refuse (%p) is never sent', async temperature => {
        const { context, requests, eventSource } = makeRuntime();
        context.oai_settings.temp_openai = 0.9;
        const sent = sentTemperatures(eventSource);
        await context.Generate('continue', { ...quietContinue, temperature });
        expect(requests[0].body.temperature).toBe(0.9);
        expect(sent).toEqual(['none']);
    });

    test('a connection without request temperature keeps its saved value and the event says so', async () => {
        const { context, requests, eventSource } = makeRuntime({ api: 'kobold' });
        const sent = sentTemperatures(eventSource);
        await context.Generate('continue', { ...quietContinue, temperature: 0.4 });
        expect(requests).toHaveLength(1);
        expect(requests[0].body).not.toHaveProperty('temperature');
        expect(sent).toEqual(['none']);
    });

    test('the server workflow receives the checked temperature beside the saved connection', async () => {
        const { context, requests, eventSource } = makeRuntime();
        const runNativeRoleplayGeneration = jest.fn(async () => ({ native: true, state: 'completed' }));
        context.nativeRoleplayWorkflowFor = jest.fn(async () => ({ name: 'story.passage', workflows: { runNativeRoleplayGeneration } }));
        const sent = sentTemperatures(eventSource);
        const options = { suppressAutoContinue: true, skipNativeRoleplay: false, connectionProfileId: 'writer', presetName: 'Prose', connectionRole: 'continuation' };
        await context.Generate('continue', { ...options, temperature: 0.7 });
        // A Story workflow on the active connection also carries a request-local temperature.
        await context.Generate('continue', { ...quietContinue, skipNativeRoleplay: false, temperature: 0.7 });
        await context.Generate('continue', { ...options, temperature: 2.5 });
        expect(requests).toHaveLength(0);
        expect(runNativeRoleplayGeneration.mock.calls.map(([type, call]) => [type, call.connectionProfileId, call.temperature])).toEqual([
            ['continue', 'writer', 0.7], ['continue', null, 0.7], ['continue', 'writer', null],
        ]);
        expect(runNativeRoleplayGeneration.mock.calls[0][1]).toMatchObject({ presetName: 'Prose', connectionRole: 'continuation' });
        expect(sent).toEqual([0.7, 0.7, 'none']);
    });

    test('a reply workflow never reports a temperature, even with a saved connection', async () => {
        const { context, eventSource } = makeRuntime();
        const runNativeRoleplayGeneration = jest.fn(async () => ({ native: true, state: 'completed' }));
        context.nativeRoleplayWorkflowFor = jest.fn(async () => ({ name: 'roleplay.continue', workflows: { runNativeRoleplayGeneration } }));
        const sent = sentTemperatures(eventSource);
        await expect(context.Generate('continue', { ...quietContinue, skipNativeRoleplay: false, connectionProfileId: 'writer', temperature: 0.7 })).rejects.toThrow('saved Story connection');
        expect(sent).toEqual([]);
        expect(runNativeRoleplayGeneration).not.toHaveBeenCalled();
    });

    test('the context reports which active connections take a request temperature', () => {
        expect(sources['scripts/st-context.js'].source).toContain('get generationTakesRequestTemperature()');
        expect(['openai', 'textgenerationwebui', 'kobold', 'novel', 'koboldhorde'].map(generationTemperature.activeConnectionTakesTemperature))
            .toEqual([true, true, false, false, false]);
    });
});

describe('owned host generation flow', () => {
    test('suppressed continuation ignores draft commands and extends the same assistant block', async () => {
        const { context, textarea, requests } = makeRuntime({ composer: '/delete everything' });
        const original = context.chat[0];
        await context.Generate('continue', { suppressUserMessage: true, suppressAutoContinue: true, maxOutputTokens: 160 });
        expect(context.executeSlashCommandsOnChatInput).not.toHaveBeenCalled();
        expect(context.sendMessageAsUser).not.toHaveBeenCalled();
        expect(context.removeLastMessage).not.toHaveBeenCalled();
        expect(context.chat).toHaveLength(1);
        expect(context.chat[0]).toBe(original);
        expect(original.mes).toBe('Existing prose. New prose. ');
        expect(textarea.value).toBe('/delete everything');
        expect(requests[0].body.max_tokens).toBe(160);
        expect(context.power_user.auto_continue.enabled).toBe(true);
        expect(context.oai_settings.openai_max_tokens).toBe(8192);
        expect(context.getTokenCount).not.toHaveBeenCalled();
    });

    test('preserves composer consumption and slash-command execution for default callers', async () => {
        const command = makeRuntime({ composer: '/echo hello' });
        await command.context.Generate('continue');
        expect(command.context.executeSlashCommandsOnChatInput).toHaveBeenCalledTimes(1);
        expect(command.requests).toHaveLength(0);
        const draft = makeRuntime({ composer: 'A draft.' });
        await draft.context.Generate('continue', { suppressAutoContinue: true });
        expect(draft.context.sendMessageAsUser).toHaveBeenCalledWith('A draft.', '');
        expect(draft.textarea.value).toBe('');
    });

    test('continues from text typed into an empty chat', async () => {
        const { context, requests } = makeRuntime({ composer: 'The first line.' });
        context.chat.length = 0;
        await context.Generate('continue', { suppressAutoContinue: true });
        expect(context.chat[0].mes).toContain('The first line.');
        expect(requests).toHaveLength(1);
        expect(JSON.stringify(requests[0].body)).toContain('The first line.');
    });

    test('a plain send shows the user message before the Roleplay routing decision settles', async () => {
        const { context, textarea, requests, eventSource } = makeRuntime({ composer: 'Hello there.' });
        let settle;
        context.nativeRoleplayWorkflowFor = jest.fn(() => new Promise(resolve => { settle = resolve; }));
        const runNativeRoleplayGeneration = jest.fn(async () => ({ native: true, state: 'completed' }));
        const events = [];
        eventSource.on(event_types.GENERATION_STARTED, (_type, options) => events.push(['started', options.nativeRoleplay]));
        eventSource.on(event_types.GENERATION_AFTER_COMMANDS, (_type, options) => events.push(['after', options.nativeRoleplay]));
        const generation = context.Generate('normal');
        for (let tick = 0; tick < 50 && !context.sendMessageAsUser.mock.calls.length; tick++) await new Promise(resolve => setTimeout(resolve, 0));
        expect(context.sendMessageAsUser).toHaveBeenCalledWith('Hello there.', '');
        expect(textarea.value).toBe('');
        expect(events).toEqual([['started', false]]);
        settle({ name: 'roleplay.reply', workflows: { runNativeRoleplayGeneration } });
        await expect(generation).resolves.toEqual({ native: true, state: 'completed' });
        expect(events).toEqual([['started', false], ['after', true]]);
        expect(runNativeRoleplayGeneration).toHaveBeenCalledTimes(1);
        expect(requests).toHaveLength(0);
    });

    test('a regenerate still waits for the routing decision before it touches the chat', async () => {
        const { context, eventSource } = makeRuntime();
        let settle;
        context.nativeRoleplayWorkflowFor = jest.fn(() => new Promise(resolve => { settle = resolve; }));
        const started = jest.fn();
        eventSource.on(event_types.GENERATION_STARTED, started);
        const generation = context.Generate('regenerate', { suppressAutoContinue: true });
        for (let tick = 0; tick < 10; tick++) await new Promise(resolve => setTimeout(resolve, 0));
        expect(started).not.toHaveBeenCalled();
        expect(context.removeLastMessage).not.toHaveBeenCalled();
        settle(null);
        await generation;
        expect(started).toHaveBeenCalledTimes(1);
    });

    test('suppression does not delete the preceding assistant message or consume attachments on a normal request', async () => {
        const { context, textarea } = makeRuntime({ composer: '/echo untouched' });
        context.hasPendingFileAttachment = () => true;
        const original = context.chat[0];
        await context.Generate('normal', { suppressUserMessage: true, suppressAutoContinue: true, maxOutputTokens: 160 });
        expect(context.chat).toHaveLength(2);
        expect(context.chat[0]).toBe(original);
        expect(context.removeLastMessage).not.toHaveBeenCalled();
        expect(context.sendMessageAsUser).not.toHaveBeenCalled();
        expect(context.executeSlashCommandsOnChatInput).not.toHaveBeenCalled();
        expect(textarea.value).toBe('/echo untouched');
    });

    test.each(['openai', 'textgenerationwebui', 'kobold', 'koboldhorde', 'novel'])('caps the owned %s request after a nested quiet call', async api => {
        const { context, requests, eventSource } = makeRuntime({ api });
        let nested = false;
        eventSource.on(event_types.GENERATE_AFTER_DATA, async () => {
            if (nested) return;
            nested = true;
            await context.generateQuietPrompt({ quietPrompt: 'helper', responseLength: 64, preserveReasoningBudget: true });
        });
        await context.Generate('continue', { suppressUserMessage: true, suppressAutoContinue: true, maxOutputTokens: 160 });
        const field = ['kobold', 'koboldhorde', 'novel'].includes(api) ? 'max_length' : 'max_tokens';
        expect(requests.map(request => request.body[field])).toEqual([64, 160]);
        expect(context.amount_gen).toBe(8192);
        expect(context.oai_settings.openai_max_tokens).toBe(8192);
    });

    test('a nested SETTINGS_READY helper cannot take the owning OpenAI cap', async () => {
        const { context, requests, eventSource } = makeRuntime();
        let nested = false;
        eventSource.on(event_types.CHAT_COMPLETION_SETTINGS_READY, async () => {
            if (nested) return;
            nested = true;
            await context.generateRaw({ prompt: 'helper', responseLength: 64, preserveReasoningBudget: true });
        });
        await context.Generate('continue', { suppressUserMessage: true, suppressAutoContinue: true, maxOutputTokens: 160 });
        expect(requests.map(request => request.body.max_tokens)).toEqual([64, 160]);
    });

    test('hands Custom controls to the final server payload without changing the preset allowance', async () => {
        const { context, requests } = makeRuntime();
        context.oai_settings.chat_completion_source = 'custom';
        await context.Generate('continue', { suppressUserMessage: true, suppressAutoContinue: true, maxOutputTokens: 160 });
        await context.generateRaw({ prompt: 'helper', responseLength: 64, preserveReasoningBudget: true });
        await context.generateRaw({ prompt: 'ordinary helper' });
        expect(requests[0].body.request_controls).toEqual({ maxOutputTokens: 160, responseLength: null, preserveReasoningBudget: false });
        expect(requests[1].body.request_controls).toEqual({ maxOutputTokens: 0, responseLength: 64, preserveReasoningBudget: true });
        expect(requests[2].body.request_controls).toBeUndefined();
        expect(requests.map(request => request.body.max_tokens)).toEqual([8192, 8192, 8192]);
    });

    test('caps max_completion_tokens on a real disabled-reasoning OpenAI payload', async () => {
        const { context, requests } = makeRuntime({ model: 'gpt-5.1' });
        await context.Generate('continue', { suppressUserMessage: true, suppressAutoContinue: true, maxOutputTokens: 160 });
        expect(requests[0].body.max_completion_tokens).toBe(160);
        expect(requests[0].body.max_tokens).toBeUndefined();
        expect(requests[0].body.reasoning_effort).toBe('none');
    });

    test('forwards controls through the group wrapper without consuming a suppressed draft or auto-continuing', async () => {
        const { context, requests, textarea, eventSource } = makeRuntime({ composer: '/echo draft' });
        Object.assign(context, {
            selected_group: 'group', menu_type: 'group_edit',
            groups: [{ id: 'group', members: ['story.png'], disabled_members: [] }],
            group_generation_id: null, groupChatQueueOrder: new Map(),
            group_activation_strategy: { NATURAL: 0, LIST: 1, MANUAL: 2, POOLED: 3 },
            getGroupEnabledMembers: group => group.members,
            getQueuedGroupSpeakerChids: () => [], reportBlockedGroupSpeakers: () => false,
            findDirectlyAddressedMember: jest.fn(() => -1),
            isAddressedToEntireGroup: () => false,
            getGroupActivationStrategy: () => 0,
            limitGroupSpeakersForControl: members => members,
            buildContextAwareGroupPrompt: () => '',
            usesGroupSceneVisibility: () => false, getGroupScenePrompt: () => '', runWithGroupScene: (_avatars, task) => task(),
            beginGroupTurnAudience: () => () => {}, getGroupMessageAudience: () => null, updateGroupNextUp: () => {}, getGroupMemberRole: () => 'character',
            beginGroupTurn: () => {}, markGroupTurnSpeaker: () => {}, finishGroupTurn: () => {},
            isKeepOwnLinesEnabled: () => true, getOtherMemberNames: () => [], name1: 'User',
            runWithGroupMemberConnection: (group, avatar, task) => task(),
            setCharacterId: id => { context.this_chid = id; },
            setCharacterName: name => { context.name2 = name; },
            getCharacterChatName: character => String(character?.data?.nickname ?? '').trim() || String(character?.name ?? character?.data?.name ?? ''),
            setSendButtonState: jest.fn(), setGroupTypingIndicator: jest.fn(),
            activeGroupTalkBurst: null,
            unshallowGroupMembers: jest.fn(),
        });
        context.chat[0].original_avatar = 'story.png';
        load(context, 'scripts/group-chats.js', ['generateGroupWrapper', 'activateSwipe']);
        const starts = [];
        eventSource.on(event_types.GENERATION_STARTED, (type, options) => starts.push({ type, options }));
        await context.Generate('continue', { suppressUserMessage: true, suppressAutoContinue: true, maxOutputTokens: 160 });
        expect(requests).toHaveLength(1);
        expect(requests[0].body.max_tokens).toBe(160);
        expect(starts).toHaveLength(2);
        expect(starts[1].options).toMatchObject({ suppressUserMessage: true, suppressAutoContinue: true, maxOutputTokens: 160 });
        expect(context.findDirectlyAddressedMember).toHaveBeenCalledWith(context.groups[0], 'Existing prose. ');
        expect(context.sendMessageAsUser).not.toHaveBeenCalled();
        expect(context.executeSlashCommandsOnChatInput).not.toHaveBeenCalled();
        expect(textarea.value).toBe('/echo draft');
        expect(context.getTokenCount).not.toHaveBeenCalled();
    });

    describe('a group member with a saved connection profile', () => {
        const memberProfile = { id: 'member', name: 'Member line', mode: 'cc', api: 'custom', model: 'member-model', 'api-url': 'http://127.0.0.1:19000/v1', 'secret-id': 'member-secret' };

        function groupRuntime(group, { profiles = [memberProfile], api } = {}) {
            const runtime = makeRuntime({ api, model: 'chat-model' });
            const { context } = runtime;
            Object.assign(context.oai_settings, { custom_url: 'http://127.0.0.1:18000/v1', custom_include_headers: 'X-Chat: yes' });
            context.characters.push({ name: 'Member', avatar: 'member.png', chat: 'story', data: { extensions: {} } });
            Object.assign(context, {
                selected_group: 'group', menu_type: 'group_edit', groups: [group],
                group_generation_id: null, groupChatQueueOrder: new Map(),
                group_activation_strategy: { NATURAL: 0, LIST: 1, MANUAL: 2, POOLED: 3 },
                getGroupEnabledMembers: value => value.members,
                getQueuedGroupSpeakerChids: () => [], reportBlockedGroupSpeakers: () => false,
                findDirectlyAddressedMember: () => -1, isAddressedToEntireGroup: () => false,
                getGroupActivationStrategy: () => 0, limitGroupSpeakersForControl: members => members,
                buildContextAwareGroupPrompt: () => '',
                usesGroupSceneVisibility: () => false, getGroupScenePrompt: () => '', runWithGroupScene: (_avatars, task) => task(),
                beginGroupTurnAudience: () => () => {}, getGroupMessageAudience: () => null, updateGroupNextUp: () => {}, getGroupMemberRole: () => 'character',
                beginGroupTurn: () => {}, markGroupTurnSpeaker: () => {}, finishGroupTurn: () => {},
                isKeepOwnLinesEnabled: () => true, getOtherMemberNames: () => [],
                setCharacterId: id => { context.this_chid = id; },
                setCharacterName: name => { context.name2 = name; },
                getCharacterChatName: character => String(character?.name ?? ''),
                setSendButtonState: jest.fn(), setGroupTypingIndicator: jest.fn(),
                activeGroupTalkBurst: null, unshallowGroupMembers: jest.fn(),
                GROUP_MEMBER_MODELS_KEY: 'member_models', GROUP_MEMBER_PROFILES_KEY: 'member_profiles',
                reportGroupReplyFailure: jest.fn(),
                // Connection Manager's own profile helpers, as the browser loads them.
                loadGroupMemberConnectionTools: async () => ({
                    profiles, disabled: false, apiMap: { custom: { selected: 'openai', source: 'custom' }, koboldcpp: { selected: 'textgenerationwebui', type: 'koboldcpp' } },
                    proxy: () => ({}), serviceTier: () => undefined, overrides: () => ({}),
                }),
            });
            load(context, 'scripts/group-chats.js', ['generateGroupWrapper', 'activateSwipe', 'getGroupMemberModels', 'getGroupMemberModel',
                'getGroupMemberProfiles', 'getGroupMemberProfile', 'resolveGroupMemberConnection', 'runWithGroupMemberConnection']);
            return runtime;
        }

        async function continueAs(context, avatar) {
            context.chat[0].original_avatar = avatar;
            context.chat[0].name = avatar === 'member.png' ? 'Member' : 'Story';
            await context.Generate('continue', { suppressUserMessage: true, suppressAutoContinue: true, maxOutputTokens: 160 });
        }

        test('sends that member\'s reply to the profile\'s API, model and key, and every other reply through the chat\'s connection', async () => {
            const group = { id: 'group', members: ['story.png', 'member.png'], disabled_members: [],
                member_models: { 'member.png': 'typed-model' }, member_profiles: { 'member.png': 'member' } };
            const { context, requests } = groupRuntime(group);
            context.oai_settings.chat_completion_source = 'openai';
            const chatSettings = structuredClone(context.oai_settings);

            await continueAs(context, 'member.png');
            await continueAs(context, 'story.png');

            expect(requests).toHaveLength(2);
            expect(requests[0].body).toMatchObject({ chat_completion_source: 'custom', model: 'member-model', custom_url: 'http://127.0.0.1:19000/v1', secret_id: 'member-secret' });
            expect(requests[0].body.custom_include_headers || '').toBe('');
            expect(requests[1].body).toMatchObject({ chat_completion_source: 'openai', model: 'chat-model' });
            expect(requests[1].body.secret_id).toBeUndefined();
            // The prompt still follows the chat's own settings.
            expect(requests[0].body.messages).toEqual([{ role: 'assistant', content: 'Existing prose. ' }]);
            expect(context.oai_settings).toEqual(chatSettings);
        });

        test('a typed model from before profiles still sends on the chat\'s connection', async () => {
            const group = { id: 'group', members: ['story.png', 'member.png'], disabled_members: [], member_models: { 'member.png': 'typed-model' } };
            const { context, requests } = groupRuntime(group);
            context.oai_settings.chat_completion_source = 'custom';

            await continueAs(context, 'member.png');

            expect(requests[0].body).toMatchObject({ chat_completion_source: 'custom', model: 'typed-model', custom_url: 'http://127.0.0.1:18000/v1' });
            expect(context.oai_settings.custom_model).toBe('chat-model');
        });

        const textProfile = { id: 'member', mode: 'tc', api: 'koboldcpp', model: '', 'api-url': 'http://127.0.0.1:5001', 'secret-id': 'kobold-secret' };

        function textGroupRuntime(group, options = {}) {
            const runtime = groupRuntime(group, { api: 'textgenerationwebui', ...options });
            const { context } = runtime;
            load(context, 'scripts/textgen-settings.js', ['getTextGenModel', 'getTextGenServer', 'createTextGenGenerationData', 'getTextGenGenerationData', 'replaceMacrosInList']);
            Object.assign(context, textgen_types, {
                textgen_types, calculateLogitBias: () => ({}),
                isDynamicTemperatureSupported: () => false,
                getCustomTokenBans: () => ({ banned_tokens: '', banned_strings: [] }),
                isObject: value => value !== null && typeof value === 'object',
                toIntArray: () => [], shouldUseLocalPromptCache: () => false,
            });
            Object.assign(context.textgenerationwebui_settings, {
                type: 'llamacpp', llamacpp_model: 'chat-model', server_urls: { llamacpp: 'http://127.0.0.1:18080', koboldcpp: 'http://127.0.0.1:5005' },
            });
            return runtime;
        }

        test('a Text Completion member sends to their own server and key while the chat\'s prompt is kept', async () => {
            const group = { id: 'group', members: ['story.png', 'member.png'], disabled_members: [], member_profiles: { 'member.png': 'member' } };
            const { context, requests } = textGroupRuntime(group, { profiles: [textProfile] });
            const chatSettings = structuredClone(context.textgenerationwebui_settings);

            await continueAs(context, 'member.png');
            await continueAs(context, 'story.png');

            expect(requests).toHaveLength(2);
            expect(requests[0].body).toMatchObject({ api_type: 'koboldcpp', api_server: 'http://127.0.0.1:5001', secret_id: 'kobold-secret' });
            expect(requests[1].body).toMatchObject({ api_type: 'llamacpp', api_server: 'http://127.0.0.1:18080', model: 'chat-model' });
            expect(requests[1].body.secret_id).toBeUndefined();
            // The prompt still follows the chat's own settings.
            expect(requests[0].body.prompt).toBe('Existing prose. ');
            expect(context.textgenerationwebui_settings).toEqual(chatSettings);
        });

        test('a typed model from before profiles still sends on a Text Completion chat\'s connection', async () => {
            const group = { id: 'group', members: ['story.png', 'member.png'], disabled_members: [], member_models: { 'member.png': 'typed-model' } };
            const { context, requests } = textGroupRuntime(group);

            await continueAs(context, 'member.png');

            expect(requests[0].body).toMatchObject({ api_type: 'llamacpp', api_server: 'http://127.0.0.1:18080', model: 'typed-model' });
            expect(requests[0].body.secret_id).toBeUndefined();
            expect(context.textgenerationwebui_settings.llamacpp_model).toBe('chat-model');
        });

        test.each([
            ['a deleted profile', { profiles: [] }, /Member's connection profile is unavailable: The saved connection profile no longer exists\./],
            ['a Text Completion profile on a Chat Completion chat', { profiles: [textProfile] }, /Member's connection profile uses Text Completion, but the chat uses Chat Completion\./],
            ['a Chat Completion profile on a Text Completion chat', { api: 'textgenerationwebui' }, /Member's connection profile uses Chat Completion, but the chat uses Text Completion\./],
            ['a chat on another API', { api: 'kobold' }, /Member has their own connection profile, which needs the chat on Chat Completion or Text Completion\./],
        ])('%s stops that member before any request instead of using the chat\'s connection', async (_name, options, message) => {
            const group = { id: 'group', members: ['story.png', 'member.png'], disabled_members: [], member_profiles: { 'member.png': 'member' } };
            const { context, requests } = groupRuntime(group, options);
            const chatSettings = structuredClone(context.oai_settings);

            await expect(continueAs(context, 'member.png')).rejects.toMatchObject({ message: expect.stringMatching(message), failureShown: true });

            expect(requests).toHaveLength(0);
            expect(context.reportGroupReplyFailure).toHaveBeenCalledTimes(1);
            expect(context.oai_settings).toEqual(chatSettings);
        });
    });

    test.each([false, true])('tool successors retain controls but tool helpers do not (stream: %s)', async stream => {
        const { context, requests } = makeRuntime({ api: stream ? 'textgenerationwebui' : 'openai', stream });
        context.ToolManager.canPerformToolCalls = () => true;
        // A reply has tool calls until its tool helper has run. The saved-reply marker and the tool branch both classify the same reply.
        context.ToolManager.hasToolCalls = jest.fn(() => !context.ToolManager.invokeFunctionTools?.mock?.calls.length);
        context.chunks = [{ text: 'tool reply', toolCalls: [{ id: 'tool' }] }];
        context.ToolManager.invokeFunctionTools = jest.fn(async () => ({ invocations: [], stealthCalls: [] })).mockImplementationOnce(async () => {
            await context.generateRaw({ prompt: 'tool helper', responseLength: 64, preserveReasoningBudget: true });
            context.chunks = [{ text: 'successor' }];
            return { invocations: [{ id: 'tool' }], stealthCalls: [] };
        });
        await context.Generate('continue', { suppressUserMessage: true, suppressAutoContinue: true, maxOutputTokens: 160 });
        expect(requests.map(request => request.body.max_tokens)).toEqual([160, 64, 160]);
        expect(context.ToolManager.saveFunctionToolInvocations).toHaveBeenCalledTimes(1);
        expect(context.getTokenCount).not.toHaveBeenCalled();
        expect(context.power_user.auto_continue.enabled).toBe(true);
    });

    test.each(['generateRaw', 'generateQuietPrompt'])('%s preserves the original reasoning budget before any preset override', async method => {
        for (const model of ['gpt-4o', 'o3']) {
            const { context, requests } = makeRuntime({ model });
            await context[method]({ prompt: 'selection', quietPrompt: 'selection', responseLength: 64, preserveReasoningBudget: true });
            expect(requests[0].body.max_tokens ?? requests[0].body.max_completion_tokens).toBe(model === 'o3' ? 8192 : 64);
            expect(context.oai_settings.openai_max_tokens).toBe(8192);
        }
    });

    test.each(['generateRaw', 'generateQuietPrompt'])('%s keeps the legacy responseLength override unless preservation is requested', async method => {
        const { context, requests } = makeRuntime({ model: 'o3' });
        await context[method]({ prompt: 'selection', quietPrompt: 'selection', responseLength: 64 });
        expect(requests[0].body.max_completion_tokens).toBe(64);
        expect(context.oai_settings.openai_max_tokens).toBe(8192);
    });

    test.each(['generateRaw', 'generateQuietPrompt'])('%s preserves the exact real text-completion reasoning payload, not a backend default', async method => {
        const { context, requests } = makeRuntime({ api: 'textgenerationwebui', model: 'deepseek-r1' });
        load(context, 'scripts/textgen-settings.js', ['getTextGenModel', 'createTextGenGenerationData', 'getTextGenGenerationData', 'replaceMacrosInList']);
        Object.assign(context, textgen_types, {
            textgen_types, calculateLogitBias: () => ({}),
            isDynamicTemperatureSupported: () => false,
            getCustomTokenBans: () => ({ banned_tokens: '', banned_strings: [] }),
            isObject: value => value !== null && typeof value === 'object',
            toIntArray: () => [], shouldUseLocalPromptCache: () => false,
            getTextGenServer: () => 'http://example.invalid',
        });
        Object.assign(context.textgenerationwebui_settings, { llamacpp_model: 'deepseek-r1', temp: 0.6, min_length: 128, top_p: 0.9, include_reasoning: true });
        const settings = structuredClone(context.textgenerationwebui_settings);
        await context[method]({ prompt: 'helper', quietPrompt: 'helper' });
        await context[method]({ prompt: 'helper', quietPrompt: 'helper', responseLength: 64, preserveReasoningBudget: true });
        expect(requests[1].body).toEqual(requests[0].body);
        expect(requests[1].body).toMatchObject({ max_tokens: 8192, max_new_tokens: 8192, n_predict: 8192, num_predict: 8192 });
        expect(context.textgenerationwebui_settings).toEqual(settings);
        expect(context.amount_gen).toBe(8192);
    });

    test.each(['openai', 'textgenerationwebui'])('overlapping %s helpers keep their own limits and never edit the shared setting', async api => {
        const { context, requests } = makeRuntime({ api });
        const release = [];
        const original = context.fetchResumable;
        context.fetchResumable = jest.fn((url, init) => new Promise(resolve => {
            release.push(() => resolve(original(url, init)));
        }));
        const first = context.generateRaw({ prompt: 'first helper', responseLength: 128 });
        const second = context.generateRaw({ prompt: 'second helper', responseLength: 256 });
        while (release.length < 2) await new Promise(resolve => setTimeout(resolve, 0));
        release[1]();
        release[0]();
        await Promise.all([first, second]);
        expect(requests.map(request => request.body.max_tokens).sort((a, b) => a - b)).toEqual([128, 256]);
        expect(context.amount_gen).toBe(8192);
        expect(context.oai_settings.openai_max_tokens).toBe(8192);
    });

    test('reserves a local prompt budget without mutating the OpenAI preset', async () => {
        const { context } = makeRuntime();
        const setTokenBudget = jest.fn();
        context.ChatCompletion = class {
            setTokenBudget = setTokenBudget;
            buildRuntimeAgentMessages() {}
            getChat() { return []; }
        };
        context.promptManager = {
            serviceSettings: { openai_max_context: 32768, openai_max_tokens: 8192 },
            setChatCompletion: jest.fn(), render: jest.fn(), tokenHandler: { counts: false },
        };
        context.preparePromptsForChatCompletion = async () => [];
        context.populateChatCompletion = async () => {};
        context.capturePresetPrompts = () => [];
        context.setPreparedPresetPrompts = jest.fn();
        context.shouldCheckPostInterceptChatBudget = () => false;
        load(context, 'scripts/openai.js', ['keepPromptBiasLast', 'prepareOpenAIMessages']);
        await context.prepareOpenAIMessages({ messages: [], responseLength: 1024 }, false);
        expect(setTokenBudget).toHaveBeenCalledWith(32768, 1024);
        expect(context.promptManager.serviceSettings.openai_max_tokens).toBe(8192);
    });

    test('auto-continue forwards owned options through its existing click handler', () => {
        const { context, dom } = makeRuntime();
        const controls = { maxOutputTokens: 160, suppressUserMessage: true };
        context.power_user.auto_continue.target_length = 100;
        context.getTokenCount = () => 1;
        context.triggerAutoContinue('enough prose', false, controls);
        expect(dom.trigger).toHaveBeenCalledWith('click', { generationOptions: controls });
        expect(sources['script.js'].source).toContain('...customData?.generationOptions,');
        expect(context.power_user.auto_continue.enabled).toBe(true);
    });

    test.each([false, true])('the context swipe entry point forwards retry controls into the real successor request (waits for an extension: %s)', async waits => {
        const { context, requests, textarea, eventSource } = makeRuntime({ composer: '/echo untouched' });
        const messageDom = { 0: { scrollHeight: 100 }, length: 1 };
        for (const method of ['children', 'filter', 'find', 'css', 'animate', 'html', 'text']) messageDom[method] = () => messageDom;
        messageDom.width = () => 100;
        messageDom.scrollTop = () => 0;
        messageDom.prop = () => 1000;
        messageDom.outerHeight = () => 100;
        Object.assign(context, {
            OVERSWIPE_BEHAVIOR, SWIPE_DIRECTION, SWIPE_SOURCE, SWIPE_STATE,
            chatElement: messageDom, swipeState: SWIPE_STATE.NONE, this_edit_mes_id: -1,
            animation_duration: 0, cancelDebouncedChatSave: jest.fn(), saveChatDebounced: jest.fn(),
            getOverswipeBehavior: () => OVERSWIPE_BEHAVIOR.REGENERATE,
            updateReasoningUI: jest.fn(), settleSwipeReplacementAnchor: jest.fn(),
            clamp: (value, min, max) => Math.min(max, Math.max(min, value)),
        });
        context.document.body = { dataset: {} };
        load(context, 'script.js', ['willSwipeGenerate', 'swipe', 'syncSwipeToMes']);
        // getContext exposes this same function as swipe.to, not the legacy right wrapper.
        const contextSwipe = { to: context.swipe };
        const controls = { suppressUserMessage: true, suppressAutoContinue: true, maxOutputTokens: 2 };
        const starts = [];
        eventSource.on(event_types.GENERATION_STARTED, (type, options) => starts.push({ type, options }));
        context.reply = 'abcdefgh-overrun';
        let arrive;
        if (waits) {
            globalThis.window = { removeEventListener() {} };
            finishStartup();
            delete globalThis.window;
            waitBeforeStart(new Promise(resolve => { arrive = resolve; }), 'Slow');
        }
        const saved = structuredClone(context.chat[0]);
        const swiped = contextSwipe.to(null, 'right', { source: SWIPE_SOURCE.SLASH_COMMAND, forceDuration: 0, generationOptions: controls });
        const whileWaiting = { message: saved, saveCancelled: 0, requests: 0 };
        const seen = structuredClone(whileWaiting);
        if (waits) {
            await new Promise(resolve => setTimeout(resolve, 20));
            seen.message = structuredClone(context.chat[0]);
            seen.saveCancelled = context.cancelDebouncedChatSave.mock.calls.length;
            seen.requests = requests.length;
            arrive();
        }
        expect(seen).toEqual(whileWaiting);
        await swiped;
        expect(requests).toHaveLength(1);
        expect(requests[0].body.max_tokens).toBe(2);
        expect(starts).toEqual([{ type: 'swipe', options: expect.objectContaining(controls) }]);
        expect(context.chat[0].mes).toBe('abcdefgh');
        expect(context.chat[0].swipes).toEqual(['Existing prose. ', 'abcdefgh']);
        expect(textarea.value).toBe('/echo untouched');
        expect(context.swipeState).toBe(SWIPE_STATE.NONE);
    });

    test('separates and locally caps non-streamed reasoning without cancelling or losing the existing block', async () => {
        const { context, requests, eventSource } = makeRuntime({ model: 'o3' });
        context.reply = '<think>' + 'reasoning '.repeat(200) + '</think>' + 'p'.repeat(900);
        const received = jest.fn();
        eventSource.on(event_types.MESSAGE_RECEIVED, received);
        const result = await context.Generate('continue', { suppressUserMessage: true, suppressAutoContinue: true, maxOutputTokens: 160 });
        expect(requests[0].body.max_completion_tokens).toBe(8192);
        expect(context.chat[0].mes).toBe('Existing prose. ' + 'p'.repeat(640));
        expect(context.chat[0].extra.reasoning).toBe('reasoning '.repeat(200));
        expect(result.finishReason).toBe('length');
        expect(context.abortController.signal.aborted).toBe(false);
        expect(received).toHaveBeenCalledTimes(1);
    });

    test('never treats a Gemini thinking-only response as prose through the extraction fallback', async () => {
        const { context } = makeRuntime();
        context.oai_settings.chat_completion_source = 'makersuite';
        context.oai_settings.google_model = 'gemini-2.5-flash';
        context.fetchResumable.mockResolvedValue({ ok: true, json: async () => ({
            choices: [{ message: { content: '' } }],
            responseContent: { parts: [{ thought: true, text: 'thinking '.repeat(1000) }] },
        }) });
        const result = await context.Generate('continue', { suppressUserMessage: true, suppressAutoContinue: true, maxOutputTokens: 2 });
        expect(context.chat[0].mes).toBe('Existing prose. ');
        expect(context.chat[0].extra.reasoning).toBe('thinking '.repeat(1000));
        expect(context.toastr.warning).toHaveBeenCalledTimes(1);
        expect(result.finishReason).toBeNull();
        expect(context.extractMessageFromData({ responseContent: { parts: [null, { thought: true, text: 'hidden' }, { text: 'prose' }] } })).toBe('prose');
        expect(context.extractMessageFromData({ responseContent: { parts: 'plain fallback' } })).toBe('plain fallback');
    });

    test.each(['nonstream', 'stream', 'buffer'])('retains the accepted partial sentence on length completion: %s', async mode => {
        const { context } = makeRuntime({ api: 'textgenerationwebui', model: 'deepseek-r1', stream: mode !== 'nonstream', buffer: mode === 'buffer' });
        context.power_user.trim_sentences = true;
        context.reply = 'abcdefgh-overrun';
        context.chunks = [{ text: context.reply }];
        load(context, 'scripts/sentence-boundaries.js', ['trimToEndSentence']);
        load(context, 'script.js', ['cleanUpMessage']);
        const result = await context.Generate('continue', { suppressUserMessage: true, suppressAutoContinue: true, maxOutputTokens: 2 });
        expect(context.chat[0].mes).toBe('Existing prose. abcdefgh');
        expect(result.finishReason).toBe('length');
    });

    test.each(['nonstream', 'stream', 'buffer'])('continues an incomplete thinking prefix without consuming the new prose: %s', async mode => {
        const { context } = makeRuntime({ api: 'textgenerationwebui', model: 'deepseek-r1', stream: mode !== 'nonstream', buffer: mode === 'buffer' });
        context.chat[0].mes = '';
        context.chat[0].extra.reasoning = 'prior ';
        context.reply = 'more</think>abcdefgh-overrun';
        context.chunks = [{ text: context.reply }];
        const result = await context.Generate('continue', { suppressUserMessage: true, suppressAutoContinue: true, maxOutputTokens: 2 });
        expect(context.chat[0].mes).toBe('abcdefgh');
        expect(context.chat[0].extra.reasoning).toBe('prior more');
        expect(result.finishReason).toBe('length');
    });

    test.each(['nonstream', 'stream', 'buffer'])('keeps all reasoning continuation text when whitespace trimming is enabled: %s', async mode => {
        const { context } = makeRuntime({ api: 'textgenerationwebui', model: 'deepseek-r1', stream: mode !== 'nonstream', buffer: mode === 'buffer' });
        context.power_user.trim_spaces = true;
        context.chat[0].mes = '';
        context.chat[0].extra.reasoning = ' prior ';
        context.reply = 'more</think>abcdefgh-overrun';
        context.chunks = [{ text: context.reply }];
        await context.Generate('continue', { suppressUserMessage: true, suppressAutoContinue: true, maxOutputTokens: 2 });
        expect(context.chat[0].mes).toBe('abcdefgh');
        expect(context.chat[0].extra.reasoning.trim()).toBe('prior more');
    });

    test.each(['nonstream', 'stream', 'buffer'])('retains a final literal less-than sign rather than dropping a suspected thinking tag: %s', async mode => {
        const { context } = makeRuntime({ api: 'textgenerationwebui', stream: mode !== 'nonstream', buffer: mode === 'buffer' });
        context.reply = 'a <';
        context.chunks = [{ text: context.reply }];
        const result = await context.Generate('continue', { suppressUserMessage: true, suppressAutoContinue: true, maxOutputTokens: 2 });
        expect(context.chat[0].mes).toBe('Existing prose. a <');
        expect(result.finishReason).toBeNull();
    });

    test.each(['nonstream', 'stream', 'buffer'])('honours the provider length ending before the character estimate: %s', async mode => {
        const { context, eventSource } = makeRuntime({ stream: mode !== 'nonstream', buffer: mode === 'buffer' });
        context.power_user.trim_sentences = true;
        load(context, 'scripts/sentence-boundaries.js', ['trimToEndSentence']);
        load(context, 'script.js', ['cleanUpMessage']);
        context.fetchResumable.mockImplementation(async () => mode === 'nonstream'
            ? new Response(JSON.stringify({ choices: [{ message: { content: 'partial' }, finish_reason: 'length' }] }))
            : new Response('data: {"choices":[{"index":0,"delta":{"content":"partial"}}]}\n\ndata: {"choices":[{"index":0,"delta":{},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n'));
        const received = [];
        eventSource.on(event_types.MESSAGE_RECEIVED, () => received.push(context.chat[0].mes));
        const result = await context.Generate('continue', { suppressUserMessage: true, suppressAutoContinue: true, maxOutputTokens: 160 });
        expect(result.finishReason).toBe('length');
        expect(context.chat[0].mes).toBe('Existing prose. partial');
        expect(received).toEqual(['Existing prose. partial']);
        expect(eventSource.emit.mock.calls.some(([name]) => name === event_types.GENERATION_STOPPED)).toBe(false);
    });

    test.each(['nonstream', 'stream', 'buffer'])('preserves an ordinary provider length stop without a request-local cap: %s', async mode => {
        const { context, eventSource } = makeRuntime({ stream: mode !== 'nonstream', buffer: mode === 'buffer' });
        context.power_user.trim_sentences = true;
        load(context, 'scripts/sentence-boundaries.js', ['trimToEndSentence']);
        load(context, 'script.js', ['cleanUpMessage']);
        const content = 'She opens the door and';
        const frame = value => `data: ${JSON.stringify(value)}\n\n`;
        context.fetchResumable.mockImplementation(async () => mode === 'nonstream'
            ? new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'length' }] }))
            : new Response(frame({ choices: [{ delta: { content } }] }) + frame({ choices: [{ delta: {}, finish_reason: 'length' }] }) + 'data: [DONE]\n\n'));
        const received = [];
        eventSource.on(event_types.MESSAGE_RECEIVED, () => received.push(context.chat[0].mes));
        const result = await context.Generate('continue', { suppressUserMessage: true, suppressAutoContinue: true });
        expect(result.finishReason).toBe('length');
        expect(context.chat[0].mes).toBe('Existing prose. She opens the door and');
        expect(context.chat[0].swipes[context.chat[0].swipe_id]).toBe(context.chat[0].mes);
        expect(received).toEqual(['Existing prose. She opens the door and']);
        expect(context.fetchResumable).toHaveBeenCalledTimes(1);
    });

    test.each(['nonstream', 'stream'])('still honours sentence trimming on an ordinary normal stop: %s', async mode => {
        const { context } = makeRuntime({ stream: mode !== 'nonstream', buffer: mode === 'buffer' });
        context.power_user.trim_sentences = true;
        load(context, 'scripts/sentence-boundaries.js', ['trimToEndSentence']);
        load(context, 'script.js', ['cleanUpMessage']);
        const content = 'She opens the door. Then she';
        const frame = value => `data: ${JSON.stringify(value)}\n\n`;
        context.fetchResumable.mockImplementation(async () => mode === 'nonstream'
            ? new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }))
            : new Response(frame({ choices: [{ delta: { content } }] }) + frame({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n'));
        const result = await context.Generate('continue', { suppressUserMessage: true, suppressAutoContinue: true });
        expect(result.finishReason).toBeNull();
        expect(context.chat[0].mes.trim()).toBe('Existing prose. She opens the door.');
    });

    test.each([false, true])('explicit streamed error is visible once and suppresses follow-up work, buffering: %s', async buffer => {
        const { context, eventSource } = makeRuntime({ stream: true, buffer });
        load(context, 'scripts/openai.js', ['tryParseStreamingError']);
        const origin = { chatId: 'explicit-stream-error', runId: Number(buffer), cancelRevision: 0 };
        context.agentGenerationContextProvider = () => origin;
        context.ToolManager.invokeFunctionTools = jest.fn();
        context.fetchResumable.mockResolvedValue(new Response('data: {"choices":[{"index":0,"delta":{"content":"Unfinished"}}]}\n\nevent: error\ndata: {"detail":"unavailable"}\n\n'));
        const intercept = jest.fn();
        eventSource.on(event_types.MAIN_GENERATION_OUTPUT_READY, intercept);
        await context.Generate('continue', { suppressUserMessage: true });
        expect(context.toastr.error).toHaveBeenCalledTimes(1);
        expect(context.toastr.error).toHaveBeenCalledWith('The AI service rejected the reply.', 'Chat Completion API');
        expect(generationOutcome.automaticGenerationSuppressed(origin)).toBe(true);
        expect(context.fetchResumable).toHaveBeenCalledTimes(1);
        expect(context.ToolManager.invokeFunctionTools).not.toHaveBeenCalled();
        expect(intercept).not.toHaveBeenCalled();
    });

    test.each([false, true])('streamed cap completes once, including buffering: %s', async buffer => {
        const { context, requests, eventSource, StreamingProcessor } = makeRuntime({ api: 'textgenerationwebui', model: 'deepseek-r1', stream: true, buffer });
        context.chunks = [
            { text: '', state: { reasoning: 'hidden '.repeat(400) } },
            { text: 'abcd', state: { reasoning: 'hidden '.repeat(400) } },
            { text: 'abcd', state: { reasoning: 'hidden '.repeat(500) } },
            { text: 'abcdefgh-overrun', state: { reasoning: 'hidden '.repeat(500) } },
            { text: 'must not be accepted' },
        ];
        const finalise = jest.spyOn(StreamingProcessor.prototype, 'onFinishStreaming');
        let processor;
        const postAgent = jest.fn();
        eventSource.on(event_types.MESSAGE_RECEIVED, () => {
            processor ??= context.streamingProcessor;
            if (!processor.isStopped && !processor.abortController.signal.aborted) postAgent(context.chat[0].mes);
        });
        const intercepted = [];
        eventSource.on(event_types.MAIN_GENERATION_OUTPUT_READY, data => { intercepted.push(data.text); });
        const result = await context.Generate('continue', { suppressUserMessage: true, suppressAutoContinue: true, maxOutputTokens: 2 });
        expect(requests[0].body.max_tokens).toBe(8192);
        expect(requests[0].signal.aborted).toBe(true);
        expect(processor.abortController.signal.aborted).toBe(false);
        expect(processor.isCancelled).toBe(false);
        expect(processor.isStopped).toBe(false);
        expect(processor.isFinished).toBe(true);
        expect(result.finishReason).toBe('length');
        expect(context.chat[0].mes).toBe('Existing prose. abcdefgh');
        expect(postAgent).toHaveBeenCalledTimes(1);
        expect(finalise).toHaveBeenCalledTimes(buffer ? 0 : 1);
        expect(intercepted).toEqual(buffer ? ['Existing prose. abcdefgh'] : []);
        expect(context.saveChatConditional).toHaveBeenCalledTimes(2);
        expect(context.saveChatConditional).toHaveBeenNthCalledWith(1, { throwOnError: true, skipUnchanged: true });
        expect(context.getTokenCount).not.toHaveBeenCalled();
        expect(eventSource.emit.mock.calls.some(([name]) => name === event_types.GENERATION_STOPPED)).toBe(false);
        expect(context.streamingProcessor).toBeNull();
    });

    test('renders the first reasoning and prose chunks without waiting for a later provider event', async () => {
        const { context, StreamingProcessor } = makeRuntime({ api: 'textgenerationwebui', stream: true });
        load(context, 'scripts/utils.js', ['Stopwatch']);
        context.power_user.streaming_fps = 0.001;
        const processor = new StreamingProcessor('continue', false, new Date(), '', {}, {});
        context.streamingProcessor = processor;
        processor.messageId = await processor.onStartStreaming('');
        const rendered = [];
        const checkpoints = [];
        const renderedReasoning = [];
        processor.reasoningHandler.updateDom = () => {
            renderedReasoning.push({ text: processor.reasoningHandler.reasoning, state: processor.reasoningHandler.state });
        };
        const onProgress = processor.onProgressStreaming.bind(processor);
        processor.onProgressStreaming = async (...args) => {
            await onProgress(...args);
            rendered.push({ text: processor.result, reasoning: processor.pendingReasoning });
        };
        processor.generator = async function* () {
            yield { text: '', state: {} };
            checkpoints.push(rendered.length);
            yield { text: '\n', state: { reasoning: ' ' } };
            checkpoints.push(rendered.length);
            yield { text: '', state: { reasoning: 'Thinking.' } };
            checkpoints.push(rendered.length);
            expect(renderedReasoning).toEqual([{ text: 'Thinking.', state: 'thinking' }]);
            yield { text: 'First words', state: { reasoning: 'Thinking.' } };
            checkpoints.push(rendered.length);
            yield { text: 'First words and more', state: { reasoning: 'Thinking.' } };
            checkpoints.push(rendered.length);
        };
        await processor.generate();
        expect(checkpoints).toEqual([0, 0, 1, 2, 2]);
        expect(rendered).toEqual([{ text: '', reasoning: 'Thinking.' }, { text: 'First words', reasoning: 'Thinking.' }]);
    });

    test.each([false, true])('inline thinking and repeated text do not consume the stream budget (buffer: %s)', async buffer => {
        const { context, StreamingProcessor } = makeRuntime({ api: 'textgenerationwebui', stream: true, buffer });
        const processor = new StreamingProcessor('continue', false, new Date(), '', {}, { maxOutputTokens: 2 });
        context.streamingProcessor = processor;
        processor.messageId = await processor.onStartStreaming('');
        processor.generator = async function* () {
            yield { text: '<think>' + 'x'.repeat(1000), state: {}, swipes: [] };
            yield { text: '<think>' + 'x'.repeat(1000), state: {}, swipes: [] };
            yield { text: '<think>' + 'x'.repeat(1000) + '</think>abcd', state: {}, swipes: [] };
            yield { text: '<think>' + 'x'.repeat(1000) + '</think>abcd', state: {}, swipes: [] };
        };
        await (buffer ? processor.generateBuffered() : processor.generate());
        expect(processor.result).toBe('abcd');
        expect(processor.finishReason).toBeNull();
        expect(processor.requestAbortController.signal.aborted).toBe(false);
        expect(processor.pendingReasoning).toBe('x'.repeat(1000));
        expect(context.getTokenCount).not.toHaveBeenCalled();
    });

    test.each([false, true])('explicit cancellation stays cancelled, not a length completion (buffer: %s)', async buffer => {
        const { context, eventSource } = makeRuntime({ api: 'textgenerationwebui', stream: true, buffer });
        let processor;
        context.generateTextGenWithStreaming = async (data, signal) => {
            processor = context.streamingProcessor;
            return async function* () {
                yield { text: 'abcd', state: {}, swipes: [] };
                context.stopGeneration();
                throw signal.reason;
            };
        };
        const received = jest.fn();
        eventSource.on(event_types.MESSAGE_RECEIVED, received);
        const result = await context.Generate('continue', { suppressUserMessage: true, suppressAutoContinue: true, maxOutputTokens: 2 });
        expect(result).toBeUndefined();
        expect(processor.result).toBe('abcd');
        expect(processor.finishReason).toBeNull();
        expect(processor.isCancelled).toBe(true);
        expect(processor.isStopped).toBe(true);
        expect(processor.abortController.signal.aborted).toBe(true);
        expect(processor.requestAbortController.signal.aborted).toBe(true);
        expect(context.saveChatConditional).toHaveBeenCalledTimes(2);
        expect(context.saveChatConditional).toHaveBeenCalledWith({ throwOnError: true, skipUnchanged: true });
        expect(context.saveChatConditional).toHaveBeenCalledWith({ skipUnchanged: true });
        expect(received).not.toHaveBeenCalled();
        expect(context.chat[0].mes).toBe('Existing prose. abcd');
    });
});

describe('request word bias', () => {
    function biasRuntime() {
        const { context } = makeRuntime();
        load(context, 'scripts/openai.js', ['biasCache', 'calculateLogitBias']);
        Object.assign(context, {
            bindChatInputSettings, resolveChatTokenizerModel,
            getTokenizerModel: () => context.oai_settings.openai_model,
            fetch: jest.fn(),
        });
        const settings = context.oai_settings;
        Object.assign(settings, {
            bias_preset_selected: 'A',
            bias_presets: { A: [{ text: 'one', value: 23 }], B: [{ text: 'two', value: -37 }] },
        });
        const send = async (request = settings, model = settings.openai_model) => {
            const { generate_data } = await context.createGenerationParameters(request, model, 'quiet', [{ role: 'user', content: 'Hello' }]);
            return generate_data.logit_bias;
        };
        return { context, settings, send };
    }

    const response = bias => ({ ok: true, json: async () => bias });

    test('selecting B while A is held sends B on the next request', async () => {
        const { context, settings, send } = biasRuntime();
        const pending = Promise.withResolvers();
        context.fetch.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(response({ 202: -37 }));
        const a = send();
        expect(context.fetch).toHaveBeenCalledTimes(1);
        settings.bias_preset_selected = 'B';
        pending.resolve(response({ 101: 23 }));
        expect(await a).toEqual({ 101: 23 });
        expect(await send()).toEqual({ 202: -37 });
        expect(JSON.parse(context.fetch.mock.calls[1][1].body)).toEqual(settings.bias_presets.B);
    });

    test('a late A cannot replace B after B finishes first', async () => {
        const { context, settings, send } = biasRuntime();
        const pending = Promise.withResolvers();
        context.fetch.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(response({ 202: -37 }));
        const a = send();
        settings.bias_preset_selected = 'B';
        expect(await send()).toEqual({ 202: -37 });
        pending.resolve(response({ 101: 23 }));
        expect(await a).toEqual({ 101: 23 });
        expect(await send()).toEqual({ 202: -37 });
        expect(context.fetch).toHaveBeenCalledTimes(2);
    });

    test('identical requests share an in-flight lookup but have independent bias objects', async () => {
        const { context, send } = biasRuntime();
        const pending = Promise.withResolvers();
        context.fetch.mockReturnValueOnce(pending.promise);
        const first = send();
        const second = send();
        expect(context.fetch).toHaveBeenCalledTimes(1);
        pending.resolve(response({ 101: 23 }));
        (await first)[101] = 10;
        expect(await second).toEqual({ 101: 23 });
        expect(await send()).toEqual({ 101: 23 });
        expect(context.fetch).toHaveBeenCalledTimes(1);
    });

    test('edits and reordering under the same preset name submit the current entries', async () => {
        const { context, settings, send } = biasRuntime();
        const entries = settings.bias_presets.A;
        entries.push({ text: 'two', value: 7 });
        context.fetch.mockImplementation(async (_url, { body }) => response({ 101: JSON.parse(body)[0].value }));
        expect(await send()).toEqual({ 101: 23 });
        entries[0].value = 4;
        expect(await send()).toEqual({ 101: 4 });
        entries.reverse();
        expect(await send()).toEqual({ 101: 7 });
        expect(context.fetch).toHaveBeenCalledTimes(3);
    });

    test('uses the request model and its own OpenRouter catalogue even with identical entries', async () => {
        const { context, settings, send } = biasRuntime();
        const model = 'fixture/opaque';
        context.modelSamplerMetadataBySource.set('openrouter', new Map([[model, { id: model, architecture: { tokenizer: 'Llama3' } }]]));
        context.fetch.mockResolvedValue(response({ 101: 23 }));
        await send({ ...settings, chat_completion_source: 'custom' }, 'custom/a & b');
        await send({ ...settings, chat_completion_source: 'openrouter', openrouter_model: 'old-model' }, model);
        expect(context.fetch.mock.calls.map(([url]) => url)).toEqual([
            '/api/backends/chat-completions/bias?model=custom%2Fa%20%26%20b',
            '/api/backends/chat-completions/bias?model=llama3',
        ]);
    });

    test('an empty HTTP 200 can retry and a late empty result leaves the newer result cached', async () => {
        const { context, settings, send } = biasRuntime();
        const empty = { ok: true, status: 200, json: async () => ({}) };
        const pending = Promise.withResolvers();
        context.fetch.mockResolvedValueOnce(empty)
            .mockReturnValueOnce(pending.promise)
            .mockResolvedValueOnce(response({ 202: -37 }))
            .mockResolvedValueOnce(response({ 101: 23 }));
        expect(await send()).toBeUndefined();
        const a = send();
        expect(context.fetch).toHaveBeenCalledTimes(2);
        settings.bias_preset_selected = 'B';
        expect(await send()).toEqual({ 202: -37 });
        pending.resolve(empty);
        expect(await a).toBeUndefined();
        expect(await send()).toEqual({ 202: -37 });
        expect(context.fetch).toHaveBeenCalledTimes(3);
        settings.bias_preset_selected = 'A';
        expect(await send()).toEqual({ 101: 23 });
    });

    test('a failed lookup can retry and a late failure leaves the newer result cached', async () => {
        const { context, settings, send } = biasRuntime();
        const pending = Promise.withResolvers();
        context.fetch.mockResolvedValueOnce({ ok: false, status: 503 })
            .mockReturnValueOnce(pending.promise)
            .mockResolvedValueOnce(response({ 202: -37 }));
        expect(await send()).toBeUndefined();
        const a = send();
        settings.bias_preset_selected = 'B';
        expect(await send()).toEqual({ 202: -37 });
        pending.reject(new Error('disconnected'));
        expect(await a).toBeUndefined();
        expect(await send()).toEqual({ 202: -37 });
        expect(context.fetch).toHaveBeenCalledTimes(3);
    });
});

describe('provider errors on quiet Chat Completion requests', () => {
    const providerError = { error: { message: 'Provider is busy' } };
    const responses = {
        reply: () => new Response(JSON.stringify(providerError)),
        status: () => new Response(JSON.stringify(providerError), { status: 502, statusText: 'Bad Gateway' }),
        stream: () => new Response(`event: error\ndata: ${JSON.stringify(providerError)}\n\n`),
    };

    test.each([[400, undefined], [200, undefined], [200, 400], [400, 429], [502, 400]])('Companion token limit keeps quiet HTTP and provider statuses separate %#', async (status, upstream) => {
        const { context } = makeRuntime();
        load(context, 'scripts/openai.js', ['tryParseStreamingError']);
        context.fetchResumable.mockResolvedValue(new Response(JSON.stringify({ ...providerError, provider_status: upstream }), { status }));
        const request = context.sendOpenAIRequest('quiet', [{ role: 'user', content: 'Hello' }], undefined, { stream: false });
        await expect(request).rejects.toMatchObject({ message: providerError.error.message, failureShown: false, httpStatus: status, providerStatus: upstream ?? status });
        await expect(request).rejects.not.toHaveProperty('status');
        expect(context.toastr.error).not.toHaveBeenCalled();
    });

    async function failingRequest(type, mode) {
        const { context } = makeRuntime();
        load(context, 'scripts/openai.js', ['tryParseStreamingError']);
        context.fetchResumable.mockResolvedValue(responses[mode]());
        const sending = (async () => {
            const result = await context.sendOpenAIRequest(type, [{ role: 'user', content: 'Hello' }], undefined, { stream: mode === 'stream' });
            if (typeof result === 'function') {
                for await (const chunk of result()) void chunk;
            }
        })();
        await expect(sending).rejects.toThrow();
        return context;
    }

    test.each(Object.keys(responses))('a quiet request logs the error and leaves the toast to its caller: %s', async mode => {
        const context = await failingRequest('quiet', mode);
        expect(context.toastr.error).not.toHaveBeenCalled();
        expect(context.checkQuotaError.mock.calls.every(([, options]) => options?.quiet === true)).toBe(true);
        expect(context.console.warn).toHaveBeenCalledWith('[Chat Completion API] The provider returned an error.', 'Provider is busy', expect.anything());
    });

    test.each(Object.keys(responses))('a normal request still shows the error once: %s', async mode => {
        const context = await failingRequest('normal', mode);
        expect(context.toastr.error).toHaveBeenCalledTimes(1);
        expect(context.toastr.error.mock.calls[0][0]).toBe('Provider is busy');
        expect(context.console.warn).toHaveBeenCalledWith('[Chat Completion API] The provider returned an error.', 'Provider is busy', expect.anything());
    });
});

describe('reverse proxy confirmation with a held bias lookup', () => {
    function proxyRuntime({ held = false } = {}) {
        const runtime = makeRuntime();
        const { context } = runtime;
        load(context, 'scripts/openai.js', ['validateReverseProxy', 'pendingProxyConfirmations', 'confirmProxyAddress']);
        Object.assign(context, {
            URL, biasCache: null, REVERSE_PROXY_SUPPORTED_SOURCES: ['openai'],
            Popup: { show: { confirm: jest.fn(async () => true) } },
            renderTemplateAsync: jest.fn(async () => 'warning'),
            DOMPurify: { sanitize: value => value },
            getStringHash: value => `hash(${value})`,
            accountStorage: { getItem: () => 'false', setItem: jest.fn() },
            setOnlineStatus: jest.fn(), resultCheckStatus: jest.fn(),
        });
        if (held) {
            let enterBias;
            const entered = new Promise(resolve => { enterBias = resolve; });
            let releaseBias;
            const gate = new Promise(resolve => { releaseBias = resolve; });
            context.calculateLogitBias = async () => { enterBias(); await gate; return { 1: 1 }; };
            runtime.entered = entered;
            runtime.releaseBias = releaseBias;
        }
        return runtime;
    }

    test.each([
        ['https://b.invalid', { temperature: 0.4 }, 0.4],
        ['', { temperature: 0.4 }, 0.4],
        ['https://b.invalid', {}, 0.9],
    ])('a main chat request confirms and sends the original proxy when the setting becomes %j (options %j)', async (live, options, expectedTemperature) => {
        const { context, requests, entered, releaseBias } = proxyRuntime({ held: true });
        Object.assign(context.oai_settings, { temp_openai: 0.9, reverse_proxy: 'https://a.invalid', proxy_password: 'pw', bias_preset_selected: 's', bias_presets: { s: [{ text: 'a', value: 1 }] } });
        const sending = context.sendOpenAIRequest('quiet', [{ role: 'user', content: 'Hello' }], undefined, options);
        await entered;
        context.oai_settings.reverse_proxy = live;
        releaseBias();
        await sending;
        expect(context.renderTemplateAsync).toHaveBeenCalledTimes(1);
        expect(context.renderTemplateAsync).toHaveBeenCalledWith('proxyConnectionWarning', { proxyURL: 'https://a.invalid' });
        expect(context.accountStorage.setItem).toHaveBeenCalledWith('Proxy_SkipConfirm_hash(https://a.invalid)', 'true');
        expect(requests).toHaveLength(1);
        expect(requests[0].body.reverse_proxy).toBe('https://a.invalid');
        expect(requests[0].body.temperature).toBe(expectedTemperature);
    });

    test('a preset or profile request whose proxy differs from the global one confirms the proxy it sends', async () => {
        const { context } = proxyRuntime();
        context.oai_settings.reverse_proxy = 'https://global.invalid';
        const { generate_data } = await context.createGenerationParameters({ ...context.oai_settings, reverse_proxy: 'https://profile.invalid' }, 'gpt-4o', 'quiet', [{ role: 'user', content: 'Hello' }]);
        expect(generate_data.reverse_proxy).toBe('https://profile.invalid');
        expect(context.renderTemplateAsync).toHaveBeenCalledTimes(1);
        expect(context.renderTemplateAsync).toHaveBeenCalledWith('proxyConnectionWarning', { proxyURL: 'https://profile.invalid' });
        expect(context.accountStorage.setItem).toHaveBeenCalledWith('Proxy_SkipConfirm_hash(https://profile.invalid)', 'true');
    });

    test('a declined profile proxy stops that request without marking the main connection offline', async () => {
        const { context } = proxyRuntime();
        context.oai_settings.reverse_proxy = 'https://global.invalid';
        context.Popup.show.confirm.mockResolvedValueOnce(false);
        await expect(context.createGenerationParameters({ ...context.oai_settings, reverse_proxy: 'https://profile.invalid' }, 'gpt-4o', 'quiet', [{ role: 'user', content: 'Hello' }]))
            .rejects.toThrow('Proxy connection denied.');
        expect(context.renderTemplateAsync).toHaveBeenCalledWith('proxyConnectionWarning', { proxyURL: 'https://profile.invalid' });
        expect(context.setOnlineStatus).not.toHaveBeenCalled();
    });
});

describe('stopping strings and the assistant prefill while a proxy confirmation is open', () => {
    async function claudeRequestDuringConfirmation(change) {
        const { context } = makeRuntime();
        load(context, 'scripts/openai.js', ['validateReverseProxy', 'pendingProxyConfirmations', 'confirmProxyAddress']);
        let enterConfirm;
        const entered = new Promise(resolve => { enterConfirm = resolve; });
        let releaseConfirm;
        const gate = new Promise(resolve => { releaseConfirm = resolve; });
        const live = { stops: ['early'] };
        Object.assign(context, {
            URL, REVERSE_PROXY_SUPPORTED_SOURCES: ['claude'],
            Popup: { show: { confirm: jest.fn(async () => { enterConfirm(); await gate; return true; }) } },
            renderTemplateAsync: jest.fn(async () => 'warning'),
            DOMPurify: { sanitize: value => value },
            getStringHash: value => `hash(${value})`,
            accountStorage: { getItem: () => 'false', setItem: jest.fn() },
            setOnlineStatus: jest.fn(), resultCheckStatus: jest.fn(),
            getCustomStoppingStrings: limit => (limit > 0 ? live.stops.slice(0, limit) : [...live.stops]),
        });
        Object.assign(context.oai_settings, { chat_completion_source: 'claude', reverse_proxy: 'https://a.invalid', assistant_prefill: 'early' });
        const pending = context.createGenerationParameters(context.oai_settings, 'claude-sonnet-4-5', 'normal', [{ role: 'user', content: 'Hello' }]);
        await entered;
        change(context, live);
        releaseConfirm();
        return (await pending).generate_data;
    }

    test('a Claude request sends the prefill saved when it started, not one edited during the confirmation', async () => {
        const data = await claudeRequestDuringConfirmation(context => { context.oai_settings.assistant_prefill = 'later'; });
        expect(data.assistant_prefill).toBe('early');
    });

    test('a Claude request sends the stopping strings from when it started, not ones edited during the confirmation', async () => {
        const data = await claudeRequestDuringConfirmation((_context, live) => { live.stops = ['later']; });
        expect(data.stop).toEqual(['early']);
    });
});

describe('Story submission routing across delayed host work', () => {
    test.each([
        ['macros', 0, 0], ['save', 1, 0], ['acknowledgement', 1, 0], ['acknowledgement retry', 1, 1],
    ])('losing the route at %s stops before another save or POST', async (stage, saves, posts) => {
        let current = true;
        const settle = point => { if (stage === point) current = false; };
        const runtime = vm.createContext({
            getChatProtocolSource, normalizeCustomApiFormat, resolveChatProtocolSource, createReasoningReplayCollector: () => ({ push: () => null }),
            preloadRoleplayPreview() {}, roleplayAccountStamp: () => ({ account: {} }), getActiveNanoGptSamplerEvidence: () => null,
            pending: new Map(), captureBrowserMacros: () => [], captureBundledMacros: async () => { settle('macros'); return []; },
            acknowledgedSettingsRevision: async options => { settle(options?.force ? 'acknowledgement retry' : 'acknowledgement'); return 1; },
            createKey: () => 'unique', messageRevisionAt: () => 'rev',
            awaitFinished: () => Promise.resolve(), saveChatConditional: jest.fn(async () => { settle('save'); }),
            postSubmission: jest.fn(async () => { throw Object.assign(new Error(), { status: 409, body: { code: 'roleplay_settings_ack_required' } }); }),
        });
        load(runtime, 'scripts/neconyan-conversation/roleplay-workflows.js', ['replyAcknowledgement', 'submitRoleplayWorkflowRequest']);
        await expect(runtime.submitRoleplayWorkflowRequest({
            name: 'story.passage', intent: { prompt: 'private passage' }, locator: {}, anchorIndex: 0, account: 'test',
            validateStoryRoute() { if (!current) throw new Error('Route changed'); },
        })).rejects.toThrow('Route changed');
        expect(runtime.saveChatConditional).toHaveBeenCalledTimes(saves);
        expect(runtime.postSubmission).toHaveBeenCalledTimes(posts);
    });
});

test.each([true, false])('text-profile transport checks the inherited preset at final dispatch (stream=%s)', async stream => {
    await withStoryProviders(async ({ active, bound }) => {
        let available = true;
        let instruct = { input_sequence: 'User:' };
        const host = {
            CONNECT_API_MAP: { local: { selected: 'textgenerationwebui' } },
            extensionSettings: { connectionManager: { profiles: [{ id: 'writer', mode: 'tc', api: 'local', preset: bound.preset, instruct: 'Writer' }] } },
            getPresetManager: api => api === 'instruct' ? { getCompletionPresetByName: () => instruct } : ({ getAllPresets: () => available ? [bound.preset] : [],
                getCompletionPresetByName: () => available ? { temperature: 0.45 } : null }),
        };
        let beforeDispatch = () => {};
        const runtime = vm.createContext({
            getChatProtocolSource, normalizeCustomApiFormat, resolveChatProtocolSource, createReasoningReplayCollector: () => ({ push: () => null }),
            watchTextBackend: () => ({
                run: async send => { await beforeDispatch(); return send(); },
                answered() {},
                inspect() {},
                observe: stream => stream,
            }),
            getGenerateUrl: () => '/api/backends/text-completions/generate', getRequestHeaders: () => ({}), usageHeaders: () => ({}),
            classifyGenerationOutcome: () => null, parseJsonResponse: reply => reply.json(), AbortController,
            EventSourceStream: TransformStream,
            fetchResumable: async (_url, init) => {
                const data = JSON.parse(init.body);
                if (![active.url, bound.url].includes(data.api_server)) throw new Error('Unknown mock provider');
                return fetch(data.api_server + '/completions', { method: 'POST', body: init.body, headers: { 'Content-Type': 'application/json' } });
            },
        });
        load(runtime, 'scripts/custom-request.js', ['TextCompletionService']);
        const service = vm.runInContext('TextCompletionService', runtime);
        const body = endpoint => ({ api_type: 'local', api_server: endpoint.url, model: endpoint.model, stream, prompt: 'Calibration' });
        const validate = captureRoleRoute(() => host, { connectionProfileId: 'writer' });
        await service.sendRequest(body(active), false);
        await service.sendRequest(body(bound), false, null, validate);
        expect(active.calls).toHaveLength(1);
        expect(bound.calls).toHaveLength(1);
        beforeDispatch = () => { instruct = { input_sequence: 'Changed:' }; };
        await expect(service.sendRequest({ ...body(bound), prompt: 'Private instruct marker' }, false, null, validate)).rejects.toThrow('changed');
        beforeDispatch = () => { instruct = null; };
        await expect(service.sendRequest({ ...body(bound), prompt: 'Missing instruct marker' }, false, null, validate)).rejects.toThrow('instruct preset');
        beforeDispatch = () => { available = false; };
        await expect(service.sendRequest({ ...body(bound), prompt: 'Keep this marker private' }, false, null, validate)).rejects.toThrow('preset');
        expect([active.calls.length, bound.calls.length]).toEqual([1, 1]);
    });
});

describe('the Story swipe entry point preserves the selected version during admission', () => {
    test.each(['pending save', 'loop', 'none', 'pristine greeting', 'hidden', 'stale target'])('%s refuses before cancelling saves or touching a swipe', async cause => {
        const original = { mes: 'Middle.', swipe_id: 1, swipes: ['First.', 'Middle.', 'Third.'], extra: {} };
        const message = structuredClone(original);
        const context = vm.createContext({
            chat: [message], chatElement: [{ querySelector: () => ({ getClientRects: () => cause === 'hidden' ? [] : [{}] }) }],
            OVERSWIPE_BEHAVIOR, isMessageSwipeable: () => true, isSwipingAllowed: () => true,
            isChatSaving: false, hasPendingChatSave: () => cause === 'pending save', getPendingChatNameCommit: () => null,
            getOverswipeBehavior: () => ({ loop: 'loop', none: 'none', 'pristine greeting': 'pristine_greeting' })[cause] || 'regenerate',
            cancelDebouncedChatSave: jest.fn(), Generate: jest.fn(), nativeRoleplayWorkflowFor: jest.fn(async () => {
                context.chat[0] = structuredClone(message);
                return { name: 'story.swipe' };
            }),
        });
        load(context, 'script.js', ['willSwipeGenerate', 'swipe', 'storySwipeBlockReason']);
        await expect(context.swipe(null, 'right', { message, generationOptions: { storySwipe: true, connectionProfileId: 'bound' } })).rejects.toThrow();
        expect(message).toEqual(original);
        expect(context.cancelDebouncedChatSave).not.toHaveBeenCalled();
        expect(context.Generate).not.toHaveBeenCalled();
    });
});

test('projected macro reads are synchronous, nest safely, and release after errors', async () => {
    const live = ['whole'];
    const prefix = ['prefix'];
    const inner = ['inner'];
    const ordinary = Promise.resolve().then(() => promptChatOr(live));
    withPromptChat(prefix, () => {
        expect(promptChatOr(live)).toBe(prefix);
        expect(() => withPromptChat(inner, () => {
            expect(promptChatOr(live)).toBe(inner);
            throw new Error('Failed macro');
        })).toThrow('Failed macro');
        expect(promptChatOr(live)).toBe(prefix);
    });
    expect(await ordinary).toBe(live);
    expect(promptChatOr(live)).toBe(live);
});

describe('Continue keeps the saved reply', () => {
    const SAVED = '<font color="#ff8800">"Stay."</font> She waits.';
    const NEW = ' Then she turns.';
    const quietContinue = { suppressUserMessage: true, suppressAutoContinue: true };
    const providerReply = body => async () => ({ ok: true, json: async () => body });
    function savedReply(options, { extra = {}, mes = SAVED } = {}) {
        const runtime = makeRuntime(options);
        const { context } = runtime;
        // Only the prompt pass strips the markup, as Dialogue Colors' bundled rule does.
        context.getRegexedString = (value, _placement, { isPrompt } = {}) => isPrompt ? value.replace(/<\/?font[^>]*>/g, '') : value;
        context.chat[0] = { name: 'Story', mes, extra: { ...extra }, is_user: false, swipes: ['Earlier.', mes], swipe_id: 1, swipe_info: [{}, {}] };
        context.reply = NEW;
        context.chunks = [{ text: NEW }];
        return runtime;
    }

    // The harness replaces the provider transport for Text Completion streams only.
    const text = { api: 'textgenerationwebui' };
    const ways = [['Chat Completion, whole', {}], ['whole', text], ['streamed', { ...text, stream: true }], ['buffered', { ...text, stream: true, buffer: true }]];

    test.each(ways)('%s: only the new text is added', async (_name, options) => {
        const { context, requests } = savedReply(options);
        await context.Generate('continue', quietContinue);
        expect(context.chat).toHaveLength(1);
        expect(context.chat[0].mes).toBe(SAVED + NEW);
        expect(context.chat[0].swipes).toEqual(['Earlier.', SAVED + NEW]);
        // The provider still reads the copy the prompt-only rule cleaned.
        expect(requests).toHaveLength(1);
        expect(JSON.stringify(requests[0].body)).toContain('Stay.');
        expect(JSON.stringify(requests[0].body)).not.toContain('font');
    });

    test.each(ways)('%s: saved thinking is neither cut from nor added to the words', async (_name, options) => {
        const { context, requests } = savedReply(options, { extra: { reasoning: 'Plan the scene.' } });
        await context.Generate('continue', quietContinue);
        expect(JSON.stringify(requests[0].body)).toContain('<think>Plan the scene.</think>');
        expect(context.chat[0].mes).toBe(SAVED + NEW);
        expect(context.chat[0].extra.reasoning).toBe('Plan the scene.');
    });

    test('the continue separator is saved once, between the old and the new text', async () => {
        const { context } = savedReply();
        context.oai_settings.continue_postfix = '\n\n';
        context.reply = 'Then she turns.';
        await context.Generate('continue', quietContinue);
        expect(context.chat[0].mes).toBe(`${SAVED}\n\nThen she turns.`);
    });

    test('an attached file reaches the prompt but not the saved reply', async () => {
        const { context, requests } = savedReply();
        context.appendFileContent = async () => 'FILE TEXT\n\n';
        await context.Generate('continue', quietContinue);
        expect(JSON.stringify(requests[0].body)).toContain('FILE TEXT');
        expect(context.chat[0].mes).toBe(SAVED + NEW);
    });

    test('a hidden last message keeps its own words', async () => {
        const { context } = savedReply();
        context.chat.push({ name: 'Story', mes: 'Hidden line.', extra: {}, is_user: false, is_system: true });
        await context.Generate('continue', quietContinue);
        expect(context.chat.map(message => message.mes)).toEqual([SAVED, 'Hidden line.' + NEW]);
    });

    test('a refused partial reply keeps the saved words and leaves saved thinking out of them', async () => {
        const { context } = savedReply({}, { extra: { reasoning: 'Plan the scene.' } });
        context.generationBlockedNotice = () => '';
        context.fetchResumable = jest.fn(providerReply({ choices: [{ message: { content: NEW }, finish_reason: 'content_filter' }] }));
        await context.Generate('continue', quietContinue);
        expect(context.chat[0].extra.generation_outcome.status).toBe('blocked');
        expect(context.chat[0].mes).toBe(SAVED + NEW);
    });

    test.each([['streamed', false], ['buffered', true]])('%s: Stop keeps the saved words and the text so far', async (_name, buffer) => {
        const { context } = savedReply({ ...text, stream: true, buffer });
        context.chunks = [{ text: NEW }, { text: NEW + ' Never shown.', get state() { context.stopGeneration(); return {}; } }];
        await context.Generate('continue', quietContinue);
        expect(context.chat[0].mes).toBe(SAVED + NEW);
        expect(context.chat[0].swipes).toEqual(['Earlier.', SAVED + NEW]);
    });

    // The real clean-up and the real regex engine. `strip` changes only the prompt's copy; the other rules change the saved chat.
    const rule = (findRegex, replaceString, promptOnly = false) => ({ scriptName: findRegex, findRegex, replaceString, promptOnly, markdownOnly: false, disabled: false, trimStrings: [], placement: [2], substituteRegex: 0 });
    const strip = rule('/<\\/?b>/g', '', true);
    const colour = rule('/"[^"]*"/g', '<b>$0</b>');
    function withRules(options, mes, reply, rules, extra) {
        const runtime = savedReply(options, { mes, extra });
        const { context } = runtime;
        Object.assign(context, { regexFromString, replaceWithRegex, preserveRelationshipQuotePair, substituteParamsExtended: value => value, trimToEndSentence: value => value });
        Object.assign(context.extension_settings, { disabledExtensions: [], regex: rules });
        context.getPresetManager = () => ({ apiId: 'test', getSelectedPresetName: () => 'preset', readPresetExtensionField: () => [] });
        load(context, 'scripts/extensions/regex/engine.js', ['SCRIPT_TYPES', 'SCRIPT_TYPE_UNKNOWN', 'DEFAULT_GET_REGEX_SCRIPTS_OPTIONS', 'RegexProvider', 'getRegexScripts', 'getScriptsByType', 'getCurrentPresetAPI', 'getCurrentPresetName', 'regex_placement', 'substitute_find_regex', 'sanitizeRegexMacro', 'getRegexedString', 'runRegexScript', 'filterString']);
        load(context, 'script.js', ['cleanUpMessage']);
        context.reply = reply;
        context.chunks = [{ text: reply }];
        return runtime;
    }

    const cleaned = ways.filter(([name]) => name !== 'buffered');
    const everyWay = cases => cleaned.flatMap(([way, options]) => cases.map(item => [way, item[0], options, ...item.slice(1)]));

    // These rules leave the saved reply as it is, so Continue adds to it.
    const settled = [
        ['a header rule that checks for its header', '**Nova**\n<b>"Hi."</b>', ' She waits.', [strip, rule('/^(?!\\*\\*Nova)/', '**Nova**\n')], '**Nova**\n<b>"Hi."</b> She waits.'],
        ['a block remover that the new text completes', '<b>"Hi."</b> She waits. [note: the', ' door] Then she turns.', [strip, rule('/ \\[note:[^\\]]*\\]/g', '')], '<b>"Hi."</b> She waits. Then she turns.'],
        ['asterisks removed and put back', '<b>"Hi."</b>\n*She waits.*', ' Then she sits.', [strip, rule('/\\*/g', ''), rule('/^([^"\\n]+)$/gm', '*$1*')], '<b>"Hi."</b>\n*She waits. Then she sits.*'],
    ];
    test.each(everyWay(settled))('%s: %s keeps the saved text', async (_way, _name, options, mes, reply, rules, expected) => {
        const { context } = withRules(options, mes, reply, rules);
        await context.Generate('continue', quietContinue);
        expect(context.chat[0].mes).toBe(expected);
        expect(context.chat[0].swipes).toEqual(['Earlier.', expected]);
    });

    // The AI is not shown a tag that never closed, so it would not close it. Staging's value, taken from a run on its script.js.
    test.each(cleaned)('%s: a reply cut off inside a coloured quote gives what staging gives', async (_way, options) => {
        const mes = '<font color=red>"Stay."</font> She waits. <font color=red>"Come';
        const { context } = withRules(options, mes, ' here," she says.', [rule('/<\\/?font[^>]*>/g', '', true)]);
        await context.Generate('continue', quietContinue);
        expect(context.chat[0].mes).toBe('"Stay." She waits. "Come here," she says.');
    });

    // The prompt's copy starts with the thinking; a tag left open there must not cancel the reply's own. Staging's value.
    test.each(cleaned)('%s: saved thinking that names the tag does not hide a cut-off quote', async (_way, options) => {
        const mes = '<font color=red>"Stay."</font> She waits. <font color=red>"Come';
        const { context, requests } = withRules(options, mes, ' here," she says.', [rule('/<\\/?font[^>]*>/g', '', true)], { reasoning: 'Speech goes in <font color=red> tags.' });
        await context.Generate('continue', quietContinue);
        expect(JSON.stringify(requests[0].body)).toContain('<think>Speech goes in');
        expect(context.chat[0].mes).toBe('"Stay." She waits. "Come here," she says.');
    });

    test.each(cleaned)('%s: a line break tag that the prompt loses does not count as left open', async (_way, options) => {
        const mes = '<font color=red>"Stay."</font><br>She waits.';
        const { context } = withRules(options, mes, ' Then she sits.', [rule('/<\\/?font[^>]*>|<br>/g', '', true)]);
        await context.Generate('continue', quietContinue);
        expect(context.chat[0].mes).toBe(mes + ' Then she sits.');
    });

    // These rules would change the saved reply a second time, so the result is staging's.
    // Every expected value here was taken from a run on staging's script.js, where these cases pass too.
    const unsettled = [
        ['quote colouring', '<b>"Stay."</b> She waits.', ' "Now."', [strip, colour], '<b>"Stay."</b> She waits. <b>"Now."</b>'],
        ['a status tag removed only at the end', '<b>"Hi."</b> He waits. [STATUS]', ' Then he left.', [strip, rule('/\\s*\\[STATUS\\]$/', '')], '"Hi." He waits. [STATUS] Then he left.'],
        ['narration in asterisks beside quote colouring', '<b>"Hi."</b>\n*She waits.*\n*She sighs.*', ' "Well then."', [strip, rule('/\\*/g', ''), rule('/^([^"\\n]+)$/gm', '*$1*'), colour], '<b>"Hi."</b>\n*She waits.*\nShe sighs. <b>"Well then."</b>'],
    ];
    test.each(everyWay(unsettled))('%s: %s gives what staging gives', async (_way, _name, options, mes, reply, rules, expected) => {
        const { context } = withRules(options, mes, reply, rules);
        await context.Generate('continue', quietContinue);
        expect(context.chat[0].mes).toBe(expected);
        expect(context.chat[0].swipes).toEqual(['Earlier.', expected]);
    });

    // Staging's count, taken from a run on its script.js: with nothing to choose between, the rules must not run an extra time.
    test('a counter rule counts as on staging when the prompt copy is the saved reply', async () => {
        const { context } = withRules({}, 'Kai waits.', ' He sits.', [rule('/Kai/g', '$0{{incvar::seen}}')]);
        let seen = 0;
        context.substituteParams = value => value.replace('{{incvar::seen}}', () => { seen++; return ''; });
        await context.Generate('continue', quietContinue);
        expect(context.chat[0].mes).toBe('Kai waits. He sits.');
        expect(seen).toBe(2);
    });

    // Staging's value too: the prompt's copy starts with the thinking, which has to come off again.
    test.each(cleaned)('%s: saved thinking with a rule that would change the reply again gives what staging gives', async (_way, options) => {
        const { context, requests } = withRules(options, '<b>"Stay."</b> She waits.', ' "Now."', [strip, colour], { reasoning: 'Plan the scene.' });
        await context.Generate('continue', quietContinue);
        expect(JSON.stringify(requests[0].body)).toContain('<think>Plan the scene.</think>');
        expect(context.chat[0].mes).toBe('<b>"Stay."</b> She waits. <b>"Now."</b>');
        expect(context.chat[0].extra.reasoning).toBe('Plan the scene.');
    });
});
