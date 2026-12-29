import { uiText } from '../../../ui-text.js';

/**
 * Shared companion constants and helpers.
 *
 * This module has no side effects on import, and its only import is ui-text.js,
 * which imports nothing: it is the single source of truth for the template IDs,
 * value sets and small helpers that the companion runner, UI, panel and
 * dashboard all need. Keeping it this light means every consumer (and every
 * test) can import it as the real module without dragging in script.js or other
 * heavy runtime singletons.
 */

export const CHATROOM_TEMPLATE_ID = 'tpl-chatroom-companion';
export const DIRECTORS_COMMENTARY_TEMPLATE_ID = 'tpl-directors-commentary-companion';
export const PLOT_COMPASS_TEMPLATE_ID = 'tpl-plot-compass-companion';
export const TROPE_GUARD_TEMPLATE_ID = 'tpl-trope-guard-companion';
export const CHAT_ONLY_TEMPLATE_ID = 'tpl-chat-only-companion';
export const MESSAGE_INBOX_TEMPLATE_ID = 'tpl-message-inbox-companion';
export const MEMORY_SHARD_TEMPLATE_ID = 'tpl-memory-shard-companion';
export const EXPRESSIONS_AGENT_TEMPLATE_ID = 'tpl-expressions-agent';
export const DICE_ROLLER_TEMPLATE_ID = 'tpl-dice-roller-companion';
export const COMPANION_RESULTS_EXTRA_KEY = 'inChatAgentCompanionResults';

