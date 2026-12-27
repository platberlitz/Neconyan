import path from 'node:path';
import sanitize from 'sanitize-filename';
import { CHAT_COMPLETION_SOURCES } from '../constants.js';
import { readSecret, secretIdExists, SecretManager, SECRET_KEYS } from '../endpoints/secrets.js';
import { getSettingsRevision } from '../settings-version.js';
import { applyGenerationRequestControls } from '../../public/scripts/generation-request-controls.js';
import { fail, hash } from '../mewmory/core.js';
import { readJson, readJsonShared } from '../mewmory/store.js';
import { buildChatPresetPayload, createChatRequestData } from '../../public/scripts/chat-preset-request.js';
import { resolveProfileProxy, resolveProfileRequestOverrides, resolveProfileServiceTier } from '../../public/scripts/connection-profile-request.js';
import { filterChatCompletionSamplingParameters, getNanoGptSamplerRoute, getNanoGptSamplerSnapshot } from '../../public/scripts/openai-model-capabilities.js';
import { getChatReasoningCapabilities } from '../../public/scripts/chat-reasoning-capabilities.js';
import { textgen_types } from '../../public/scripts/text-provider-parameters.js';
import { mergeTextPresetSettings, TEXT_PROVIDER_URLS } from '../../public/scripts/text-preset-request.js';
import { readRoleplayFile } from '../roleplay-store.js';
import { uiText } from '../../public/scripts/ui-text.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';

const sources = new Set(Object.values(CHAT_COMPLETION_SOURCES));
const aliases = { oai: 'openai', google: 'makersuite' };
const textSources = new Set(Object.values(textgen_types));
const novelNumericControls = ['temperature', 'min_length', 'tail_free_sampling', 'repetition_penalty',
    'repetition_penalty_range', 'repetition_penalty_slope', 'repetition_penalty_frequency',
    'repetition_penalty_presence', 'top_a', 'top_p', 'top_k', 'min_p', 'math1_temp',
    'math1_quad', 'math1_quad_entropy_scale', 'typical_p'];

/** Saved preferences that shape a model request or how its reply is cleaned. */
const CONNECTION_POWER_KEYS = ['instruct', 'context', 'sysprompt', 'reasoning', 'tokenizer', 'token_padding',
    'custom_stopping_strings', 'custom_stopping_strings_macro', 'request_token_probabilities', 'console_log_prompts',
    'experimental_macro_engine', 'structured_prefill', 'max_context_unlocked', 'collapse_newlines', 'trim_spaces',
    'trim_sentences', 'single_line', 'auto_fix_generated_markdown', 'allow_name1_display', 'allow_name2_display',
    'always_force_name2', 'disable_group_trimming', 'user_prompt_bias', 'pin_examples', 'strip_examples',
    'prefer_character_prompt', 'prefer_character_jailbreak', 'ooc_context_depth', 'html_context_depth',
    'auto_continue', 'auto_swipe', 'auto_swipe_minimum_length', 'auto_swipe_blacklist', 'auto_swipe_blacklist_threshold'];

/**
 * Persona text, appearance and reply routing are saved while a reply runs.
 * They are not part of the accepted connection, so changing them must not
 * invalidate it or the Agent work that follows the reply.
 */
function connectionPowerEvidence(powerUser) {
    const power = powerUser && typeof powerUser === 'object' && !Array.isArray(powerUser) ? powerUser : {};
    return Object.fromEntries(CONNECTION_POWER_KEYS.filter(key => power[key] !== undefined).map(key => [key, power[key]]));
}

function readPreset(directory, name, label, missing) {
    if (!name) return undefined;
    if (typeof name !== 'string' || sanitize(name) !== name || !directory) fail(`The profile has an invalid ${label}.`, 409);
    const preset = readJson(path.join(directory, name + '.json'), null);
    if (!preset || typeof preset !== 'object' || Array.isArray(preset)) fail(missing, 409);
    return preset;
}

function profileValue(profile, field) {
    return profile.exclude?.includes(field) ? undefined : profile[field];
}

