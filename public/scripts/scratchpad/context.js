import { chat, chat_metadata, characters, getCurrentChatId, name1, substituteParams, this_chid, unshallowCharacter } from '../../script.js';
import { getGroupMembers, groups, selected_group } from '../group-chats.js';
import { buildAssistantKnowledge } from '../neconyan-assistant-knowledge.js';
import {
    getActiveConversationBranch,
    getConversationGroupById,
    getConversationGroupIdForAvatar,
    getConversationPersonaId,
    getConversationThreadKey,
} from '../neconyan-conversation/context.js';
import { composeConversationPersonaDescription, getConversationPersonaName } from '../neconyan-conversation/personas.js';
import { getSettings as getConversationSettings } from '../neconyan-conversation/settings-store.js';
import { conversationState } from '../neconyan-conversation/state.js';
import { power_user } from '../power-user.js';
import { user_avatar } from '../personas.js';
import { t } from '../i18n.js';
import { getRoleplaySourceId } from '../roleplay-save-chain.js';
import { getTokenCountAsync } from '../tokenizers.js';
import { isKnownLorebook } from '../lorebook-links.js';
import { loadWorldInfo, selected_world_info, world_info, world_info_budget, world_info_budget_cap, world_info_case_sensitive, world_info_depth, world_info_match_whole_words, world_info_max_recursion_steps, world_info_recursive, world_names } from '../world-info.js';
import * as worldInfoModule from '../world-info.js';
import { getCardExcludedEntryKeys, normalizeCardEntryExclusions } from '../world-info-card-exclusions.js';
import { currentLimits, readCurrentPreset } from './preset.js';
import { checkCharacterCard } from './checks/card.js';
import { checkLorebook } from './checks/lorebook.js';
import { formatLorebookTrace, MAX_TRACE_CHARS, MAX_TRACE_LINES, traceLorebooks } from './checks/lorebook-trace.js';
import { checkPreset } from './checks/preset.js';
import { formatChecks, formatLorebookDetails, formatPresetValues, MAX_DETAIL_CHARS, MAX_DETAIL_LINES } from './checks/index.js';
import { sameSourceContext } from './source.js';
import { homePersonaChoice } from './home-persona.js';
import { shareScenarioNotes } from './scenario-note-references.js';
import { unsharedShareItems } from './share-request.js';
import { collectCompanionNotes, formatCompanionNotes } from './companion-notes.js';
import {
    applyAuthorsNoteChangeToSnapshot,
    applyCharacterChangeToSnapshot,
    applyChatChangeToMessages,
    applyLoreChangeToEntries,
    applyPersonaChangeToSnapshot,
    applyPresetChangeToSnapshot,
    canTryProposalInRehearsal,
    characterMatchesProposal,
    formatRehearsalChangeNote,
    loreChangeKey,
    rehearsalChangeKind,
    rehearsalMessageRef,
} from './rehearsal-preview.js';

export { clearHomePersonaChoice, noteHomePersonaChoice } from './home-persona.js';

export const MAX_CONTEXT_BYTES = 1_400_000;
// Room kept for the chat messages when 'Last prompt sent' is shared, and the least room worth sharing it in.
const LAST_PROMPT_RESERVE_BYTES = 128 * 1024;
const LAST_PROMPT_MIN_BYTES = 8 * 1024;
const MAX_LORE_ENTRIES = 40;
const MAX_LORE_CHARS = 24_000;
const LORE_SCAN_MESSAGES = 5;
let notebookSource = null;

/** Note discussions have their own sessions and never borrow the open story's context. */
export function setNotebookSource(note = null) {
    notebookSource = note ? { kind: 'notebook', key: `notebook:${note.notebookId}:${note.noteId}`,
        label: clipLabel(note.title || 'Note discussion'), notebookId: note.notebookId, noteId: note.noteId } : null;
}
const CARD_FIELDS = [
    ['description', 'Description'],
    ['personality', 'Personality'],
    ['scenario', 'Scenario'],
    ['first_mes', 'First message'],
    ['alternate_greetings', 'Alternate greetings'],
    ['group_only_greetings', 'Group-only greetings'],
    ['mes_example', 'Example messages'],
    ['creator_notes', 'Creator\'s notes'],
    ['system_prompt', 'System prompt'],
    ['post_history_instructions', 'Post-history instructions'],
];
const CARD_TOP_LEVEL_FIELDS = { creator_notes: 'creatorcomment' };

function clipLabel(text) {
    return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
}

/** Only user and character placeholders; no macro can read the hidden story. */
function substituteSourceNames(text, names) {
    return String(text ?? '')
        .replace(/\{\{\s*user\s*\}\}/gi, () => names.user)
        .replace(/\{\{\s*char\s*\}\}/gi, () => names.character);
}

function characterByAvatar(avatar) {
    return characters.find(item => item?.avatar === avatar) || null;
}

/**
 * Describes the visible chat, or General when no story chat is visible.
 * The key guards live context; the scope shares sessions across a character's chats.
 */
export function currentSource() {
    if (notebookSource) return notebookSource;
    if (globalThis.document?.body?.classList.contains('neconyan-home-visible')) return generalSource({ personaId: homePersonaIsLocked() ? power_user.default_persona || '' : user_avatar || '' });
    if (conversationState.conversationWorkspaceOpen) {
        const avatar = conversationState.conversationSelectedAvatar || '';
        if (!avatar) return generalSource();
        const groupId = getConversationGroupIdForAvatar(avatar) || '';
        const branch = getActiveConversationBranch(avatar, { create: false, groupId });
        if (!branch?.id) return characterByAvatar(avatar)
            ? generalSource({ avatar, contextMode: 'conversation', personaId: getConversationPersonaId() }) : generalSource();
        const group = groupId ? getConversationGroupById(groupId) : null;
        const name = group?.name || characterByAvatar(avatar)?.name || 'Conversation';
        return {
            kind: 'conversation',
            key: `conversation:${getConversationThreadKey(avatar, groupId)}:${branch.id}`,
            label: clipLabel(`${name} - ${branch.name || 'Conversation'}`),
            avatar,
            groupId,
            branchId: branch.id,
            personaId: getConversationPersonaId(),
            scope: { kind: groupId ? 'group' : 'character', id: groupId || avatar },
        };
    }

    const chatId = getCurrentChatId();
    const character = characters[this_chid];
    if (!chatId) return generalSource({ avatar: selected_group ? '' : character?.avatar });
    if (selected_group) {
        const group = groups.find(item => item.id === selected_group);
        const id = getRoleplaySourceId({ group: true, chat: chatId });
        const legacyKey = `group:${selected_group}:${chatId}`;
        return {
            kind: 'roleplay',
            key: id ? `roleplay:${id}:group:${selected_group}` : legacyKey,
            ...(id ? { legacyKey } : {}),
            label: clipLabel(`${group?.name || 'Group chat'} - ${chatId}`),
            groupId: selected_group,
            chatId,
            scope: { kind: 'group', id: String(selected_group) },
        };
    }
    if (!character?.avatar) return generalSource();
    const id = getRoleplaySourceId({ group: false, avatar: character.avatar, chat: chatId });
    const legacyKey = `character:${character.avatar}:${chatId}`;
    return {
        kind: 'roleplay',
        key: id ? `roleplay:${id}` : legacyKey,
        ...(id ? { legacyKey } : {}),
        label: clipLabel(`${character.name} - ${chatId}`),
        avatar: character.avatar,
        chatId,
        scope: { kind: 'character', id: character.avatar },
    };
}

function generalSource({ avatar = '', contextMode = 'roleplay', personaId = user_avatar || '' } = {}) {
    return { kind: 'general', key: 'general', label: t`General Scratchpad`, contextMode, personaId,
        ...(characterByAvatar(avatar) ? { avatar } : {}) };
}

function homeChatOpen() {
    return Boolean(globalThis.document?.body?.classList.contains('neconyan-home-visible') && (getCurrentChatId() || chat.length));
}

