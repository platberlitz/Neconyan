// Compares the live Chat Completion settings with the stored preset, so sliders, number
// boxes, tick boxes and prompts count as unsaved changes as well as text boxes.

import { getStringHash } from './macro-primitives.js';
import { reconcilePromptOptions } from './prompt-options.js';

const PROMPT_FIELD_DEFAULTS = Object.freeze({
    role: 'system',
    injection_position: 0,
    injection_depth: 4,
    injection_order: 100,
});

/**
 * Preset values that accounts were given before their start was remembered. Everything else began at the built-in defaults.
 * This describes accounts that already exist, so it does not follow later changes to the starting settings.
 */
const UNRECORDED_START_KEYS = Object.freeze([
    'stream_openai',
    'openai_max_context',
    'openai_max_tokens',
    'max_context_unlocked',
    'prompts',
    'prompt_order',
    'send_if_empty',
    'impersonation_prompt',
    'new_chat_prompt',
    'new_group_chat_prompt',
    'new_example_chat_prompt',
    'continue_nudge_prompt',
    'bias_preset_selected',
    'bias_presets',
    'wi_format',
    'assistant_prefill',
    'assistant_impersonation',
    'use_sysprompt',
    'squash_system_messages',
]);

/** The impersonation prompt new accounts were given in September 2026. It differed from the one in their starting preset. */
const RETIRED_START_IMPERSONATION_PROMPT = '[Write your next reply from the point of view of {{user}}, using the chat history so far as a guideline for the writing style of {{user}}. Write 1 reply only in internet RP style. Don\'t write as {{char}} or system. Don\'t describe actions of {{char}}.]';

const EMPTY_TEXT = '""';

const isObject = value => typeof value === 'object' && value !== null;

/** Writes a value as text, so that values which mean the same give the same text. */
function toComparableText(value) {
    if (Array.isArray(value)) return `[${value.map(toComparableText).join()}]`;
    if (isObject(value)) {
        const entries = Object.keys(value).sort()
            .map(key => [key, toComparableText(value[key])])
            .filter(([, text]) => text !== EMPTY_TEXT);
        return `{${entries.map(([key, text]) => `${JSON.stringify(key)}:${text}`).join()}}`;
    }

    // Text boxes turn Windows line endings into plain ones.
    const text = String(value ?? '').replace(/\r\n?/g, '\n');
    // Some number boxes store their value as text.
    const isNumber = text.trim() !== '' && !Number.isNaN(Number(text));
    return JSON.stringify(isNumber ? String(Number(text)) : text);
}

const isSameValue = (left, right) => toComparableText(left) === toComparableText(right);

function toComparablePrompt(prompt) {
    const tidied = { ...prompt };
    // Loading a preset tidies its option sets, which is not an edit.
    reconcilePromptOptions(tidied);
    // A missing switch or list means the same as an empty one, and a missing setting the same as its default.
    return toComparableText(Object.fromEntries(Object.entries(tidied).filter(([key, value]) =>
        value !== false && !(Array.isArray(value) && value.length === 0) && !isSameValue(value, PROMPT_FIELD_DEFAULTS[key]))));
}

const byIdentifier = prompts => new Map((Array.isArray(prompts) ? prompts : [])
    .filter(prompt => prompt?.identifier)
    .map(prompt => [prompt.identifier, prompt]));

function hasPromptChanges(live, stored, defaultPrompts) {
    const livePrompts = byIdentifier(live);
    const storedPrompts = byIdentifier(stored);
    const builtInPrompts = byIdentifier(defaultPrompts);

    if ([...storedPrompts.keys()].some(id => !livePrompts.has(id))) return true;

    // The app adds built-in prompts a preset lacks. Those only count once they are edited.
    return [...livePrompts].some(([id, prompt]) => {
        const original = storedPrompts.get(id) ?? builtInPrompts.get(id);
        return !original || toComparablePrompt(prompt) !== toComparablePrompt(original);
    });
}