/** Validate literal lists before acceptance and macro-expanded lists during preparation. */
export function parseTextTokenIds(value) {
    let ids;
    try { ids = JSON.parse(value); } catch { fail('The saved token list is invalid.', 409); }
    if (!Array.isArray(ids) || !ids.every(Number.isInteger)) fail('The saved token list is invalid.', 409);
    return ids;
}

function readTextProfile(directories, profile, settings, source, activeBinding = false, { ignorePreset = false } = {}) {
    if (!textSources.has(source)) fail('This text-completion provider is not supported.', 409);
    const saved = settings.textgenerationwebui_settings;
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) fail('The saved Text Completion settings are missing.', 409);
    const preset = ignorePreset ? undefined : readPreset(directories.textGen_Settings, profileValue(profile, 'preset'), 'completion preset',
        uiText('The profile\'s completion preset no longer exists.'));
    const template = readPreset(directories.instruct, profileValue(profile, 'instruct'), 'instruct preset',
        uiText('The profile\'s instruct preset no longer exists.'));
    const context = readPreset(directories.context, profileValue(profile, 'context'), 'context template',
        uiText('The profile\'s context template no longer exists.')) ?? settings.power_user?.context ?? {};
    const active = activeBinding ? structuredClone(saved) : mergeTextPresetSettings(saved, preset, { api_type: source });
    active.api_server = activeBinding ? profile['api-url'] : profileValue(profile, 'api-url') || TEXT_PROVIDER_URLS[source];
    if (source === 'openrouter' && !activeBinding) active.openrouter_service_tier = resolveProfileServiceTier(profile, source, preset) ?? '';
    let url;
    try { url = new URL(active.api_server); } catch { fail(uiText('Save a server URL in this connection profile.'), 409); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) fail(uiText('Use an HTTP server URL without embedded credentials.'), 409);
    const power = structuredClone(settings.power_user || {});
    const instruct = structuredClone(template ?? power.instruct ?? {});
    const state = profileValue(profile, 'instruct-state');
    instruct.enabled = state === undefined ? Boolean(activeBinding ? instruct.enabled : template || (profile.exclude?.includes('instruct') && instruct.enabled))
        : ['true', 'on', '1'].includes(String(state).toLowerCase());
    if (profileValue(profile, 'stop-strings') !== undefined) power.custom_stopping_strings = profileValue(profile, 'stop-strings');
    if (profileValue(profile, 'tokenizer') !== undefined) power.tokenizer = profileValue(profile, 'tokenizer');
    for (const [key, value] of Object.entries(instruct)) {
        if ((key.endsWith('_sequence') || key.endsWith('_suffix') || ['name', 'activation_regex'].includes(key)) && typeof value !== 'string') fail('The saved instruct sequences must be text.', 409);
    }
    for (const key of ['chat_start', 'example_separator', 'story_string', 'story_string_prefix', 'story_string_suffix']) {
        if (context[key] !== undefined && typeof context[key] !== 'string') fail('The saved context template fields must be text.', 409);
    }
    if (state !== undefined && ![true, false, 'true', 'false', 'on', 'off', '1', '0', 1, 0].includes(state)) fail('The saved instruct state is invalid.', 409);
    let stops;
    try { stops = power.custom_stopping_strings ? JSON.parse(power.custom_stopping_strings) : []; } catch { fail('The saved stopping strings are invalid JSON.', 409); }
    if (!Array.isArray(stops) || !stops.every(value => typeof value === 'string')) fail('The saved stopping strings must be a list of text.', 409);
    if (active.logit_bias !== undefined && (!Array.isArray(active.logit_bias) || !active.logit_bias.every(entry => entry && typeof entry.text === 'string' && Number.isFinite(entry.value)))) fail('The saved token bias is invalid.', 409);
    for (const key of ['banned_tokens', 'global_banned_tokens', 'dry_sequence_breakers', 'negative_prompt']) {
        if (active[key] !== undefined && typeof active[key] !== 'string') fail('The saved text controls contain an invalid text field.', 409);
    }
    for (const entry of active.logit_bias || []) {
        const value = entry.text.trim();
        if (value.startsWith('[') && value.endsWith(']')) parseTextTokenIds(value);
    }
    const lists = active.send_banned_tokens ? `${active.banned_tokens || ''}\n${active.global_banned_tokens || ''}`.split('\n') : [];
    for (const value of lists) {
        if (value.startsWith('[') && value.endsWith(']') && !value.includes('{{')) parseTextTokenIds(value);
    }
    if (source === 'ollama' && (typeof profile.model !== 'string' || !profile.model.trim())) fail(uiText('Select an Ollama model before generating a reply.'), 409);
    const secretType = SECRET_KEYS[source === 'ooba' ? 'OOBA' : source.toUpperCase()];
    const secretId = profile['secret-id'] || null;
    if (secretId && (!secretType || !readSecret(directories, secretType, secretId))) fail(uiText('The saved API key for this profile is unavailable.'), 409);
    if (!secretId && ['mancer', 'togetherai', 'infermaticai', 'dreamgen', 'openrouter', 'featherless', 'huggingface'].includes(source)) fail(uiText('Select a saved API key in this connection profile.'), 409);
    const contextLimit = Number(preset?.max_length ?? preset?.max_context ?? settings.max_context);
    if (!Number.isSafeInteger(contextLimit) || contextLimit < 1) fail('Save a valid context limit for this text connection.', 409);
    const fingerprint = hash({ profile, active, preset, instruct, context, contextLimit, secretId,
        requestControls: { custom_stopping_strings: power.custom_stopping_strings, custom_stopping_strings_macro: power.custom_stopping_strings_macro,
            tokenizer: power.tokenizer, request_token_probabilities: power.request_token_probabilities } });
    return { backend: 'text', profile, source, active, preset, instruct, context, power, contextLimit, secretId, fingerprint };
}