function homePersonaIsLocked() {
    if (!homeChatOpen() || !user_avatar || homePersonaChoice() === user_avatar) return false;
    if (chat_metadata.persona === user_avatar) return true;
    const character = characters[this_chid]?.avatar;
    return power_user.persona_descriptions?.[user_avatar]?.connections?.some(connection =>
        connection.type === 'character' && connection.id === character || connection.type === 'group' && String(connection.id) === String(selected_group)) || false;
}

export function wireSource(source) {
    return source ? { kind: source.kind, key: source.key, label: source.label, ...(source.legacyKey ? { legacyKey: source.legacyKey } : {}), ...(source.scope ? { scope: source.scope } : {}),
        ...(source.kind === 'general' ? Object.fromEntries(['avatar', 'contextMode', 'personaId'].filter(field => source[field] !== undefined).map(field => [field, source[field]])) : {}) } : null;
}

export function sameChat(source, other) {
    return sameSourceContext(source, other);
}

export function picksMatchSource(settings, source) {
    return !settings.pickedSource || sameChat(settings.pickedSource, source);
}

export function isCurrentSource(source) {
    const live = currentSource();
    return sameSourceContext(source, live);
}

function requireCurrentSource(source) {
    if (!isCurrentSource(source)) throw new Error(t`The Scratchpad context changed. Return to it before sending.`);
}

export function sourceUserName(source) {
    if (source?.kind === 'general' && source.contextMode !== 'conversation' && homePersonaIsLocked()) return String(power_user.personas?.[source.personaId] || 'User');
    return source?.kind === 'conversation' || source?.contextMode === 'conversation' ? getConversationPersonaName(source.personaId, name1) : name1;
}

function sourcePersonaDescription(source) {
    if (source.kind === 'conversation' || source.contextMode === 'conversation') return composeConversationPersonaDescription(source.personaId, source);
    if (source.kind !== 'general') return power_user.persona_description;
    const descriptor = power_user.persona_descriptions?.[source.personaId];
    if (homePersonaIsLocked() || (homeChatOpen() && Boolean(source.personaId) && source.personaId === homePersonaChoice())) return descriptor?.description || '';
    return descriptor ? descriptor.description ?? '' : power_user.persona_description;
}

export function sourcePersona(source) {
    if (!source || source.kind === 'notebook') return null;
    const avatar = source.kind === 'roleplay' ? user_avatar : source.personaId;
    const name = power_user.personas?.[avatar];
    return avatar && name ? { avatar, name } : null;
}

/** An empty name means the chat uses the active connection rather than a saved profile. */
export function sourceConnectionProfile(source) {
    return source?.kind === 'conversation'
        ? String(getConversationSettings(source.avatar, source).connection_profile || '').trim()
        : '';
}

/** Characters taking part in the source chat, as full character objects. */
export function sourceCharacters(source) {
    if (!source || source.kind === 'notebook') return [];
    if (source.kind === 'general') return [characterByAvatar(source.avatar)].filter(Boolean);
    if (source.kind === 'conversation') {
        if (source.groupId) {
            const members = getConversationGroupById(source.groupId)?.members || [];
            return members.map(characterByAvatar).filter(Boolean);
        }
        return [characterByAvatar(source.avatar)].filter(Boolean);
    }
    if (source.groupId) return getGroupMembers(source.groupId).filter(Boolean);
    return [characterByAvatar(source.avatar)].filter(Boolean);
}

/** The live message list of the source chat, numbered the way Scratchpad shows them. */
export function sourceMessages(source) {
    if (!source || source.kind === 'notebook' || source.kind === 'general') return [];
    if (source.kind === 'conversation') {
        const branch = getActiveConversationBranch(source.avatar, { ...source, create: false });
        const list = Array.isArray(branch?.messages) ? branch.messages : [];
        return list.map((message, index) => ({
            ref: String(message?.id ?? `i${index}`),
            number: index,
            name: message?.role === 'user' ? (message?.name || sourceUserName(source)) : (message?.name || (message?.role === 'system' ? 'System' : 'Character')),
            text: String(message?.mes ?? message?.content ?? ''),
            hidden: false,
            isUser: message?.role === 'user',
        }));
    }
    return chat.map((message, index) => {
        const item = {
            ref: String(index),
            number: index,
            name: message?.name || (message?.is_user ? name1 : 'Character'),
            text: String(message?.mes ?? ''),
            hidden: Boolean(message?.is_system),
            isUser: Boolean(message?.is_user),
        };
        const swipes = Array.isArray(message?.swipes) ? message.swipes : [];
        const current = Number.isInteger(message?.swipe_id) && message.swipe_id >= 0 && message.swipe_id < swipes.length
            ? message.swipe_id : swipes.indexOf(item.text);
        return { ...item, swipes: swipes.flatMap((text, swipe) => typeof text !== 'string' ? [] : [{
            ...item, ref: `${item.ref}:swipe:${swipe}`, messageRef: item.ref,
            swipe: swipe + 1, swipeCount: swipes.length, current: swipe === current,
            text: swipe === current ? item.text : text,
        }]) };
    });
}

function selectMessages(messages, settings, source) {
    const picked = Array.isArray(settings?.picked) ? settings.picked : [];
    if (picked.length) {
        if (!picksMatchSource(settings, source)) return { messages: [], picked: true };
        const wanted = new Set(picked);
        return { messages: messages.flatMap(item => {
            const swipes = (item.swipes ?? []).filter(swipe => wanted.has(swipe.ref));
            const current = wanted.has(item.ref) && !swipes.some(swipe => swipe.current);
            return [...(current ? [item] : []), ...swipes];
        }), picked: true };
    }
    const depth = Math.max(0, Number(settings?.depth) || 0);
    const pool = settings?.include?.hidden ? messages : messages.filter(item => !item.hidden);
    return { messages: depth ? pool.slice(-depth) : [], picked: false };
}

// A message rewritten or added under rehearsal is always shown, unless it is
// hidden and hidden messages are not shared.
function keepRehearsalMessage(selection, messages, ref, settings) {
    if (!ref) return selection;
    const item = messages.find(entry => entry.ref === ref);
    if (!item || (item.hidden && !settings?.include?.hidden)) return selection;
    if (selection.messages.some(entry => (entry.messageRef ?? entry.ref) === ref)) return selection;
    const at = selection.messages.findIndex(entry => entry.number > item.number);
    const list = [...selection.messages];
    list.splice(at < 0 ? list.length : at, 0, item);
    return { ...selection, messages: list };
}

function keyMatches(key, haystack, lowerHaystack) {
    const value = String(key ?? '').trim();
    if (!value) return false;
    const regex = /^\/(.+)\/([a-z]*)$/s.exec(value);
    if (regex) {
        try {
            return new RegExp(regex[1], regex[2].replace(/[gy]/g, '')).test(haystack);
        } catch {
            return false;
        }
    }
    return lowerHaystack.includes(value.toLowerCase());
}

export function loreOverrideKey(entry) {
    return `${entry.world}::${entry.uid}`;
}

/** Lorebooks shared by hand in General Scratchpad, in the order they were added. */
export function generalLorebooks(source, settings) {
    if (source?.kind !== 'general') return [];
    const listed = Array.isArray(settings?.lorebooks) ? settings.lorebooks : [settings?.lorebook];
    const books = listed.filter(book => typeof book === 'string').map(book => book.trim()).filter(Boolean);
    return [...new Set(books)];
}

export function generalLorebook(source, settings) {
    return generalLorebooks(source, settings)[0] || '';
}

function sourceLorebooks(source, settings) {
    if (source?.kind === 'general') return generalLorebooks(source, settings);
    const books = [];
    for (const character of sourceCharacters(source)) {
        books.push(character?.data?.extensions?.world);
        const filename = character.avatar?.replace(/\.[^.]+$/, '');
        const extra = world_info.charLore?.find(item => item.name === filename)?.extraBooks;
        if (Array.isArray(extra)) books.push(...extra);
    }
    if (source?.kind === 'conversation') {
        books.push(power_user.persona_descriptions?.[source.personaId]?.lorebook, getConversationSettings(source.avatar, source).lorebook_override);
    } else {
        books.push(...selected_world_info, power_user.persona_description_lorebook, chat_metadata.world_info);
    }
    return [...new Set(books.filter(book => typeof book === 'string' && book.trim()))];
}

