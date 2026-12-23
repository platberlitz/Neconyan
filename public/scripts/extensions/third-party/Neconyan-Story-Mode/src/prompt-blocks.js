/**
 * Prompt blocks: the editable instructions behind every Studio request.
 *
 * A `StoryPromptConfig` holds three things, all plain text:
 *   - `templates`: the Studio's own request wording (prewriter briefs, questions, directions,
 *     summaries). Only templates that differ from the defaults are stored.
 *   - `roleOverrides`: per role, a system instruction that replaces the role's default.
 *   - `customBlocks`: up to 24 writer-made blocks injected as page prompts before a Continue, or
 *     appended to a role's side requests.
 *
 * The global default lives in Story Mode's settings and a chat can carry its own copy in
 * `chat_metadata.story_mode.promptConfig`. Nothing here evaluates text as code: blocks imported
 * from Errata's script format arrive switched off, as read-only text.
 */
import * as api from './api.js';
import { button, h } from './dom.js';

export const TEMPLATE_IDS = Object.freeze([
    'continue',
    'sceneSetting',
    'suggestDirections',
    'prewriterShort',
    'prewriterNormal',
    'prewriterExtensive',
    'clarifyQuestions',
    'refinePassage',
    'summarizeChapter',
    'castFill',
    'castSuggest',
    'ideaQuestions',
    'ideaAlternatives',
    'ideaWhatIf',
    'ideaDevelop',
    'ideaFoundation',
]);

export const TEMPLATE_LABELS = Object.freeze({
    continue: 'Write from a direction',
    sceneSetting: 'Scene setting',
    suggestDirections: 'Suggest directions',
    prewriterShort: 'Brief: short',
    prewriterNormal: 'Brief: normal',
    prewriterExtensive: 'Brief: extensive',
    clarifyQuestions: 'Clarifying questions',
    refinePassage: 'Refine a passage',
    summarizeChapter: 'Summarise a chapter',
    castFill: 'Cast: fill in for me',
    castSuggest: 'Cast: suggest someone new',
    ideaQuestions: 'Ideas: ask me questions',
    ideaAlternatives: 'Ideas: what could happen next',
    ideaWhatIf: 'Ideas: what if',
    ideaDevelop: 'Ideas: develop an idea',
    ideaFoundation: 'Ideas: story foundations',
});

export const PROMPT_ROLES = Object.freeze(['continuation', 'prewriter', 'selection', 'librarian', 'workshop']);
export const PROMPT_ROLE_LABELS = Object.freeze({
    continuation: 'Prose Continuation',
    prewriter: 'Prewriter',
    selection: 'Selection Tools',
    librarian: 'Librarian',
    workshop: 'Workshop',
});
export const BLOCK_POSITIONS = Object.freeze(['in_chat', 'before_chat']);
export const BLOCK_MSG_ROLES = Object.freeze(['system', 'user', 'assistant']);
export const BLOCK_CONDITIONS = Object.freeze(['always', 'has_direction', 'has_brief', 'has_summaries', 'has_beats', 'guided']);
export const CONDITION_LABELS = Object.freeze({
    always: 'Always',
    has_direction: 'With a direction',
    has_brief: 'With a brief',
    has_summaries: 'With summaries',
    has_beats: 'With scene beats',
    guided: 'In Guided Mode',
});

export const MAX_CUSTOM_BLOCKS = 24;
export const MAX_PROMPT_CONFIG_BYTES = 16 * 1024;
export const MAX_TEMPLATE_CHARS = 4000;
export const MAX_BLOCK_CHARS = 4000;
export const MAX_ROLE_OVERRIDE_CHARS = 2000;
export const MAX_BLOCK_DEPTH = 100;
/** Page prompt keys for custom blocks; the id follows. */
export const BLOCK_KEY_PREFIX = 'page_sbstory_blk_';

/** Host extension prompt positions: in the prompt before chat history, or at a depth in the chat. */
const POSITION_IN_PROMPT = 0;
const POSITION_IN_CHAT = 1;
const MSG_ROLE_INDEX = Object.freeze({ system: 0, user: 1, assistant: 2 });
const BLOCK_ID = /^[A-Za-z0-9_-]{1,40}$/u;
const SCRIPT_KINDS = /^(?:js|javascript|script|code|function)$/iu;