function readProfile(directories, profileId, presetOverride, { ignorePreset = false } = {}) {
    if (typeof profileId !== 'string' || !profileId || profileId.length > 256) fail('Choose a saved connection profile.', 400);
    if (ignorePreset && presetOverride !== undefined) fail('Preset-free requests cannot also specify a preset override.', 409);
    const settings = readJsonShared(path.join(directories.root, 'settings.json'), {});
    if (settings.extension_settings?.disabledExtensions?.includes('connection-manager')) fail('Connection Manager is disabled.', 409);
    const profiles = settings.extension_settings?.connectionManager?.profiles;
    let profile = profiles?.find(item => item.id === profileId);
    if (!profile) {
        // Conversation settings save a profile name, while jobs capture its id.
        const named = (profiles || []).filter(item => item.name === profileId);
        if (named.length > 1) fail('More than one saved connection profile has this name.', 409);
        profile = named[0];
    }
    if (!profile) fail('The saved connection profile no longer exists.', 409);
    if (presetOverride !== undefined) {
        if (typeof presetOverride !== 'string' || !presetOverride || sanitize(presetOverride) !== presetOverride) fail('The selected completion preset is invalid.', 409);
        profile = { ...profile, preset: presetOverride, ...(Array.isArray(profile.exclude) ? { exclude: profile.exclude.filter(field => field !== 'preset') } : {}) };
    }
    if (profile.mode === 'tc' || profile.api === 'openrouter-text' || (profile.api !== 'openrouter' && textSources.has(profile.api)) || profile.api === 'kcpp') {
        const source = { 'openrouter-text': 'openrouter', kcpp: 'koboldcpp' }[profile.api] || profile.api;
        return readTextProfile(directories, profile, settings, source, false, { ignorePreset });
    }
    const source = aliases[profile.api] || profile.api;
    return readChatProfile(directories, profile, settings, source, false, { ignorePreset });
}

