// Neconyan: a group member's saved connection profile, applied to that member's replies only.
// The prompt still comes from the chat's own settings; the profile decides where the request goes.
// Kept free of imports so core modules and Jest mocks can load it without the rest of the app.

const MODEL_KEYS = Object.freeze({
    claude: 'claude_model',
    openai: 'openai_model',
    openai_responses: 'openai_model',
    makersuite: 'google_model',
    vertexai: 'vertexai_model',
    openrouter: 'openrouter_model',
    ai21: 'ai21_model',
    mistralai: 'mistralai_model',
    custom: 'custom_model',
    cohere: 'cohere_model',
    perplexity: 'perplexity_model',
    groq: 'groq_model',
    siliconflow: 'siliconflow_model',
    minimax: 'minimax_model',
    electronhub: 'electronhub_model',
    chutes: 'chutes_model',
    nanogpt: 'nanogpt_model',
    deepseek: 'deepseek_model',
    aimlapi: 'aimlapi_model',
    xai: 'xai_model',
    pollinations: 'pollinations_model',
    cometapi: 'cometapi_model',
    moonshot: 'moonshot_model',
    fireworks: 'fireworks_model',
    azure_openai: 'azure_openai_model',
    zai: 'zai_model',
    workers_ai: 'workers_ai_model',
    linkapi: 'linkapi_model',
});

// Text Completion APIs with a model choice; the rest use whatever the server has loaded.
const TEXT_MODEL_KEYS = Object.freeze({
    ooba: 'custom_model',
    generic: 'generic_model',
    mancer: 'mancer_model',
    togetherai: 'togetherai_model',
    infermaticai: 'infermaticai_model',
    dreamgen: 'dreamgen_model',
    openrouter: 'openrouter_model',
    vllm: 'vllm_model',
    aphrodite: 'aphrodite_model',
    ollama: 'ollama_model',
    featherless: 'featherless_model',
    tabby: 'tabby_model',
    llamacpp: 'llamacpp_model',
});

// Hosted Text Completion APIs with a fixed address.
const TEXT_FIXED_SERVERS = new Set(['featherless', 'mancer', 'togetherai', 'infermaticai', 'dreamgen', 'openrouter']);

const ADDRESS_KEYS = Object.freeze({
    custom: 'custom_url',
    vertexai: 'vertexai_region',
    zai: 'zai_endpoint',
    siliconflow: 'siliconflow_endpoint',
    minimax: 'minimax_endpoint',
});

/** @type {{ backend: string, settings: object, original: Map<string, unknown>, missing: Set<string>, applied: object, payload: object|null }[]} */
const active = [];

/**
 * The settings key that holds the model for a Chat Completion source.
 * @param {string} source Chat Completion source
 * @returns {string} Settings key, or '' when the source is unknown
 */
export function chatCompletionModelKey(source) {
    return MODEL_KEYS[source] ?? '';
}

/**
 * The settings key that holds the model for a Text Completion API.
 * @param {string} type Text Completion API type
 * @returns {string} Settings key, or '' when the API has no model choice
 */
export function textCompletionModelKey(type) {
    return TEXT_MODEL_KEYS[type] ?? '';
}

/**
 * Finds a group member's saved profile and checks it can send their reply. The wording matches the server's.
 * @param {object} options
 * @param {string} options.name Member name, for the error
 * @param {string} options.profileId Saved profile id
 * @param {object[]} options.profiles Connection Manager profiles
 * @param {boolean} options.disabled Whether Connection Manager is turned off
 * @param {string} options.mainApi The chat's API family
 * @param {Record<string, { selected?: string, source?: string }>} options.apiMap Connection Manager API map
 * @returns {{ profile: object, backend: 'chat'|'text', source: string }}
 */
export function resolveMemberConnectionProfile({ name, profileId, profiles, disabled, mainApi, apiMap }) {
    const unavailable = reason => new Error(`${name}'s connection profile is unavailable: ${reason} Pick another profile or the chat's connection.`);
    const chatBackend = { openai: 'chat', textgenerationwebui: 'text' }[mainApi];
    if (!chatBackend) {
        throw new Error(`${name} has their own connection profile, which needs the chat on Chat Completion or Text Completion. Switch the chat's API or pick the chat's connection for this member.`);
    }
    if (disabled) throw unavailable('Connection Manager is disabled.');
    const profile = (Array.isArray(profiles) ? profiles : []).find(item => item?.id === profileId);
    if (!profile) throw unavailable('The saved connection profile no longer exists.');
    const api = apiMap?.[profile.api];
    const backend = { openai: 'chat', textgenerationwebui: 'text' }[api?.selected];
    if (!backend || (profile.mode === 'tc') !== (backend === 'text')) throw unavailable(`Its API (${profile.api}) cannot send group replies.`);
    if (backend !== chatBackend) throw mismatch(name, backend);
    if (backend === 'text') {
        if (!api.type) throw unavailable(`Its API (${profile.api}) cannot send group replies.`);
        if (!TEXT_FIXED_SERVERS.has(api.type) && !String(profile['api-url'] ?? '').trim()) throw unavailable('Save a server address in this connection profile.');
        return { profile, backend, source: api.type };
    }
    if (!chatCompletionModelKey(api.source)) throw unavailable(`Its API (${profile.api}) cannot send group replies.`);
    if (!String(profile.model ?? '').trim()) throw unavailable('Save a model in this connection profile.');
    return { profile, backend, source: api.source };
}

/**
 * The prompt follows the chat, so a profile of the other kind cannot send it.
 * @param {string} name Member name
 * @param {'chat'|'text'} backend The profile's kind
 * @returns {Error}
 */