/**
 * Every hidden lorebook entry the chat's prompt could hold, so 'Last prompt sent' can scrub it.
 * Returns null when a lorebook could not be read, so the prompt is left out rather than risk a leak.
 */
async function hiddenLoreEntries(source) {
    const worlds = new Set([...sourceLorebooks(source, {}), ...selected_world_info].filter(book => typeof book === 'string' && book.trim()));
    const loaded = await Promise.all([...worlds].map(async world => {
        try {
            const data = await loadWorldInfo(world);
            if (!data || typeof data !== 'object' || !data.entries || typeof data.entries !== 'object') {
                return isKnownLorebook(world_names, world) === false ? [] : null;
            }
            return Object.values(data.entries);
        } catch (error) {
            console.warn('Scratchpad could not read lorebook', world, error);
            return null;
        }
    }));
    if (loaded.some(entries => entries === null)) return null;
    return loaded.flat().filter(entry => entry && typeof entry === 'object' && entry.agentBlacklisted);
}

/** Lorebooks attached to this source, for the Context tab and quick prompts. */
export function sourceLorebookNames(source) {
    try {
        return sourceLorebooks(source, {});
    } catch {
        return [];
    }
}

export function loreScanText({ source, settings, pendingText = '', sessionText = '' }) {
    return [
        ...(source?.kind === 'general' ? [] : selectMessages(sourceMessages(source), settings, source).messages.slice(-LORE_SCAN_MESSAGES).map(item => item.text)),
        sessionText,
        pendingText,
    ].join('\n');
}

const RAW_BOOK = Symbol('rawLorebook');

function loreKeys(entry) {
    return (Array.isArray(entry.key) ? entry.key : typeof entry.key === 'string' ? [entry.key] : []).map(String);
}

function loreSecondaryKeys(entry) {
    return (Array.isArray(entry.keysecondary) ? entry.keysecondary : typeof entry.keysecondary === 'string' ? [entry.keysecondary] : []).map(String);
}

function loreActivation(entry) {
    return {
        secondaryKeys: loreSecondaryKeys(entry),
        selective: Boolean(entry.selective),
        selectiveLogic: Number(entry.selectiveLogic) || 0,
        probability: entry.probability === undefined || entry.probability === null ? 100 : Number(entry.probability),
        useProbability: entry.useProbability !== false,
        order: entry.order ?? 100,
        position: entry.position ?? 0,
        role: entry.role,
        outletName: entry.outletName,
        depth: entry.depth,
        scanDepth: entry.scanDepth,
        caseSensitive: entry.caseSensitive,
        matchWholeWords: entry.matchWholeWords,
        excludeRecursion: Boolean(entry.excludeRecursion),
        preventRecursion: Boolean(entry.preventRecursion),
        delayUntilRecursion: entry.delayUntilRecursion,
        group: entry.group,
        groupOverride: Boolean(entry.groupOverride),
        groupWeight: entry.groupWeight ?? 100,
        useGroupScoring: entry.useGroupScoring,
        ignoreBudget: Boolean(entry.ignoreBudget),
        disabled: Boolean(entry.disable),
        hiddenFromAgents: Boolean(entry.agentBlacklisted),
        sticky: entry.sticky,
        cooldown: entry.cooldown,
        delay: entry.delay,
    };
}

function compactSkippedEntry(entry) {
    return {
        uid: entry.uid,
        title: String(entry.comment || loreKeys(entry)[0] || `Entry ${entry.uid}`),
        keys: loreKeys(entry),
        reason: 'disabled',
    };
}

function bookSettings() {
    return {
        scanDepth: Number(world_info_depth) || 0,
        tokenBudget: Number(world_info_budget) || 0,
        tokenBudgetCap: Number(world_info_budget_cap) || 0,
        recursive: Boolean(world_info_recursive),
        maxRecursionSteps: Number(world_info_max_recursion_steps) || 0,
        caseSensitive: Boolean(world_info_case_sensitive),
        matchWholeWords: Boolean(world_info_match_whole_words),
    };
}

/**
 * Picks the lorebook entries to share: entries marked 'always', constant
 * entries, and entries whose keywords appear in the recent chat or the
 * user's new message. Entries marked 'never' are left out.
 */
export async function collectLore({ source, settings, scanText = '', rehearsalChange = null }) {
    requireCurrentSource(source);
    const general = source.kind === 'general';
    if (source.kind === 'notebook' || (general && !generalLorebook(source, settings))) return { books: [], entries: [], details: { books: [] } };
    const loaded = await Promise.all(sourceLorebooks(source, settings).map(async world => {
        try {
            const data = await loadWorldInfo(world);
            if (!data?.entries || typeof data.entries !== 'object' || Array.isArray(data.entries)) return null;
            const entries = Object.entries(data.entries)
                .filter(([, entry]) => entry && typeof entry === 'object' && !Array.isArray(entry))
                .map(([uid, entry]) => ({ ...entry, uid: entry.uid ?? uid, world }));
            return { world, entries };
        } catch (error) {
            console.warn('Scratchpad could not read lorebook', world, error);
            return null;
        }
    }));
    requireCurrentSource(source);
    const books = loaded.filter(Boolean).map(book => book.world);
    const trial = !general && rehearsalChangeKind(rehearsalChange?.change) === 'lore' && books.includes(String(rehearsalChange.change.book))
        ? rehearsalChange
        : null;
    let flat = loaded.filter(Boolean).flatMap(book => book.entries);
    if (trial) flat = applyLoreChangeToEntries(flat, trial.change, trial.value);
    const trialKey = trial ? loreChangeKey(trial.change) : '';
    const usable = flat
        .filter(entry => entry && !entry.disable && !entry.agentBlacklisted && entry.world !== undefined && entry.uid !== undefined);
    const overrides = settings?.loreOverrides || {};
    const lower = scanText.toLowerCase();
    const everyEntry = settings?.include?.allLore === true;
    const listed = usable.map(entry => {
        const key = loreOverrideKey(entry);
        const override = overrides[key] || null;
        const keys = loreKeys(entry);
        let reason = null;
        if (override === 'always') reason = 'always';
        else if (override === 'never') reason = null;
        else if (entry.constant) reason = 'constant';
        else if (keys.some(item => keyMatches(item, scanText, lower))) reason = 'keyword';
        else if (everyEntry) reason = 'all';
        if (!general && settings?.include?.lore === false) reason = null;
        if (trial && key === trialKey) reason = 'rehearsal';
        return {
            key,
            world: String(entry.world),
            uid: entry.uid,
            title: String(entry.comment || keys[0] || `Entry ${entry.uid}`),
            titleFallback: !entry.comment && !keys.length,
            keys,
            content: String(entry.content ?? ''),
            constant: Boolean(entry.constant),
            override,
            reason,
            included: false,
            shareReason: null,
            ...loreActivation(entry),
        };
    });
    const rank = { rehearsal: -1, always: 0, constant: 1, keyword: 2, all: 3 };
    const candidates = listed.filter(item => item.reason).sort((a, b) => rank[a.reason] - rank[b.reason]);
    let used = 0;
    let count = 0;
    for (const item of candidates) {
        const unlimited = everyEntry || item.reason === 'always' || item.reason === 'rehearsal';
        if (count >= MAX_LORE_ENTRIES && !unlimited) continue;
        const size = item.content.length;
        if (used + size > MAX_LORE_CHARS && !unlimited) continue;
        item.included = true;
        used += size;
        count += 1;
    }
    for (const item of listed) {
        if (item.included) continue;
        if (item.reason) item.shareReason = 'limit';
        else if (item.override === 'never') item.shareReason = 'marked Never';
        else item.shareReason = 'no keyword matched';
    }
    const details = loaded.filter(Boolean).map(book => {
        const detail = {
            name: book.world,
            settings: bookSettings(),
            shared: listed.filter(item => item.world === book.world),
            skipped: book.entries.filter(entry => entry.disable && !entry.agentBlacklisted).map(compactSkippedEntry),
            hiddenCount: book.entries.filter(entry => entry.agentBlacklisted).length,
        };
        Object.defineProperty(detail, RAW_BOOK, { value: book, enumerable: false });
        return detail;
    });
    return { books, entries: listed, details: { books: details } };
}