function readChatProfile(directories, profile, settings, source, activeBinding = false, { ignorePreset = false } = {}) {
    if (!sources.has(source)) fail('This operation requires a Chat Completion connection profile.', 409);
    const websiteDefault = activeBinding && source === 'openrouter' && profile.model === null && settings.oai_settings?.openrouter_model === 'OR_Website';
    if (!websiteDefault && (typeof profile.model !== 'string' || !profile.model.trim())) fail('Save a model in this connection profile.', 409);
    const active = settings.oai_settings;
    if (!active || typeof active !== 'object' || Array.isArray(active)) fail('The saved Chat Completion settings are missing.', 409);
    const power = Object.fromEntries(['collapse_newlines', 'allow_name1_display', 'allow_name2_display',
        'disable_group_trimming', 'auto_fix_generated_markdown', 'trim_spaces']
        .map(key => [key, settings.power_user?.[key]]));
    let preset;
    if (!ignorePreset && profile.preset) {
        if (typeof profile.preset !== 'string' || sanitize(profile.preset) !== profile.preset || !directories.openAI_Settings) fail('The profile has an invalid completion preset.', 409);
        preset = readJson(path.join(directories.openAI_Settings, profile.preset + '.json'), null);
        if (!preset || typeof preset !== 'object' || Array.isArray(preset)) fail('The profile’s completion preset no longer exists.', 409);
    }
    const proxy = activeBinding ? { reverse_proxy: active.reverse_proxy || '', proxy_password: active.proxy_password || '' }
        : resolveProfileProxy(profile, source, settings.proxies || [], active);
    if (activeBinding) {
        if (source === 'azure_openai' && ['azure_base_url', 'azure_deployment_name', 'azure_api_version'].some(key => typeof active[key] !== 'string' || !active[key].trim())) fail(uiText('Save the Azure URL, deployment name and API version before generating a reply.'), 409);
        for (const address of [proxy.reverse_proxy, source === 'custom' ? active.custom_url : '', source === 'azure_openai' ? active.azure_base_url : '']) {
            if (!address) continue;
            let url;
            try { url = new URL(address); } catch { fail('The saved active connection URL is invalid.', 409); }
            if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) fail(uiText('Use an HTTP URL without embedded credentials for the active connection.'), 409);
        }
        if (source === 'custom' && !active.custom_url) fail(uiText('Save the active Custom server URL before generating a reply.'), 409);
    }
    // Credential values are resolved again at execution, not copied to a job record.
    const fingerprint = hash({ profile, active: { ...active, proxy_password: undefined }, preset: preset && { ...preset, proxy_password: undefined }, proxy: proxy.reverse_proxy, power,
        requestControls: {
            custom_stopping_strings: settings.power_user?.custom_stopping_strings,
            custom_stopping_strings_macro: settings.power_user?.custom_stopping_strings_macro,
            request_token_probabilities: settings.power_user?.request_token_probabilities,
            console_log_prompts: settings.power_user?.console_log_prompts,
        } });
    return { profile, source, active, preset, proxy, power, fingerprint };
}