export const DEFAULT_TEMPLATES = Object.freeze({
    continue: 'Continue the story from where it stops. Steer the next passage by this direction:\n{{direction}}',
    sceneSetting: 'Current scene: {{scene}}',
    suggestDirections: [
        'Read the story so far and suggest {{count}} clearly different ways the next passage could go.',
        'Reply with a JSON array and nothing else. Each item has "pacing" (one of "slow", "steady", "fast"), "title" (two to five words), "description" (one sentence for the writer) and "instruction" (one or two sentences telling the writer what happens next).',
        '',
        'Writer\'s note: {{direction}}',
        '',
        'Story so far:',
        '{{story}}',
    ].join('\n'),
    prewriterShort: [
        'Plan the next passage of this story in two or three sentences: what happens, who acts and the mood.',
        '{{answers}}',
        'Writer\'s direction: {{direction}}',
        '',
        'Story so far:',
        '{{story}}',
    ].join('\n'),
    prewriterNormal: [
        'Write a brief for the next passage: the goal of the scene, the key events in order, what each character wants and the tone. Keep each point to a short paragraph.',
        '{{answers}}',
        'Writer\'s direction: {{direction}}',
        '',
        'Story so far:',
        '{{story}}',
    ].join('\n'),
    prewriterExtensive: [
        'Write a detailed brief for the next passage: the setting, the characters present and what each wants, the events in order, notes on dialogue and voice, sensory details worth using and the closing image.',
        '{{answers}}',
        'Writer\'s direction: {{direction}}',
        '',
        'Story so far:',
        '{{story}}',
    ].join('\n'),
    clarifyQuestions: [
        'Before planning the next passage, ask the writer {{count}} short questions whose answers would change it the most.',
        'Reply with a JSON array and nothing else. Each item has "question" and "suggestions" (two or three short possible answers).',
        '',
        'Writer\'s direction: {{direction}}',
        '',
        'Story so far:',
        '{{story}}',
    ].join('\n'),
    refinePassage: 'Rewrite the passage below to follow this note, keeping its events, voice and tense: {{direction}}\n\n{{passage}}',
    summarizeChapter: [
        'Summarise this part of the story in at most {{words}} words. Keep names, places, decisions, open threads and how each character feels at the end. Write plain prose in the past tense.',
        '',
        'Title: {{title}}',
        '',
        '{{passages}}',
    ].join('\n'),
    castFill: [
        'Help a writer fill in one person in their story. Write only the parts listed here: {{fields}}.',
        'Reply with a JSON object and nothing else. Use the listed parts as its keys. Each value is one to three plain sentences that fit the story and what is already known.',
        '',
        'Already known about this person:',
        '{{person}}',
        '',
        '{{cast}}',
        '',
        'Story so far:',
        '{{story}}',
    ].join('\n'),
    castSuggest: [
        'Suggest {{count}} clearly different new people this story could use next. Each one gives the story something the people already in it don\'t.',
        'Reply with a JSON array and nothing else. Each item has "name", "role" (one sentence on who they are in this story), "personality" (one sentence) and "wants" (one sentence).',
        '',
        '{{cast}}',
        '',
        'Story so far:',
        '{{story}}',
    ].join('\n'),
    ideaQuestions: [
        'Ask the writer {{count}} short questions about this story whose answers would give them something new to write about.',
        'Reply with a JSON array and nothing else. Each item has "question" and "suggestions" (two or three short possible answers).',
        '',
        '{{cast}}',
        '',
        '{{outline}}',
        '',
        '{{ideas}}',
        '',
        '{{discarded}}',
        '',
        '{{story}}',
    ].join('\n'),
    ideaAlternatives: [
        'Suggest {{count}} clearly different things that could happen in this story from here. Make them pull in different directions.',
        'Reply with a JSON array and nothing else. Each item has "title" (two to seven words) and "text" (two or three sentences on what happens and what it leads to).',
        '',
        '{{cast}}',
        '',
        '{{outline}}',
        '',
        '{{ideas}}',
        '',
        '{{discarded}}',
        '',
        '{{story}}',
    ].join('\n'),
    ideaWhatIf: [
        'The writer is wondering: what if {{premise}}',
        'Work it through in three short paragraphs: what would change, who it touches and how, and what it sets up for later. Write to the writer in plain prose, as notes rather than story text.',
        '',
        '{{cast}}',
        '',
        '{{outline}}',
        '',
        '{{ideas}}',
        '',
        '{{discarded}}',
        '',
        '{{story}}',
    ].join('\n'),
    ideaDevelop: [
        'Develop the writer\'s idea below into a fuller version they could plan from: what happens, who wants what, what stands in the way and where it could lead. Keep what the idea already says. Write plain prose in at most four short paragraphs, as notes rather than story text.',
        '',
        '{{idea}}',
        '',
        '{{cast}}',
        '',
        '{{outline}}',
        '',
        '{{ideas}}',
        '',
        '{{discarded}}',
        '',
        '{{story}}',
    ].join('\n'),
    ideaFoundation: [
        'Help a writer plan one part of their story before they write it: {{topic}}.',
        '{{task}}',
        '',
        '{{notes}}',
        '',
        '{{cast}}',
        '',
        '{{ideas}}',
        '',
        '{{discarded}}',
        '',
        '{{story}}',
    ].join('\n'),
});

/** The system instruction each role's side requests start from, unless the writer overrides it. */
export const DEFAULT_ROLE_SYSTEM = Object.freeze({
    continuation: '',
    prewriter: 'You are a story planner working with a writer. You plan the next passage; the writer writes the prose.',
    selection: 'You are a careful line editor. You return only the rewritten passage.',
    librarian: 'You are a faithful story archivist. You summarise what happened and invent nothing.',
    workshop: '',
});

// ---------------------------------------------------------------- normalising

function isPlain(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value, max) {
    return typeof value === 'string' ? value.replace(/\r\n?/gu, '\n').slice(0, max) : '';
}

function clampInt(value, min, max, fallback) {
    if (value === null || value === undefined || value === '') return fallback;
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, Math.round(number)));
}