const ESCAPED_MACRO_OPEN_RE = /\\\{\\\{/g;
const ESCAPED_MACRO_CLOSE_RE = /\\\}\\\}/g;
const ENTITY_OPEN_BRACE_RE = /&(?:#123|#x7b|lcub);/gi;
const ENTITY_CLOSE_BRACE_RE = /&(?:#125|#x7d|rcub);/gi;

export const CHATROOM_CUSTOM_STYLE_VALUE = 'custom';
export const CHATROOM_STYLE_VALUES = new Set([
    'mixed',
    'in-world',
    'discord/twitch',
    'twitter/x',
    'reddit',
    'ao3/wattpad',
    'newsroom',
    'thread-board/4chan',
    '4chan',
    'infomercial',
    CHATROOM_CUSTOM_STYLE_VALUE,
]);

export const CHATROOM_REPLY_MAX_CHARS = 2000;

// Neconyan: an agent with nothing to report returns one of these instead of prose or an empty
// string, so "nothing happened" is a deliberate answer rather than a failed run. Tracker companions
// are taught their sentinel automatically; other custom companions can opt in through their prompt
// (Level Up answers levelup-none and User-based Stats answers stats-none on turns with no change).
export const EMPTY_OUTPUT_SENTINELS = new Set(['phone-none', 'PHONE_NONE', 'tracker-none', 'TRACKER_NONE', 'levelup-none', 'LEVELUP_NONE', 'stats-none', 'STATS_NONE']);
export const TRACKER_EMPTY_OUTPUT_INSTRUCTION = 'Empty-turn rule: when your own instructions above produce no block for this turn, reply with exactly the single line tracker-none and nothing else. Apply this only when your instructions genuinely yield no content; when they call for output every turn, always produce that output in full.';

export function isEmptyOutputSentinel(content = '') {
    return EMPTY_OUTPUT_SENTINELS.has(String(content ?? '').trim());
}

// Neconyan: tracker prompts teach the empty-output sentinel, and the same prompt is injected into
// the MAIN generation when the tracker runs inline. Only a line that is nothing but the sentinel is
// removed; prose that merely contains the word is left alone.
export const EMPTY_OUTPUT_SENTINEL_LINE_SOURCE = String.raw`^[^\S\n]*(?:phone[-_]none|tracker[-_]none|levelup[-_]none|stats[-_]none)[^\S\n]*$`;
export const EMPTY_OUTPUT_SENTINEL_LINE_PROBE = new RegExp(EMPTY_OUTPUT_SENTINEL_LINE_SOURCE, 'im');
export const EMPTY_OUTPUT_SENTINEL_LINE_PATTERN = new RegExp(EMPTY_OUTPUT_SENTINEL_LINE_SOURCE, 'gim');

export function stripEmptyOutputSentinelLines(text = '') {
    const source = String(text ?? '');
    if (!EMPTY_OUTPUT_SENTINEL_LINE_PROBE.test(source)) {
        return source;
    }

    return source
        .replaceAll(/\r\n?/g, '\n')
        .replace(EMPTY_OUTPUT_SENTINEL_LINE_PATTERN, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/**
 * Whether a result should render as nothing at all rather than as a note.
 * @param {string} agentId
 * @param {object} [result]
 * @returns {boolean}
 */
export function isSuppressedCompanionResult(agentId, result = {}) {
    return isEmptyOutputSentinel(result?.content);
}

export const CHAT_ONLY_INPUT_MAX_CHARS = 2000;
export const CHAT_ONLY_TRANSCRIPT_MAX_CHARS = 12000;
export const PLOT_COMPASS_OBJECTIVE_MAX_CHARS = 2000;

/**
 * The template an agent was created from, falling back to its own id.
 * @param {object} [agent]
 * @returns {string}
 */
export function getAgentTemplateId(agent = {}) {
    return String(agent?.sourceTemplateId || agent?.id || '').trim();
}

export function getCompanionReferenceIds(agent = {}) {
    const ids = [agent?.id, getAgentTemplateId(agent)];
    const seenIds = new Set();

    return ids
        .map(id => String(id ?? '').trim())
        .filter(id => {
            if (!id || seenIds.has(id)) return false;

            seenIds.add(id);
            return true;
        });
}

export function isMessageInboxAgent(agent = null) {
    return getAgentTemplateId(agent) === MESSAGE_INBOX_TEMPLATE_ID;
}

export function isChatroomAgent(agent = null) {
    return getAgentTemplateId(agent) === CHATROOM_TEMPLATE_ID;
}

export function isChatOnlyAgent(agent = null) {
    return getAgentTemplateId(agent) === CHAT_ONLY_TEMPLATE_ID;
}

export function isPlotCompassAgent(agent = null) {
    return getAgentTemplateId(agent) === PLOT_COMPASS_TEMPLATE_ID;
}

export function isTropeGuardAgent(agent = null) {
    return getAgentTemplateId(agent) === TROPE_GUARD_TEMPLATE_ID;
}

/** Companions that may write a note before the first reply and whose newest note always reaches the main prompt. */
export function isOpeningNoteCompanionAgent(agent = null) {
    return isPlotCompassAgent(agent) || isTropeGuardAgent(agent);
}

export function isExpressionsAgent(agent = null) {
    return getAgentTemplateId(agent) === EXPRESSIONS_AGENT_TEMPLATE_ID;
}

/**
 * The Dice Roller runs locally in its own widget. It never asks a model for a
 * note, so every model, capacity and automatic-run path must leave it alone.
 * @param {object} [agent]
 * @returns {boolean}
 */
export function isDiceRollerAgent(agent = null) {
    return getAgentTemplateId(agent) === DICE_ROLLER_TEMPLATE_ID;
}

export function isLocalCompanionAgent(agent = null) {
    return isDiceRollerAgent(agent);
}

export function normalizeChatOnlyInput(value = '') {
    return String(value ?? '').replaceAll(/\r\n?/g, '\n').trim().slice(0, CHAT_ONLY_INPUT_MAX_CHARS);
}

export function normalizeChatOnlyTranscript(value = '') {
    return String(value ?? '').replaceAll(/\r\n?/g, '\n').trim().slice(-CHAT_ONLY_TRANSCRIPT_MAX_CHARS);
}

export function appendChatOnlyUserMessage(transcript = '', userInput = '') {
    const previous = normalizeChatOnlyTranscript(transcript);
    const nextLine = `You: ${normalizeChatOnlyInput(userInput)}`;
    return normalizeChatOnlyTranscript(previous ? `${previous}\n\n${nextLine}` : nextLine);
}

export function normalizePlotCompassObjective(value = '') {
    return String(value ?? '').replaceAll(/\r\n?/g, '\n').trim().slice(0, PLOT_COMPASS_OBJECTIVE_MAX_CHARS);
}

export const PLOT_COMPASS_OPENING_NOTES_KEY = 'inChatAgentPlotCompassOpeningNotes';

export function getPlotCompassOpeningNote(metadata, agentId) {
    const note = metadata?.[PLOT_COMPASS_OPENING_NOTES_KEY]?.[agentId];
    return note && typeof note === 'object' && note.status === 'done' && String(note.content ?? '').trim() ? note : null;
}

export function normalizePlotCompassScope(value) {
    return PLOT_COMPASS_SCOPES.includes(value) ? value : 'chat';
}

export const PLOT_COMPASS_SCOPES = Object.freeze(['global', 'character', 'chat']);

// The same keys are used by browser runs and server-side companion runs. A group is
// its own character-level scope, never the currently speaking member of that group.
export function getPlotCompassScopeKey(scope, { avatar = '', groupId = '', chatId = '' } = {}) {
    scope = normalizePlotCompassScope(scope);
    if (scope === 'global') return 'global';
    const owner = groupId ? ['group', String(groupId)] : avatar ? ['character', String(avatar)] : null;
    if (!owner || (scope === 'chat' && !chatId)) return '';
    return JSON.stringify(scope === 'chat' ? [...owner, String(chatId)] : owner);
}

export function getPlotCompassObjective(settings = {}, identity = {}, scope = 'global') {
    const key = getPlotCompassScopeKey(scope, identity);
    if (!key) return '';
    if (key === 'global') return normalizePlotCompassObjective(settings.plotCompassObjective);
    return normalizePlotCompassObjective(settings.plotCompassObjectives?.[key]);
}

export function setPlotCompassObjective(settings = {}, identity = {}, scope, objective) {
    scope = normalizePlotCompassScope(scope);
    const key = getPlotCompassScopeKey(scope, identity);
    if (!key) throw new Error(uiText('Choose an active chat before using this objective scope.'));
    const next = { ...settings };
    if (key === 'global') next.plotCompassObjective = normalizePlotCompassObjective(objective);
    else {
        next.plotCompassObjectives = { ...settings.plotCompassObjectives };
        const value = normalizePlotCompassObjective(objective);
        if (value) next.plotCompassObjectives[key] = value;
        else delete next.plotCompassObjectives[key];
    }
    return next;
}

export function isPlotCompassObjectiveEnabled(settings = {}, identity = {}, scope) {
    const key = getPlotCompassScopeKey(scope, identity);
    return Boolean(key) && settings.plotCompassObjectiveEnabled?.[key] !== false;
}

export const PLOT_COMPASS_GOALS = Object.freeze(['character', 'shortTerm', 'longTerm']);

/** The optional objectives beside a level's main one. A level's single switch covers them all. */
export function getPlotCompassGoals(settings = {}, identity = {}, scope = 'global') {
    const saved = settings.plotCompassGoals?.[getPlotCompassScopeKey(scope, identity)];
    return Object.fromEntries(PLOT_COMPASS_GOALS.map(goal => [goal, normalizePlotCompassObjective(saved?.[goal])]));
}

/**
 * Save only what each entry names, so a field nobody edited never overwrites a newer value.
 * @param {object} settings
 * @param {object} identity
 * @param {{ scope: string, objective?: string, enabled?: boolean, goals?: { character?: string, shortTerm?: string, longTerm?: string } }[]} objectives
 */
export function setPlotCompassObjectives(settings = {}, identity = {}, objectives = []) {
    let next = settings;
    for (const { scope, objective, enabled, goals } of objectives) {
        const key = getPlotCompassScopeKey(scope, identity);
        if (!key) throw new Error('Choose an active chat before using this objective scope.');
        next = objective === undefined ? { ...next } : setPlotCompassObjective(next, identity, scope, objective);
        if (goals) {
            const merged = { ...getPlotCompassGoals(next, identity, scope) };
            for (const goal of PLOT_COMPASS_GOALS) {
                if (goals[goal] !== undefined) merged[goal] = normalizePlotCompassObjective(goals[goal]);
            }
            const filled = Object.fromEntries(Object.entries(merged).filter(([, value]) => value));
            next.plotCompassGoals = { ...next.plotCompassGoals };
            if (Object.keys(filled).length) next.plotCompassGoals[key] = filled;
            else delete next.plotCompassGoals[key];
        }
        // Always recorded, so an emptied level still counts as one the user has set here.
        next.plotCompassObjectiveEnabled = { ...next.plotCompassObjectiveEnabled, [key]: enabled === undefined ? isPlotCompassObjectiveEnabled(next, identity, scope) : Boolean(enabled) };
    }
    return next;
}

const PLOT_COMPASS_SCOPED_FIELDS = Object.freeze(['plotCompassObjectives', 'plotCompassObjectiveEnabled', 'plotCompassGoals']);
const TROPE_GUARD_SCOPED_FIELDS = Object.freeze(['tropeGuardScopedTropes', 'tropeGuardEnabled']);
const SCOPED_FIELDS = Object.freeze([...PLOT_COMPASS_SCOPED_FIELDS, ...TROPE_GUARD_SCOPED_FIELDS]);
const OBJECTIVE_FIELDS = Object.freeze(['plotCompassObjective', 'tropeGuardTropes', 'tropeGuardAutoRewrite', ...SCOPED_FIELDS]);

function isScopedMap(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseScopeKey(key) {
    if (key === 'global') return null;
    try {
        const parts = JSON.parse(key);
        return Array.isArray(parts) && ['character', 'group'].includes(parts[0]) && [2, 3].includes(parts.length) ? parts : null;
    } catch {
        return null;
    }
}

/** Every card, group and chat that has something saved, as { key, parts: [kind, owner, chat?] }. */
export function listPlotCompassScopes(settings = {}) {
    const keys = new Set(SCOPED_FIELDS.flatMap(field => isScopedMap(settings?.[field]) ? Object.keys(settings[field]) : []));
    return [...keys].flatMap(key => {
        const parts = parseScopeKey(key);
        return parts ? [{ key, parts }] : [];
    });
}

function transferScopes(settings, transfers, { move, replace }) {
    const known = new Set(listPlotCompassScopes(settings).map(({ key }) => key));
    const wanted = transfers.filter(([from, to]) => from && to && from !== to && known.has(from) && (replace || !known.has(to)));
    if (!wanted.length) return settings;
    const next = { ...settings };
    for (const field of SCOPED_FIELDS) {
        if (!isScopedMap(settings[field])) continue;
        const values = { ...settings[field] };
        for (const [from, to] of wanted) {
            delete values[to];
            if (move) delete values[from];
        }
        for (const [from, to] of wanted) {
            if (Object.hasOwn(settings[field], from)) values[to] = settings[field][from];
        }
        next[field] = values;
    }
    return next;
}

/** A renamed chat keeps its objectives and trope lists. Returns the same settings when nothing moved. */
export function movePlotCompassChat(settings = {}, from = {}, to = {}, { replace = true } = {}) {
    return transferScopes(settings, [[getPlotCompassScopeKey('chat', from), getPlotCompassScopeKey('chat', to)]], { move: true, replace });
}

/** A branch or converted chat starts with its parent's objectives, then goes its own way. */
export function copyPlotCompassChat(settings = {}, from = {}, to = {}) {
    return transferScopes(settings, [[getPlotCompassScopeKey('chat', from), getPlotCompassScopeKey('chat', to)]], { move: false, replace: false });
}

/** A renamed character keeps its card's objectives and those of every chat it has. */
export function movePlotCompassCharacter(settings = {}, oldAvatar = '', newAvatar = '', { replace = true } = {}) {
    if (!oldAvatar || !newAvatar) return settings;
    const transfers = listPlotCompassScopes(settings)
        .filter(({ parts }) => parts[0] === 'character' && parts[1] === oldAvatar)
        .map(({ key, parts }) => [key, JSON.stringify(['character', newAvatar, ...parts.slice(2)])]);
    return transferScopes(settings, transfers, { move: true, replace });
}

/** Writing an older copy of an agent must not take back objectives saved since that copy was made. */
export function keepSavedObjectives(latest = {}, next = {}) {
    const settings = { ...next };
    for (const field of OBJECTIVE_FIELDS) {
        if (latest && Object.hasOwn(latest, field)) settings[field] = latest[field];
        else delete settings[field];
    }
    return settings;
}

export function omitSavedObjectives(settings = {}) {
    return Object.fromEntries(Object.entries(settings ?? {}).filter(([field]) => !OBJECTIVE_FIELDS.includes(field)));
}

/** A setup brings its own global objective, but never replaces a card's, group's or chat's current one. */
export function mergeSetupObjectives(live = {}, merged = {}) {
    const settings = { ...merged };
    for (const fields of [PLOT_COMPASS_SCOPED_FIELDS, TROPE_GUARD_SCOPED_FIELDS]) {
        const known = new Set(fields.flatMap(field => isScopedMap(live?.[field]) ? Object.keys(live[field]) : []));
        known.delete('global');
        if (!known.size) continue;
        for (const field of fields) {
            if (!isScopedMap(settings[field]) && !isScopedMap(live[field])) continue;
            const kept = Object.entries(settings[field] ?? {}).filter(([key]) => !known.has(key));
            const current = Object.entries(live[field] ?? {}).filter(([key]) => known.has(key));
            settings[field] = Object.fromEntries([...kept, ...current]);
        }
    }
    return settings;
}

/** Resolve each enabled objective separately so every field keeps its own 2,000-character budget. */
export function getPlotCompassPrompt(settings = {}, identity = {}, resolve = value => value) {
    const labels = {
        global: ['Global objective', 'Global'],
        character: identity.groupId ? ['This group objective', 'This group'] : ['This character card objective', 'This character card'],
        chat: ['This chat only objective', 'This chat only'],
    };
    const goalLabels = { character: 'character objectives', shortTerm: 'short-term objectives', longTerm: 'long-term objectives' };
    const objectives = PLOT_COMPASS_SCOPES.flatMap(scope => {
        if (!isPlotCompassObjectiveEnabled(settings, identity, scope)) return [];
        const goals = getPlotCompassGoals(settings, identity, scope);
        const [mainLabel, level] = labels[scope];
        return [
            [mainLabel, getPlotCompassObjective(settings, identity, scope)],
            ...PLOT_COMPASS_GOALS.map(goal => [`${level}: ${goalLabels[goal]}`, goals[goal]]),
        ].flatMap(([label, saved]) => {
            const objective = saved && normalizePlotCompassObjective(resolve(saved));
            return objective ? [`[${label}]\n${objective}`] : [];
        });
    });
    return `[Plot Compass Objective]\n${objectives.length ? objectives.join('\n\n') : 'none set'}\n\n${PLOT_COMPASS_CHOICES_INSTRUCTION}`;
}

// Added at run time rather than in the template, so existing installs of the template get it too.
export const PLOT_COMPASS_CHOICES_INSTRUCTION = '[Plot Compass Choices]\nWrite **Possible developments:** as a numbered list (1., 2., 3.) of two to four distinct directions, one short line each, so the user can pick one. Start **Next move:** with the number of the direction you recommend, such as \'2.\', then give the concrete suggestion. When a previous note ends with [User\'s chosen direction], treat that direction as the user\'s pick and build from it.';

export const TROPE_GUARD_LIST_MAX_CHARS = 2000;
export const TROPE_GUARD_TAG_MAX_CHARS = 160;
export const TROPE_GUARD_SCOPES = PLOT_COMPASS_SCOPES;

/** One-tap starters for the quick-add row. Macros resolve per chat, like typed tropes. */
export const TROPE_GUARD_PRESETS = Object.freeze([
    'Possessive smirking or growling',
    'Pinning someone against a wall',
    'Miscommunication one honest talk would fix',
    'Sudden convenient amnesia',
    'Speaking or acting for {{user}}',
    'Instant forgiveness after real harm',
    'Deus ex machina rescue',
    'Overused pet names like "little one"',
    'A breath they did not know they were holding',
    'Eyes darkening with desire',
    'A jealous rival out of nowhere',
    'Villain explains the whole plan',
    'Ending every reply on a question to {{user}}',
    'A shiver running down the spine',
]);

export function normalizeTropeGuardList(value = '') {
    return String(value ?? '').replaceAll(/\r\n?/g, '\n').trim().slice(0, TROPE_GUARD_LIST_MAX_CHARS);
}

function normalizeTropeGuardTag(value = '') {
    return String(value ?? '')
        .replace(/^\s*(?:[-*+\u2022]|\d{1,3}[.)])\s+/, '')
        .replaceAll(/\s+/g, ' ')
        .trim()
        .slice(0, TROPE_GUARD_TAG_MAX_CHARS)
        .trim();
}

function tropeGuardTagKey(value = '') {
    return normalizeTropeGuardTag(value).toLocaleLowerCase();
}

/**
 * Split a free-form trope list into tags: one per line or semicolon, bullets dropped,
 * duplicates folded case-insensitively. Commas stay inside a tag ('smirks, growls').
 * @param {string} value
 * @returns {string[]}
 */
export function parseTropeGuardTags(value = '') {
    const seen = new Set();
    const tags = [];
    for (const part of String(value ?? '').split(/\r\n?|\n|;/)) {
        const tag = normalizeTropeGuardTag(part);
        const key = tag.toLocaleLowerCase();
        if (!tag || seen.has(key)) continue;
        seen.add(key);
        tags.push(tag);
    }
    return tags;
}

export function formatTropeGuardTags(tags = []) {
    return normalizeTropeGuardList(parseTropeGuardTags(tags.join('\n')).join('\n'));
}

export function hasTropeGuardTag(value = '', tag = '') {
    const key = tropeGuardTagKey(tag);
    return Boolean(key) && parseTropeGuardTags(value).some(item => item.toLocaleLowerCase() === key);
}

export function removeTropeGuardTag(value = '', tag = '') {
    const key = tropeGuardTagKey(tag);
    return formatTropeGuardTags(parseTropeGuardTags(value).filter(item => item.toLocaleLowerCase() !== key));
}

/**
 * Add a tag, or remove it when it is already listed. A tag that would push the list past
 * its character limit is left out, so the caller can tell the user the list is full.
 * @returns {{ value: string, added: boolean, removed: boolean, full: boolean }}
 */
export function toggleTropeGuardTag(value = '', tag = '') {
    const clean = normalizeTropeGuardTag(tag);
    if (!clean) return { value: formatTropeGuardTags(parseTropeGuardTags(value)), added: false, removed: false, full: false };
    if (hasTropeGuardTag(value, clean)) return { value: removeTropeGuardTag(value, clean), added: false, removed: true, full: false };
    const tags = parseTropeGuardTags(value);
    const joined = [...tags, clean].join('\n');
    if (joined.length > TROPE_GUARD_LIST_MAX_CHARS) return { value: tags.join('\n'), added: false, removed: false, full: true };
    return { value: joined, added: true, removed: false, full: false };
}

export function getTropeGuardList(settings = {}, identity = {}, scope = 'global') {
    const key = getPlotCompassScopeKey(scope, identity);
    if (!key) return '';
    if (key === 'global') return normalizeTropeGuardList(settings?.tropeGuardTropes);
    return normalizeTropeGuardList(settings?.tropeGuardScopedTropes?.[key]);
}

export function setTropeGuardList(settings = {}, identity = {}, scope, tropes) {
    scope = normalizePlotCompassScope(scope);
    const key = getPlotCompassScopeKey(scope, identity);
    if (!key) throw new Error(uiText('Choose an active chat before using this trope scope.'));
    const next = { ...settings };
    const value = normalizeTropeGuardList(tropes);
    if (key === 'global') next.tropeGuardTropes = value;
    else {
        next.tropeGuardScopedTropes = { ...settings.tropeGuardScopedTropes };
        if (value) next.tropeGuardScopedTropes[key] = value;
        else delete next.tropeGuardScopedTropes[key];
    }
    return next;
}

export function isTropeGuardListEnabled(settings = {}, identity = {}, scope) {
    const key = getPlotCompassScopeKey(scope, identity);
    return Boolean(key) && settings?.tropeGuardEnabled?.[key] !== false;
}

export function isTropeGuardAutoRewriteEnabled(settings = {}) {
    return settings?.tropeGuardAutoRewrite !== false;
}

/**
 * Save what each entry names, plus the automatic rewrite switch when given.
 * @param {object} settings
 * @param {object} identity
 * @param {{ scope: string, tropes?: string, enabled?: boolean }[]} lists
 * @param {{ autoRewrite?: boolean }} [options]
 */
export function setTropeGuardLists(settings = {}, identity = {}, lists = [], { autoRewrite } = {}) {
    let next = { ...settings };
    for (const { scope, tropes, enabled } of lists) {
        const key = getPlotCompassScopeKey(scope, identity);
        if (!key) throw new Error('Choose an active chat before using this trope scope.');
        if (tropes !== undefined) next = setTropeGuardList(next, identity, scope, tropes);
        next.tropeGuardEnabled = { ...next.tropeGuardEnabled, [key]: enabled === undefined ? isTropeGuardListEnabled(next, identity, scope) : Boolean(enabled) };
    }
    if (typeof autoRewrite === 'boolean') next.tropeGuardAutoRewrite = autoRewrite;
    return next;
}

function getTropeGuardLayerLabels(identity = {}) {
    return { global: 'Global', character: identity.groupId ? 'This group' : 'This character card', chat: 'This chat only' };
}

/**
 * Every enabled, non-empty layer with macros resolved per layer, so each keeps its own budget.
 * @returns {{ scope: string, label: string, tags: string[] }[]}
 */
export function getTropeGuardLayers(settings = {}, identity = {}, resolve = value => value) {
    const labels = getTropeGuardLayerLabels(identity);
    return TROPE_GUARD_SCOPES.flatMap(scope => {
        if (!isTropeGuardListEnabled(settings, identity, scope)) return [];
        const saved = getTropeGuardList(settings, identity, scope);
        if (!saved) return [];
        const tags = parseTropeGuardTags(normalizeTropeGuardList(resolve(saved)));
        return tags.length ? [{ scope, label: labels[scope], tags }] : [];
    });
}

/** Every active trope across the layers, duplicates folded. */
export function getTropeGuardBanList(settings = {}, identity = {}, resolve = value => value) {
    return parseTropeGuardTags(getTropeGuardLayers(settings, identity, resolve).flatMap(layer => layer.tags).join('\n'));
}

export const TROPE_GUARD_NOTE_INSTRUCTION = '[Trope Guard Note]\nWrite **Verdict:** as one word: Slipped when the latest reply used a listed trope, Close when the scene is drifting toward one, Clear otherwise. Write **Caught:** with the listed trope names the latest reply used, separated by semicolons, or None. Write **At risk:** with the listed tropes this scene invites next. Write **Fresh pivots:** with two or three concrete alternatives for the next turn that fit these characters.';

/** The companion-side view of the list, sent with each Trope Guard run. */
export function getTropeGuardPrompt(settings = {}, identity = {}, resolve = value => value) {
    const layers = getTropeGuardLayers(settings, identity, resolve);
    const body = layers.length
        ? layers.map(layer => `[${layer.label}]\n${layer.tags.map(tag => `- ${tag}`).join('\n')}`).join('\n\n')
        : 'none set';
    return `[Trope Guard List]\n${body}\n\n${TROPE_GUARD_NOTE_INSTRUCTION}`;
}

/**
 * The block placed in the main model's prompt on every turn, including the first.
 * Empty when no trope is active, so an empty list adds nothing.
 */
export function getTropeGuardBanPrompt(settings = {}, identity = {}, resolve = value => value) {
    const tags = getTropeGuardBanList(settings, identity, resolve);
    if (!tags.length) return '';
    return `[Trope Guard - tropes to avoid]\nThe user has asked for replies free of these tropes. Keep each one out of the reply and choose a fresh, specific alternative that fits the characters and scene:\n${tags.map(tag => `- ${tag}`).join('\n')}`;
}

const TROPE_GUARD_LABEL_RE = String.raw`^[ \t]*(?:#{1,6}[ \t]+)?(?:[-*+][ \t]+)?(?:\*\*|__)?[ \t]*(LABEL)[ \t]*(?::[ \t]*(?:\*\*|__)|(?:\*\*|__)[ \t]*:|:)[ \t]*(.*)$`;
const TROPE_GUARD_ANY_LABEL_RE = new RegExp(TROPE_GUARD_LABEL_RE.replace('LABEL', 'verdict|caught|at risk|fresh pivots'), 'i');
const TROPE_GUARD_EMPTY_CAUGHT_RE = /^(?:none|nothing|n\/a|na|no|-+|clear|none caught|no tropes?)\.?$/i;

/**
 * Read the verdict and caught tropes from a Trope Guard note.
 * @param {string} content
 * @returns {{ verdict: ''|'slipped'|'close'|'clear', caught: string[] }}
 */
export function parseTropeGuardVerdict(content = '') {
    const lines = String(content ?? '').replaceAll(/\r\n?/g, '\n').split('\n');
    let verdict = '';
    const caughtParts = [];
    let section = '';
    for (const line of lines) {
        const match = line.match(TROPE_GUARD_ANY_LABEL_RE);
        if (match) {
            section = match[1].toLowerCase();
            const rest = match[2].replaceAll(/[*_`]/g, '').trim();
            if (section === 'verdict' && !verdict) {
                const word = rest.match(/\b(slipped|slip|close|clear)\b/i)?.[1]?.toLowerCase() ?? '';
                verdict = word === 'slip' ? 'slipped' : word;
            } else if (section === 'caught' && rest) {
                caughtParts.push(rest);
            }
            continue;
        }
        if (section === 'caught' && line.trim()) caughtParts.push(line.replaceAll(/[*_`]/g, ''));
    }
    const caught = parseTropeGuardTags(caughtParts.join('\n'))
        .map(tag => tag.replace(/[.\s]+$/, '').trim())
        .filter(tag => tag && !TROPE_GUARD_EMPTY_CAUGHT_RE.test(tag));
    return { verdict, caught };
}

const TROPE_GUARD_NAME_MAX_CHARS = 80;
const TROPE_GUARD_DETAIL_RE = /\s*[\u2014\uff1a\uff08]|\s+[\u2013-]\s|\s*:\s|\s+\(|\s*,\s*["\u201c]/;

function tropeGuardNameKey(value = '') {
    return tropeGuardTagKey(value).replaceAll(/[*_`"\u201c\u201d]/g, '').replaceAll('\u2019', '\'').replace(/[.\s]+$/, '').trim();
}

/**
 * The trope names alone, without the quote or explanation a note adds after each one.
 * Names from the active list win. A semicolon inside an explanation leaves loose fragments,
 * so once an explanation starts, only entries written the same way as the first one count.
 * @param {string[]} caught Entries from parseTropeGuardVerdict.
 * @param {string[]} banList Every active trope.
 * @returns {string[]}
 */
export function getTropeGuardCaughtNames(caught = [], banList = []) {
    const known = banList.map(tag => ({ tag, key: tropeGuardNameKey(tag) }))
        .filter(item => item.key)
        .sort((a, b) => b.key.length - a.key.length);
    const listed = [];
    const written = [];
    let separator = '';
    for (const entry of caught) {
        let rest = tropeGuardNameKey(entry);
        let match;
        while ((match = known.find(({ key }) => rest.startsWith(key) && !/^[\p{L}\p{N}]/u.test(rest.slice(key.length))))) {
            listed.push(match.tag);
            rest = rest.slice(match.key.length).replace(/^\s*(?:,|&|\band\b)\s*(?:and\s+)?/, '');
        }

        const text = normalizeTropeGuardTag(entry);
        const detail = TROPE_GUARD_DETAIL_RE.exec(text);
        const cut = detail ? detail.index : -1;
        const mark = detail ? detail[0].trim() : '';
        const name = (cut < 0 ? text : text.slice(0, cut)).replace(/^["\u201c]([^"\u201c\u201d]+)["\u201d]$/, '$1').trim();
        const fragment = separator && (mark !== separator || /^\p{Ll}|["\u201c\u201d]/u.test(name));
        separator ||= mark;
        if (name && !fragment && name.length <= TROPE_GUARD_NAME_MAX_CHARS) written.push(name);
    }
    return parseTropeGuardTags((listed.length ? listed : written).join('\n'));
}

/**
 * Whether a finished Trope Guard result asks for the one automatic rewrite this reply allows.
 * @param {object} result The Trope Guard companion result on the reply.
 * @param {object} settings The Trope Guard agent settings.
 */
export function shouldRunTropeGuardRewrite(result, settings = {}) {
    if (!isTropeGuardAutoRewriteEnabled(settings)) return false;
    if (!result || result.status !== 'done' || result.tropeGuardRewrite) return false;
    return parseTropeGuardVerdict(result.content).verdict === 'slipped';
}

/**
 * The single rewrite pass. The model gets the caught tropes, the full list and the note,
 * and returns the whole reply with only the slipped moments replaced.
 */
export function buildTropeGuardRewriteMessages({ text = '', caught = [], banList = [], note = '', assistantName = '' } = {}) {
    const targets = caught.length ? caught : banList;
    const system = [
        'You revise one roleplay reply so it stays free of tropes the user has asked to avoid.',
        `[Tropes to remove from this reply]\n${targets.map(tag => `- ${tag}`).join('\n') || '- every listed trope'}`,
        banList.length ? `[Full list to keep out]\n${banList.map(tag => `- ${tag}`).join('\n')}` : '',
        'Rewrite only the moments that use those tropes, replacing each with a fresh, specific alternative that fits the characters. Keep the plot events, facts, character voice, point of view, tense, formatting and approximate length. Keep every other sentence as written. Reply with the complete rewritten reply alone, with no commentary, headings or code fences.',
    ].filter(Boolean).join('\n\n');
    const user = [
        assistantName ? `Character speaking: ${assistantName}` : '',
        note ? `Trope Guard note:\n${note}` : '',
        `Reply to rewrite:\n<assistant_response>\n${text}\n</assistant_response>`,
    ].filter(Boolean).join('\n\n');
    return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

/** Clean a rewrite reply: drop a wrapping code fence or response tag. Empty means unusable. */
export function normalizeTropeGuardRewriteOutput(output = '') {
    let text = String(output ?? '').replaceAll(/\r\n?/g, '\n').trim();
    const fence = text.match(/^```[^\n]*\n([\s\S]*?)\n```$/);
    if (fence) text = fence[1].trim();
    const wrapped = text.match(/^<assistant_response>\s*([\s\S]*?)\s*<\/assistant_response>$/i);
    if (wrapped) text = wrapped[1].trim();
    return text;
}

export const TROPE_GUARD_REWRITE_FAILED_MESSAGE = 'Trope Guard spotted a slip but could not rewrite the reply, so the original is kept.';

const PLOT_COMPASS_MAX_CHOICES = 6;
const PLOT_COMPASS_SECTION_RE = /^\s*(?:#{1,6}\s+)?(?:\*\*|__)?\s*(direction|where we are|possible developments|next move)\s*(?::\s*(?:\*\*|__)|(?:\*\*|__)\s*:|:)\s*(.*)$/i;
const PLOT_COMPASS_HASH_SECTION_RE = /^\s*#{1,6}\s+(direction|where we are|possible developments|next move)\s*()$/i;
const PLOT_COMPASS_BOLD_HEADING_RE = /^\s*(?:#{1,6}\s+)?(?:\*\*|__)[^*_\n]{1,60}?(?::\s*(?:\*\*|__)|(?:\*\*|__)\s*:)/;
const PLOT_COMPASS_OTHER_HEADING_RE = /^\s*(?:#{1,6}\s+|(?:\*\*|__)[^*_\n]{1,60}(?:\*\*|__)\s*:?\s*$)/;
const PLOT_COMPASS_CHOICE_RE = /^\s*(?:[-*+]\s+)?(?:\*\*|__)?\(?(\d{1,2})[.):](?:\*\*|__)?\s+(\S.*)$/;
const PLOT_COMPASS_PICK_RE = /^\s*[[(]?\s*(?:(?:option|choice|direction|development|go with|pick)\s*)?#?(\d{1,2})\b/i;
const PLOT_COMPASS_NAMED_PICK_RE = /\b(?:option|choice|direction|development)\s*#?(\d{1,2})\b/i;
const PLOT_COMPASS_MOVE_LINE_RE = /^(?:#{1,6}\s+)?(?:[-+]\s+)?(?:(?:go with|pick)\s+)?(?:(?:option|choice|direction|development)\s*)?#?\(?\d{1,2}\b/i;

export function normalizePlotCompassChoiceText(value = '') {
    return String(value ?? '').replaceAll(/[*_`~]+/g, '').replaceAll(/\s+/g, ' ').trim();
}

/**
 * Read the numbered directions under 'Possible developments' and the direction the note's
 * 'Next move' recommends. Notes without that heading fall back to their numbered lines.
 * @returns {{ choices: { number: number, text: string }[], pick: number | null }}
 */
export function parsePlotCompassChoices(content = '') {
    const lines = String(content ?? '').replaceAll(/\r\n?/g, '\n').split('\n');
    const sectioned = [];
    const loose = [];
    let section = '';
    let sawDevelopments = false;
    let nextMove = '';
    for (const line of lines) {
        const heading = line.match(PLOT_COMPASS_SECTION_RE) ?? line.match(PLOT_COMPASS_HASH_SECTION_RE);
        if (heading) {
            section = heading[1].toLowerCase();
            if (section === 'possible developments') sawDevelopments = true;
            if (section === 'next move') nextMove = heading[2] || '';
            continue;
        }
        if (PLOT_COMPASS_BOLD_HEADING_RE.test(line)) {
            section = 'other';
            continue;
        }
        if (section === 'next move' && !nextMove.trim()) nextMove = line;
        const choice = line.match(PLOT_COMPASS_CHOICE_RE);
        if (!choice) continue;
        const entry = { number: Number(choice[1]), text: normalizePlotCompassChoiceText(choice[2]) };
        if (!entry.text) continue;
        if (section === 'possible developments') sectioned.push(entry);
        else if (section !== 'next move') loose.push(entry);
    }
    const seen = new Set();
    const choices = (sawDevelopments ? sectioned : loose).filter(entry => {
        if (seen.has(entry.number)) return false;
        seen.add(entry.number);
        return true;
    }).slice(0, PLOT_COMPASS_MAX_CHOICES);
    if (choices.length < 2) return { choices: [], pick: null };
    const move = normalizePlotCompassChoiceText(nextMove);
    const picked = Number((move.match(PLOT_COMPASS_PICK_RE) ?? move.match(PLOT_COMPASS_NAMED_PICK_RE))?.[1]);
    const pick = choices.some(entry => entry.number === picked) ? picked : null;
    return { choices, pick };
}

/** The user's stored pick, only while it still names a direction in the note's current text. */
export function getPlotCompassChoice(result) {
    const stored = result?.plotCompassChoice;
    if (!stored || typeof stored !== 'object') return null;
    const text = normalizePlotCompassChoiceText(stored.text);
    const number = Number(stored.number);
    if (!text) return null;
    const match = parsePlotCompassChoices(result.content).choices.find(entry => entry.number === number && entry.text === text);
    return match ?? null;
}

/** A current pick is useful even when the note itself is not sent as feedback. */
export function getPlotCompassChoiceDirective(result) {
    const choice = getPlotCompassChoice(result);
    return choice ? `[User's chosen direction]\n${choice.number}. ${choice.text}\nThe user picked this direction for the next response. Follow their choice.` : '';
}

/** Project a pick into prompt text without changing the saved note or its displayed suggestion. */
export function getPlotCompassContentWithChoice(result, { instruction = false, historical = false } = {}) {
    const content = String(result?.content ?? '');
    const choice = getPlotCompassChoice(result);
    if (!choice) return content;
    const lines = content.replaceAll(/\r\n?/g, '\n').split('\n');
    const projected = [];
    let replacingMove = false;
    for (const line of lines) {
        const heading = line.match(PLOT_COMPASS_SECTION_RE) ?? line.match(PLOT_COMPASS_HASH_SECTION_RE);
        if (heading?.[1].toLowerCase() === 'next move') {
            projected.push(`**Next move:** ${choice.number}. ${choice.text}`);
            replacingMove = true;
            continue;
        }
        const moveLine = replacingMove && PLOT_COMPASS_MOVE_LINE_RE.test(normalizePlotCompassChoiceText(line));
        if (replacingMove && !moveLine && (heading || PLOT_COMPASS_BOLD_HEADING_RE.test(line) || PLOT_COMPASS_OTHER_HEADING_RE.test(line))) replacingMove = false;
        if (!replacingMove) projected.push(line);
    }
    const label = historical ? '[User\'s chosen direction at the time]' : '[User\'s chosen direction]';
    const picked = instruction ? getPlotCompassChoiceDirective(result) : `${label}\n${choice.number}. ${choice.text}`;
    return `${projected.join('\n').trimEnd()}\n\n${picked}`;
}

export function normalizeChatroomReply(value = '') {
    return String(value ?? '').replaceAll(/\r\n?/g, '\n').trim().slice(0, CHATROOM_REPLY_MAX_CHARS);
}

/**
 * A message authored by the assistant (not the user, not a system note).
 * @param {object} message
 * @returns {boolean}
 */
export function isAssistantMessage(message) {
    return Boolean(message && !message.is_user && !message.is_system);
}

/**
 * A message that can host companion results (assistant or user, but not a system note).
 * @param {object} message
 * @returns {boolean}
 */
export function isValidCompanionMessage(message) {
    return Boolean(message && !message.is_system);
}

/**
 * Whether stored companion results on this message should still be listed and fed back.
 *
 * Hiding is a prompt-side decision: `is_system` drops the story text from context, but the
 * notes an agent wrote about that story still exist. Memory Shard depends on this - its own
 * "hide story above this shard" button hides every earlier shard's host message, so gating on
 * `is_system` here would erase every previous shard from the panel and from the shard's own
 * prior-notes window. Context selection keeps using isValidCompanionMessage / isAssistantMessage.
 * @param {object} message
 * @param {{ allowUserMessage?: boolean }} [options]
 * @returns {boolean}
 */
export function holdsReadableCompanionResults(message, { allowUserMessage = true } = {}) {
    return Boolean(message && (allowUserMessage || !message.is_user));
}

export function normalizeCompanionMacroSyntax(content = '') {
    return String(content ?? '')
        .replace(ESCAPED_MACRO_OPEN_RE, '{{')
        .replace(ESCAPED_MACRO_CLOSE_RE, '}}')
        .replace(ENTITY_OPEN_BRACE_RE, '{')
        .replace(ENTITY_CLOSE_BRACE_RE, '}');
}

export function getActiveCompanionResults(message) {
    const swipeInfo = !message?.is_user
        && typeof message?.swipe_id === 'number'
        && Array.isArray(message?.swipe_info)
        ? message.swipe_info[message.swipe_id]
        : null;
    const stored = swipeInfo?.extra && Object.hasOwn(swipeInfo.extra, COMPANION_RESULTS_EXTRA_KEY)
        ? swipeInfo.extra[COMPANION_RESULTS_EXTRA_KEY]
        : message?.extra?.[COMPANION_RESULTS_EXTRA_KEY];

    return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
}

export const COMPANION_PROMPT_KEY_PREFIX = 'inchat_agent_companion_';
export const COMPANION_HISTORY_PROMPT_KEY_PREFIX = `${COMPANION_PROMPT_KEY_PREFIX}history_`;

/** The persisted account preference uses opaque Agent IDs, including IDs of removed Agents. */
export function getExcludedCompanionPromptIds(extensionSettings) {
    const ids = extensionSettings?.inChatAgents?.excludedCompanionPromptIds;
    return new Set(Array.isArray(ids)
        ? ids.filter(id => typeof id === 'string' && id.length > 0 && id === id.trim())
        : []);
}

/** Where kept notes go: the newest reply, the reply each note was written for, or one labelled block. */
export const COMPANION_CHAT_HISTORY_PLACEMENTS = Object.freeze(['latest', 'source', 'block']);

export function normalizeCompanionChatHistoryPlacement(value) {
    return COMPANION_CHAT_HISTORY_PLACEMENTS.includes(value) ? value : 'latest';
}

/**
 * Normalises the Position, Depth, Role and scan copied from an agent for a kept-notes block.
 * @param {object} injection
 * @returns {{ position: number, depth: number, role: number, scan: boolean }}
 */
export function normalizeCompanionChatHistoryInjection(injection) {
    const source = injection && typeof injection === 'object' ? injection : {};
    const whole = (value, fallback, min, max) => {
        const number = Number(value);
        return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.floor(number))) : fallback;
    };
    return {
        position: whole(source.position, 1, 0, 2),
        depth: whole(source.depth, 1, 0, 99),
        role: whole(source.role, 0, 0, 2),
        scan: source.scan === true,
    };
}

/**
 * Resolves the injection a kept-notes block uses: the agent's own Position, Depth, Role and scan
 * fields, or In Chat at the companion's own depth when it sets one (Depth Insertion).
 * @param {object|null|undefined} injection Agent injection config.
 * @param {object|null|undefined} companion Companion config.
 * @returns {{ position: number, depth: number, role: number, scan: boolean }}
 */
export function resolveCompanionChatHistoryInjection(injection, companion) {
    const normalized = normalizeCompanionChatHistoryInjection(injection);
    const raw = companion?.chatHistoryInsertDepth;
    if (raw === null || raw === undefined || raw === '') return normalized;
    const depth = Number(raw);
    if (!Number.isFinite(depth)) return normalized;
    return { ...normalized, position: 1, depth: Math.min(99, Math.max(0, Math.floor(depth))) };
}

/**
 * Builds the labelled kept-notes blocks for Companions that send their notes as one block.
 * @param {{ agentId: string, placement: string, injection: object|null, contribution: { name: string, content: string }, worldInfoContent?: string }[]} entries
 * @param {(entry: object) => string} [getContent]
 * @returns {{ key: string, agentId: string, name: string, content: string, worldInfoContent?: string, position: number, depth: number, role: number, scan: boolean }[]}
 */
export function buildCompanionChatHistoryBlocks(entries = [], getContent = entry => entry.contribution?.content) {
    const blocks = new Map();
    for (const entry of entries) {
        if (entry?.placement !== 'block') continue;
        const content = String(getContent(entry) ?? '').trim();
        const worldInfoContent = String(entry.worldInfoContent ?? content).trim();
        if (!content && !worldInfoContent) continue;
        const block = blocks.get(entry.agentId) ?? {
            key: `${COMPANION_HISTORY_PROMPT_KEY_PREFIX}${entry.agentId}`,
            agentId: entry.agentId,
            name: entry.contribution?.name || 'Companion',
            notes: [],
            scanNotes: [],
            ...normalizeCompanionChatHistoryInjection(entry.injection),
        };
        if (content) block.notes.push(content);
        if (worldInfoContent) block.scanNotes.push(worldInfoContent);
        blocks.set(entry.agentId, block);
    }
    return [...blocks.values()].map(({ notes, scanNotes, ...block }) => {
        const label = `[${block.name} - kept notes]\n`;
        const content = notes.length ? label + notes.join('\n\n') : '';
        const worldInfoContent = scanNotes.length ? label + scanNotes.join('\n\n') : '';
        return { ...block, content, ...(worldInfoContent !== content ? { worldInfoContent } : {}) };
    });
}

export function isRetainedCompanionResult(result) {
    return Boolean(
        result
        && result.status === 'done'
        && result.includeInChatHistory === true
        && String(result.content ?? '').trim()
        && !isEmptyOutputSentinel(result.content),
    );
}

/**
 * Whether a hidden host has retained Companion output configured to remain in context.
 * @param {object} message
 * @param {Set<string>} [excludedPromptIds]
 * @returns {boolean}
 */
export function hasCompanionChatHistoryForHiddenHost(message, excludedPromptIds) {
    if (!message?.is_system || message?.is_user) {
        return false;
    }

    return Object.entries(getActiveCompanionResults(message))
        .some(([id, result]) => !excludedPromptIds?.has(id) && isRetainedCompanionResult(result) && result.keepInChatHistoryWhenHostHidden === true);
}

/**
 * Uses explicit policies when supplied, otherwise the latest retained result for each Companion.
 * @param {object[]} policyMessages
 * @param {Record<string, object>|null} policies
 * @param {Set<string>} [excludedPromptIds]
 * @returns {Map<string, object>}
 */
function collectCompanionHistoryPolicies(policyMessages = [], policies = null, excludedPromptIds) {
    const policyByAgent = new Map(policies ? Object.entries(policies) : []);

    for (const message of policies ? [] : policyMessages) {
        if (!message || message.is_user) continue;

        for (const [agentId, result] of Object.entries(getActiveCompanionResults(message))) {
            if (!excludedPromptIds?.has(agentId) && isRetainedCompanionResult(result)) {
                policyByAgent.set(agentId, result);
            }
        }
    }

    return policyByAgent;
}

/**
 * Whether a Companion note may enter a prompt written for these group members. Notes made in a group chat
 * record who heard everything they read; notes without that record, and prompts for no particular member, pass.
 * @param {object} result Companion result
 * @param {string[]|null|undefined} viewers Avatars of the members the prompt is for
 * @returns {boolean}
 */
export function companionNoteReaches(result, viewers) {
    const heard = result?.groupHeard?.by;
    if (!Array.isArray(viewers) || !Array.isArray(heard)) return true;
    return viewers.every(avatar => heard.includes(avatar));
}

/**
 * Selects the latest retained results for each Companion across the supplied candidate messages.
 * @param {object[]} messages
 * @param {{ policyMessages?: object[], policies?: Record<string, object>|null, excludedPromptIds?: Set<string>, viewers?: string[]|null }} options
 * @returns {Map<object, Set<string>>}
 */
export function selectCompanionChatHistory(messages = [], { policyMessages = messages, policies = null, excludedPromptIds, viewers = null } = {}) {
    const policyByAgent = collectCompanionHistoryPolicies(policyMessages, policies, excludedPromptIds);
    const candidatesByAgent = new Map();

    for (const message of messages) {
        if (!message || message.is_user) continue;

        for (const [agentId, result] of Object.entries(getActiveCompanionResults(message))) {
            if (excludedPromptIds?.has(agentId) || !isRetainedCompanionResult(result) || !companionNoteReaches(result, viewers)) continue;

            if (!message.is_system || result.keepInChatHistoryWhenHostHidden === true) {
                const candidates = candidatesByAgent.get(agentId) ?? [];
                candidates.push({ message, result });
                candidatesByAgent.set(agentId, candidates);
            }
        }
    }

    const selections = new Map();
    for (const [agentId, candidates] of candidatesByAgent) {
        const policy = policyByAgent.get(agentId) ?? candidates.at(-1)?.result ?? {};
        const depth = Math.max(1, Math.floor(Number(policy.chatHistoryDepth) || 1));
        const selected = policy.includeAllChatHistory === false
            ? candidates.slice(-depth)
            : candidates;

        for (const { message } of selected) {
            const agentIds = selections.get(message) ?? new Set();
            agentIds.add(agentId);
            selections.set(message, agentIds);
        }
    }

    return selections;
}

/**
 * Collects retained Companion content selected for a prompt-only chat message.
 * @param {object} message
 * @param {(content: string) => string} resolveMacros
 * @param {{ agentIds?: Set<string>|null }} options
 * @returns {{ identifier: string, name: string, role: string, content: string, kind: string }[]}
 */
export function getCompanionChatHistoryContributions(message, resolveMacros = content => content, { agentIds = null } = {}) {
    if (!message || message.is_user || (message.is_system && !(agentIds instanceof Set))) {
        return [];
    }

    return Object.entries(getActiveCompanionResults(message))
        .filter(([agentId, result]) => isRetainedCompanionResult(result) && (!(agentIds instanceof Set) || agentIds.has(agentId)))
        .map(([agentId, result]) => ({
            identifier: `inchat_agent_companion_history_${agentId}`,
            name: String(result.agentName ?? 'Companion').trim() || 'Companion',
            role: 'assistant',
            content: String(resolveMacros(normalizeCompanionMacroSyntax(getPlotCompassContentWithChoice(result, { historical: true }))) ?? '').trim(),
            kind: 'retained-history',
        }))
        .filter(contribution => contribution.content);
}

/**
 * Collects selected retained notes across messages and decides where each one goes.
 * Each note is resolved against its original host first. 'latest' notes go to the newest
 * selected host, 'source' notes stay on their own visible reply (falling back to that host),
 * and 'block' notes get no host because they are sent as one labelled block instead.
 * @param {object[]} messages
 * @param {Map<object, Set<string>>} selections
 * @param {(message: object) => ((content: string) => string)} getMacroResolver
 * @param {(message: object) => boolean} canHost
 * @param {{ policyMessages?: object[], policies?: Record<string, object>|null }} options
 * @returns {{ host: object|null, entries: { message: object, contribution: { identifier: string, name: string, role: string, content: string, kind: string }, agentId: string, placement: string, host: object|null, injection: object|null }[] }}
 */
export function consolidateCompanionChatHistory(messages = [], selections = new Map(), getMacroResolver = () => content => content, canHost = () => true, { policyMessages = messages, policies = null } = {}) {
    const policyByAgent = collectCompanionHistoryPolicies(policyMessages, policies);
    let host = null;
    const entries = [];

    for (const message of messages) {
        const agentIds = selections.get(message);
        if (!(agentIds instanceof Set)) continue;

        const results = getActiveCompanionResults(message);
        for (const contribution of getCompanionChatHistoryContributions(message, getMacroResolver(message), { agentIds })) {
            const agentId = contribution.identifier.slice(COMPANION_HISTORY_PROMPT_KEY_PREFIX.length);
            const policy = policyByAgent.get(agentId) ?? results[agentId] ?? {};
            const placement = normalizeCompanionChatHistoryPlacement(policy.chatHistoryPlacement);
            if (placement !== 'block' && canHost(message)) {
                host = message;
            }
            entries.push({
                message,
                contribution,
                agentId,
                placement,
                host: null,
                injection: placement === 'block'
                    ? normalizeCompanionChatHistoryInjection(policy.chatHistoryInjection ?? results[agentId]?.chatHistoryInjection)
                    : null,
            });
        }
    }

    if (entries.length === 0 || entries.some(entry => entry.placement !== 'block')) {
        host ??= messages.findLast(message => message && !message.is_user && canHost(message)) ?? null;
    }

    for (const entry of entries) {
        if (entry.placement === 'block') continue;
        entry.host = entry.placement === 'source' && !entry.message.is_system && canHost(entry.message)
            ? entry.message
            : host;
    }

    if (entries.length > 0 && !entries.some(entry => entry.host && entry.host === host)) {
        host = null;
    }

    return { host, entries };
}

/**
 * Builds the prompt-only assistant message containing retained companion results.
 * @param {object} message
 * @param {(content: string) => string} resolveMacros
 * @param {{ agentIds?: Set<string>|null, includeOriginal?: boolean }} options
 * @returns {string}
 */
export function projectCompanionChatHistory(message, resolveMacros = content => content, { agentIds = null, includeOriginal = true } = {}) {
    const originalMessage = String(message?.mes ?? '');
    const retainedContent = getCompanionChatHistoryContributions(message, resolveMacros, { agentIds })
        .map(contribution => contribution.content);

    if (retainedContent.length === 0) {
        return includeOriginal ? originalMessage : '';
    }

    return [includeOriginal ? originalMessage : '', ...retainedContent].filter(Boolean).join('\n\n');
}

// Neconyan: the fixed messages a companion run can fail with. New failures also store their kind
// on the result; notes saved before kinds existed are classified from these texts instead.
export const COMPANION_FAILURE_MESSAGES = Object.freeze({
    cancelled: 'Cancelled.',
    interrupted: 'Interrupted before completion.',
    empty: 'Companion returned no output.',
    refusal: 'The model refused to write this note. Try another connection or model.',
    limit: 'The reply reached its output limit. Increase the limit and try again.',
    dependency: 'A required companion did not complete. Run it successfully before retrying.',
    cycle: 'These companion dependencies form a cycle. Remove a circular dependency and try again.',
    invalid: 'Tracker repair returned invalid output.',
});

// Shorter wordings the server-side roleplay runner saves for the same failures.
const COMPANION_FAILURE_MESSAGE_ALIASES = Object.freeze({
    'The reply reached its output limit.': 'limit',
    'A required companion did not complete.': 'dependency',
    'Companion dependencies form a cycle.': 'cycle',
});

export const COMPANION_FAILURE_KINDS = Object.freeze([...Object.keys(COMPANION_FAILURE_MESSAGES), 'api', 'other']);

// Failures that another attempt can fix without the user changing anything first.
export const RETRYABLE_COMPANION_FAILURE_KINDS = Object.freeze(['api', 'empty', 'interrupted', 'dependency']);

// Each wording states the prompt and context sizes, so the room left for a reply is known.
const CONTEXT_OVERFLOW_PATTERNS = [
    /request exceeds the context window: prompt \((?<prompt>\d+) tokens\) \+ max tokens \(\d+\) exceeds the context \((?<context>\d+)\)/i,
    /maximum context length is (?<context>\d+) tokens and your request has (?<prompt>\d+) input tokens/i,
    /maximum context length is (?<context>\d+) tokens[.,] however,? you requested (?:about )?\d+ tokens \((?<prompt>\d+) (?:in the messages|in your prompt|of text input)[,;] \d+ (?:in|for) the (?:completion|output)\)/i,
    /input length and `?max_tokens`? exceed context limit: (?<prompt>\d+) \+ \d+ > (?<context>\d+)/i,
];
const CONTEXT_OVERFLOW_MARGIN = 64;

/**
 * Only an explicit prompt-plus-output rejection gives a safe smaller allowance.
 * The provider's own suggestion wins; otherwise it is the context minus the prompt.
 */
export function outputTokenRetryLimit(message, requested, chatLimit) {
    if (!Number.isSafeInteger(requested) || typeof message !== 'string') return null;
    const sizes = CONTEXT_OVERFLOW_PATTERNS.map(pattern => pattern.exec(message)?.groups).find(Boolean);
    if (!sizes) return null;
    const maximum = /send a smaller max_tokens/i.test(message)
        ? Number(/send a smaller max_tokens \(at most (\d+) here\)/i.exec(message)?.[1])
        : Number(sizes.context) - Number(sizes.prompt) - CONTEXT_OVERFLOW_MARGIN;
    if (!Number.isSafeInteger(maximum) || maximum <= 0 || maximum >= requested) return null;
    const chat = typeof chatLimit === 'string' && /^\d+$/.test(chatLimit) ? Number(chatLimit) : chatLimit;
    return Number.isSafeInteger(chat) && chat > 0 ? Math.min(chat, maximum) : maximum;
}

function normalizeCompanionFailureKind(kind) {
    const value = String(kind ?? '').trim();
    return COMPANION_FAILURE_KINDS.includes(value) ? value : '';
}

/**
 * The failure kind named by one of the fixed failure messages, or an empty string.
 * @param {string} message
 * @returns {string}
 */
export function classifyCompanionFailureMessage(message) {
    const text = String(message ?? '').trim();
    return Object.entries(COMPANION_FAILURE_MESSAGES).find(([, known]) => known === text)?.[0]
        ?? (Object.hasOwn(COMPANION_FAILURE_MESSAGE_ALIASES, text) ? COMPANION_FAILURE_MESSAGE_ALIASES[text] : '');
}

/**
 * Why the latest run of a companion failed, whether it left no note or kept an older one.
 * Failures saved before kinds existed and with an unfamiliar message came from the connection.
 * @param {object} [result]
 * @returns {{ kind: string, message: string, keptNote: boolean }|null}
 */
export function getCompanionResultFailure(result) {
    if (!result || typeof result !== 'object') {
        return null;
    }

    if (result.status === 'error' || result.status === 'cancelled') {
        const message = String(result.error ?? '').trim()
            || (result.status === 'cancelled' ? COMPANION_FAILURE_MESSAGES.cancelled : 'Companion run failed.');
        const kind = normalizeCompanionFailureKind(result.failureKind)
            || classifyCompanionFailureMessage(message)
            || (result.status === 'cancelled' ? 'cancelled' : 'api');
        return { kind, message, keptNote: false };
    }

    const lastRunError = String(result.lastRunError ?? '').trim();
    if (result.status === 'done' && lastRunError) {
        const kind = normalizeCompanionFailureKind(result.lastRunFailureKind)
            || classifyCompanionFailureMessage(lastRunError)
            || 'api';
        return { kind, message: lastRunError, keptNote: true };
    }

    return null;
}

/**
 * Whether the latest run failed for a reason that running it again can fix.
 * @param {object} [result]
 * @returns {boolean}
 */
export function isRetryableCompanionFailure(result) {
    const failure = getCompanionResultFailure(result);
    return Boolean(failure && RETRYABLE_COMPANION_FAILURE_KINDS.includes(failure.kind));
}

function isPlainCompanionResults(value) {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/**
 * Every stored copy of a message's companion results: the message itself and each swipe.
 * @param {object} message
 * @returns {object[]}
 */
export function getCompanionResultStores(message) {
    const stores = [];
    if (isPlainCompanionResults(message?.extra?.[COMPANION_RESULTS_EXTRA_KEY])) {
        stores.push(message.extra[COMPANION_RESULTS_EXTRA_KEY]);
    }
    if (!message?.is_user && Array.isArray(message?.swipe_info)) {
        for (const swipeInfo of message.swipe_info) {
            const stored = swipeInfo?.extra?.[COMPANION_RESULTS_EXTRA_KEY];
            if (isPlainCompanionResults(stored) && !stores.includes(stored)) {
                stores.push(stored);
            }
        }
    }
    return stores;
}

function isKeepableCompanionNote(agentId, result) {
    return Boolean(
        result?.status === 'done'
        && String(result.content ?? '').trim()
        && !isSuppressedCompanionResult(agentId, result),
    );
}

/**
 * Works out which saved companion notes a clean-up removes. With keepLatest, each companion keeps
 * the messages holding its newest readable notes and everything after them; only older messages lose
 * that companion's notes. Without it, every note from the chosen companions goes. A companion that
 * is running on a message is never touched there.
 * @param {object[]} messages
 * @param {{ agentIds?: Iterable<string>|null, keepLatest?: boolean, olderNotesToKeep?: number, protectedMessageIndex?: number }} [options]
 * @returns {{ targets: { messageIndex: number, agentIds: string[] }[], counts: Map<string, number>, names: Map<string, string>, total: number }}
 */
export function planCompanionNoteCleanup(messages = [], { agentIds = null, keepLatest = true, olderNotesToKeep = 0, protectedMessageIndex = -1 } = {}) {
    const chosen = agentIds ? new Set(agentIds) : null;
    const newestNoteIndex = new Map();
    const readableCounts = new Map();
    const keepCount = 1 + (Number.isFinite(olderNotesToKeep) ? Math.max(0, Math.trunc(olderNotesToKeep)) : 0);
    const names = new Map();

    if (keepLatest) {
        for (let index = messages.length - 1; index >= 0; index--) {
            for (const [agentId, result] of Object.entries(getActiveCompanionResults(messages[index]))) {
                const count = readableCounts.get(agentId) ?? 0;
                if (count < keepCount && isKeepableCompanionNote(agentId, result)) {
                    newestNoteIndex.set(agentId, index);
                    readableCounts.set(agentId, count + 1);
                }
            }
        }
    }

    const targets = [];
    const counts = new Map();
    for (let index = 0; index < messages.length; index++) {
        if (index === protectedMessageIndex) continue;
        const stores = getCompanionResultStores(messages[index]);
        const agentsHere = new Set(stores.flatMap(store => Object.keys(store)));
        const removable = [];
        for (const agentId of agentsHere) {
            if (chosen && !chosen.has(agentId)) continue;
            const copies = stores.map(store => store[agentId]).filter(Boolean);
            const name = copies.map(result => String(result?.agentName ?? '').trim()).find(Boolean);
            if (name && !names.has(agentId)) names.set(agentId, name);
            if (copies.some(result => result?.status === 'pending')) continue;
            if (keepLatest && !(index < (newestNoteIndex.get(agentId) ?? -1))) continue;
            removable.push(agentId);
            counts.set(agentId, (counts.get(agentId) ?? 0) + 1);
        }
        if (removable.length) {
            targets.push({ messageIndex: index, agentIds: removable });
        }
    }

    const total = targets.reduce((sum, target) => sum + target.agentIds.length, 0);
    return { targets, counts, names, total };
}
