import { cleanMewmoryCountView } from '../../mewmory/prompt-proof.js';
import { getCharacterChatName } from '../../character-names.js';
import { stripPromptOptionMarkers } from '../../prompt-options.js';
// Shared by the browser runner and the server Roleplay runner, so keep it free of DOM and app imports.

import { getTrackerMetadataKey, readTrackerMetadataValue } from './tracker-state.js';
import { CONTINUITY_CORRECTIONS_MACRO, CONTINUITY_NOTES_MACRO } from './continuity-link.js';

export const GROUP_CARDS_MACRO = 'group-cards';
export const ACTIVE_LORE_MACRO = 'active-lore';
export const ACTIVE_AUTHORS_NOTE_MACRO = 'active-authors-note';
export const TRACKER_STATE_MACRO = 'tracker-state';
export const SECRETS_TRACKER_MACRO = 'secrets-tracker';
export const PRESET_PROMPTS_MACRO = 'preset-prompts';
/** Group turn macros. Each one is empty outside a group chat. */
export const GROUP_TURN_MACROS = Object.freeze(['speakers', 'nextSpeaker', 'isLastSpeaker', 'whisperTargets', 'directorReason']);
/** Reply and run details every Agent prompt can read, filled by both runners. */
export const AGENT_MESSAGE_MACROS = Object.freeze([
    'currentMessage', 'lastMessage', 'latestMessage', 'response', 'currentResponse', 'latestResponse',
    'assistantMessage', 'assistantName', 'agentName', 'generationType', 'lengthTarget', 'targetLanguage',
]);
const PRESET_GLOBAL_ORDER_ID = '100001';
const PRESET_CONTENT_SLOTS = new Set(['chatHistory', 'dialogueExamples', 'worldInfoBefore', 'worldInfoAfter', 'charDescription', 'charPersonality', 'scenario', 'personaDescription']);
const GROUP_CARD_FIELDS = [['description', 'Description'], ['personality', 'Personality'], ['scenario', 'Scenario']];
const DEFAULT_TALKATIVENESS = 0.5;

let preparedMewmory = null;
let preparedLore = null;
let preparedPresetPrompts = null;

/** Remembers the memories Mewmory picked for the latest reply in a chat. */
export function setPreparedMewmoryContext(chatId, context) {
    preparedMewmory = chatId && context?.enabled ? { chatId: String(chatId), context } : null;
}

export function getPreparedMewmoryContext(chatId) {
    return preparedMewmory && chatId && preparedMewmory.chatId === String(chatId) ? preparedMewmory.context : null;
}

/** Remembers the lorebook entries that switched on for the latest reply in a chat. */
export function setPreparedActiveLore(chatId, lore) {
    preparedLore = chatId ? { chatId: String(chatId), lore: text(lore) } : null;
}

export function getPreparedActiveLore(chatId) {
    return preparedLore && chatId && preparedLore.chatId === String(chatId) ? preparedLore.lore : '';
}

/** Keep the main reply's resolved instructions through auxiliary Agent requests. */
export function setPreparedPresetPrompts(chatId, generationType, prompts) {
    preparedPresetPrompts = chatId && Array.isArray(prompts)
        ? { chatId: String(chatId), generationType, prompts: structuredClone(prompts) } : null;
}

export function getPreparedPresetPrompts(chatId, generationType) {
    return preparedPresetPrompts && chatId && preparedPresetPrompts.chatId === String(chatId)
        && preparedPresetPrompts.generationType === generationType ? preparedPresetPrompts.prompts : null;
}

function text(value) {
    return typeof value === 'string' ? value.trim() : '';
}

/**
 * {{full-mewmory}} is the memory the writer saw, {{mewmory-facts}} the character
 * sheets, story records and source passages, {{mewmory-interview}} the interviews
 * and subjective views. All three are empty when Mewmory is off for the chat.
 */
export function buildMewmoryMacros(context) {
    const enabled = Boolean(context?.enabled);
    const full = enabled ? [text(context.npcText), text(cleanMewmoryCountView(context.memoryText, context.suppression?.marker))].filter(Boolean).join('\n\n') : '';
    return {
        'full-mewmory': full,
        'mewmory-facts': enabled ? text(context.factsText) : '',
        'mewmory-interview': enabled ? text(context.interviewText) : '',
    };
}