function formatLore(lore, substitute, general = false) {
    const lines = [];
    if (lore.books.length) lines.push(general
        ? `${lore.books.length > 1 ? 'Lorebooks' : 'Lorebook'} shared by hand for this session: ${lore.books.join(', ')}`
        : `Lorebooks active in this chat: ${lore.books.join(', ')}`);
    for (const entry of lore.entries.filter(item => item.included)) {
        lines.push([
            `### ${entry.title}`,
            `book: ${entry.world} | uid: ${entry.uid}${entry.keys.length ? ` | keys: ${entry.keys.join(', ')}` : ''}${entry.constant ? ' | always active' : ''}`,
            substitute(entry.content),
        ].join('\n'));
    }
    return lines.join('\n\n');
}

function cardText(character, field) {
    const data = character?.data?.[field];
    if (typeof data === 'string' && data.trim()) return data.trim();
    return String(character?.[CARD_TOP_LEVEL_FIELDS[field] || field] ?? '').trim();
}

function cardList(value) {
    return Array.isArray(value) ? value.map(item => String(item ?? '').trim()).filter(Boolean) : [];
}

function cardField(character, field, label) {
    if (field.endsWith('_greetings')) {
        const greetings = cardList(character?.data?.[field]);
        if (!greetings.length) return '';
        return [`### ${label} [${field}] (${greetings.length})`, ...greetings.map((text, index) => `Greeting ${index + 1}:\n${text}`)].join('\n\n');
    }
    const text = cardText(character, field);
    return text ? `### ${label} [${field}]\n${text}` : '';
}

/**
 * Card fields are shared whole and exactly as saved, macros included, because
 * Scratchpad's card edits replace a whole field and must keep what it does not change.
 */
function formatCharacter(character, source) {
    const name = character.name || 'Character';
    const data = character?.data || {};
    const tags = cardList(Array.isArray(character?.tags) ? character.tags : data.tags);
    const filename = character.avatar?.replace(/\.[^.]+$/, '');
    const extraBooks = cardList(world_info.charLore?.find(item => item.name === filename)?.extraBooks);
    const depthPrompt = String(data.extensions?.depth_prompt?.prompt ?? '').trim();
    const talkativeness = data.extensions?.talkativeness ?? character?.talkativeness;
    const details = [
        data.creator ? `Creator: ${data.creator}` : '',
        data.character_version ? `Version: ${data.character_version}` : '',
        tags.length ? `Tags [tags]: ${tags.join(', ')}` : '',
        data.extensions?.world ? `Linked lorebook: ${data.extensions.world}` : '',
        extraBooks.length ? `Extra lorebooks: ${extraBooks.join(', ')}` : '',
        `Talkativeness: ${talkativeness ?? 0.5} [extensions.talkativeness]`,
        `Favourite: ${data.extensions?.fav ?? character.fav ?? false} [extensions.fav]`,
        `Character's note depth [extensions.depth_prompt.depth]: ${data.extensions?.depth_prompt?.depth ?? 4}`,
        `Character's note role [extensions.depth_prompt.role]: ${data.extensions?.depth_prompt?.role || 'system'}`,
    ].filter(Boolean);
    const fields = CARD_FIELDS.map(([field, label]) => cardField(character, field, label)).filter(Boolean);
    if (depthPrompt) {
        const depth = data.extensions.depth_prompt.depth ?? 4;
        const role = data.extensions.depth_prompt.role || 'system';
        fields.push(`### Character's note (inserted at depth ${depth} as ${role})\n${depthPrompt}`);
    }
    if (character.shallow) fields.push('(Only part of this card could be loaded, so some fields may be missing.)');
    const scope = source.groupId ? ' (group member)' : '';
    return [[`## Character: ${name}${scope}`, ...details].join('\n'), ...fields].join('\n\n');
}

const PRESET_SLOT_SOURCES = {
    charDescription: 'the character card',
    charPersonality: 'the character card',
    scenario: 'the character card',
    dialogueExamples: 'the character card\'s example messages',
    personaDescription: 'the user\'s persona',
    worldInfoBefore: 'lorebooks',
    worldInfoAfter: 'lorebooks',
    chatHistory: 'the chat messages',
};

/**
 * The preset is its own section so its instructions are never mixed up with the
 * card, persona or lorebooks. Text stays exactly as saved, so no card text fills in.
 */
export function formatPreset(preset, { editable = true } = {}) {
    const name = preset?.name || 'Unnamed preset';
    const modules = Array.isArray(preset?.modules) ? preset.modules : [];
    const lines = [
        `## Current preset: ${name}`,
        [
            preset?.api ? `API: ${preset.api}` : '',
            `Modules: ${modules.filter(item => item.enabled).length} on, ${modules.filter(item => !item.enabled).length} off`,
        ].filter(Boolean).join(' | '),
        'This is the generation preset, shared separately from the character cards, persona and lorebooks. Modules are listed in prompt order and marked [on] or [off]; only [on] modules are sent when the story generates. Text is exactly as saved, macros included. A slot is a placeholder the app fills from elsewhere, not preset text.',
    ];
    for (const item of modules) {
        const where = item.depth !== null && item.depth !== undefined ? `in chat at depth ${item.depth}` : '';
        const tags = item.marker
            ? [`slot, filled from ${PRESET_SLOT_SOURCES[item.id] || 'elsewhere'}`]
            : [item.role, where].filter(Boolean);
        const heading = `### [${item.enabled ? 'on' : 'off'}] ${item.name}${tags.length ? ` (${tags.join(', ')})` : ''}\nModule ID: ${item.id}`;
        lines.push(item.content ? `${heading}\n${item.content}` : heading);
    }
    if (!modules.length) lines.push('(This preset has no modules to show.)');
    for (const target of preset?.targets ?? []) {
        if (editable) lines.push(`Editable preset target: ${JSON.stringify(target)}`);
        else if (target.fields) lines.push(`Preset template (reference only): ${JSON.stringify(target)}`);
    }
    return lines.join('\n\n');
}

/** Lazy loading keeps only a card's summary in memory, so load full cards before sharing them. */
async function loadSourceCharacters(source) {
    const people = sourceCharacters(source);
    await Promise.all(people.filter(item => item?.shallow).map(async item => {
        try {
            const index = characters.indexOf(item);
            if (index !== -1) await unshallowCharacter(String(index));
        } catch (error) {
            console.warn('Scratchpad could not load the full character card', item.avatar, error);
        }
    }));
    requireCurrentSource(source);
    return people.some(item => item?.shallow) ? sourceCharacters(source) : people;
}

function byteLength(text) {
    return new TextEncoder().encode(text).length;
}

function messageLine(item) {
    const swipe = item.swipe ? ` [swipe ${item.swipe} of ${item.swipeCount}; ${item.current ? 'current' : 'alternative'}]` : '';
    return `#${item.number} ${item.name}${swipe}${item.hidden ? ' (hidden)' : ''}:\n${item.text}`;
}

/** The heading for the messages actually shared; picked versions are counted apart from their messages. */
function messageHeading(messages, picked, total) {
    if (!picked) return `## Latest messages (${messages.length} of ${total})`;
    const messageCount = new Set(messages.map(item => item.messageRef ?? item.ref)).size;
    const swipeCount = messages.filter(item => item.swipe).length;
    return swipeCount ? `## Picked messages and swipes (${messages.length} versions from ${messageCount} of ${total} messages)` : `## Picked messages (${messageCount} of ${total})`;
}

function swipeNote(messages) {
    return messages.some(item => item.swipe)
        ? 'Swipes are alternative versions of the same message, shared for comparison. Only the current version belongs to the active story; do not treat alternatives as consecutive events.'
        : '';
}

export const MAX_AGENT_CONTEXT_BYTES = 160 * 1024;