function readActiveConnection(directories) {
    const settings = readJsonShared(path.join(directories.root, 'settings.json'), {});
    const selection = settings.active_generation;
    if (!selection || selection.api !== settings.main_api) {
        throw Object.assign(new Error('Save the active connection settings before generating a reply.'), { status: 409, code: 'active_settings_ack_required' });
    }
    if (['kobold', 'novel', 'koboldhorde'].includes(settings.main_api)) {
        const api = settings.main_api;
        const controls = api === 'novel' ? settings.nai_settings : settings.kai_settings;
        if (!controls || typeof controls !== 'object' || Array.isArray(controls)) fail('The saved provider controls are missing.', 409);
        const contextLimit = Number(settings.max_context);
        if (!Number.isSafeInteger(contextLimit) || contextLimit < 1) fail('Save a valid context limit before generating a reply.', 409);
        if (api === 'kobold') {
            let url;
            try { url = new URL(controls.api_server); } catch { fail(uiText('Save the Kobold server URL before generating a reply.'), 409); }
            if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) fail(uiText('Use an HTTP Kobold URL without embedded credentials.'), 409);
        }
        if (api === 'novel' && (!controls.model_novel || !readSecret(directories, SECRET_KEYS.NOVEL))) fail(uiText('Save a NovelAI model and access token before generating a reply.'), 409);
        if (api === 'novel' && (novelNumericControls.some(name => !Number.isFinite(Number(controls[name])) || controls[name] == null)
            || !Array.isArray(controls.order) || !controls.order.every(Number.isInteger)
            || (controls.logit_bias !== undefined && !Array.isArray(controls.logit_bias)))) {
            fail(uiText('Save complete NovelAI generation controls before generating a reply.'), 409);
        }
        const horde = api === 'koboldhorde' ? settings.horde_settings : undefined;
        if (api === 'koboldhorde' && (!Array.isArray(horde?.models) || !horde.models.length || !horde.models.every(model => typeof model === 'string' && model))) {
            fail(uiText('Select a Horde model before generating a reply.'), 409);
        }
        const presetName = api === 'novel' ? controls.preset_settings_novel : controls.preset_settings;
        const preset = readPreset(api === 'novel' ? directories.novelAI_Settings : directories.koboldAI_Settings,
            presetName === 'gui' ? undefined : presetName, 'generation preset',
            uiText('The selected generation preset no longer exists.'));
        const power = structuredClone(settings.power_user || {});
        const backend = api === 'koboldhorde' ? 'horde' : api;
        const secretType = api === 'novel' ? SECRET_KEYS.NOVEL : api === 'koboldhorde' ? SECRET_KEYS.HORDE : null;
        const secretId = secretType ? new SecretManager(directories).getSecretState()[secretType]?.find(item => item.active)?.id ?? null : null;
        const fingerprint = hash({ backend, selection, controls, horde, contextLimit, preset,
            power: connectionPowerEvidence(power), secretId });
        return { kind: 'active', backend, source: api, active: controls, horde, preset, power, contextLimit,
            fingerprint, settingsRevision: getSettingsRevision(settings) };
    }
    const text = settings.main_api === 'textgenerationwebui';
    if (!text && settings.main_api !== 'openai') fail(uiText('This active connection cannot run on the server. Choose a saved Chat or Text Completion connection.'), 409);
    const controls = text ? settings.textgenerationwebui_settings : settings.oai_settings;
    const source = text ? controls?.type : controls?.chat_completion_source;
    if (selection.source !== source) {
        throw Object.assign(new Error(uiText('Save the current active provider before generating a reply.')), { status: 409, code: 'active_settings_ack_required' });
    }
    const keyType = source === 'openai_responses' ? SECRET_KEYS.OPENAI
        : source === 'vertexai' && controls?.vertexai_auth_mode === 'full' ? SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT : SECRET_KEYS[source?.toUpperCase()];
    const secretId = !text && source === 'custom' && settings.selected_custom_endpoint_preset?.secretId
        ? settings.selected_custom_endpoint_preset.secretId
        : new SecretManager(directories).getSecretState()[keyType]?.find(secret => secret.active)?.id || null;
    if (secretId && !secretIdExists(directories, keyType, secretId)) fail(uiText('The saved API key for the active connection is unavailable.'), 409);
    const profile = { id: 'active', api: source, model: selection.model, 'secret-id': secretId };
    if (text) profile['api-url'] = selection.serverUrl;
    else {
        const field = { custom: 'custom_url', vertexai: 'vertexai_region', zai: 'zai_endpoint', siliconflow: 'siliconflow_endpoint', minimax: 'minimax_endpoint' }[source];
        if (field) profile['api-url'] = controls[field];
    }
    const material = text ? readTextProfile(directories, profile, settings, source, true) : readChatProfile(directories, profile, settings, source, true);
    if (!text && !material.proxy.reverse_proxy && source !== 'custom' && (!secretId || !readSecret(directories, keyType, secretId))) {
        fail(uiText('Select a saved API key for the active connection.'), 409);
    }
    const extensions = settings.extension_settings || {};
    const regexPolicy = {
        disabled: extensions.disabledExtensions?.includes('regex') || false,
        global: extensions.regex || [],
        characterAllowed: extensions.character_allowed_regex || [],
        presetAllowed: extensions.preset_allowed_regex || {},
        preset: selection.regexPreset,
        presetScripts: controls?.extensions?.regex_scripts || [],
    };
    return { ...material, kind: 'active', power: structuredClone(settings.power_user || {}), regexPolicy,
        fingerprint: hash({ kind: 'active', material: material.fingerprint, selection,
            power: connectionPowerEvidence(settings.power_user), regexPolicy }),
        settingsRevision: getSettingsRevision(settings) };
}

/** The connection fingerprint already binds the model, key and routing controls. */
export function activeSamplerSnapshot(material, metadata) {
    if (material.kind !== 'active' || material.backend || material.source !== 'nanogpt') return null;
    const snapshot = getNanoGptSamplerSnapshot(material.profile.model, metadata, material.active);
    // Leave unrecognised fields behind and bound the copy carried by each participant.
    return snapshot && Buffer.byteLength(JSON.stringify(snapshot)) <= 64 * 1024 ? snapshot : null;
}