/** Reads each character's prompt order as text. The app drops entries whose prompt no longer exists. */
function readPromptOrders(lists, knownIds) {
    return new Map((Array.isArray(lists) ? lists : [])
        .filter(isObject)
        .map(list => [String(list.character_id), readPromptOrder(list.order, knownIds)]));
}

function readPromptOrder(order, knownIds) {
    return (Array.isArray(order) ? order : [])
        .filter(entry => knownIds.has(entry?.identifier))
        .map(entry => `${entry.identifier}:${Boolean(entry.enabled)}`)
        .join('\n');
}

function hasPromptOrderChanges(live, stored, defaultOrder, knownIds) {
    const storedLists = readPromptOrders(stored, knownIds);
    return [...readPromptOrders(live, knownIds)]
        .some(([id, order]) => order !== (storedLists.get(id) ?? readPromptOrder(defaultOrder, knownIds)));
}

const toComparableBias = entries => toComparableText((Array.isArray(entries) ? entries : [])
    .map(entry => ({ text: entry?.text, value: entry?.value })));

function hasBiasChanges(live, stored, defaultBiasPresets) {
    const liveLists = isObject(live) ? live : {};
    const storedLists = { ...defaultBiasPresets, ...(isObject(stored) ? stored : {}) };
    const names = new Set([...Object.keys(liveLists), ...Object.keys(storedLists)]);
    return [...names].some(name => Object.hasOwn(liveLists, name) !== Object.hasOwn(storedLists, name)
        || toComparableBias(liveLists[name]) !== toComparableBias(storedLists[name]));
}

/**
 * Checks whether the live settings differ from the stored preset.
 * Values the stored preset does not hold count once they differ from the defaults, because they are saved nowhere else.
 *
 * @param {Record<string, any>} live Preset body built from the live settings
 * @param {Record<string, any>} stored Preset body as last saved
 * @param {object} [options] Compare options
 * @param {string[]} [options.ignoredKeys] Preset keys to leave out
 * @param {Record<string, any>} [options.defaults] Default preset body, for values the stored preset does not hold
 * @param {object[]} [options.defaultPrompts] Built-in prompts
 * @param {object[]} [options.defaultPromptOrder] Built-in prompt order
 * @param {Record<string, object[]>} [options.defaultBiasPresets] Built-in logit bias presets
 * @returns {boolean} True when something would be lost by loading another preset
 */
export function hasChatPresetChanges(live, stored, { ignoredKeys = [], defaults = {}, defaultPrompts = [], defaultPromptOrder = [], defaultBiasPresets = {} } = {}) {
    if (!isObject(live) || !isObject(stored)) return false;

    return Object.keys(live).some(key => {
        const saved = stored[key] ?? defaults[key];
        if (ignoredKeys.includes(key) || saved === undefined) return false;

        switch (key) {
            case 'prompts':
                return hasPromptChanges(live.prompts, saved, defaultPrompts);
            case 'prompt_order':
                return hasPromptOrderChanges(live.prompt_order, saved, defaultPromptOrder,
                    new Set(byIdentifier(live.prompts).keys()));
            case 'bias_presets':
                return hasBiasChanges(live.bias_presets, saved, defaultBiasPresets);
            default:
                return !isSameValue(live[key], saved);
        }
    });
}

/** Turns each list into one short number per entry. */
const toHashes = entries => Object.fromEntries([...entries].map(([name, text]) => [name, getStringHash(text)]));

/**
 * Takes a short record of settings that hold no edits. It still tells untouched settings from edited ones
 * after an update changes the stored preset or the built-in defaults.
 *
 * @param {Record<string, any>} live Preset body built from the live settings
 * @param {string[]} [ignoredKeys] Preset keys to leave out
 * @returns {Record<string, any>} One number per value, prompt, prompt order and logit bias list
 */