async function loadSavedAgents() {
    try {
        const store = await import('../extensions/in-chat-agents/agent-store.js');
        return store.getAgents();
    } catch (error) {
        console.warn('Scratchpad could not read the saved Agents.', error);
        return [];
    }
}

/**
 * Agents are listed with their exact saved text. Once the allowance is spent,
 * the remaining Agents keep their ID and name but lose their prompt, and the
 * section says so, so the model never edits a prompt it did not see.
 */
export function formatAgents(agents) {
    const list = (Array.isArray(agents) ? agents : []).filter(agent => agent && typeof agent.id === 'string' && agent.id);
    if (!list.length) return '';
    const blocks = [];
    let used = 0;
    let withheld = 0;
    for (const agent of list) {
        const head = [
            `### ${String(agent.name ?? '').trim() || 'Unnamed Agent'}`,
            `ID: ${agent.id}`,
            `Status: ${agent.enabled ? 'on' : 'off'}`,
            `[description]\n${String(agent.description ?? '')}`,
        ].join('\n');
        const full = `${head}\n[prompt]\n${String(agent.prompt ?? '')}`;
        const bytes = byteLength(full);
        if (used + bytes <= MAX_AGENT_CONTEXT_BYTES) {
            blocks.push(full);
            used += bytes;
        } else {
            blocks.push(`${head}\n[prompt]\nNot shared: there was no room left. Do not propose a change to this prompt.`);
            withheld++;
        }
    }
    return [
        '## Agents (saved for this account, exactly as written)',
        'Agents add instructions to story replies. Field keys are shown in [brackets]. Macros such as {{char}} and {{user}} are left in place.',
        ...(withheld ? [`${withheld} Agent prompt${withheld === 1 ? ' was' : 's were'} left out to save room.`] : []),
        ...blocks,
    ].join('\n\n');
}

export const MAX_REGEX_CONTEXT_BYTES = 96 * 1024;

async function loadGlobalRegexScripts() {
    try {
        const engine = await import('../extensions/regex/engine.js');
        return engine.getScriptsByType(engine.SCRIPT_TYPES.GLOBAL);
    } catch (error) {
        console.warn('Scratchpad could not read the global regex scripts.', error);
        return [];
    }
}

/**
 * Global regex scripts are listed with their exact saved text. A script that
 * no longer fits keeps its ID and name only, and the section says so, so the
 * model never edits a pattern it did not see.
 */
export function formatRegexScripts(scripts) {
    const list = (Array.isArray(scripts) ? scripts : []).filter(script => script && typeof script.id === 'string' && script.id);
    if (!list.length) return '';
    const blocks = [];
    let used = 0;
    let withheld = 0;
    for (const script of list) {
        const head = [
            `### ${String(script.scriptName ?? '').trim() || 'Unnamed script'}`,
            `ID: ${script.id}`,
            `Status: ${script.disabled ? 'off' : 'on'}`,
        ].join('\n');
        const full = `${head}\n[findRegex]\n${String(script.findRegex ?? '')}\n[replaceString]\n${String(script.replaceString ?? '')}`;
        const bytes = byteLength(full);
        if (used + bytes <= MAX_REGEX_CONTEXT_BYTES) {
            blocks.push(full);
            used += bytes;
        } else {
            blocks.push(`${head}\nNot shared: there was no room left. Do not propose a change to this script.`);
            withheld++;
        }
    }
    return [
        '## Regexes (global scripts saved for this account, exactly as written)',
        'A regex script finds text in messages and replaces it. Field keys are shown in [brackets]. Macros and capture groups such as {{match}} and $1 are left in place.',
        ...(withheld ? [`${withheld} script${withheld === 1 ? ' was' : 's were'} left out to save room.`] : []),
        ...blocks,
    ].join('\n\n');
}

export const MAX_CSS_SNIPPET_CONTEXT_BYTES = 96 * 1024;

async function loadCssSnippets() {
    try {
        const runtime = await import('../extensions/css-snippets/src/runtime.js');
        return (runtime.getSettings().snippetList ?? []).filter(snippet => snippet && !snippet.isDeleted);
    } catch (error) {
        console.warn('Scratchpad could not read the CSS snippets.', error);
        return [];
    }
}

/**
 * Formats the saved CSS snippets for the shared context, within a fixed allowance.
 * @param {object[]} snippets Saved CSS snippets
 * @returns {string} Context section, or an empty string when there is nothing to share
 */
export function formatCssSnippets(snippets) {
    const list = (Array.isArray(snippets) ? snippets : []).filter(snippet => snippet && typeof snippet.id === 'string' && snippet.id);
    if (!list.length) return '';
    const blocks = [];
    let used = 0;
    let withheld = 0;
    for (const snippet of list) {
        const head = [
            `### ${String(snippet.name ?? '').trim() || 'Unnamed snippet'}`,
            `ID: ${snippet.id}`,
            `Status: ${snippet.isDisabled ? 'off' : 'on'}`,
        ].join('\n');
        const full = `${head}\n[content]\n${String(snippet.content ?? '')}`;
        const bytes = byteLength(full);
        if (used + bytes <= MAX_CSS_SNIPPET_CONTEXT_BYTES) {
            blocks.push(full);
            used += bytes;
        } else {
            blocks.push(`${head}\nNot shared: there was no room left. Do not propose a change to this snippet.`);
            withheld++;
        }
    }
    return [
        '## CSS Snippets (saved for this account, exactly as written)',
        'A CSS snippet restyles the Neconyan interface. Field keys are shown in [brackets].',
        ...(withheld ? [`${withheld} snippet${withheld === 1 ? ' was' : 's were'} left out to save room.`] : []),
        ...blocks,
    ].join('\n\n');
}

async function loadDialogueColors() {
    try {
        const [state, storage, palettes] = await Promise.all([
            import('../extensions/third-party/sillytavern-character-colors/src/state.js'),
            import('../extensions/third-party/sillytavern-character-colors/src/storage.js'),
            import('../extensions/third-party/sillytavern-character-colors/src/palettes.js'),
        ]);
        return {
            label: storage.getStorageLabelForKey(storage.getStorageKey()),
            entries: Object.values(state.characterColors ?? {}).map(entry => ({ name: entry?.name, color: palettes.getBaseColor(entry), locked: entry?.locked === true })),
        };
    } catch (error) {
        console.warn('Scratchpad could not read the Dialogue Colors table.', error);
        return { label: '', entries: [] };
    }
}

/**
 * Formats the Dialogue Colors table in use for the shared context.
 * @param {{label?: string, entries?: {name: string, color: string, locked?: boolean}[]}} table Colour table in use
 * @returns {string} Context section, or an empty string when there is nothing to share
 */
export function formatDialogueColors(table) {
    const list = (Array.isArray(table?.entries) ? table.entries : []).filter(entry => entry && typeof entry.name === 'string' && entry.name.trim());
    if (!list.length) return '';
    return [
        '## Dialogue Colors (the colour table in use, exactly as saved)',
        ...(table.label ? [`Table: ${table.label}`] : []),
        list.slice(0, 500).map(entry => `- ${entry.name.trim()}: ${entry.color}${entry.locked ? ' (locked)' : ''}`).join('\n'),
    ].join('\n\n');
}

/**
 * Builds the reference material for a message from the visible workspace.
 * Nothing here is saved; General never borrows a hidden story. Messages are
 * shared whole or not at all: the head keeps its bytes and the newest messages
 * that fit, and an explicit picked set is refused rather than thinned.
 */