function captureActiveSamplers(material, evidence) {
    if (!evidence || evidence.source !== 'nanogpt' || evidence.model !== material.profile?.model
        || !evidence.secret_id || evidence.secret_id !== material.profile?.['secret-id']) return null;
    const route = getNanoGptSamplerRoute(material.active);
    if (!route || !Array.isArray(evidence.allowed) || !Array.isArray(evidence.ignored)
        || hash(route) !== hash({ allowed: evidence.allowed, ignored: evidence.ignored })) return null;
    return activeSamplerSnapshot(material, evidence.metadata);
}

/** Capture a deliberate saved selection; an empty profile is never a fallback. */
export function captureGenerationBinding(directories, selection, acknowledgement) {
    if (selection?.kind === 'profile') return { kind: 'profile', ...captureChatProfile(directories, selection.profileId, { ignorePreset: selection.ignorePreset === true }) };
    if (selection?.kind !== 'active') fail('Choose a saved profile or the acknowledged active connection.', 400);
    const material = readActiveConnection(directories);
    if (!Number.isSafeInteger(acknowledgement?.settingsRevision) || acknowledgement.settingsRevision !== material.settingsRevision) {
        throw Object.assign(new Error('The active connection settings are not acknowledged. Save them before generating a reply.'), { status: 409, code: 'active_settings_ack_required' });
    }
    const samplerMetadata = captureActiveSamplers(material, acknowledgement.samplerEvidence);
    return { kind: 'active', backend: material.backend || 'chat', fingerprint: material.fingerprint,
        ...(samplerMetadata ? { samplerMetadata } : {}) };
}

/** Persist only this binding. Changed saved controls require an explicit new acceptance. */
export function captureChatProfile(directories, profileId, { ignorePreset = false } = {}) {
    const { profile, fingerprint, backend } = readProfile(directories, profileId, undefined, { ignorePreset });
    return { profileId: profile.id, fingerprint, ...(ignorePreset ? { ignorePreset: true } : {}), ...(backend === 'text' ? { backend } : {}) };
}

function presetEvidence(directories, backend, name) {
    const directory = backend === 'text' ? directories.textGen_Settings : directories.openAI_Settings;
    if (!directory || typeof name !== 'string' || !name || sanitize(name) !== name) fail('The selected completion preset is invalid.', 409);
    const file = readRoleplayFile(path.join(directory, name + '.json'), 8 * 1024 * 1024);
    if (!file) fail('The selected completion preset is missing.', 409);
    return { rawHash: file.rawHash, physical: file.physical };
}

/** Bind an explicit auxiliary preset without changing the saved connection or its other callers. */
export function captureProfilePresetBinding(directories, binding, presetName) {
    if (!presetName) return binding;
    if (binding?.kind === 'active' || binding?.presetOverride !== undefined) fail(uiText('Select a saved profile for a separate completion preset.'), 409);
    const original = resolveGenerationProfile(directories, binding);
    const material = readProfile(directories, original.profile.id, presetName);
    return { kind: 'profile', profileId: original.profile.id, fingerprint: material.fingerprint,
        ...(material.backend === 'text' ? { backend: 'text' } : {}), baseFingerprint: original.fingerprint,
        presetOverride: presetName, presetEvidence: presetEvidence(directories, material.backend, presetName) };
}

/** The highest sampling temperature a per-call override may ask for. */
export const MAX_BINDING_TEMPERATURE = 2;

/** A finite temperature in the accepted range, or null for the saved one. */
export function normalizeBindingTemperature(value) {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_BINDING_TEMPERATURE) {
        fail(formatLocaleSlots(uiText('Choose a temperature between 0 and ${0}.'), MAX_BINDING_TEMPERATURE), 400);
    }
    return value;
}

/**
 * Carry one caller's sampling temperature on a saved profile binding. Only this
 * request reads it: the profile, its preset and every other caller keep their own.
 */
export function withBindingTemperature(binding, temperature) {
    const value = normalizeBindingTemperature(temperature);
    if (value === null) return binding;
    if (!['active', 'profile'].includes(binding?.kind)) fail(uiText('Select an active or saved connection for a separate temperature.'), 409);
    return { ...binding, temperature: value };
}