function mismatch(name, backend) {
    const [own, chat] = backend === 'text' ? ['Text Completion', 'Chat Completion'] : ['Chat Completion', 'Text Completion'];
    return new Error(`${name}'s connection profile uses ${own}, but the chat uses ${chat}. Pick a ${chat} profile for this member or switch the chat's API.`);
}

/**
 * Describes how a saved Chat Completion profile sends one reply.
 * @param {object} options
 * @param {object} options.profile Connection Manager profile
 * @param {string} options.source Chat Completion source of the profile's API
 * @param {{ reverse_proxy?: string, proxy_password?: string }} [options.proxy] Proxy the profile resolves to
 * @param {string} [options.serviceTier] Service tier the profile asks for, when its source has one
 * @param {object} [options.overrides] Request fields the profile saves (reasoning, web search and similar)
 * @returns {{ backend: 'chat', profileId: string, source: string, model: string, settings: object, payload: object }}
 */
export function buildChatRequestConnection({ profile, source, proxy = {}, serviceTier, overrides = {} }) {
    const modelKey = chatCompletionModelKey(source);
    const model = String(profile?.model ?? '').trim();
    if (!modelKey) throw new Error(`Unknown Chat Completion source ${source}`);
    const addressKey = ADDRESS_KEYS[source];
    const address = String(profile?.['api-url'] ?? '').trim();
    const settings = {
        chat_completion_source: source,
        [modelKey]: model,
        reverse_proxy: proxy.reverse_proxy ?? '',
        proxy_password: proxy.proxy_password ?? '',
        ...(addressKey && address ? { [addressKey]: address } : {}),
        // The chat's extra headers and body fields belong to its own server, never to the profile's.
        custom_include_headers: '',
        custom_include_body: '',
        custom_exclude_body: '',
        ...(typeof profile?.['prompt-post-processing'] === 'string' ? { custom_prompt_post_processing: profile['prompt-post-processing'] } : {}),
    };
    const payload = {
        ...(profile?.['secret-id'] ? { secret_id: profile['secret-id'] } : {}),
        ...(serviceTier !== undefined ? { service_tier: serviceTier } : {}),
        ...overrides,
    };
    return { backend: 'chat', profileId: profile?.id ?? '', source, model, settings, payload };
}

/**
 * Describes how a saved Text Completion profile sends one reply.
 * @param {object} options
 * @param {object} options.profile Connection Manager profile
 * @param {string} options.type Text Completion API type of the profile
 * @param {Record<string, string>} [options.serverUrls] The chat's saved server addresses by API type
 * @returns {{ backend: 'text', profileId: string, source: string, model: string, settings: object, payload: object }}
 */
export function buildTextRequestConnection({ profile, type, serverUrls = {} }) {
    const modelKey = textCompletionModelKey(type);
    const model = String(profile?.model ?? '').trim();
    const address = String(profile?.['api-url'] ?? '').trim();
    const settings = {
        type,
        ...(address ? { server_urls: { ...serverUrls, [type]: address } } : {}),
        ...(modelKey ? { [modelKey]: model } : {}),
    };
    const payload = profile?.['secret-id'] ? { secret_id: profile['secret-id'] } : {};
    return { backend: 'text', profileId: profile?.id ?? '', source: type, model, settings, payload };
}

/**
 * Sends every request made by callback through the given connection, then restores the chat's own.
 * @template T
 * @param {object} settings Live settings of the connection's kind (oai_settings or textgenerationwebui_settings)
 * @param {{ backend?: string, settings: object, payload: object|null }} connection From buildChatRequestConnection or
 * buildTextRequestConnection; a null payload keeps the chat's key
 * @param {() => Promise<T>|T} callback Work to run
 * @returns {Promise<T>}
 */
export async function runWithChatRequestConnection(settings, connection, callback) {
    const keys = Object.keys(connection.settings);
    const original = new Map(keys.map(key => [key, settings[key]]));
    const missing = new Set(keys.filter(key => !Object.hasOwn(settings, key)));
    const entry = { backend: connection.backend ?? 'chat', settings, original, missing, applied: { ...connection.settings }, payload: connection.payload ? { ...connection.payload } : null };
    Object.assign(settings, connection.settings);
    active.push(entry);
    try {
        return await callback();
    } finally {
        active.splice(active.indexOf(entry), 1);
        // A change made meanwhile in the connection panel stays.
        restoreChatValues(settings, entry);
    }
}

/**
 * Puts the chat's values back where the member's are still in place, leaving out keys the chat never had.
 * @param {object} target Settings to restore
 * @param {{ original: Map<string, unknown>, applied: object, missing: Set<string> }} entry Connection in use
 */
function restoreChatValues(target, entry) {
    for (const [key, value] of entry.original) {
        if (target[key] !== entry.applied[key]) continue;
        if (entry.missing.has(key)) delete target[key];
        else target[key] = value;
    }
}

/**
 * Request fields of the connection in use, to add to a finished request.
 * @param {'chat'|'text'} [backend] Kind of request being sent
 * @returns {object|null} Fields, or null when the chat's own connection is in use
 */
export function activeChatRequestConnectionPayload(backend = 'chat') {
    return active.findLast(entry => entry.backend === backend)?.payload ?? null;
}

/**
 * The chat's own settings while a member's connection is in use, so a save in the meantime keeps them.
 * @param {object} settings Live settings (oai_settings or textgenerationwebui_settings)
 * @returns {object} The same object, or a copy with the chat's values
 */
export function chatSettingsForSave(settings) {
    const entries = active.filter(entry => entry.settings === settings);
    if (!entries.length) return settings;
    const saved = { ...settings };
    for (const entry of entries.reverse()) restoreChatValues(saved, entry);
    return saved;
}