export function usesAgentMacro(value, name) {
    const pattern = String(name ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return Boolean(pattern) && new RegExp(`\\{\\{\\s*${pattern}\\s*\\}\\}`, 'i').test(String(value ?? ''));
}

export function usesGroupCardsMacro(value) {
    return usesAgentMacro(value, GROUP_CARDS_MACRO);
}

function cardField(card, key) {
    const value = card?.data?.[key] ?? card?.[key];
    return typeof value === 'string' ? value : '';
}

function talkativeness(value) {
    const number = Number(value);
    if (value === null || value === undefined || value === '' || !Number.isFinite(number)) return null;
    const rounded = Math.round(Math.min(1, Math.max(0, number)) * 100) / 100;
    return rounded === DEFAULT_TALKATIVENESS ? null : rounded;
}

/**
 * Collects the card fields {{group-cards}} needs from every member of a group chat,
 * plus whether each one is away, is the Narrator and talks more or less than usual.
 */
export function captureGroupCards(members) {
    return (Array.isArray(members) ? members : []).map(member => {
        const chattiness = talkativeness(member?.talkativeness);
        return {
            name: getCharacterChatName(member?.card),
            muted: Boolean(member?.muted),
            ...(member?.away ? { away: true } : {}),
            ...(member?.narrator ? { role: 'narrator' } : {}),
            ...(chattiness !== null ? { talkativeness: chattiness } : {}),
            fields: Object.fromEntries(GROUP_CARD_FIELDS.map(([key]) => [key, cardField(member?.card, key)])),
        };
    }).filter(member => member.name);
}

function fillNames(value, name, userName) {
    return value.replace(/\{\{\s*char\s*\}\}/gi, name).replace(/\{\{\s*user\s*\}\}/gi, userName || '{{user}}');
}

function groupCardAttributes(member) {
    const chattiness = talkativeness(member.talkativeness);
    return [
        member.role === 'narrator' ? ' role="narrator"' : '',
        member.muted ? ' muted="true"' : '',
        member.away ? ' away="true"' : '',
        chattiness !== null ? ` talkativeness="${chattiness}"` : '',
    ].join('');
}

/**
 * One block per group member, in group order. Muted and away members are kept and marked,
 * because they can still appear in the scene.
 */
export function buildGroupCardsText(cards, userName = '') {
    return (Array.isArray(cards) ? cards : []).map(member => {
        const sections = GROUP_CARD_FIELDS
            .map(([key, label]) => [label, fillNames(text(member.fields?.[key]), member.name, userName)])
            .filter(([, value]) => value)
            .map(([label, value]) => `${label}:\n${value}`);
        const name = member.name.replace(/"/g, '\'');
        return `<character name="${name}"${groupCardAttributes(member)}>\n${sections.join('\n\n')}\n</character>`;
    }).join('\n\n');
}

function nameList(value) {
    return (Array.isArray(value) ? value : []).map(text).filter(Boolean);
}

/** The same macros keyed by lower-case name, as the server macro environment looks them up. */
export function lowerCaseMacroNames(macros) {
    return Object.fromEntries(Object.entries(macros ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
}

/**
 * Who speaks in the current group turn. `groupTurn` is { speakers, index, whisperTargets,
 * directorReason }, with speakers and whisper targets as display names in speaking order.
 * Every macro is empty outside a group chat.
 */
export function buildGroupTurnMacros(groupTurn = null) {
    const speakers = nameList(groupTurn?.speakers);
    const index = Number.isSafeInteger(groupTurn?.index) ? groupTurn.index : -1;
    const inTurn = speakers.length > 0 && index >= 0 && index < speakers.length;
    return {
        speakers: speakers.join(', '),
        nextSpeaker: inTurn ? speakers[index + 1] ?? '' : '',
        isLastSpeaker: inTurn ? String(index === speakers.length - 1) : '',
        whisperTargets: speakers.length ? nameList(groupTurn?.whisperTargets).join(', ') : '',
        directorReason: speakers.length ? text(groupTurn?.directorReason) : '',
    };
}

/**
 * The latest value each enabled tracker saved in the chat, read from the same
 * agent_<variable> keys {{getvar::agent_x}} uses. Trackers with nothing saved are left out.
 */
export function captureTrackerState(agents, metadata) {
    if (!metadata || typeof metadata !== 'object') return [];
    return (Array.isArray(agents) ? agents : [])
        .filter(agent => agent?.postProcess?.enabled !== false && agent?.postProcess?.type === 'extract')
        .map(agent => {
            const key = getTrackerMetadataKey(agent);
            return { name: String(agent.name ?? '').trim() || key, value: key ? text(readTrackerMetadataValue(metadata, key)) : '' };
        })
        .filter(tracker => tracker.value);
}

/** A secrets-only view, including renamed template copies and older secret_data trackers. */
export function captureSecretsTrackerState(agents, metadata) {
    return captureTrackerState((Array.isArray(agents) ? agents : []).filter(agent =>
        agent?.sourceTemplateId === 'tpl-secrets-tracker' || agent?.id === 'tpl-secrets-tracker'
        || getTrackerMetadataKey(agent) === 'agent_secret_data'), metadata);
}

export function buildTrackerStateText(trackers) {
    return (Array.isArray(trackers) ? trackers : [])
        .filter(tracker => text(tracker?.value))
        .map(tracker => `<tracker name="${String(tracker.name ?? '').replace(/"/g, '\'')}">\n${text(tracker.value)}\n</tracker>`)
        .join('\n\n');
}

/**
 * The written rules of the Chat Completion preset: every prompt switched on in the
 * prompt order that would be sent for this generation type, in preset order. Slots the
 * app fills with card, persona, lore or chat text are left out, as are switched-off prompts.
 * Assembly can supply resolved prompts and the injections actually placed around main.
 * This avoids rerunning extension filters, random macros or variable writes for a checker.
 */
export function capturePresetPrompts(settings, generationType = 'normal', { preparedPrompts, beforeMain = [], afterMain = [] } = {}) {
    const prompts = preparedPrompts ?? (Array.isArray(settings?.prompts) ? settings.prompts : []);
    const orders = Array.isArray(settings?.prompt_order) ? settings.prompt_order : [];
    const order = orders.find(entry => String(entry?.character_id) === PRESET_GLOBAL_ORDER_ID)?.order;
    if (!Array.isArray(order)) return [];
    const trigger = String(generationType || 'normal');
    const rule = prompt => text(stripPromptOptionMarkers(prompt?.content))
        ? [{ name: text(prompt.name) || text(prompt.identifier) || text(prompt.key), content: text(stripPromptOptionMarkers(prompt.content)) }] : [];
    return order.flatMap(item => {
        if (!item || PRESET_CONTENT_SLOTS.has(item.identifier)) return [];
        const prompt = prompts.find(entry => entry?.identifier === item.identifier);
        const triggers = prompt?.injection_trigger;
        const active = item.enabled === true && prompt && (!prompt.marker || preparedPrompts && item.identifier === 'main')
            && (!Array.isArray(triggers) || !triggers.length || triggers.includes(trigger));
        const rules = active ? rule(prompt) : [];
        return item.identifier === 'main'
            ? [...beforeMain.flatMap(rule), ...rules, ...afterMain.flatMap(rule)] : rules;
    });
}

export function buildPresetPromptsText(prompts) {
    return (Array.isArray(prompts) ? prompts : [])
        .filter(prompt => text(prompt?.content))
        .map(prompt => `<prompt name="${String(prompt.name ?? '').replace(/"/g, '\'')}">\n${text(prompt.content)}\n</prompt>`)
        .join('\n\n');
}

/** Every macro name an Agent prompt accepts on top of the shared macro registry. */
export function agentPromptMacroNames() {
    return [...AGENT_MESSAGE_MACROS, ...Object.keys(buildAgentContextMacros()), CONTINUITY_CORRECTIONS_MACRO];
}

/**
 * Dynamic macros that give an agent prompt its Mewmory memories, group member cards, the group turn,
 * the lorebook entries and Author's Note in effect for the reply, the saved tracker state,
 * the latest Continuity Companion note and the enabled preset prompts.
 * Lore, the note and the preset prompts keep their own {{char}} and {{user}} names filled in.
 */
export function buildAgentContextMacros({ mewmory = null, groupCards = null, groupTurn = null, userName = '', charName = '', lore = '', authorsNote = '', trackers = null, secretsTrackers = null, continuityNotes = '', presetPrompts = null } = {}) {
    const names = value => {
        const filled = text(value);
        return filled && charName ? fillNames(filled, charName, userName) : filled;
    };
    return {
        ...buildMewmoryMacros(mewmory),
        ...buildGroupTurnMacros(groupTurn),
        [GROUP_CARDS_MACRO]: buildGroupCardsText(groupCards, userName),
        [ACTIVE_LORE_MACRO]: names(lore),
        [ACTIVE_AUTHORS_NOTE_MACRO]: names(authorsNote),
        [TRACKER_STATE_MACRO]: buildTrackerStateText(trackers),
        [SECRETS_TRACKER_MACRO]: buildTrackerStateText(secretsTrackers),
        [CONTINUITY_NOTES_MACRO]: text(continuityNotes),
        [PRESET_PROMPTS_MACRO]: names(buildPresetPromptsText(presetPrompts)),
    };
}