export function createChatPresetRecord(live, ignoredKeys = []) {
    const prompts = byIdentifier(live.prompts);
    return Object.fromEntries(Object.keys(live).filter(key => !ignoredKeys.includes(key)).map(key => {
        switch (key) {
            case 'prompts':
                return [key, toHashes([...prompts].map(([id, prompt]) => [id, toComparablePrompt(prompt)]))];
            case 'prompt_order':
                return [key, toHashes(readPromptOrders(live.prompt_order, new Set(prompts.keys())))];
            case 'bias_presets':
                return [key, toHashes(Object.entries(live.bias_presets ?? {}).map(([name, entries]) => [name, toComparableBias(entries)]))];
            default:
                return [key, getStringHash(toComparableText(live[key]))];
        }
    }));
}

/**
 * Checks whether the live settings are still the ones a record was taken of.
 * Values the record does not hold are compared with the stored preset instead.
 *
 * @param {Record<string, any>} live Preset body built from the live settings
 * @param {Record<string, any>} record Record from createChatPresetRecord
 * @param {Record<string, any>} stored Preset body as last saved
 * @param {Parameters<typeof hasChatPresetChanges>[2]} [options] Compare options
 * @returns {boolean} True when nothing was edited since the record was taken
 */
export function matchesChatPresetRecord(live, record, stored, options = {}) {
    const { ignoredKeys = [], defaultPrompts = [], defaultPromptOrder = [], defaultBiasPresets = {} } = options;
    if (!isObject(live) || !isObject(record)) return false;

    // The app may add built-in entries later. Those only count once they are edited.
    const isSameList = (current, recorded, builtIn) => Object.keys(recorded).every(name => Object.hasOwn(current, name))
        && Object.entries(current).every(([name, hash]) => hash === (recorded[name] ?? builtIn(name)));
    const builtInPrompts = byIdentifier(defaultPrompts);
    const knownIds = new Set(byIdentifier(live.prompts).keys());
    const builtIn = {
        prompts: id => builtInPrompts.has(id) && getStringHash(toComparablePrompt(builtInPrompts.get(id))),
        prompt_order: () => getStringHash(readPromptOrder(defaultPromptOrder, knownIds)),
        bias_presets: name => Object.hasOwn(defaultBiasPresets, name) && getStringHash(toComparableBias(defaultBiasPresets[name])),
    };

    const current = createChatPresetRecord(live, ignoredKeys);
    return Object.entries(record).every(([key, value]) => !Object.hasOwn(current, key)
        || (isObject(value) ? isSameList(current[key], value, builtIn[key]) : value === current[key]))
        && !hasChatPresetChanges(live, stored, { ...options, ignoredKeys: [...ignoredKeys, ...Object.keys(record)] });
}

/**
 * Works out how an account without a remembered start began, if it never loaded its selected preset.
 * Loading a preset always copies its extension data, so missing extension data shows that it was never loaded.
 * The first starting preset had no such data. There the retired impersonation prompt shows it instead, because loading replaces it.
 *
 * @param {Record<string, any>} live Preset body built from the live settings
 * @param {Record<string, any>} stored Preset body as last saved
 * @param {Record<string, any>} defaults Default preset body
 * @returns {Record<string, any>|null} Starting preset body, or null when the preset may have been loaded
 */
export function getUnrecordedPresetStart(live, stored, defaults) {
    const hasExtensionData = body => isObject(body?.extensions) && Object.keys(body.extensions).length > 0;
    if (hasExtensionData(live)) return null;
    if (!hasExtensionData(stored)) {
        const isFirstStart = isSameValue(live?.impersonation_prompt, RETIRED_START_IMPERSONATION_PROMPT)
            && isSameValue(stored?.impersonation_prompt, defaults.impersonation_prompt);
        return isFirstStart ? { ...stored, impersonation_prompt: live.impersonation_prompt } : null;
    }

    const start = { ...stored };
    for (const [key, value] of Object.entries(defaults)) {
        if (value !== undefined && !UNRECORDED_START_KEYS.includes(key)) start[key] = value;
    }
    return start;
}
