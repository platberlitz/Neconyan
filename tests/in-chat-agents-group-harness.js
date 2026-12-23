/* global globalThis */

// Loads the real Agents runner for a group chat against stand-ins for the app it imports. The stand-in event bus awaits
// each listener in turn, as the page does, and every generation counts as one member's reply inside a running group turn.

const originalFetch = globalThis.fetch;

export async function loadGroupAgentRunner(jest) {
    const env = {};
    jest.resetModules();
    jest.useFakeTimers();
    const chat = [];
    const extensionPrompts = {};
    const chatMetadata = {};
    const extensionSettings = {};
    const handlers = new Map();
    const eventSource = {
        on(event, handler) {
            const list = handlers.get(event) ?? [];
            list.push(handler);
            handlers.set(event, list);
        },
        async emit(event, ...args) {
            for (const handler of handlers.get(event) ?? []) {
                await handler(...args);
            }
        },
    };
    const eventTypes = Object.fromEntries([
        'GENERATION_STARTED', 'GENERATION_AFTER_COMMANDS', 'GENERATION_ENDED', 'GENERATION_STOPPED',
        'MESSAGE_RECEIVED', 'MESSAGE_EDITED', 'CHARACTER_MESSAGE_RENDERED', 'IMPERSONATE_READY',
        'GENERATE_AFTER_COMBINE_PROMPTS', 'CHAT_COMPLETION_PROMPT_READY', 'MAIN_GENERATION_OUTPUT_READY',
        'GENERATION_OUTPUT_BUFFERING_DECISION', 'CHAT_COMPLETION_SETTINGS_READY', 'CHAT_CHANGED',
    ].map(name => [name, name]));
    const context = {
        groupId: 'group-a',
        chatId: 'group-chat-a',
        chatMetadata,
        mainApi: 'openai',
        generateRaw: jest.fn(async () => 'output'),
        saveChat: jest.fn(),
    };
    globalThis.fetch = jest.fn(async () => ({ ok: true }));
    globalThis.document = {
        body: { dataset: {} },
        querySelector: jest.fn(() => null),
        getElementById: jest.fn(() => null),
        addEventListener: jest.fn(),
    };
    globalThis.HTMLSelectElement = class {};
    globalThis.requestAnimationFrame = callback => setTimeout(callback, 0);
    globalThis.toastr = Object.fromEntries(['clear', 'error', 'info', 'success', 'warning'].map(name => [name, jest.fn()]));
    const jquery = { length: 0, each: jest.fn(), trigger: jest.fn() };
    jquery.filter = jquery.first = () => jquery;
    globalThis.$ = () => jquery;

    jest.unstable_mockModule('../public/script.js', () => ({
        chat,
        chat_metadata: chatMetadata,
        extension_prompts: extensionPrompts,
        extension_prompt_roles: { SYSTEM: 0, USER: 1, ASSISTANT: 2 },
        extension_prompt_types: { IN_PROMPT: 0, IN_CHAT: 1 },
        ensureSwipes: jest.fn(),
        getGeneratingModel: () => '',
        getShortModelName: model => String(model ?? ''),
        setExtensionPrompt: (key, value) => { extensionPrompts[key] = { value }; },
        substituteParams: value => String(value ?? ''),
        substituteParamsExtended: value => String(value ?? ''),
        generateQuietPrompt: (...args) => context.generateRaw(...args),
        getCurrentChatId: () => context.chatId,
        getChatGeneration: () => 0,
        getRequestHeaders: () => ({}),
        saveSettings: async () => true,
        itemizedPrompts: [],
        normalizeContentText: value => String(value ?? ''),
        saveChatDebounced: jest.fn(),
        saveSettingsDebounced: jest.fn(),
        setAgentGenerationContextProvider: jest.fn(),
        stopGeneration: jest.fn(),
        streamingProcessor: null,
        syncMesToSwipe: jest.fn(),
        updateMessageTokenAccounting: jest.fn(),
    }));
    jest.unstable_mockModule('../public/scripts/extensions.js', () => ({
        extension_settings: extensionSettings,
        getContext: () => context,
    }));
    jest.unstable_mockModule('../public/scripts/events.js', () => ({ eventSource, event_types: eventTypes }));
    // Every generation in these tests is one member's reply inside a running group turn.
    jest.unstable_mockModule('../public/scripts/group-chats.js', () => ({ is_group_generating: true }));
    jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/pathfinder/entry-manager.js', () => ({
        onPathfinderWorldInfoUpdated: jest.fn(), onPathfinderWorldInfoRenamed: jest.fn(), onPathfinderWorldInfoDeleted: jest.fn(),
    }));
    jest.unstable_mockModule('../public/scripts/utils.js', () => ({
        getStringHash: value => String(value),
        uuidv4: () => 'test-uuid',
        regexFromString: value => {
            const match = value.match(/^\/(.*)\/([a-z]*)$/);
            return match ? new RegExp(match[1], match[2]) : new RegExp(value);
        },
    }));
    jest.unstable_mockModule('../public/scripts/popup.js', () => ({
        POPUP_RESULT: { CUSTOM2: 2 },
        POPUP_TYPE: { TEXT: 1 },
        callGenericPopup: jest.fn(async () => 2),
    }));
    jest.unstable_mockModule('../public/scripts/tool-calling.js', () => ({
        ToolManager: { RECURSE_LIMIT: 5, registerFunctionTool: jest.fn(), unregisterFunctionTool: jest.fn() },
    }));
    jest.unstable_mockModule('../public/scripts/world-info.js', () => ({ getWorldInfoPrompt: jest.fn(async () => ({ worldInfoString: '' })) }));
    jest.unstable_mockModule('../public/scripts/reasoning.js', () => ({ removeReasoningFromString: value => value }));
    jest.unstable_mockModule('../public/scripts/power-user.js', () => ({ power_user: {} }));
    jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
        getCurrentLocale: () => 'en',
        localizeMessage: text => String(text ?? ''),
        translate: text => text,
        t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (index < values.length ? values[index] : ''), ''),
    }));
    jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/profile-utils.js', () => ({
        getConnectionProfileDisplayName: id => id,
        getConnectionProfileModelName: () => '',
    }));
    jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/tool-action-registry.js', () => ({
        getToolAction: () => jest.fn(),
        getToolFormatter: () => null,
    }));
    jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/pathfinder/tree-store.js', () => ({
        getSettings: () => ({ pipelinePrompts: {}, pipelines: {} }),
        replaceSettings: jest.fn(),
        setSettings: jest.fn(),
        deleteTree: jest.fn(),
        syncTrackerUidsForLorebook: jest.fn(),
        isPathfinderSelfWrite: () => false,
    }));
    jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/pathfinder/prompts/prompt-store.js', () => ({
        initializePromptStore: jest.fn(),
        setPromptStorePersistHook: jest.fn(),
    }));
    jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/pathfinder/prompts/default-prompts.js', () => ({
        getDefaultPrompts: () => ({}),
        getDefaultPipelines: () => ({}),
    }));
    jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/pathfinder/tool-definitions.js', () => ({
        getPathfinderToolDefinitions: jest.fn(() => []),
    }));
    jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/pathfinder/pathfinder-tool-bridge.js', () => ({
        getContextualLorebooks: () => [],
        getReadableBooks: () => [],
        getForcedToolChoice: jest.fn(() => null),
        prepareToolCall: async (_tool, args, options) => ({ args, options }),
    }));
    jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/pathfinder/tool-confirmation.js', () => ({
        shouldConfirmToolCall: () => true,
        confirmToolCall: jest.fn(async () => true),
    }));
    jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/pathfinder/sidecar-retrieval.js', () => ({
        PATHFINDER_RETRIEVAL_PROMPT_KEYS: ['pathfinder_sidecar_retrieval'],
        runSidecarRetrieval: jest.fn(),
        injectPathfinderRetrieval: jest.fn(),
    }));
    jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/pathfinder/auto-summary.js', () => ({
        resetAutoSummaryCount: jest.fn(),
        shouldAutoSummarize: () => false,
    }));
    const store = await import('../public/scripts/extensions/in-chat-agents/agent-store.js');
    const runner = await import('../public/scripts/extensions/in-chat-agents/agent-runner.js');
    runner.initAgentRunner();
    store.setGlobalSettings({ promptTransformShowNotifications: false, postMainInterceptShowMessageFirst: false });
    const runCompanionStage = jest.fn(async () => []);
    runner.registerCompanionRuntime({ runCompanionStage });
    const workState = await import('../public/scripts/extensions/in-chat-agents/agent-work-state.js');
    Object.assign(env, { store, runner, context, chat, extensionPrompts, eventSource, runCompanionStage, workState });
    env.loadAgents = (...entries) => store.loadAgents(entries.map((entry, order) => ({
        name: entry.id,
        prompt: entry.id,
        enabled: true,
        phase: 'post',
        injection: { order },
        ...entry,
    })));
    return env;
}

export function unloadGroupAgentRunner(jest) {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
    globalThis.fetch = originalFetch;
    delete globalThis.document;
    delete globalThis.HTMLSelectElement;
    delete globalThis.requestAnimationFrame;
    delete globalThis.toastr;
    delete globalThis.$;
}