export async function buildContext({ source, settings, pendingText = '', sessionText = '', rehearsalChange = null }) {
    requireCurrentSource(source);
    if (source.kind === 'notebook') return {
        // No note title here: it reaches the model only inside a note entry the server can still read.
        text: 'Notebook discussion\nOnly the explicitly shared notes are included. No story messages, persona, character cards or lorebooks are shared.',
        names: { user: name1, character: '' }, lore: { books: [], entries: [] }, messageCount: 0, swipeCount: 0, totalMessages: 0, picked: false, preset: null, leftOut: 0,
        capabilities: { lore: false, character: false, chat: false, members: [] },
        targets: [],
    };
    const include = settings?.include || {};
    const general = source.kind === 'general';
    // A change card tried before saving: its section is shared with the change
    // in place, whatever the Context switches say, and nothing is written back.
    const trial = rehearsalChange && canTryProposalInRehearsal(rehearsalChange.change, source) ? rehearsalChange : null;
    const trialKind = trial ? rehearsalChangeKind(trial.change) : '';
    let trialTarget = '';
    let all = sourceMessages(source);
    let selection = general ? { messages: [], picked: false } : selectMessages(all, settings, source);
    const people = include.card ? await loadSourceCharacters(source) : sourceCharacters(source);
    const names = { user: sourceUserName(source), character: people.map(item => item.name).filter(Boolean).join(', ') };
    const livePersona = trialKind === 'persona' ? sourcePersona(source) : null;
    const personaTrial = Boolean(livePersona)
        && String(livePersona.name ?? '').trim().toLowerCase() === String(trial.change.persona ?? '').trim().toLowerCase();
    if (personaTrial && trial.change.field === 'name') names.user = applyPersonaChangeToSnapshot({ name: names.user }, trial.change, trial.value).name;
    if (trialKind === 'chat') {
        const shown = applyChatChangeToMessages(all, trial.change, trial.value, { userName: names.user, characterName: people[0]?.name || names.character });
        if (shown !== all) {
            all = shown;
            selection = keepRehearsalMessage(selectMessages(shown, settings, source), shown, rehearsalMessageRef(shown, trial.change), settings);
            trialTarget = 'the chat messages';
        }
    }
    const macros = { name1Override: names.user, name2Override: names.character, replaceCharacterCard: false };
    // Conversation and General have no scoped chat macro context. Names are
    // substituted and every other macro stays literal, so a hidden Roleplay
    // chat cannot leak through the selected Conversation persona or lore.
    const namesOnly = source.kind !== 'roleplay';
    const substituteSource = text => namesOnly ? substituteSourceNames(text, names) : substituteParams(text, macros);
    const sections = [];

    const sharedBooks = general ? generalLorebooks(source, settings) : [];
    sections.push([
        general
            ? (sharedBooks.length > 1
                ? `General Scratchpad: no story chat is open. No story messages, Author's Note or chat metadata is shared. ${sharedBooks.length} lorebooks were shared by hand for this session. They and any selected character card are reference material, not a live story.`
                : sharedBooks.length
                    ? 'General Scratchpad: no story chat is open. No story messages, Author\'s Note or chat metadata is shared. One lorebook was shared by hand for this session. It and any selected character card are reference material, not a live story.'
                    : 'General Scratchpad: no story chat is open. No story messages, Author\'s Note, chat metadata or lorebook text is shared. Any selected character card is reference material, not a live story.')
            : `Chat: ${source.label}`,
        ...(general && include.preset ? ['The equipped preset below is reference material only. It does not control this discussion.'] : []),
        ...(general ? [] : [`Mode: ${source.kind === 'conversation' ? 'Conversation (messaging-style chat)' : 'Roleplay'}`]),
        `User: ${names.user}`,
    ].join('\n'));

    let sharedPersona;
    if (include.persona || personaTrial) {
        const description = sourcePersonaDescription(source);
        const liveDescriptor = power_user.persona_descriptions?.[livePersona?.avatar];
        const shown = personaTrial
            ? applyPersonaChangeToSnapshot({ name: livePersona.name, description: liveDescriptor?.description || '', title: liveDescriptor?.title || '', text: String(description ?? '') }, trial.change, trial.value)
            : null;
        if (shown) trialTarget = `${livePersona.name}'s persona`;
        const raw = String(shown ? shown.text : description ?? '').trim();
        const persona = substituteSource(raw);
        if (persona) sections.push(`## ${names.user} (the user's persona)\n${persona}`);
        const target = sourcePersona(source);
        if (target) {
            const descriptor = power_user.persona_descriptions?.[target.avatar];
            const fields = shown
                ? { name: shown.name, description: shown.description, title: shown.title }
                : { name: target.name, description: descriptor?.description || '', title: descriptor?.title || '' };
            sections.push(`## Editable persona fields (base values, exactly as saved)\n${JSON.stringify(fields)}\nPersona edits replace only these base fields; chat-specific additions stay separate.`);
            const { notes, noteRefs } = shareScenarioNotes(target.avatar, descriptor?.appendices);
            sharedPersona = { ...target, noteRefs };
            if (notes.length) sections.push(`## Saved Persona Scenario Notes (exact values; activation is not shared)\n${JSON.stringify(notes)}\nCopy the chosen note's ref into noteRef. A note without a ref is read-only. Changes affect every chat using that note; keep its activation unchanged.`);
        }
    }

    let cardPeople = include.card ? people : [];
    if (trialKind === 'character') {
        const pool = include.card ? people : (await loadSourceCharacters(source)).filter(item => characterMatchesProposal(item, trial.change));
        if (pool.some(item => characterMatchesProposal(item, trial.change))) {
            cardPeople = pool.map(item => characterMatchesProposal(item, trial.change) ? applyCharacterChangeToSnapshot(item, trial.change, trial.value) : item);
            trialTarget = `${trial.change.character}'s character card`;
        }
    }
    if (cardPeople.length) {
        sections.push('Character cards follow in full, exactly as saved. Macros such as {{char}} and {{user}} are left in place; {{char}} means that card\'s character. Field keys are shown in [brackets].');
        for (const character of cardPeople) sections.push(formatCharacter(character, source));
    }

    if ((include.authorsNote || trialKind === 'authors_note') && source.kind === 'roleplay') {
        const live = String(chat_metadata?.note_prompt ?? '');
        const shown = trialKind === 'authors_note' ? applyAuthorsNoteChangeToSnapshot(live, trial.change, trial.value) : live;
        if (trialKind === 'authors_note') trialTarget = 'the Author\'s Note';
        const note = substituteParams(String(shown ?? '').trim(), macros);
        if (note) sections.push(`## Author's Note\n${note}`);
    }

    let agentsShared = false;
    if (include.agents) {
        const text = formatAgents(await loadSavedAgents());
        if (text) {
            sections.push(text);
            agentsShared = true;
        }
    }

    let regexShared = false;
    if (include.regex) {
        const text = formatRegexScripts(await loadGlobalRegexScripts());
        if (text) {
            sections.push(text);
            regexShared = true;
        }
    }

    let cssSnippetsShared = false;
    if (include.cssSnippets) {
        const text = formatCssSnippets(await loadCssSnippets());
        if (text) {
            sections.push(text);
            cssSnippetsShared = true;
        }
    }
    let dialogueColorsShared = false;
    if (include.dialogueColors) {
        const text = formatDialogueColors(await loadDialogueColors());
        if (text) {
            sections.push(text);
            dialogueColorsShared = true;
        }
    }

    let lore = { books: [], entries: [] };
    let loreScan = '';
    const loreTrial = trialKind === 'lore' ? trial : null;
    const loreShared = general ? Boolean(generalLorebook(source, settings)) : Boolean(include.lore || loreTrial);
    if (loreShared) {
        const scanText = loreScanText({ source, settings, sessionText, pendingText });
        loreScan = scanText;
        lore = await collectLore({ source, settings, scanText, ...(loreTrial ? { rehearsalChange: loreTrial } : {}) });
        if (loreTrial && lore.books.includes(String(loreTrial.change.book))) trialTarget = `the ${loreTrial.change.book} lorebook`;
        const text = formatLore(lore, general ? value => String(value ?? '') : substituteSource, general);
        if (text) sections.push(`## Lorebooks\n${text}`);
    }

    let preset = null;
    let presetSnapshot = null;
    let presetTargets = [];
    // General and Conversation use the account's prompt order, never the
    // custom order of the Roleplay character that happens to be selected.
    const globalOnly = source.kind !== 'roleplay';
    if (include.preset) {
        const snapshot = readCurrentPreset({ globalOnly });
        presetSnapshot = snapshot;
        const shown = trialKind === 'preset' ? applyPresetChangeToSnapshot(snapshot, trial.change, trial.value) : snapshot;
        if (shown !== snapshot) trialTarget = `preset '${trial.change.preset}'`;
        sections.push(formatPreset(shown, { editable: !general }));
        if (!general) presetTargets = (snapshot?.targets ?? []).map(({ api, name }) => ({ api, name }));
        const modules = Array.isArray(snapshot?.modules) ? snapshot.modules : [];
        preset = { name: snapshot?.name || '', on: modules.filter(item => item.enabled).length, off: modules.filter(item => !item.enabled).length };
    } else if (trialKind === 'preset') {
        // The preset switch is off: share only the preset under rehearsal.
        const snapshot = readCurrentPreset({ globalOnly });
        const shown = applyPresetChangeToSnapshot(snapshot, trial.change, trial.value);
        if (shown !== snapshot) {
            trialTarget = `preset '${trial.change.preset}'`;
            sections.push(formatPreset(shown, { editable: false }));
        }
    }

    let problemsShared = false;
    if (include.problems) {
        const results = [];
        let knownMacros = null;
        let macroRegistryLoaded = true;
        const macroNames = async () => {
            if (knownMacros !== null) return knownMacros;
            knownMacros = await loadKnownMacroNames();
            if (!knownMacros.length) macroRegistryLoaded = false;
            return knownMacros;
        };
        if (include.card && people.length) {
            const names = await macroNames();
            const knownLorebooks = Array.isArray(world_names) ? world_names : null;
            const contextSize = currentLimits().contextSize;
            for (const character of people) {
                const filename = String(character?.avatar ?? '').replace(/\.[^.]+$/, '');
                const extraBooks = world_info.charLore?.find(item => item.name === filename)?.extraBooks ?? [];
                results.push(await checkCharacterCard(character, {
                    name: character.name,
                    contextSize,
                    knownMacros: names,
                    knownLorebooks,
                    extraBooks,
                    countTokens: estimateTokens,
                }));
            }
        }
        if (presetSnapshot) {
            const names = await macroNames();
            results.push(checkPreset(presetSnapshot, { knownMacros: names, modelContext: presetSnapshot.connection?.modelContext || 0 }));
        }
        if (loreShared && lore.details?.books?.length) {
            const sanitizedBooks = [];
            for (const detail of lore.details.books) {
                const raw = detail[RAW_BOOK];
                // Entries hidden from Agents never reach a check or the trace: findings and trace lines quote titles and keys.
                const book = raw ? { entries: Object.fromEntries(raw.entries
                    .filter(entry => !entry.agentBlacklisted)
                    .map(entry => [entry.uid, entry.disable ? { ...entry, content: '' } : entry])) } : null;
                if (book) sanitizedBooks.push({ name: detail.name, source: 'global', raw: book });
                results.push(await checkLorebook({
                    name: detail.name,
                    book,
                    scanText: loreScan,
                    contextSize: currentLimits().contextSize,
                    scanDepth: detail.settings.scanDepth,
                    budget: { percent: detail.settings.tokenBudget, cap: detail.settings.tokenBudgetCap },
                    defaults: { caseSensitive: detail.settings.caseSensitive, matchWholeWords: detail.settings.matchWholeWords },
                }));
            }
            if (results.length) {
                const macroNote = !macroRegistryLoaded && results.some(item => item.kind === 'card' || item.kind === 'preset')
                    ? '\n- info | Macro names | Unknown macro names were not checked because the macro list could not be loaded.'
                    : '';
                sections.push(`## Checks\n${formatChecks(results)}${macroNote}`);
                problemsShared = true;
            }
            const firstSettings = lore.details.books[0]?.settings || bookSettings();
            const chatMessages = general
                ? [pendingText, sessionText].map(item => String(item ?? '').trim()).filter(Boolean)
                : all
                    .filter(item => !item.hidden)
                    .map(item => (item.name ? `${item.name}: ${item.text}` : String(item.text ?? '')))
                    .reverse();
            const primaryCharacter = general ? null : (people[0] || null);
            const trace = sanitizedBooks.length ? await traceLorebooks({
                books: sanitizedBooks,
                messages: chatMessages,
                settings: {
                    depth: firstSettings.scanDepth,
                    ...(firstSettings.tokenBudget > 0 ? { budgetPercent: firstSettings.tokenBudget } : {}),
                    budgetCap: firstSettings.tokenBudgetCap,
                    recursive: firstSettings.recursive,
                    maxRecursionSteps: firstSettings.maxRecursionSteps,
                    caseSensitive: firstSettings.caseSensitive,
                    matchWholeWords: firstSettings.matchWholeWords,
                },
                maxContext: currentLimits().contextSize || 4096,
                globalScanData: general ? {} : {
                    personaDescription: include.persona ? String(sourcePersonaDescription(source) ?? '') : '',
                    characterDescription: include.card ? String(primaryCharacter?.description ?? '') : '',
                    characterPersonality: include.card ? String(primaryCharacter?.personality ?? '') : '',
                    characterDepthPrompt: include.card ? String(primaryCharacter?.data?.extensions?.depth_prompt?.prompt ?? '') : '',
                    scenario: include.card ? String(primaryCharacter?.scenario ?? '') : '',
                    creatorNotes: include.card ? String(primaryCharacter?.creator_notes ?? '') : '',
                },
                character: general
                    ? { filename: '', tags: [], tagsAvailable: false }
                    : { filename: String(primaryCharacter?.avatar ?? '').replace(/\.[^/.]+$/, ''), tags: [], tagsAvailable: false },
                // This card's own exclusions and the keyword policy show in the trace; inspection never draws natural lore.
                excludedEntries: general ? [] : getCardExcludedEntryKeys(normalizeCardEntryExclusions(world_info?.cardEntryExclusions), String(primaryCharacter?.avatar ?? '')),
                natural: { settings: worldInfoModule.world_info_natural, run: false },
                chatMetadata: source.kind === 'roleplay' ? chat_metadata : null,
                chatLength: general ? 0 : chatMessages.length,
                hasChatState: source.kind === 'roleplay',
                hasChatMessages: !general,
                expand: general ? value => String(value ?? '') : substituteSource,
                tokenCount: estimateLocalTokens,
            }) : null;
            const hasTrace = Boolean(trace && (trace.activated.length || trace.notActivated.length));
            const details = formatLorebookDetails(lore, {
                traced: hasTrace,
                maxLines: hasTrace ? MAX_DETAIL_LINES - MAX_TRACE_LINES : MAX_DETAIL_LINES,
                maxChars: hasTrace ? MAX_DETAIL_CHARS - MAX_TRACE_CHARS : MAX_DETAIL_CHARS,
            });
            if (details) sections.push(`## Lorebook details\n${details}`);
            if (hasTrace) {
                const detailLines = details ? details.split('\n').length : 0;
                const traceText = formatLorebookTrace(trace, {
                    maxLines: Math.min(MAX_TRACE_LINES, Math.max(10, MAX_DETAIL_LINES - detailLines)),
                    maxChars: Math.min(MAX_TRACE_CHARS, Math.max(1000, MAX_DETAIL_CHARS - details.length)),
                });
                if (traceText) {
                    sections.push(`## Lorebook activation trace\n${traceText}`);
                    problemsShared = true;
                }
            }
        } else if (results.length) {
            const macroNote = !macroRegistryLoaded && results.some(item => item.kind === 'card' || item.kind === 'preset')
                ? '\n- info | Macro names | Unknown macro names were not checked because the macro list could not be loaded.'
                : '';
            sections.push(`## Checks\n${formatChecks(results)}${macroNote}`);
            problemsShared = true;
        }
        if (presetSnapshot) sections.push(`## Preset values (read only)\n${formatPresetValues(presetSnapshot)}`);
    }

    let appEvidenceShared = false;
    if (include.appEvidence === true) {
        const { gatherAppEvidence } = await import('./evidence-gather.js');
        const evidence = await gatherAppEvidence();
        requireCurrentSource(source);
        if (evidence) {
            sections.push(evidence);
            appEvidenceShared = true;
        }
    }

    const appSourceShared = include.appSource === true && source.kind !== 'notebook';
    if (appSourceShared) {
        sections.push([
            '## Neconyan source code',
            'When this message is sent, the server looks up the parts of Neconyan\'s own code that match the question and the app diagnostics, and adds them read-only before the reply.',
            'It reads only public/scripts, public/script.js and src. Config, secrets and user data are never readable, and the assistant cannot change Neconyan\'s code.',
        ].join('\n'));
    }

    if (trialTarget) sections.splice(1, 0, formatRehearsalChangeNote(trial.label, trialTarget));
    let lastPromptShared = false;
    if (include.lastPrompt === true && (source.kind === 'roleplay' || source.kind === 'conversation')) {
        const [{ gatherLastPrompt }, { formatMissingLastPrompt, LAST_PROMPT_MAX_BYTES }] = await Promise.all([
            import('./last-prompt-gather.js'), import('./last-prompt.js')]);
        const hiddenEntries = await hiddenLoreEntries(source);
        requireCurrentSource(source);
        const room = MAX_CONTEXT_BYTES - byteLength(sections.join('\n\n')) - LAST_PROMPT_RESERVE_BYTES;
        if (!hiddenEntries) {
            sections.push(formatMissingLastPrompt('Scratchpad could not read every lorebook for this chat, so it left the last prompt out to keep hidden entries private. Try again in a moment.'));
        } else if (room < LAST_PROMPT_MIN_BYTES) {
            sections.push(formatMissingLastPrompt('The rest of the shared context leaves no room for the last prompt. Turn off something you do not need, then try again.'));
        } else {
            const substitutes = [
                text => substituteSourceNames(text, names),
                ...people.map(item => item.name).filter(Boolean).map(character => text => substituteSourceNames(text, { user: names.user, character })),
                substituteSource,
            ];
            const lastPrompt = await gatherLastPrompt(source, { wire: wireSource(source), hiddenEntries, substitutes, maxBytes: Math.min(LAST_PROMPT_MAX_BYTES, room) });
            requireCurrentSource(source);
            sections.push(lastPrompt.text);
            lastPromptShared = lastPrompt.shared;
        }
    }

    // The head is explicit input, so it keeps its bytes and is never trimmed for messages.
    const head = sections.join('\n\n');
    const headBytes = byteLength(head);
    const scaffoldNote = selection.picked ? swipeNote(selection.messages) : '';
    const scaffoldHeading = selection.picked ? messageHeading(selection.messages, true, all.length) : `## Latest messages (0 of ${all.length})`;
    const scaffold = general ? 0 : 2 + byteLength(scaffoldHeading) + (scaffoldNote ? 2 + byteLength(scaffoldNote) : 0);
    requireCurrentSource(source);
    if (headBytes + scaffold > MAX_CONTEXT_BYTES) {
        throw new Error(t`The shared context is too large to send. Turn off the persona, character cards, Author's Note, Agents, Regexes, CSS Snippets, Dialogue Colors, lorebooks or preset you do not need, then try again.`);
    }

    const lines = selection.messages.map(item => ({ item, bytes: byteLength(messageLine(item)) }));
    let kept;
    let leftOut;
    if (selection.picked) {
        const total = headBytes + 2 + byteLength(scaffoldHeading) + (scaffoldNote ? 2 + byteLength(scaffoldNote) : 0)
            + lines.reduce((sum, line) => sum + 2 + line.bytes, 0);
        if (total > MAX_CONTEXT_BYTES) {
            throw new Error(t`These picked messages are too large to share. Pick fewer or shorter ones, then try again.`);
        }
        kept = selection.messages;
        leftOut = 0;
    } else {
        let firstFail = lines.length + 1;
        let used = 0;
        for (let index = lines.length - 1; index >= 0; index--) {
            const count = lines.length - index;
            used += 2 + lines[index].bytes;
            if (headBytes + 2 + byteLength(`## Latest messages (${count} of ${all.length})`) + used > MAX_CONTEXT_BYTES) {
                firstFail = count;
                break;
            }
        }
        const keptCount = firstFail - 1;
        if (lines.length && !keptCount) {
            throw new Error(t`The selected chat messages are too large to share. Shorten them, pick specific messages, or turn off the persona, character cards, Author's Note, lorebooks and preset, then try again.`);
        }
        kept = keptCount ? selection.messages.slice(-keptCount) : [];
        leftOut = selection.messages.length - keptCount;
    }

    const messageCount = new Set(kept.map(item => item.messageRef ?? item.ref)).size;
    const swipeCount = kept.filter(item => item.swipe).length;
    const heading = messageHeading(kept, selection.picked, all.length);
    if (!general) sections.push([heading, ...(swipeCount ? [swipeNote(kept)] : []), ...kept.map(messageLine)].join('\n\n'));
    let companionNotesShared = false;
    if (source.kind === 'roleplay' && include.companionNotes === true) {
        const room = MAX_CONTEXT_BYTES - byteLength(sections.join('\n\n')) - 2;
        const notes = formatCompanionNotes(collectCompanionNotes(chat, kept, {
            includeHidden: include.hidden === true,
            picked: selection.picked,
            all,
        }), room);
        if (notes.text) {
            sections.push(notes.text);
            companionNotesShared = true;
        }
    }
    const text = sections.join('\n\n');

    const loreBooks = loreShared ? lore.books : [];
    const unshared = unsharedShareItems(source, settings);
    return {
        text,
        names,
        lore,
        messageCount,
        swipeCount,
        totalMessages: all.length,
        picked: selection.picked,
        preset,
        leftOut,
        targets: include.card ? people.map(item => ({ avatar: item.avatar, name: item.name })) : [],
        capabilities: {
            ...(presetTargets.length ? { preset: presetTargets } : {}),
            ...(sharedPersona ? { persona: sharedPersona } : {}),
            lore: loreBooks.length > 0,
            character: people.length > 0 && (!general || include.card === true),
            chat: source.kind === 'roleplay' || (source.kind === 'conversation' && Boolean(source.branchId)),
            members: source.groupId ? people.map(item => item.name).filter(Boolean) : [],
            ...(agentsShared ? { agents: true } : {}),
            ...(regexShared ? { regex: true } : {}),
            ...(cssSnippetsShared ? { cssSnippets: true } : {}),
            ...(dialogueColorsShared ? { dialogueColors: true } : {}),
            ...(include.authorsNote && source.kind === 'roleplay' ? { authorsNote: true } : {}),
            ...(problemsShared ? { problems: true } : {}),
            ...(appEvidenceShared ? { appEvidence: true } : {}),
            ...(appSourceShared ? { appSource: true } : {}),
            ...(lastPromptShared ? { lastPrompt: true } : {}),
            ...(companionNotesShared ? { companionNotes: true } : {}),
            ...(unshared.items.length ? { shareable: unshared.items } : {}),
            ...(unshared.canIncreaseDepth ? { shareDepth: unshared.currentDepth } : {}),
        },
    };
}

/** The live macro names, or an empty list when the registry cannot load here. */
async function loadKnownMacroNames() {
    try {
        const { MacroRegistry } = await import('../macros/engine/MacroRegistry.js');
        const macros = MacroRegistry?.getAllMacros?.() ?? [];
        return macros.map(item => item?.name).filter(Boolean);
    } catch {
        return [];
    }
}

function estimateLocalTokens(text) {
    return Math.ceil(byteLength(String(text ?? '')) / 4);
}

export async function estimateTokens(text) {
    try {
        return await getTokenCountAsync(text);
    } catch {
        return estimateLocalTokens(text);
    }
}

/** App help for questions about Neconyan itself, shared with the bundled assistants. */
export async function buildHelp({ assistant, gender, text }) {
    try {
        const referenceAssistant = ['miso', 'taro', 'nori'].includes(assistant) ? assistant : 'miso';
        const result = await buildAssistantKnowledge({
            character: { data: { extensions: { neconyan_assistant: { id: `${referenceAssistant}-${gender || 'neutral'}` } } } },
            messages: [{ role: 'user', content: text }],
            maxTokens: 4096,
        });
        return result?.status === 'matched' ? String(result.text || '') : '';
    } catch {
        return '';
    }
}