/** A fresh block id. */
export function newBlockId(taken = new Set()) {
    for (let attempt = 0; attempt < 50; attempt++) {
        const id = `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.slice(0, 40);
        if (!taken.has(id)) return id;
    }
    let index = taken.size + 1;
    while (taken.has(`block-${index}`)) index++;
    return `block-${index}`;
}

/** One custom block with every field in range. */
export function normalizeBlock(raw, index = 0) {
    const source = isPlain(raw) ? raw : {};
    const roles = (Array.isArray(source.roles) ? source.roles : [source.roles])
        .filter((role, at, list) => PROMPT_ROLES.includes(role) && list.indexOf(role) === at);
    const readOnly = source.readOnly === true;
    const block = {
        id: typeof source.id === 'string' && BLOCK_ID.test(source.id) ? source.id : `block-${index + 1}`,
        name: text(source.name, 80).trim() || 'Untitled block',
        roles: roles.length > 0 ? roles : ['continuation'],
        enabled: readOnly ? false : source.enabled !== false,
        order: clampInt(source.order, 0, 10000, index),
        position: BLOCK_POSITIONS.includes(source.position) ? source.position : 'in_chat',
        depth: clampInt(source.depth, 0, MAX_BLOCK_DEPTH, 1),
        msgRole: BLOCK_MSG_ROLES.includes(source.msgRole) ? source.msgRole : 'system',
        when: BLOCK_CONDITIONS.includes(source.when) ? source.when : 'always',
        content: text(source.content, MAX_BLOCK_CHARS),
    };
    if (readOnly) {
        block.readOnly = true;
        const note = text(source.note, 200).trim();
        if (note) block.note = note;
    }
    return block;
}

/** Blocks in order, unique ids, at most 24; `order` is renumbered from 0. */
export function normalizeBlocks(raw) {
    const taken = new Set();
    const blocks = (Array.isArray(raw) ? raw : [])
        .slice(0, MAX_CUSTOM_BLOCKS * 2)
        .map((item, index) => ({ block: normalizeBlock(item, index), index }))
        .sort((a, b) => a.block.order - b.block.order || a.index - b.index)
        .map(({ block }) => {
            if (taken.has(block.id)) block.id = newBlockId(taken);
            taken.add(block.id);
            return block;
        })
        .slice(0, MAX_CUSTOM_BLOCKS);
    blocks.forEach((block, index) => {
        block.order = index;
    });
    return blocks;
}

export function promptConfigBytes(config) {
    return new TextEncoder().encode(JSON.stringify(config ?? {})).length;
}

/**
 * A `StoryPromptConfig` with every field in range and under 16 KiB. Templates equal to the default
 * are not stored. When the whole still runs over, the last blocks go first, then template overrides.
 */
export function normalizePromptConfig(raw) {
    const source = isPlain(raw) ? raw : {};
    const templates = {};
    for (const id of TEMPLATE_IDS) {
        const value = text(source.templates?.[id], MAX_TEMPLATE_CHARS);
        if (value.trim() && value !== DEFAULT_TEMPLATES[id]) templates[id] = value;
    }
    const roleOverrides = {};
    for (const role of PROMPT_ROLES) {
        const system = text(source.roleOverrides?.[role]?.system, MAX_ROLE_OVERRIDE_CHARS).trim();
        if (system) roleOverrides[role] = { system };
    }
    const config = { templates, roleOverrides, customBlocks: normalizeBlocks(source.customBlocks) };
    while (promptConfigBytes(config) > MAX_PROMPT_CONFIG_BYTES && config.customBlocks.length > 0) {
        config.customBlocks.pop();
    }
    for (const id of [...TEMPLATE_IDS].reverse()) {
        if (promptConfigBytes(config) <= MAX_PROMPT_CONFIG_BYTES) break;
        delete config.templates[id];
    }
    return config;
}

/** Why a config cannot be saved as it stands, or '' when it fits. */
export function promptConfigProblem(raw) {
    const blocks = Array.isArray(raw?.customBlocks) ? raw.customBlocks.length : 0;
    if (blocks > MAX_CUSTOM_BLOCKS) return `Keep to ${MAX_CUSTOM_BLOCKS} prompt blocks or fewer.`;
    if (promptConfigBytes(raw) > MAX_PROMPT_CONFIG_BYTES) return 'The prompt blocks are over 16 KiB. Shorten or remove a block first.';
    return '';
}

export function isDefaultPromptConfig(config) {
    const value = normalizePromptConfig(config);
    return Object.keys(value.templates).length === 0 && Object.keys(value.roleOverrides).length === 0 && value.customBlocks.length === 0;
}

// ---------------------------------------------------------------- where the config lives

export function globalPromptConfig() {
    return normalizePromptConfig(api.getSettings()?.promptConfig);
}

/** This chat's own config, or null when it follows the global default. */
export function chatPromptConfig() {
    const raw = api.hasChat?.() === false ? null : api.getStudioMeta?.('promptConfig');
    return isPlain(raw) ? normalizePromptConfig(raw) : null;
}

/** The config requests use: the chat's own when it has one, else the global default. */
export function activePromptConfig() {
    return chatPromptConfig() ?? globalPromptConfig();
}

/** Saves `config` for `scope` ('global' or 'chat'). Throws with a message the writer can act on. */
export async function savePromptConfig(config, scope = 'global') {
    const problem = promptConfigProblem(config);
    if (problem) throw new Error(problem);
    const value = normalizePromptConfig(config);
    if (scope === 'chat') {
        await api.setStudioMeta({ promptConfig: value });
    } else {
        api.updateSettings({ promptConfig: isDefaultPromptConfig(value) ? null : value });
    }
    return value;
}

/** The chat goes back to the global default. */
export async function clearChatPromptConfig() {
    await api.setStudioMeta({ promptConfig: null });
}

// ---------------------------------------------------------------- templates and macros

const VARIABLE = /\{\{\s*([A-Za-z]+)\s*\}\}/gu;

export function templateText(id, config = activePromptConfig()) {
    return config?.templates?.[id] ?? DEFAULT_TEMPLATES[id] ?? '';
}

function restoreValues(value, values) {
    return value.replace(/\u0000(\d+)\u0000/gu, (match, index) => values[Number(index)] ?? '');
}

/**
 * Fills the Studio's own variables (`{{story}}`, `{{direction}}` and the rest). A line whose
 * variable is empty is left out, so an unused 'Writer's direction:' line never reaches the model.
 * Host macros such as `{{char}}` stay for `resolveMacros`. Given a `values` array, filled values
 * stay out of the text as numbered markers, so a macro written inside the story is never expanded.
 */
export function fillTemplate(template, vars = {}, values = null) {
    const kept = values ?? [];
    const lines = String(template ?? '').split('\n').flatMap((line) => {
        let empty = false;
        const filled = line.replace(VARIABLE, (match, name) => {
            if (!Object.hasOwn(vars, name)) return match;
            const value = String(vars[name] ?? '').trim();
            if (!value) {
                empty = true;
                return '';
            }
            kept.push(value);
            return `\u0000${kept.length - 1}\u0000`;
        });
        return empty ? [] : [filled];
    });
    const joined = lines.join('\n').replace(/\n{3,}/gu, '\n\n').trim();
    return values ? joined : restoreValues(joined, kept);
}

/** Resolves host macros with the host's own `substituteParams`; text stays as it is without one. */
export function resolveMacros(value) {
    const source = String(value ?? '');
    const substitute = api.ctx?.()?.substituteParams;
    if (typeof substitute !== 'function' || !source.includes('{{')) return source;
    try {
        const resolved = substitute(source);
        return typeof resolved === 'string' ? resolved : source;
    } catch {
        return source;
    }
}

/** A template with Studio variables filled, then host macros resolved. */
export function renderTemplate(id, vars = {}, config = activePromptConfig()) {
    const values = [];
    const filled = fillTemplate(templateText(id, config), vars, values);
    return restoreValues(resolveMacros(filled), values).trim();
}

/** Page prompts refuse unresolved macros, so anything the host did not know is dropped. */
export function stripUnresolved(value) {
    return String(value ?? '').replace(/\{\{[^{}]*\}\}/gu, '').replace(/\n{3,}/gu, '\n\n').trim();
}

/** The end of the visible story, for side requests that read it. Compacted passages stay out. */
export function storyExcerpt(maxChars = 6000, { before = null } = {}) {
    const chat = api.ctx?.()?.chat;
    if (!Array.isArray(chat)) return '';
    const end = Number.isInteger(before) ? Math.max(0, Math.min(before, chat.length)) : chat.length;
    const parts = [];
    let size = 0;
    for (let index = end - 1; index >= 0 && size < maxChars; index--) {
        const message = chat[index];
        if (!message || message.is_system) continue;
        const value = String(message.mes ?? '').trim();
        if (!value) continue;
        parts.unshift(value);
        size += value.length + 2;
    }
    const joined = parts.join('\n\n');
    return joined.length > maxChars ? joined.slice(joined.length - maxChars).replace(/^\S*\s/u, '') : joined;
}

const ARRAY_KEYS = Object.freeze(['directions', 'questions', 'cards', 'items', 'suggestions', 'options', 'results']);

function arrayFrom(value) {
    if (Array.isArray(value)) return value;
    if (!isPlain(value)) return null;
    for (const key of ARRAY_KEYS) {
        if (Array.isArray(value[key])) return value[key];
    }
    return null;
}

function tryJson(value) {
    try {
        return arrayFrom(JSON.parse(value));
    } catch {
        return null;
    }
}

/**
 * Reads a JSON array out of a model reply that may wrap it in reasoning, a code fence, an
 * object or a sentence of chatter. Returns null when nothing usable is there.
 */
export function parseJsonArray(reply) {
    let value = String(reply ?? '')
        .replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/giu, '')
        .replace(/[\u201C\u201D]/gu, '"')
        .replace(/[\u2018\u2019]/gu, '\'')
        .trim();
    const fence = value.match(/```(?:json|JSON)?\s*([\s\S]*?)```/u);
    if (fence) value = fence[1].trim();
    const direct = tryJson(value);
    if (direct) return direct;
    const start = value.indexOf('[');
    const end = value.lastIndexOf(']');
    if (start >= 0 && end > start) {
        const slice = value.slice(start, end + 1);
        const found = tryJson(slice) ?? tryJson(slice.replace(/,\s*([\]}])/gu, '$1'));
        if (found) return found;
    }
    const objectStart = value.indexOf('{');
    const objectEnd = value.lastIndexOf('}');
    if (objectStart >= 0 && objectEnd > objectStart) {
        return tryJson(value.slice(objectStart, objectEnd + 1).replace(/,\s*([\]}])/gu, '$1'));
    }
    return null;
}

// ---------------------------------------------------------------- blocks in requests

const CONDITIONS = Object.freeze({
    always: () => true,
    has_direction: (state) => Boolean(state.hasDirection),
    has_brief: (state) => Boolean(state.hasBrief),
    has_summaries: (state) => Boolean(state.hasSummaries),
    has_beats: (state) => Boolean(state.hasBeats),
    guided: (state) => Boolean(state.guided),
});

export function blockApplies(block, role, state = {}) {
    if (!block?.enabled || block.readOnly || !block.roles?.includes(role)) return false;
    return (CONDITIONS[block.when] ?? CONDITIONS.always)(state);
}

/** The `setExtensionPrompt` arguments for one block. */
export function blockPrompt(block, value, order = 0) {
    const beforeChat = block.position === 'before_chat';
    return {
        key: `${BLOCK_KEY_PREFIX}${String(order).padStart(2, '0')}_${block.id}`,
        value,
        position: beforeChat ? POSITION_IN_PROMPT : POSITION_IN_CHAT,
        depth: beforeChat ? 0 : block.depth,
        scan: false,
        role: MSG_ROLE_INDEX[block.msgRole] ?? 0,
    };
}

/** The page prompts a request for `role` gets from `config`, in block order. */
export function promptsFor(role, state = {}, rawConfig = activePromptConfig()) {
    const prompts = [];
    const config = normalizePromptConfig(rawConfig);
    const override = config.roleOverrides?.[role]?.system;
    if (override && role === 'continuation') {
        const value = stripUnresolved(resolveMacros(override));
        if (value) prompts.push({ key: `${BLOCK_KEY_PREFIX}role_${role}`, value, position: POSITION_IN_PROMPT, depth: 0, scan: false, role: 0 });
    }
    for (const [order, block] of config.customBlocks.entries()) {
        if (!blockApplies(block, role, state)) continue;
        const value = stripUnresolved(resolveMacros(block.content));
        if (value) prompts.push(blockPrompt(block, value, order));
    }
    return prompts;
}

let injectedKeys = new Set();

/** Sets this request's page prompts and clears the ones a block no longer contributes. */
export function applyPromptBlocks(state = {}, config = activePromptConfig()) {
    const context = api.ctx?.();
    if (typeof context?.setExtensionPrompt !== 'function') return [];
    const prompts = promptsFor(state.role ?? 'continuation', state, config);
    const keys = new Set(prompts.map((prompt) => prompt.key));
    for (const key of injectedKeys) {
        if (!keys.has(key)) context.setExtensionPrompt(key, '', POSITION_IN_CHAT, 0);
    }
    for (const prompt of prompts) {
        context.setExtensionPrompt(prompt.key, prompt.value, prompt.position, prompt.depth, prompt.scan, prompt.role);
    }
    injectedKeys = keys;
    return prompts;
}

export function clearPromptBlocks() {
    const context = api.ctx?.();
    for (const key of injectedKeys) context?.setExtensionPrompt?.(key, '', POSITION_IN_CHAT, 0);
    injectedKeys = new Set();
}

/**
 * The system prompt of a side request for `role`: the writer's override or the role default,
 * then every matching block for that role in order.
 */
export function systemPromptFor(role, state = {}, config = activePromptConfig(), defaultSystem = DEFAULT_ROLE_SYSTEM[role]) {
    const base = config?.roleOverrides?.[role]?.system || defaultSystem || '';
    const parts = [resolveMacros(base)];
    for (const block of config?.customBlocks ?? []) {
        if (blockApplies(block, role, state)) parts.push(resolveMacros(block.content));
    }
    return parts.map((part) => part.trim()).filter(Boolean).join('\n\n');
}

/** What this chat offers the `when` conditions right now. */
export function requestState(info = {}) {
    const brief = api.getStudioMeta?.('prewriter')?.activeBrief;
    const summaries = api.getStudioMeta?.('summaries');
    let beats = [];
    try {
        beats = api.getStoryMeta?.()?.beats ?? [];
    } catch {
        beats = [];
    }
    return {
        role: info.role === 'beats' ? 'continuation' : (info.role ?? 'continuation'),
        hasDirection: Boolean(String(info.direction ?? '').trim()),
        hasBrief: typeof brief === 'string' && brief.trim().length > 0,
        hasSummaries: Array.isArray(summaries) && summaries.length > 0,
        hasBeats: Array.isArray(beats) && beats.length > 0,
        guided: Boolean(info.guided),
    };
}

let stopPreparer = null;

/** Refreshes the blocks before each Continue. Safe to call more than once. */
export function install() {
    if (stopPreparer) return stopPreparer;
    const stop = api.addRequestPreparer?.((info) => {
        applyPromptBlocks(requestState(info));
    }) ?? (() => {});
    stopPreparer = () => {
        stop();
        clearPromptBlocks();
        stopPreparer = null;
    };
    return stopPreparer;
}

// ---------------------------------------------------------------- Errata import

function parseImport(raw) {
    if (typeof raw !== 'string') return raw;
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

function importedPosition(value) {
    const position = String(value ?? '').toLowerCase();
    return ['before_chat', 'before', 'top', '0'].includes(position) ? 'before_chat' : 'in_chat';
}

const IMPORTED_ROLE_NAMES = Object.freeze({ continue: 'continuation', writer: 'continuation', prose: 'continuation' });

function importedRoles(item) {
    const raw = Array.isArray(item.roles) ? item.roles : [item.target ?? item.scope].filter(Boolean);
    return raw
        .map((role) => String(role).toLowerCase())
        .map((role) => IMPORTED_ROLE_NAMES[role] ?? role)
        .filter((role) => PROMPT_ROLES.includes(role));
}

/**
 * Reads blocks exported from Errata (a JSON array, or an object with `blocks`, `prompts` or
 * `customBlocks`). Script blocks become switched-off read-only text and are never run. Returns
 * the merged list plus how many came in, how many were scripts and how many did not fit.
 */
export function importErrataBlocks(raw, existing = []) {
    const parsed = parseImport(raw);
    const items = Array.isArray(parsed) ? parsed : (parsed?.blocks ?? parsed?.prompts ?? parsed?.customBlocks ?? parsed?.entries ?? null);
    const blocks = normalizeBlocks(existing);
    if (!Array.isArray(items)) return { blocks, imported: 0, scripts: 0, skipped: 0, error: 'That file has no prompt blocks Meownuscript can read.' };
    const taken = new Set(blocks.map((block) => block.id));
    let imported = 0;
    let scripts = 0;
    let skipped = 0;
    for (const item of items) {
        if (!isPlain(item)) continue;
        if (blocks.length >= MAX_CUSTOM_BLOCKS) {
            skipped++;
            continue;
        }
        const name = String(item.name ?? item.title ?? item.label ?? '').trim();
        const code = item.script ?? item.code ?? (SCRIPT_KINDS.test(String(item.type ?? item.kind ?? '')) ? item.content ?? item.text : null);
        if (typeof code === 'string') {
            const id = newBlockId(taken);
            taken.add(id);
            blocks.push(normalizeBlock({
                id,
                name: `${name || 'Errata script'} (script)`,
                roles: importedRoles(item),
                content: code,
                readOnly: true,
                note: 'Imported from Errata as text. Scripts never run in Meownuscript.',
            }, blocks.length));
            scripts++;
            imported++;
            continue;
        }
        const content = item.content ?? item.text ?? item.prompt ?? '';
        if (typeof content !== 'string' || !content.trim()) continue;
        const id = newBlockId(taken);
        taken.add(id);
        blocks.push(normalizeBlock({
            id,
            name: name || 'Errata block',
            roles: importedRoles(item),
            enabled: item.enabled !== false && item.disabled !== true,
            position: importedPosition(item.position ?? item.placement),
            depth: item.depth,
            msgRole: [item.msgRole, item.messageRole, item.role].find((role) => BLOCK_MSG_ROLES.includes(role)),
            when: item.when,
            content,
        }, blocks.length));
        imported++;
    }
    blocks.forEach((block, index) => {
        block.order = index;
    });
    return { blocks, imported, scripts, skipped, error: '' };
}

// ---------------------------------------------------------------- the panel

/** Sample values for previews, so a template shows how it reads with real text in it. */
export const PREVIEW_VARS = Object.freeze({
    story: 'The lantern guttered as Mara reached the bottom of the stairs.',
    direction: 'Mara finds the letter her brother hid.',
    answers: 'Answers from the writer:\n- The letter is a warning.',
    count: '3',
    scene: 'The cellar under the inn, just before dawn.',
    passage: 'She opened the door.',
    words: '250',
    title: 'Chapter 4',
    passages: 'The lantern guttered as Mara reached the bottom of the stairs.',
    brief: 'Mara reads the letter and decides to leave before the others wake.',
    fields: 'looks, wants',
    person: 'Name: Mara\nRole in the story: The innkeeper\'s daughter',
    cast: 'People already in the story:\nName: Tobias\nRole in the story: Mara\'s missing brother',
});

function fieldLabel(caption, control, className = '') {
    const label = h('label', `sbstory-prompt-field ${className}`.trim());
    label.append(h('span', 'sbstory-prompt-field-label', caption), control);
    return label;
}

function selectNode(className, options, value, attrs = {}) {
    const node = h('select', `sbstory-select ${className}`.trim(), '', { 'data-i18n-ignore': '', ...attrs });
    for (const [optionValue, caption] of options) {
        const option = h('option', '', caption, { value: optionValue });
        option.selected = optionValue === value;
        node.append(option);
    }
    return node;
}

function previewNode(value) {
    return h('pre', 'sbstory-prompt-preview', value || 'Nothing is sent for this right now.', { 'data-i18n-ignore': '', tabindex: '0' });
}

function moved(list, from, to) {
    const [item] = list.splice(from, 1);
    list.splice(to, 0, item);
}

/**
 * Prompt Blocks: templates, role instructions and custom blocks, for all chats or for this chat.
 * `hooks.toast(kind, message)` overrides the Studio toast; `hooks.onChange(config, scope)` runs
 * after each save. Returns a cleanup function.
 */
export function renderPromptBlocksPanel(container, hooks = {}) {
    if (!container) return () => {};
    const notify = typeof hooks.toast === 'function' ? hooks.toast : (kind, message) => api.toast?.(kind, message);
    let scope = chatPromptConfig() ? 'chat' : 'global';
    let config = activePromptConfig();
    let templateId = TEMPLATE_IDS[0];
    let openBlock = '';
    let disposed = false;
    const root = h('div', 'sbstory-prompts', '', { 'data-sbstory-prompts': '' });
    container.replaceChildren(root);

    const commit = async (next, message = '') => {
        const problem = promptConfigProblem(next);
        if (problem) {
            notify('warning', problem);
            render();
            return false;
        }
        try {
            config = await savePromptConfig(next, scope);
            hooks.onChange?.(config, scope);
            if (message) notify('success', message);
        } catch (error) {
            notify('error', error?.message || 'The prompt blocks could not be saved.');
        }
        render();
        return true;
    };

    const editBlocks = (change) => {
        const blocks = config.customBlocks.map((block) => ({ ...block }));
        change(blocks);
        blocks.forEach((block, index) => {
            block.order = index;
        });
        return commit({ ...config, customBlocks: blocks });
    };

    function scopeBar() {
        const bar = h('div', 'sbstory-prompts-scope', '', { role: 'group', 'aria-label': 'Where these prompt blocks apply' });
        const hasChat = api.hasChat?.() !== false;
        const own = chatPromptConfig();
        const pick = async (next) => {
            if (next === scope) return;
            scope = next;
            if (next === 'chat') {
                config = own ?? globalPromptConfig();
                if (!own) {
                    await commit(config, 'This chat now has its own prompt blocks.');
                    return;
                }
            } else {
                config = globalPromptConfig();
            }
            render();
        };
        bar.append(
            button('All chats', { className: 'sbstory-prompts-scope-btn', pressed: scope === 'global', onClick: () => void pick('global') }),
            button('This chat', { className: 'sbstory-prompts-scope-btn', pressed: scope === 'chat', disabled: !hasChat, onClick: () => void pick('chat') }),
        );
        if (scope === 'chat') {
            bar.append(button('Use the default', {
                title: 'Drop this chat\'s own prompt blocks and follow the default for all chats',
                className: 'sbstory-prompts-follow',
                onClick: async () => {
                    try {
                        await clearChatPromptConfig();
                        scope = 'global';
                        config = globalPromptConfig();
                        hooks.onChange?.(config, scope);
                        notify('success', 'This chat follows the default prompt blocks again.');
                    } catch (error) {
                        notify('error', error?.message || 'The prompt blocks could not be saved.');
                    }
                    render();
                },
            }));
        }
        let note = 'Changes here apply to every chat without its own prompt blocks.';
        if (scope === 'chat') note = 'Changes here apply to this chat only.';
        else if (own) note = 'This chat has its own prompt blocks, so changes here apply to other chats.';
        bar.append(h('p', 'sbstory-prompts-note', note));
        return bar;
    }

    function templatesSection() {
        const section = h('section', 'sbstory-prompts-section');
        section.append(h('h4', 'sbstory-prompts-title', 'Request templates'));
        const picker = selectNode('sbstory-prompts-template-pick', TEMPLATE_IDS.map((id) => [id, TEMPLATE_LABELS[id]]), templateId, { 'aria-label': 'Template' });
        const area = h('textarea', 'text_pole sbstory-prompts-template', '', {
            rows: '7',
            maxlength: String(MAX_TEMPLATE_CHARS),
            'aria-label': `${TEMPLATE_LABELS[templateId]} template`,
            'data-i18n-ignore': '',
        });
        area.value = templateText(templateId, config);
        const preview = h('div', 'sbstory-prompts-preview-slot');
        picker.addEventListener('change', () => {
            templateId = picker.value;
            render();
        });
        area.addEventListener('change', () => {
            void commit({ ...config, templates: { ...config.templates, [templateId]: area.value } });
        });
        const actions = h('div', 'sbstory-prompts-actions');
        actions.append(
            button('Preview', {
                title: 'Show this template with sample text and macros filled in',
                className: 'sbstory-prompts-preview-btn',
                onClick: () => preview.replaceChildren(previewNode(renderTemplate(templateId, PREVIEW_VARS, { ...config, templates: { ...config.templates, [templateId]: area.value } }))),
            }),
            button('Reset template', {
                title: 'Go back to the built-in wording',
                className: 'sbstory-prompts-reset-template',
                disabled: !config.templates[templateId],
                onClick: () => {
                    const templates = { ...config.templates };
                    delete templates[templateId];
                    void commit({ ...config, templates });
                },
            }),
        );
        section.append(
            fieldLabel('Template', picker),
            area,
            h('p', 'sbstory-prompts-note', 'The Studio fills variables such as {{story}} and {{direction}}, and leaves out a line whose variable is empty. Host macros such as {{char}} work too.'),
            actions,
            preview,
        );
        return section;
    }

    function rolesSection() {
        const section = h('section', 'sbstory-prompts-section');
        section.append(h('h4', 'sbstory-prompts-title', 'Role instructions'));
        for (const role of PROMPT_ROLES) {
            const area = h('textarea', 'text_pole sbstory-prompts-role', '', {
                rows: '2',
                maxlength: String(MAX_ROLE_OVERRIDE_CHARS),
                placeholder: DEFAULT_ROLE_SYSTEM[role] || 'No extra instruction',
                'aria-label': `${PROMPT_ROLE_LABELS[role]} instruction`,
                'data-sbstory-prompt-role': role,
                'data-i18n-ignore': '',
            });
            area.value = config.roleOverrides[role]?.system ?? '';
            area.addEventListener('change', () => {
                const roleOverrides = { ...config.roleOverrides };
                if (area.value.trim()) roleOverrides[role] = { system: area.value };
                else delete roleOverrides[role];
                void commit({ ...config, roleOverrides });
            });
            section.append(fieldLabel(PROMPT_ROLE_LABELS[role], area));
        }
        return section;
    }

    function blockEditor(block, index) {
        const editor = h('div', 'sbstory-prompt-block-editor');
        if (block.readOnly) {
            editor.append(
                h('p', 'sbstory-prompts-note', block.note || 'Read-only text. It is never sent or run.'),
                h('pre', 'sbstory-prompt-readonly', block.content, { 'data-i18n-ignore': '', tabindex: '0' }),
            );
            return editor;
        }
        const update = (patch) => editBlocks((blocks) => Object.assign(blocks[index], patch));
        const name = h('input', 'text_pole sbstory-prompt-block-name', '', { type: 'text', maxlength: '80', 'data-i18n-ignore': '' });
        name.value = block.name;
        name.addEventListener('change', () => void update({ name: name.value }));
        const roles = h('div', 'sbstory-prompt-block-roles', '', { role: 'group', 'aria-label': 'Roles that use this block' });
        for (const role of PROMPT_ROLES) {
            roles.append(button(PROMPT_ROLE_LABELS[role], {
                className: 'sbstory-prompt-block-role',
                pressed: block.roles.includes(role),
                onClick: () => {
                    const next = block.roles.includes(role) ? block.roles.filter((item) => item !== role) : [...block.roles, role];
                    if (next.length > 0) void update({ roles: next });
                },
            }));
        }
        const position = selectNode('sbstory-prompt-block-position', [['in_chat', 'In the chat'], ['before_chat', 'Before the chat']], block.position);
        position.addEventListener('change', () => void update({ position: position.value }));
        const depth = h('input', 'text_pole sbstory-prompt-block-depth', '', { type: 'number', min: '0', max: String(MAX_BLOCK_DEPTH), step: '1', inputmode: 'numeric', 'data-i18n-ignore': '' });
        depth.value = String(block.depth);
        depth.disabled = block.position === 'before_chat';
        depth.addEventListener('change', () => void update({ depth: depth.value }));
        const msgRole = selectNode('sbstory-prompt-block-msgrole', [['system', 'System'], ['user', 'User'], ['assistant', 'Assistant']], block.msgRole);
        msgRole.addEventListener('change', () => void update({ msgRole: msgRole.value }));
        const when = selectNode('sbstory-prompt-block-when', BLOCK_CONDITIONS.map((id) => [id, CONDITION_LABELS[id]]), block.when);
        when.addEventListener('change', () => void update({ when: when.value }));
        const content = h('textarea', 'text_pole sbstory-prompt-block-content', '', { rows: '5', maxlength: String(MAX_BLOCK_CHARS), 'aria-label': `${block.name} text`, 'data-i18n-ignore': '' });
        content.value = block.content;
        content.addEventListener('change', () => void update({ content: content.value }));
        const preview = h('div', 'sbstory-prompts-preview-slot');
        const grid = h('div', 'sbstory-prompt-block-grid');
        grid.append(fieldLabel('Name', name), fieldLabel('Placement', position), fieldLabel('Depth', depth), fieldLabel('Sent as', msgRole), fieldLabel('When', when));
        const actions = h('div', 'sbstory-prompts-actions');
        actions.append(
            button('Preview', {
                title: 'Show this block with macros filled in',
                className: 'sbstory-prompts-preview-btn',
                onClick: () => preview.replaceChildren(previewNode(stripUnresolved(resolveMacros(content.value)))),
            }),
            button('Delete', {
                title: `Delete ${block.name}`,
                className: 'sbstory-prompt-block-delete',
                onClick: () => {
                    openBlock = '';
                    void editBlocks((blocks) => blocks.splice(index, 1));
                },
            }),
        );
        editor.append(grid, roles, content, actions, preview);
        return editor;
    }

    function blockItem(block, index, count) {
        const item = h('li', 'sbstory-prompt-block', '', { 'data-sbstory-block': block.id, 'data-readonly': block.readOnly ? 'true' : null });
        const head = h('div', 'sbstory-prompt-block-head');
        const toggle = h('input', 'sbstory-prompt-block-toggle', '', { type: 'checkbox', 'aria-label': `Use ${block.name}`, disabled: block.readOnly ? true : null });
        toggle.checked = block.enabled;
        toggle.addEventListener('change', () => void editBlocks((blocks) => {
            blocks[index].enabled = toggle.checked;
        }));
        const caption = h('span', 'sbstory-prompt-block-caption');
        const summary = block.readOnly ? 'Read-only' : `${block.roles.map((role) => PROMPT_ROLE_LABELS[role]).join(', ')} \u00b7 ${CONDITION_LABELS[block.when]}`;
        caption.append(h('span', 'sbstory-prompt-block-name-text', block.name, { 'data-i18n-ignore': '' }), h('span', 'sbstory-prompt-block-meta', summary));
        const editing = openBlock === block.id;
        head.append(
            toggle,
            caption,
            button('Up', { title: `Move ${block.name} up`, className: 'sbstory-prompt-block-up', disabled: index === 0, onClick: () => void editBlocks((blocks) => moved(blocks, index, index - 1)) }),
            button('Down', { title: `Move ${block.name} down`, className: 'sbstory-prompt-block-down', disabled: index === count - 1, onClick: () => void editBlocks((blocks) => moved(blocks, index, index + 1)) }),
            button(editing ? 'Close' : 'Edit', {
                title: `${editing ? 'Close' : 'Edit'} ${block.name}`,
                className: 'sbstory-prompt-block-edit',
                pressed: editing,
                onClick: () => {
                    openBlock = editing ? '' : block.id;
                    render();
                },
            }),
        );
        item.append(head);
        if (editing) item.append(blockEditor(block, index));
        return item;
    }

    function blocksSection() {
        const section = h('section', 'sbstory-prompts-section');
        section.append(h('h4', 'sbstory-prompts-title', 'Prompt blocks'), h('p', 'sbstory-prompts-note', 'Blocks join the prompts of the roles you pick, in this order.'));
        const list = h('ol', 'sbstory-prompt-blocks', '', { 'aria-label': 'Prompt blocks' });
        config.customBlocks.forEach((block, index) => list.append(blockItem(block, index, config.customBlocks.length)));
        if (config.customBlocks.length === 0) list.append(h('li', 'sbstory-prompt-blocks-empty', 'No blocks yet.'));
        section.append(list);
        return section;
    }

    function actionsSection() {
        const section = h('section', 'sbstory-prompts-section sbstory-prompts-footer');
        const file = h('input', 'sbstory-prompts-import-file', '', { type: 'file', accept: '.json,application/json', hidden: true, 'aria-hidden': 'true', tabindex: '-1' });
        file.addEventListener('change', async () => {
            const picked = file.files?.[0];
            file.value = '';
            if (!picked) return;
            const result = importErrataBlocks(await picked.text(), config.customBlocks);
            if (result.error) {
                notify('warning', result.error);
                return;
            }
            const parts = [`Imported ${result.imported} block${result.imported === 1 ? '' : 's'}.`];
            if (result.scripts) parts.push(`${result.scripts} script${result.scripts === 1 ? ' was' : 's were'} kept as read-only text.`);
            if (result.skipped) parts.push(`${result.skipped} did not fit.`);
            await commit({ ...config, customBlocks: result.blocks }, parts.join(' '));
        });
        section.append(
            button('Add block', {
                title: 'Add a prompt block',
                className: 'sbstory-prompts-add',
                disabled: config.customBlocks.length >= MAX_CUSTOM_BLOCKS,
                onClick: () => {
                    const id = newBlockId(new Set(config.customBlocks.map((block) => block.id)));
                    openBlock = id;
                    void editBlocks((blocks) => blocks.push({ id, name: 'New block', roles: ['continuation'], enabled: true, position: 'in_chat', depth: 1, msgRole: 'system', when: 'always', content: '' }));
                },
            }),
            button('Import from Errata', {
                title: 'Import prompt blocks from an Errata export. Scripts arrive as read-only text.',
                className: 'sbstory-prompts-import',
                onClick: () => file.click(),
            }),
            button('Reset to defaults', {
                title: scope === 'chat' ? 'Reset this chat\'s prompt blocks to the built-in ones' : 'Reset the default prompt blocks to the built-in ones',
                className: 'sbstory-prompts-reset',
                onClick: () => {
                    openBlock = '';
                    void commit(normalizePromptConfig({}), 'Prompt blocks reset.');
                },
            }),
            file,
            h('p', 'sbstory-prompts-note sbstory-prompts-size', `${Math.ceil(promptConfigBytes(config) / 1024)} of 16 KiB used \u00b7 ${config.customBlocks.length} of ${MAX_CUSTOM_BLOCKS} blocks`),
        );
        return section;
    }

    function render() {
        if (disposed) return;
        root.replaceChildren(scopeBar(), templatesSection(), rolesSection(), blocksSection(), actionsSection());
    }

    render();
    return () => {
        disposed = true;
        root.remove();
    };
}