function bindingTemperature(binding) {
    const value = binding?.temperature;
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_BINDING_TEMPERATURE ? value : null;
}

// Copies, never the saved objects: settings can be a shared cached read.
function applyBindingTemperature(material, binding) {
    const temperature = bindingTemperature(binding);
    if (temperature === null) return material;
    if (material.backend === 'text') return { ...material, active: { ...material.active, temp: temperature }, temperatureOverride: temperature };
    return { ...material, active: { ...material.active, temp_openai: temperature },
        ...(material.preset ? { preset: { ...material.preset, temp_openai: temperature } } : {}), temperatureOverride: temperature };
}

/** Read current controls only when they still match the accepted reference. */
export function resolveGenerationProfile(directories, binding) {
    if (binding?.ignorePreset && binding?.presetOverride !== undefined) fail('Preset-free requests cannot also specify a preset override.', 409);
    let material = binding?.kind === 'active' ? readActiveConnection(directories) : readProfile(directories, binding?.profileId, undefined, { ignorePreset: binding?.ignorePreset === true });
    if (binding?.presetOverride !== undefined) {
        if (binding.kind === 'active' || binding.baseFingerprint !== material.fingerprint
            || hash(presetEvidence(directories, material.backend, binding.presetOverride)) !== hash(binding.presetEvidence)) {
            fail(uiText('The saved auxiliary completion preset or connection changed after acceptance.'), 409);
        }
        material = readProfile(directories, binding.profileId, binding.presetOverride);
    }
    if (!binding?.fingerprint || material.fingerprint !== binding.fingerprint) fail(uiText('The saved connection settings changed after this operation was accepted. Retry with the current settings.'), 409);
    return applyBindingTemperature(material, binding);
}

/**
 * The context window for a saved binding, or null when none is declared.
 * Connection Manager profiles store no context window of their own, so a saved
 * Chat Completion profile checks its completion preset first and then falls
 * back to the account's Chat Completion `openai_max_context` (`active`, already
 * pinned in the profile fingerprint). This matches `readTextProfile`'s fallback
 * to `settings.max_context` and browser-side budgeting. Every server caller
 * (Pathfinder, Roleplay, Agents, Quick Image Gen, Conversation) shares it.
 */
export function getChatProfileContextLimit(directories, binding) {
    const { preset, contextLimit, kind, active } = resolveGenerationProfile(directories, binding);
    if (contextLimit) return contextLimit;
    const candidates = kind === 'active'
        ? [active?.openai_max_context]
        : [preset?.openai_max_context, preset?.max_context, active?.openai_max_context];
    for (const candidate of candidates) {
        const value = Number(candidate);
        if (Number.isFinite(value) && value > 0) return Math.floor(value);
    }
    return null;
}

function filterNanoGptProfile(payload, metadata) {
    if (payload.chat_completion_source === 'nanogpt') {
        filterChatCompletionSamplingParameters(payload, { metadata, stripMetadata: false });
    }
    return payload;
}

/** Resolve controls through the same preset/profile builders used by the browser. */
export async function buildChatProfileRequest(directories, binding, messages, maxTokens, generate, { modelOverride = '', overridePayload = {}, rawOptions = {}, generationType = 'quiet', getTierMetadata } = {}) {
    const material = resolveGenerationProfile(directories, binding);
    if (material.backend === 'text') fail('Use the text request builder for this profile.', 400);
    if (!Array.isArray(messages) || !Number.isSafeInteger(maxTokens) || maxTokens < 1) fail('The generation input is invalid.', 400);
    const { profile, source, active, preset, proxy } = material;
    if (material.kind === 'active') {
        const model = modelOverride.trim() || profile.model;
        const settings = { ...active, openai_max_tokens: rawOptions.preserveReasoningBudget ? active.openai_max_tokens : maxTokens };
        if (source === 'nanogpt') {
            // Use exactly the fields the final merge will send before the formatter can drop a value.
            for (const key of ['nanogpt_provider', 'nanogpt_allowed_providers', 'nanogpt_ignored_providers', 'model_sampler_metadata']) {
                if (Object.hasOwn(overridePayload, key)) settings[key] = overridePayload[key];
            }
        }
        if (Number.isFinite(rawOptions.temperature)) settings.temp_openai = rawOptions.temperature;
        if (typeof rawOptions.reasoningEffort === 'string') settings.reasoning_effort = rawOptions.reasoningEffort;
        const { generate_data: generated } = await generate(settings, model, 'quiet', messages);
        const payload = createChatRequestData({ ...generated, ...overridePayload,
            stream: false, messages, model, chat_completion_source: source, secret_id: profile['secret-id'], active_connection: true, ...proxy });
        // The formatter may have combined a reasoning override with the required tier catalogue.
        filterNanoGptProfile(payload, generated.model_sampler_metadata);
        const secretType = source === 'openai_responses' ? SECRET_KEYS.OPENAI
            : source === 'vertexai' && payload.vertexai_auth_mode === 'full' ? SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT : SECRET_KEYS[source.toUpperCase()];
        const hasKey = payload.secret_id && (source === 'custom'
            ? secretIdExists(directories, secretType, payload.secret_id) : Boolean(readSecret(directories, secretType, payload.secret_id)));
        if (!payload.reverse_proxy && (payload.secret_id || source !== 'custom') && !hasKey) {
            fail(uiText('Select a saved API key for the active connection.'), 409);
        }
        const requestControls = { responseLength: maxTokens, preserveReasoningBudget: Boolean(rawOptions.preserveReasoningBudget) };
        return source === 'custom' ? { ...payload, request_controls: requestControls } : applyGenerationRequestControls(payload, requestControls);
    }
    const { overrides, profileFieldNames } = resolveProfileRequestOverrides(profile, overridePayload, preset);
    const payload = {
        stream: false, messages, max_tokens: maxTokens, model: modelOverride.trim() || profile.model,
        chat_completion_source: source, secret_id: profile['secret-id'], ...proxy,
        custom_prompt_post_processing: profile['prompt-post-processing'],
        ...(rawOptions.jsonSchema ? { json_schema: rawOptions.jsonSchema } : {}),
        ...(rawOptions.cacheScope ? { cacheScope: rawOptions.cacheScope } : {}),
        service_tier: resolveProfileServiceTier(profile, source, preset), ...overrides, ...overridePayload,
        __connectionProfileRequestFields: profileFieldNames,
    };
    const urlField = { custom: 'custom_url', vertexai: 'vertexai_region', zai: 'zai_endpoint', siliconflow: 'siliconflow_endpoint', minimax: 'minimax_endpoint' }[source];
    if (urlField) payload[urlField] = profile['api-url'];
    const useFormatter = (preset && rawOptions.includePreset !== false) || generationType !== 'quiet';
    const result = createChatRequestData(useFormatter ? await buildChatPresetPayload(active, preset ?? {}, undefined, payload, generate) : payload);
    if (profileFieldNames.includes('reasoning_effort') && getChatReasoningCapabilities({
        source: result.chat_completion_source, model: result.model, metadata: result.model_sampler_metadata,
    }).state === 'no-selector') delete result.reasoning_effort;
    delete result.__connectionProfileRequestFields;
    delete result.modelOverride;
    if (material.temperatureOverride !== undefined) result.temperature = material.temperatureOverride;
    if (result.service_tier === '') delete result.service_tier;
    const secretType = source === 'openai_responses' ? SECRET_KEYS.OPENAI
        : source === 'vertexai' && result.vertexai_auth_mode === 'full' ? SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT : SECRET_KEYS[source.toUpperCase()];
    if (!result.reverse_proxy && (result.secret_id || source !== 'custom') && (!result.secret_id || !readSecret(directories, secretType, result.secret_id))) {
        fail(uiText('Select a saved API key in this connection profile.'), 409);
    }
    if (!useFormatter && result.chat_completion_source === 'nanogpt' && ['flex', 'priority'].includes(result.service_tier) && getTierMetadata) {
        // Quiet requests bypass the formatter. Use the required catalogue before their first filter too.
        const metadata = await getTierMetadata(result);
        if (metadata) result.model_sampler_metadata = metadata;
    }
    return filterNanoGptProfile(result);
}
