import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';

import { AUTHORING_FILE_LIMIT, readAuthoringFileLocked, writeAuthoringFileLocked, deleteAuthoringFileLocked } from '../authoring-store.js';
import { roleplayAccountBase, roleplayAccountStamp, roleplayLease, validRoleplayAvatar, withRoleplayAccount } from '../roleplay-store.js';
import { MAX_GENERATION_TEXT_BYTES } from '../generation/stream-limits.js';
import { BUILTIN_ASSISTANT_IDS, isAssistantId, orderedAssistants, normaliseAssistantSnapshots } from './assistant-profiles.js';
import { readSharedBucketLocked, writeSharedBucketLocked } from './shared-sessions.js';
import { hasPendingImages, imagePart, imageChangeHash, normaliseStoredImages } from './image-state.js';
import { normaliseStoredWebSearch } from './web-search-record.js';
import { normaliseSummary } from './summary.js';
import { normaliseStoredWebPages } from './web-pages.js';
import { normaliseStoredSourceLookup } from './source-research.js';
import { normalisePresetTargets } from '../../public/scripts/scratchpad/preset-fields.js';
import { normaliseAttachments } from '../../public/scripts/scratchpad/attachment-data.js';
import { MAX_REPLY_SWIPES, replySwipes, selectReplySwipe } from '../../public/scripts/scratchpad/swipes.js';
import { MAX_PINNED_NOTE_BYTES } from '../../public/scripts/scratchpad/pinned-note.js';
import { DEFAULT_FEEDBACK_TONE, isFeedbackTone } from '../../public/scripts/scratchpad/feedback-tone.js';
import { splitReply } from '../../public/scripts/scratchpad/proposals.js';
import { normaliseScenarioNoteRefs } from '../../public/scripts/scratchpad/scenario-note-references.js';
import { normaliseRehearsalLabel } from '../../public/scripts/scratchpad/rehearsal.js';
import { markChangeUndone, normaliseChangeHistory, recordChange } from './change-history.js';
import { uiText } from '../../public/scripts/ui-text.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';

export const SCRATCHPAD_SCHEMA = 1;
export const ASSISTANT_IDS = BUILTIN_ASSISTANT_IDS;
export const ASSISTANT_GENDERS = Object.freeze(['male', 'female', 'neutral']);
export const SOURCE_KINDS = Object.freeze(['roleplay', 'conversation', 'notebook', 'general']);
export const MAX_SESSIONS = 40;
export const MAX_MESSAGES = 400;
export const MAX_MESSAGE_BYTES = MAX_GENERATION_TEXT_BYTES;
export const MAX_REASONING_BYTES = MAX_GENERATION_TEXT_BYTES;
export const MAX_INPUT_BYTES = 64 * 1024;
export const MAX_NAME_LENGTH = 80;
export const MAX_PICKED = 400;
export const MAX_NOTE_REFERENCES = 12;
export const MAX_LORE_OVERRIDES = 1000;
export const MAX_GENERAL_LOREBOOKS = 8;
export const MAX_LOREBOOK_NAME_LENGTH = 300;
export const MIN_MAX_TOKENS = 64;
export const MAX_MAX_TOKENS = 32000;
export const DEFAULT_MAX_TOKENS = 32000;
export const DEFAULT_DEPTH = 15;
export const MAX_DEPTH = 200;
export const DEFAULT_CLEANUP_KEEP = 10;
const FILE_LIMIT = AUTHORING_FILE_LIMIT;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const IDENTITY_LIMIT = 4 * 1024 * 1024;
const STABLE_KEY_PATTERN = /^roleplay:([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})(?::group:([^\0\r\n]{1,256}))?$/;
const STORAGE_SOURCE = Symbol('scratchpadStorageSource');

export class ScratchpadError extends Error {
    constructor(code, message, status = 400) {
        super(message);
        this.code = code;
        this.status = status;
    }
}

const fail = (code, message, status = 400) => new ScratchpadError(code, message, status);

function now() {
    return new Date().toISOString();
}

export function newScratchpadId() {
    return crypto.randomUUID().replaceAll('-', '').slice(0, 24);
}

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function boundedString(value, max, { trim = false } = {}) {
    if (typeof value !== 'string') return '';
    const text = trim ? value.trim() : value;
    return text.length > max ? text.slice(0, max) : text;
}

function byteLength(value) {
    return Buffer.byteLength(String(value ?? ''), 'utf8');
}

export function requireId(value, label = 'item') {
    if (typeof value !== 'string' || !ID_PATTERN.test(value)) throw fail('SCRATCHPAD_ID_INVALID', `The ${label} id is invalid.`);
    return value;
}

/** The session list and request context. Only kind/key determine the hashed file path. */
export function normaliseSource(input, { allowInternalKeys = false } = {}) {
    if (!isPlainObject(input)) throw fail('SCRATCHPAD_SOURCE_INVALID', 'Choose a Scratchpad context before continuing.');
    const kind = SOURCE_KINDS.includes(input.kind) ? input.kind : null;
    const key = typeof input.key === 'string' ? input.key : '';
    if (!kind || !key || key.length > 1024) throw fail('SCRATCHPAD_SOURCE_INVALID', 'Choose a Scratchpad context before continuing.');
    if (kind === 'general') {
        const invalid = () => fail('SCRATCHPAD_SOURCE_INVALID', 'This General Scratchpad context is invalid. Reopen Scratchpad.');
        if (key !== 'general' || input.scope !== undefined || input.legacyKey !== undefined) throw invalid();
        const source = { kind, key, label: 'General Scratchpad' };
        if (input.avatar !== undefined) {
            if (!validRoleplayAvatar(input.avatar) || /[\r\n]/.test(input.avatar)) throw invalid();
            source.avatar = input.avatar;
        }
        if (input.contextMode !== undefined) {
            if (!['roleplay', 'conversation'].includes(input.contextMode)) throw invalid();
            source.contextMode = input.contextMode;
        }
        if (input.personaId !== undefined) {
            if (typeof input.personaId !== 'string' || input.personaId.length > 256 || /[\0\r\n/\\]/.test(input.personaId)
                || ['.', '..'].includes(input.personaId)) throw invalid();
            source.personaId = input.personaId;
        }
        return source;
    }
    if (!allowInternalKeys && kind === 'roleplay' && (key.startsWith('shared:') || key.startsWith('selection:'))) {
        throw fail('SCRATCHPAD_SOURCE_INVALID', 'This Scratchpad chat identity is invalid. Reload the chat.');
    }
    const source = { kind, key, label: boundedString(input.label, 200, { trim: true }) };
    if (input.legacyKey !== undefined) {
        const identity = kind === 'roleplay' && STABLE_KEY_PATTERN.exec(key);
        const prefix = identity?.[2] ? `group:${identity[2]}:` : 'character:';
        if (!identity || typeof input.legacyKey !== 'string' || input.legacyKey.length > 1024
            || !input.legacyKey.startsWith(prefix) || input.legacyKey.length <= prefix.length) {
            throw fail('SCRATCHPAD_SOURCE_INVALID', 'This Scratchpad chat identity is invalid. Reload the chat.');
        }
        source.legacyKey = input.legacyKey;
    }
    if (input.scope !== undefined) {
        const scope = input.scope;
        if (kind === 'notebook' || !isPlainObject(scope) || !['character', 'group'].includes(scope.kind)
            || typeof scope.id !== 'string' || !scope.id || scope.id.length > 256 || /[\0\r\n/\\]/.test(scope.id)) {
            throw fail('SCRATCHPAD_SOURCE_INVALID', 'This Scratchpad character or group is invalid. Reload the chat.');
        }
        source.scope = { kind: scope.kind, id: scope.id };
    }
    return source;
}

export function normaliseAssistant(value) {
    return isAssistantId(value) ? value : 'miso';
}

export function normaliseGender(value) {
    return ASSISTANT_GENDERS.includes(value) ? value : 'neutral';
}

export function normaliseConnection(value) {
    if (isPlainObject(value) && value.kind === 'profile' && typeof value.profileId === 'string' && value.profileId && value.profileId.length <= 128) {
        return { kind: 'profile', profileId: value.profileId };
    }
    return { kind: 'current' };
}

export function assistantConnection(settings, assistant) {
    return normaliseConnection(settings.assistantConnections?.[normaliseAssistant(assistant)] ?? settings.connection);
}

/** The second connection Scratchpad compares the assistant on, or null when comparing is off. */
export function normaliseCompareConnection(value) {
    if (value === null || value === undefined || value === '' || (isPlainObject(value) && value.kind === 'none')) return null;
    return normaliseConnection(value);
}

export function sessionAssistants(session) {
    return session.settings.roundTable ? session.settings.participants : [session.assistant];
}

function numericInput(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string' && value.trim()) {
        const number = Number(value);
        return Number.isFinite(number) ? number : null;
    }
    return null;
}

export function defaultSettings() {
    return {
        depth: DEFAULT_DEPTH,
        picked: [],
        notes: [],
        include: { card: true, persona: true, authorsNote: true, lore: true, preset: false, hidden: false, agents: false, regex: false, cssSnippets: false, dialogueColors: false, mewmory: false, problems: false, appEvidence: false, appSource: false, lastPrompt: false, companionNotes: false, allLore: false },
        loreOverrides: {},
        connection: { kind: 'current' },
        assistantConnections: {},
        compareConnection: null,
        assistantPrompts: {},
        assistants: {},
        roundTable: false,
        randomReply: false,
        feedbackTone: DEFAULT_FEEDBACK_TONE,
        assistantTones: {},
        participants: [...ASSISTANT_IDS],
        maxTokens: DEFAULT_MAX_TOKENS,
        stream: true,
        prefill: '',
        partialPrefill: '',
        webSearch: false,
        readLinks: false,
        autoSummary: false,
        lorebook: '',
        lorebooks: [],
    };
}

/** General Scratchpad lorebooks shared by hand: unique trimmed names, at most MAX_GENERAL_LOREBOOKS. */
export function normaliseLorebooks(value) {
    if (!Array.isArray(value) || value.some(name => typeof name !== 'string' || name.length > MAX_LOREBOOK_NAME_LENGTH)) {
        throw fail('SCRATCHPAD_LOREBOOK_INVALID', 'Choose lorebooks to share, or none.');
    }
    const books = [...new Set(value.map(name => name.trim()).filter(Boolean))];
    if (books.length > MAX_GENERAL_LOREBOOKS) throw fail('SCRATCHPAD_LOREBOOK_INVALID', formatLocaleSlots(uiText('Share up to ${0} lorebooks by hand.'), MAX_GENERAL_LOREBOOKS));
    return books;
}

export function normaliseSettings(input, previous = defaultSettings(), { allowInternalKeys = false } = {}) {
    const source = isPlainObject(input) ? input : {};
    const settings = structuredClone(previous);
    settings.notes ??= [];
    settings.assistants ??= {};
    if (source.assistants !== undefined) settings.assistants = normaliseAssistantSnapshots({ ...settings.assistants, ...normaliseAssistantSnapshots(source.assistants) });
    if (source.notes !== undefined) {
        if (!Array.isArray(source.notes) || source.notes.length > MAX_NOTE_REFERENCES) throw fail('SCRATCHPAD_NOTES_INVALID', formatLocaleSlots(uiText('Choose up to ${0} notes or sections.'), MAX_NOTE_REFERENCES));
        const seen = new Set();
        settings.notes = source.notes.map(item => {
            if (!isPlainObject(item)) throw fail('SCRATCHPAD_NOTES_INVALID', 'Choose a saved note or section.');
            const ref = { notebookId: requireId(item.notebookId, 'notebook'), noteId: requireId(item.noteId, 'note') };
            if (item.grantId) ref.grantId = requireId(item.grantId, 'sharing grant');
            if (item.sectionId) {
                if (typeof item.sectionId !== 'string' || item.sectionId.length > 512) throw fail('SCRATCHPAD_NOTES_INVALID', 'That note section is invalid.');
                ref.sectionId = item.sectionId;
            }
            if (item.offset !== undefined) {
                if (!Number.isSafeInteger(item.offset) || item.offset < 0 || item.offset > 4 * 1024 * 1024) throw fail('SCRATCHPAD_NOTES_INVALID', 'That note page is invalid.');
                ref.offset = item.offset;
            }
            return ref;
        }).filter(ref => {
            const key = JSON.stringify(ref);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }
    if (source.depth !== undefined) {
        const depth = numericInput(source.depth);
        if (depth !== null) settings.depth = Math.min(MAX_DEPTH, Math.max(0, Math.round(depth)));
    }
    if (source.picked !== undefined) {
        settings.picked = Array.isArray(source.picked)
            ? [...new Set(source.picked.filter(item => typeof item === 'string' && item && item.length <= 128))].slice(0, MAX_PICKED)
            : [];
    }
    if (source.pickedSource !== undefined) settings.pickedSource = source.pickedSource ? normaliseSource(source.pickedSource, { allowInternalKeys }) : null;
    if (isPlainObject(source.include)) {
        for (const key of Object.keys(settings.include)) {
            if (typeof source.include[key] === 'boolean') settings.include[key] = source.include[key];
        }
    }
    if (source.loreOverrides !== undefined) {
        const overrides = {};
        if (isPlainObject(source.loreOverrides)) {
            for (const [key, value] of Object.entries(source.loreOverrides).slice(0, MAX_LORE_OVERRIDES)) {
                if (key.length <= 512 && (value === 'always' || value === 'never')) overrides[key] = value;
            }
        }
        settings.loreOverrides = overrides;
    }
    if (source.connection !== undefined) settings.connection = normaliseConnection(source.connection);
    if (isPlainObject(source.assistantConnections)) {
        settings.assistantConnections ??= {};
        for (const assistant of Object.keys(source.assistantConnections).filter(isAssistantId).slice(0, 27)) {
            if (Object.hasOwn(source.assistantConnections, assistant)) {
                settings.assistantConnections[assistant] = normaliseConnection(source.assistantConnections[assistant]);
            }
        }
    }
    if (source.compareConnection !== undefined) settings.compareConnection = normaliseCompareConnection(source.compareConnection);
    settings.compareConnection ??= null;
    if (source.maxTokens !== undefined) {
        const maxTokens = numericInput(source.maxTokens);
        if (maxTokens !== null) settings.maxTokens = Math.min(MAX_MAX_TOKENS, Math.max(MIN_MAX_TOKENS, Math.round(maxTokens)));
    }
    if (typeof source.stream === 'boolean') settings.stream = source.stream;
    for (const key of ['prefill', 'partialPrefill']) {
        if (source[key] === undefined) continue;
        if (typeof source[key] !== 'string' || byteLength(source[key]) > MAX_INPUT_BYTES) throw fail('SCRATCHPAD_PREFILL_INVALID', uiText('A prefill must be text up to 64 KiB long.'));
        settings[key] = source[key];
    }
    if (typeof source.webSearch === 'boolean') settings.webSearch = source.webSearch;
    if (typeof source.readLinks === 'boolean') settings.readLinks = source.readLinks;
    if (typeof source.autoSummary === 'boolean') settings.autoSummary = source.autoSummary;
    settings.lorebooks = Array.isArray(settings.lorebooks) ? normaliseLorebooks(settings.lorebooks) : normaliseLorebooks([settings.lorebook].filter(Boolean));
    if (source.lorebooks !== undefined) settings.lorebooks = normaliseLorebooks(source.lorebooks);
    else if (source.lorebook !== undefined) {
        if (typeof source.lorebook !== 'string' || source.lorebook.length > MAX_LOREBOOK_NAME_LENGTH) throw fail('SCRATCHPAD_LOREBOOK_INVALID', 'Choose a lorebook to share, or none.');
        const book = source.lorebook.trim();
        settings.lorebooks = book ? [book] : [];
    }
    // The single name stays as a mirror of the first shared book for older callers.
    settings.lorebook = settings.lorebooks[0] || '';
    if (isPlainObject(source.assistantPrompts)) {
        settings.assistantPrompts ??= {};
        for (const assistant of Object.keys(source.assistantPrompts).filter(isAssistantId).slice(0, 27)) {
            if (!Object.hasOwn(source.assistantPrompts, assistant)) continue;
            const text = source.assistantPrompts[assistant];
            if (text === null) delete settings.assistantPrompts[assistant];
            else if (typeof text !== 'string' || !text.trim() || byteLength(text) > 64000) {
                throw fail('SCRATCHPAD_PROMPT_INVALID', uiText('Write a prompt between 1 and 64000 bytes, or reset it to the default.'));
            } else settings.assistantPrompts[assistant] = text;
        }
    }
    if (typeof source.roundTable === 'boolean') settings.roundTable = source.roundTable;
    if (typeof source.randomReply === 'boolean') settings.randomReply = source.randomReply;
    if (source.feedbackTone !== undefined) {
        if (!isFeedbackTone(source.feedbackTone)) throw fail('SCRATCHPAD_TONE_INVALID', 'Choose Nicer, Neutral, Harsher or Unreasonably critical.');
        settings.feedbackTone = source.feedbackTone;
    }
    if (isPlainObject(source.assistantTones)) {
        settings.assistantTones ??= {};
        for (const assistant of Object.keys(source.assistantTones).filter(isAssistantId).slice(0, 27)) {
            if (!Object.hasOwn(source.assistantTones, assistant)) continue;
            const tone = source.assistantTones[assistant];
            // null clears the override, so the assistant follows the shared tone again.
            if (tone === null) delete settings.assistantTones[assistant];
            else if (!isFeedbackTone(tone)) throw fail('SCRATCHPAD_TONE_INVALID', 'Choose Nicer, Neutral, Harsher or Unreasonably critical.');
            else settings.assistantTones[assistant] = tone;
        }
    }
    if (source.participants !== undefined) {
        const participants = Array.isArray(source.participants) ? orderedAssistants(source.participants) : [];
        if (!participants.length) throw fail('SCRATCHPAD_PARTICIPANTS_INVALID', 'Choose at least one assistant for the round table.');
        if (participants.length > 3) throw fail('SCRATCHPAD_PARTICIPANTS_INVALID', uiText('Choose up to three assistants for the round table.'));
        settings.participants = participants;
    }
    return settings;
}

function normaliseProposals(value) {
    const proposals = {};
    if (!isPlainObject(value)) return proposals;
    for (const [key, state] of Object.entries(value).slice(0, 64)) {
        if (/^\d{1,3}$/.test(key) && ['applied', 'rejected', 'undone'].includes(state)) proposals[key] = state;
    }
    return proposals;
}

function normaliseMessage(input, { allowInternalKeys = false, allowSwipes = true } = {}) {
    if (!isPlainObject(input)) return null;
    const role = input.role === 'assistant' ? 'assistant' : input.role === 'user' ? 'user' : null;
    if (!role) return null;
    const hasId = typeof input.id === 'string' && ID_PATTERN.test(input.id);
    if (allowInternalKeys && (!hasId || typeof input.text !== 'string')) return null;
    const text = typeof input.text === 'string' ? input.text : '';
    if (byteLength(text) > MAX_MESSAGE_BYTES) return null;
    const message = {
        id: hasId ? input.id : newScratchpadId(),
        role,
        text,
        created: typeof input.created === 'string' ? input.created.slice(0, 40) : now(),
    };
    if (role === 'user' && input.attachments !== undefined) message.attachments = normaliseAttachments(input.attachments);
    if (role === 'user' && Number.isSafeInteger(input.token_count) && input.token_count >= 0) message.token_count = input.token_count;
    if (input.rehearsal === true) {
        message.rehearsal = true;
        const label = normaliseRehearsalLabel(input.rehearsalLabel);
        if (label) message.rehearsalLabel = label;
    }
    if (input.storyStudio === true) message.storyStudio = true;
    if (role === 'assistant') {
        message.state = ['pending', 'done', 'failed'].includes(input.state) ? input.state : 'done';
        if (typeof input.jobId === 'string' && input.jobId.length <= 128) message.jobId = input.jobId;
        if (typeof input.error === 'string' && input.error) message.error = input.error.slice(0, 1000);
        if (typeof input.reasoning === 'string' && input.reasoning && byteLength(input.reasoning) <= MAX_REASONING_BYTES) message.reasoning = input.reasoning;
        for (const field of ['token_count', 'reasoning_tokens']) {
            if (Number.isSafeInteger(input[field]) && input[field] >= 0) message[field] = input[field];
        }
        if (typeof input.assistant === 'string') message.assistant = normaliseAssistant(input.assistant);
        if (typeof input.assistantName === 'string') message.assistantName = boundedString(input.assistantName, MAX_NAME_LENGTH, { trim: true });
        if (typeof input.gender === 'string') message.gender = normaliseGender(input.gender);
        const proposals = normaliseProposals(input.proposals);
        if (Object.keys(proposals).length) message.proposals = proposals;
        if (allowInternalKeys) {
            if (typeof input.compareGroup === 'string' && ID_PATTERN.test(input.compareGroup)) message.compareGroup = input.compareGroup;
            if (input.connection !== undefined && isPlainObject(input.connection)) message.connection = normaliseConnection(input.connection);
            if (typeof input.connectionLabel === 'string' && input.connectionLabel.trim()) message.connectionLabel = boundedString(input.connectionLabel, 200, { trim: true });
            const scope = input.memorySourceScope;
            if (typeof scope?.branchId === 'string' && scope.branchId.length <= 160 && Array.isArray(scope.refs)) {
                const refs = scope.refs.slice(0, 60).filter(ref => typeof ref?.id === 'string' && ref.id.length <= 160
                    && Number.isSafeInteger(ref.revision) && ref.revision > 0).map(({ id, revision }) => ({ id, revision }));
                message.memorySourceScope = { branchId: scope.branchId, refs };
            }
            const sharedPreset = normalisePresetTargets(input.sharedPreset);
            if (sharedPreset.length) message.sharedPreset = sharedPreset;
            const images = normaliseStoredImages(input.images);
            if (Object.keys(images).length) message.images = images;
            const webSearch = normaliseStoredWebSearch(input.webSearch);
            if (webSearch) message.webSearch = webSearch;
            const webPages = normaliseStoredWebPages(input.webPages);
            if (webPages) message.webPages = webPages;
            const sourceLookup = normaliseStoredSourceLookup(input.sourceLookup);
            if (sourceLookup) message.sourceLookup = sourceLookup;
            if (Array.isArray(input.targets)) message.targets = input.targets.filter(target => target && validRoleplayAvatar(target.avatar)
                && typeof target.name === 'string' && target.name.trim() && target.name.length <= 200).slice(0, 200).map(target => ({ avatar: target.avatar, name: target.name }));
            if (input.imageNames && typeof input.imageNames.user === 'string') message.imageNames = { user: input.imageNames.user.slice(0, 100), character: boundedString(input.imageNames.character, 200) };
            if (typeof input.imagePersonaId === 'string') message.imagePersonaId = input.imagePersonaId.slice(0, 256);
            if (input.sharedPersona && typeof input.sharedPersona.avatar === 'string' && typeof input.sharedPersona.name === 'string') {
                const avatar = input.sharedPersona.avatar.slice(0, 255);
                const noteRefs = normaliseScenarioNoteRefs(input.sharedPersona.noteRefs, avatar);
                message.sharedPersona = { avatar, name: input.sharedPersona.name.slice(0, 200), ...(noteRefs ? { noteRefs } : {}) };
            }
        }
        if (isPlainObject(input.notebookProposals)) {
            const refs = Object.fromEntries(Object.entries(input.notebookProposals).filter(([key, value]) => /^\d{1,3}$/.test(key)
                && isPlainObject(value) && /^p_[a-f0-9]{24}$/.test(value.id) && /^[a-f0-9]{64}$/.test(value.changeHash)).slice(0, 24));
            if (Object.keys(refs).length) message.notebookProposals = refs;
        }
    }
    if (input.edited === true) message.edited = true;
    if (input.contextSource) message.contextSource = normaliseSource(input.contextSource, { allowInternalKeys });
    if (message.contextSource?.kind === 'general' && typeof input.sharedAvatar === 'string' && input.sharedAvatar === message.contextSource.avatar) message.sharedAvatar = input.sharedAvatar;
    if (allowInternalKeys && allowSwipes && role === 'assistant' && Array.isArray(input.swipes)
        && input.swipes.length > 1 && input.swipes.length <= MAX_REPLY_SWIPES
        && Number.isSafeInteger(input.swipeIndex) && input.swipeIndex >= 0 && input.swipeIndex < input.swipes.length) {
        const seen = new Set([message.id]);
        const swipes = input.swipes.map((item, index) => {
            if (index === input.swipeIndex) return null;
            const swipe = normaliseMessage(item, { allowInternalKeys, allowSwipes: false });
            if (!swipe || swipe.role !== 'assistant' || swipe.state === 'pending' || hasPendingImages(swipe) || seen.has(swipe.id)) return null;
            seen.add(swipe.id);
            return swipe;
        });
        if (swipes.every((item, index) => index === input.swipeIndex || item)) Object.assign(message, { swipes, swipeIndex: input.swipeIndex });
    }
    return message;
}

export function normalisePinnedNote(value = '') {
    if (typeof value !== 'string') throw fail('SCRATCHPAD_PINNED_NOTE_INVALID', 'The pinned note must be text.');
    if (byteLength(value) > MAX_PINNED_NOTE_BYTES) throw fail('SCRATCHPAD_PINNED_NOTE_TOO_LARGE', uiText('The pinned note is too long. Keep it within 16 KiB.'), 413);
    return value;
}

function normaliseSession(input, { allowInternalKeys = false } = {}) {
    if (!isPlainObject(input)) return null;
    const hasId = typeof input.id === 'string' && ID_PATTERN.test(input.id);
    if (allowInternalKeys && !hasId) return null;
    const id = hasId ? input.id : newScratchpadId();
    const messages = Array.isArray(input.messages) ? input.messages.map(message => normaliseMessage(message, { allowInternalKeys })) : [];
    if ((input.messages !== undefined && !Array.isArray(input.messages)) || messages.length > MAX_MESSAGES || messages.includes(null)) throw damagedBucket();
    return {
        id,
        name: boundedString(input.name, MAX_NAME_LENGTH, { trim: true }) || 'Scratchpad',
        // Older sessions did not record whether the owner had chosen the name.
        automaticName: typeof input.automaticName === 'boolean' ? input.automaticName
            : /^(Miso|Taro|Nori)'s notes(?: [1-9]\d*)?$/.test(input.name),
        assistant: normaliseAssistant(input.assistant),
        gender: normaliseGender(input.gender),
        temporary: input.temporary === true,
        pinned: input.pinned === true && input.temporary !== true,
        pinnedNote: normalisePinnedNote(input.pinnedNote),
        ...(allowInternalKeys && normaliseSummary(input.summary) ? { summary: normaliseSummary(input.summary) } : {}),
        created: typeof input.created === 'string' ? input.created.slice(0, 40) : now(),
        updated: typeof input.updated === 'string' ? input.updated.slice(0, 40) : now(),
        settings: normaliseSettings(input.settings, defaultSettings(), { allowInternalKeys }),
        messages,
    };
}

export function defaultCleanup() {
    return { enabled: false, keep: DEFAULT_CLEANUP_KEEP };
}

export function normaliseCleanup(input, previous = defaultCleanup()) {
    const source = isPlainObject(input) ? input : {};
    const cleanup = { ...previous };
    if (typeof source.enabled === 'boolean') cleanup.enabled = source.enabled;
    if (source.keep !== undefined) {
        const keep = Math.round(Number(source.keep));
        if (Number.isFinite(keep)) cleanup.keep = Math.min(MAX_SESSIONS, Math.max(1, keep));
    }
    return cleanup;
}

function cleanupFile(lease) {
    return path.join(rootOf(lease), 'scratchpad', 'cleanup.json');
}

/** Sharing chat lists changes deletion scope, so earlier choices need fresh consent. */
export function readCleanupLocked(lease) {
    const file = readAuthoringFileLocked(lease, cleanupFile(lease), 4096);
    if (!file) return defaultCleanup();
    try {
        const input = JSON.parse(file.bytes.toString('utf8'));
        if (input?.version !== 1 || typeof input.enabled !== 'boolean'
            || !Number.isInteger(input.keep) || input.keep < 1 || input.keep > MAX_SESSIONS) {
            throw new Error('Invalid cleanup settings.');
        }
        return { enabled: input.shared === true && input.enabled, keep: input.keep };
    } catch {
        throw fail('SCRATCHPAD_CLEANUP_DAMAGED', uiText('The saved Scratchpad cleanup setting could not be read.'), 500);
    }
}

export function updateCleanupLocked(lease, input) {
    const cleanup = normaliseCleanup(input, readCleanupLocked(lease));
    writeAuthoringFileLocked(lease, cleanupFile(lease), JSON.stringify({ version: 1, shared: true, ...cleanup }), { limit: 4096 });
    return cleanup;
}

export function emptyBucket(source) {
    return { version: SCRATCHPAD_SCHEMA, source, activeSessionId: null, cleanup: defaultCleanup(), sessions: [], changeHistory: [] };
}

function damagedBucket() {
    return fail('SCRATCHPAD_DAMAGED', uiText('This Scratchpad file could not be read. It has not been changed.'), 500);
}

export function normaliseBucket(input, source, { allowInternalKeys = false } = {}) {
    if (!isPlainObject(input) || input.version !== SCRATCHPAD_SCHEMA || !Array.isArray(input.sessions)) throw damagedBucket();
    try {
        const sessions = input.sessions.map(session => normaliseSession(session, { allowInternalKeys }));
        if (sessions.includes(null)) throw damagedBucket();
        const activeSessionId = sessions.some(session => session.id === input.activeSessionId) ? input.activeSessionId : (sessions[0]?.id ?? null);
        return { version: SCRATCHPAD_SCHEMA, source: { ...source, label: source.label || input.source?.label || '' }, activeSessionId,
            cleanup: defaultCleanup(), sessions, changeHistory: normaliseChangeHistory(input.changeHistory) };
    } catch {
        throw damagedBucket();
    }
}

/**
 * Sessions automatic cleanup may delete, least recently used first. The open
 * session, the most recently used one, pinned ones and any with a reply in
 * progress stay.
 */
export function cleanupCandidates(bucket) {
    const byUpdated = (a, b) => String(a.updated).localeCompare(String(b.updated));
    const newest = [...bucket.sessions].sort(byUpdated).at(-1)?.id;
    return bucket.sessions
        .filter(session => session.id !== bucket.activeSessionId && session.id !== newest && !session.pinned
            && !session.messages.some(message => message.state === 'pending' || hasPendingImages(message)))
        .sort(byUpdated);
}

function removeOldestSessions(bucket, count) {
    if (count <= 0) return 0;
    const doomed = new Set(cleanupCandidates(bucket).slice(0, count).map(session => session.id));
    bucket.sessions = bucket.sessions.filter(session => !doomed.has(session.id));
    return doomed.size;
}

/** With automatic cleanup on, keep only the newest sessions the owner asked for. */
export function applyCleanup(bucket) {
    if (!bucket.cleanup?.enabled) return 0;
    return removeOldestSessions(bucket, bucket.sessions.length - bucket.cleanup.keep);
}

export function scratchpadFile(root, source) {
    const digest = crypto.createHash('sha256').update(`${source.kind}\n${source.key}`).digest('hex').slice(0, 40);
    return path.join(root, 'scratchpad', `${digest}.json`);
}

function rootOf(lease) {
    return roleplayLease(lease).scope.directories.root;
}

function readStoredBucketLocked(lease, source) {
    const file = readAuthoringFileLocked(lease, scratchpadFile(rootOf(lease), source), FILE_LIMIT);
    if (!file) return null;
    let parsed;
    try {
        parsed = JSON.parse(file.bytes.toString('utf8'));
    } catch {
        throw fail('SCRATCHPAD_DAMAGED', uiText('This Scratchpad file could not be read.'), 500);
    }
    if (parsed?.source?.kind !== source.kind || parsed?.source?.key !== source.key) {
        throw fail('SCRATCHPAD_DAMAGED', 'This Scratchpad file belongs to another session list.', 500);
    }
    return parsed;
}

function identityFile(lease) {
    return path.join(rootOf(lease), 'scratchpad', 'identities.json');
}

export function readIdentitiesLocked(lease) {
    const file = readAuthoringFileLocked(lease, identityFile(lease), IDENTITY_LIMIT);
    if (!file) return { version: 1, entries: {} };
    try {
        const data = JSON.parse(file.bytes.toString('utf8'));
        if (data.version !== 1 || !isPlainObject(data.entries)) throw new Error('Invalid identity registry.');
        const claimed = new Set();
        for (const [key, source] of Object.entries(data.entries)) {
            if (source?.kind !== 'roleplay') throw new Error('Invalid storage source.');
            normaliseSource({ kind: 'roleplay', key, legacyKey: source.key });
            if (claimed.has(source.key)) throw new Error('Duplicate storage source.');
            claimed.add(source.key);
        }
        return data;
    } catch {
        throw fail('SCRATCHPAD_DAMAGED', 'Scratchpad\'s saved chat identities could not be read. The original files were kept.', 500);
    }
}

function writeIdentitiesLocked(lease, data) {
    writeAuthoringFileLocked(lease, identityFile(lease), `${JSON.stringify(data, null, 2)}\n`, { limit: IDENTITY_LIMIT });
}

function bindLegacyLocked(lease, identities, source, claimed) {
    if (identities.entries[source.key] || !source.legacyKey) return false;
    const root = rootOf(lease);
    // A canonical bucket always wins; never merge two existing sets of sessions.
    if (fs.existsSync(scratchpadFile(root, source)) || claimed.has(source.legacyKey)) return false;
    const legacy = { kind: 'roleplay', key: source.legacyKey };
    if (!fs.existsSync(scratchpadFile(root, legacy)) || !readStoredBucketLocked(lease, legacy)) return false;
    identities.entries[source.key] = legacy;
    claimed.add(legacy.key);
    return true;
}

function storageSourceLocked(lease, source) {
    if (source.kind !== 'roleplay' || !STABLE_KEY_PATTERN.test(source.key)) return source;
    const identities = readIdentitiesLocked(lease);
    const claimed = new Set(Object.values(identities.entries).map(item => item.key));
    if (bindLegacyLocked(lease, identities, source, claimed)) writeIdentitiesLocked(lease, identities);
    return identities.entries[source.key] ?? source;
}

function chatGroupIds(lease) {
    return fs.readdirSync(roleplayLease(lease).scope.directories.groups, { withFileTypes: true })
        .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
        .map(entry => entry.name.slice(0, -5))
        .filter(id => id && id.length <= 256 && !/[\0\r\n]/.test(id));
}

/** Bind old buckets before publishing a chat move. No bucket files or running jobs are moved. */
export function bindRoleplayScratchpadsLocked(lease, steps) {
    const moves = steps.filter(step => step.kind === 'chat' && step.op === 'move');
    if (!moves.length || !fs.existsSync(path.join(rootOf(lease), 'scratchpad'))) return;
    const identities = readIdentitiesLocked(lease);
    const claimed = new Set(Object.values(identities.entries).map(item => item.key));
    let groupIds;
    let changed = false;
    for (const step of moves) {
        if (!step.locator.group) {
            changed = bindLegacyLocked(lease, identities, {
                kind: 'roleplay', key: `roleplay:${step.instanceId}`, legacyKey: `character:${step.locator.avatar}:${step.locator.chat}`,
            }, claimed) || changed;
            continue;
        }
        groupIds ??= chatGroupIds(lease);
        for (const groupId of groupIds) {
            changed = bindLegacyLocked(lease, identities, {
                kind: 'roleplay', key: `roleplay:${step.instanceId}:group:${groupId}`, legacyKey: `group:${groupId}:${step.locator.chat}`,
            }, claimed) || changed;
        }
    }
    if (changed) writeIdentitiesLocked(lease, identities);
}

/** A chat that comes back after a delete is a new instance. Its sessions, which the delete left, follow it. */
export function rebindRoleplayScratchpadsLocked(lease, from, to, { group = false } = {}) {
    if (!from || !to || from === to || !fs.existsSync(path.join(rootOf(lease), 'scratchpad'))) return;
    const identities = readIdentitiesLocked(lease);
    const suffixes = group ? chatGroupIds(lease).map(id => `:group:${id}`) : [''];
    let changed = false;
    for (const suffix of suffixes) {
        const [before, after] = [from, to].map(instance => ({ kind: 'roleplay', key: `roleplay:${instance}${suffix}` }));
        const target = scratchpadFile(rootOf(lease), after);
        if (identities.entries[after.key] || fs.existsSync(target)) continue;
        if (identities.entries[before.key]) {
            identities.entries[after.key] = identities.entries[before.key];
            delete identities.entries[before.key];
            changed = true;
            continue;
        }
        const source = scratchpadFile(rootOf(lease), before);
        const file = readAuthoringFileLocked(lease, source, FILE_LIMIT);
        if (!file) continue;
        const bucket = JSON.parse(file.bytes.toString('utf8'));
        if (bucket?.source?.key !== before.key) continue;
        bucket.source.key = after.key;
        writeAuthoringFileLocked(lease, target, `${JSON.stringify(bucket, null, 2)}\n`, { expected: null, limit: FILE_LIMIT });
        deleteAuthoringFileLocked(lease, source);
    }
    if (changed) writeIdentitiesLocked(lease, identities);
}

export function readBucketLocked(lease, source) {
    if (source.scope) return readSharedBucketLocked(lease, source);
    return readChatBucketLocked(lease, source);
}

export function readChatBucketLocked(lease, source) {
    const storage = storageSourceLocked(lease, source);
    const parsed = readStoredBucketLocked(lease, storage);
    const bucket = parsed ? normaliseBucket(parsed, source, { allowInternalKeys: true }) : emptyBucket(source);
    bucket.cleanup = readCleanupLocked(lease);
    Object.defineProperty(bucket, STORAGE_SOURCE, { value: storage });
    return bucket;
}

export function writeBucketLocked(lease, bucket) {
    if (bucket.source.scope) return writeSharedBucketLocked(lease, bucket);
    return writeChatBucketLocked(lease, bucket);
}

/** Use exactly the persisted representation for both capacity checks and writes. */
export function serialiseChatBucketLocked(lease, bucket) {
    const storage = bucket[STORAGE_SOURCE] ?? storageSourceLocked(lease, bucket.source);
    return `${JSON.stringify({ ...bucket, cleanup: undefined, source: { kind: storage.kind, key: storage.key, label: bucket.source.label || '' } }, null, 2)}\n`;
}

export function writeChatBucketLocked(lease, bucket, { cleanupApplied = false } = {}) {
    const storage = bucket[STORAGE_SOURCE] ?? storageSourceLocked(lease, bucket.source);
    const filename = scratchpadFile(rootOf(lease), storage);
    // A background reply or an older client must use the latest account choice.
    bucket.cleanup = readCleanupLocked(lease);
    if (!cleanupApplied) applyCleanup(bucket);
    const cleanup = bucket.cleanup;
    if (!bucket.sessions.length && !bucket.changeHistory?.length) {
        deleteAuthoringFileLocked(lease, filename);
        return;
    }
    const serialise = () => serialiseChatBucketLocked(lease, bucket);
    let text = serialise();
    // A full file loses its oldest sessions first when automatic cleanup is on.
    while (!cleanupApplied && cleanup.enabled && Buffer.byteLength(text) > FILE_LIMIT && removeOldestSessions(bucket, 1)) text = serialise();
    try {
        writeAuthoringFileLocked(lease, filename, text, { limit: FILE_LIMIT });
    } catch (error) {
        if (error?.code !== 'AUTHORING_FILE_TOO_LARGE') throw error;
        throw fail('SCRATCHPAD_STORAGE_FULL', cleanup.enabled
            ? uiText('Scratchpad is full for this session list. Delete long replies from the open session, then try again.')
            : uiText('Scratchpad is full for this session list. Delete old sessions or long replies, or turn on automatic cleanup in Sessions, then try again.'), 413);
    }
}

export function scratchpadAccountBase(request) {
    const handle = request.user?.profile?.handle;
    const base = roleplayAccountBase(request.user?.directories);
    if (!base) throw fail('SCRATCHPAD_UNAVAILABLE', uiText('Scratchpad is not ready for this account yet.'), 503);
    const accountChanged = () => fail('ACCOUNT_CHANGED', uiText('The signed-in account changed. Reload the page and try again.'), 409);
    if (!handle || base.owner !== handle) throw accountChanged();
    const expected = request.get?.('X-Neconyan-Account');
    if (expected !== undefined && expected !== base.owner) throw accountChanged();
    return base;
}

export function withScratchpad(base, operation) {
    return withRoleplayAccount(base, roleplayAccountStamp(base), operation);
}

/** Read, change and save one chat's Scratchpad in a single account-locked step. */
export function mutateBucket(base, source, change) {
    return withScratchpad(base, lease => {
        const bucket = readBucketLocked(lease, source);
        const result = change(bucket, lease);
        writeBucketLocked(lease, bucket);
        return result === undefined ? bucket : result;
    });
}

export function findSession(bucket, sessionId) {
    const session = bucket.sessions.find(item => item.id === sessionId);
    if (!session) throw fail('SCRATCHPAD_SESSION_MISSING', uiText('This Scratchpad session no longer exists.'), 404);
    return session;
}

export function findMessage(session, messageId) {
    const message = session.messages.find(item => item.id === messageId);
    if (!message) throw fail('SCRATCHPAD_MESSAGE_MISSING', uiText('This message no longer exists.'), 404);
    return message;
}

function touch(session) {
    session.updated = now();
}

/** Temporary sessions last until another session is opened. */
function dropTemporary(bucket, keepId) {
    bucket.sessions = bucket.sessions.filter(session => !session.temporary || session.id === keepId
        || session.messages.some(message => message.state === 'pending' || hasPendingImages(message)));
}

const TITLE_LENGTH = 48;

/** A short session name taken from the owner's first message; no model is asked. */
export function titleFromMessage(text) {
    const line = String(text ?? '').split('\n').map(part => part.replace(/```.*$/, '').replace(/[*_#>`~]+/g, '').replace(/\s+/g, ' ').trim()).find(Boolean) ?? '';
    const characters = Array.from(line);
    if (characters.length <= TITLE_LENGTH) return line;
    const cut = characters.slice(0, TITLE_LENGTH).join('');
    const space = cut.lastIndexOf(' ');
    return `${(space >= TITLE_LENGTH / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.!?-]+$/, '')}…`;
}

/** Names a session after its first message, unless the owner has named it. */
export function nameFromFirstMessage(session, text) {
    if (!session.automaticName || session.messages.some(message => message.role === 'user')) return;
    const title = titleFromMessage(text);
    if (title) session.name = title;
}

function nextName(bucket, assistant, excludeId, settings) {
    const label = (settings?.assistants?.[assistant]?.name || assistant.charAt(0).toUpperCase() + assistant.slice(1)).slice(0, 65);
    const used = new Set(bucket.sessions.filter(session => session.id !== excludeId).map(session => session.name));
    for (let index = 1; index <= MAX_SESSIONS + 1; index++) {
        const name = index === 1 ? `${label}'s notes` : `${label}'s notes ${index}`;
        if (!used.has(name)) return name;
    }
    return `${label}'s notes`;
}

export function createSession(bucket, input = {}, { inheritSettings = true } = {}) {
    if (bucket.cleanup?.enabled) removeOldestSessions(bucket, bucket.sessions.length - MAX_SESSIONS + 1);
    if (bucket.sessions.length >= MAX_SESSIONS) {
        throw fail('SCRATCHPAD_SESSION_LIMIT', formatLocaleSlots(uiText('There are already ${0} Scratchpad sessions here. Delete one to start another.'), MAX_SESSIONS), 409);
    }
    const assistant = normaliseAssistant(input.assistant);
    const previous = inheritSettings ? bucket.sessions.find(item => item.id === bucket.activeSessionId) : null;
    const name = boundedString(input.name, MAX_NAME_LENGTH, { trim: true });
    const settings = normaliseSettings(input.settings, previous ? { ...previous.settings, picked: [], pickedSource: null, lorebook: '', lorebooks: [], notes: previous.settings.notes.filter(ref => !ref.grantId) } : defaultSettings());
    const session = {
        id: newScratchpadId(),
        name: name || nextName(bucket, assistant, undefined, settings),
        automaticName: !name,
        assistant,
        gender: normaliseGender(input.gender),
        temporary: input.temporary === true,
        pinned: false,
        pinnedNote: normalisePinnedNote(input.pinnedNote),
        created: now(),
        updated: now(),
        settings,
        messages: [],
    };
    if (Array.isArray(input.messages)) {
        const contextSource = Object.fromEntries(Object.entries(normaliseSource(bucket.source)).filter(([key]) => key !== 'scope'));
        const imported = item => {
            const message = normaliseMessage({ ...item, id: undefined, state: 'done', jobId: undefined, proposals: undefined, notebookProposals: undefined,
                sharedAvatar: undefined, sharedPersona: undefined, sharedPreset: undefined, memorySourceScope: undefined, images: undefined, targets: undefined, contextSource });
            // A file can carry source links, but they are marked: this server never ran that search.
            const webSearch = message?.role === 'assistant' ? normaliseStoredWebSearch(item?.webSearch) : undefined;
            if (webSearch) message.webSearch = { ...webSearch, imported: true };
            return message;
        };
        session.messages = input.messages.map(item => {
            const message = imported(item);
            if (message?.role === 'assistant' && Array.isArray(item.swipes) && item.swipes.length > 1 && item.swipes.length <= MAX_REPLY_SWIPES
                && Number.isSafeInteger(item.swipeIndex) && item.swipeIndex >= 0 && item.swipeIndex < item.swipes.length) {
                const swipes = item.swipes.map((swipe, index) => index === item.swipeIndex ? message : imported(swipe));
                if (swipes.every(swipe => swipe?.role === 'assistant')) Object.assign(message, { swipes: swipes.map((swipe, index) => index === item.swipeIndex ? null : swipe), swipeIndex: item.swipeIndex });
            }
            return message;
        })
            .filter(Boolean).slice(-MAX_MESSAGES);
    }
    bucket.sessions.unshift(session);
    bucket.activeSessionId = session.id;
    dropTemporary(bucket, session.id);
    return session;
}

const BRANCH_SUFFIX = ' (branch)';

/**
 * Copies a session up to one message into a new session of the same list.
 * A reply is the last message of the copy; one of the owner's own messages is
 * left out and returned as a draft, so it can be reworded and sent again.
 */
export function branchSession(bucket, sessionId, messageId) {
    const original = findSession(bucket, sessionId);
    const message = findMessage(original, messageId);
    if (message.state === 'pending' || hasPendingImages(message)) {
        throw fail('SCRATCHPAD_REPLY_PENDING', uiText('Wait for the reply or image to finish before branching from it.'), 409);
    }
    const index = original.messages.indexOf(message);
    const kept = original.messages.slice(0, message.role === 'user' ? index : index + 1).filter(item => item.state !== 'pending');
    const name = `${original.name.slice(0, MAX_NAME_LENGTH - BRANCH_SUFFIX.length).trimEnd()}${BRANCH_SUFFIX}`;
    const session = createSession(bucket, { assistant: original.assistant, gender: original.gender, name, pinnedNote: original.pinnedNote,
        settings: { ...structuredClone(original.settings), notes: original.settings.notes.filter(ref => !ref.grantId) }, messages: structuredClone(kept) });
    // These records were made by this server for these very replies, so the copy keeps them as they are.
    if (session.messages.length === kept.length) {
        const copyCompareFields = (target, source) => {
            if (source.compareGroup) target.compareGroup = source.compareGroup;
            if (source.connection) target.connection = structuredClone(source.connection);
            if (source.connectionLabel) target.connectionLabel = source.connectionLabel;
        };
        session.messages.forEach((copy, position) => {
            const source = kept[position];
            if (copy.role !== 'assistant' || source.role !== 'assistant') return;
            if (source.webSearch) copy.webSearch = structuredClone(source.webSearch);
            else delete copy.webSearch;
            if (source.webPages) copy.webPages = structuredClone(source.webPages);
            if (source.sourceLookup) copy.sourceLookup = structuredClone(source.sourceLookup);
            copyCompareFields(copy, source);
            if (Array.isArray(copy.swipes) && Array.isArray(source.swipes) && copy.swipes.length === source.swipes.length) {
                copy.swipes.forEach((swipe, swipePos) => {
                    if (swipe && source.swipes[swipePos]) copyCompareFields(swipe, source.swipes[swipePos]);
                });
            }
        });
    }
    return { session, draft: message.role === 'user' ? message.text : '' };
}

export function updateSession(bucket, sessionId, input = {}) {
    const session = findSession(bucket, sessionId);
    if (input.pinnedNote !== undefined) {
        const note = normalisePinnedNote(input.pinnedNote);
        if (input.expectedPinnedNote !== (session.pinnedNote || '')) {
            throw fail('SCRATCHPAD_PINNED_NOTE_CHANGED', uiText('The pinned note changed elsewhere. Copy your draft, reopen the note and try again.'), 409);
        }
        session.pinnedNote = note;
    }
    if (input.settings !== undefined) session.settings = normaliseSettings(input.settings, session.settings);
    if (input.name !== undefined) {
        const name = boundedString(input.name, MAX_NAME_LENGTH, { trim: true });
        if (!name) throw fail('SCRATCHPAD_NAME_REQUIRED', uiText('Give the session a name.'));
        session.name = name;
        session.automaticName = false;
    }
    if (input.assistant !== undefined) {
        const assistant = normaliseAssistant(input.assistant);
        if (assistant !== session.assistant && session.automaticName && !session.messages.length) {
            session.name = nextName(bucket, assistant, session.id, session.settings);
        }
        session.assistant = assistant;
    }
    if (input.gender !== undefined) session.gender = normaliseGender(input.gender);
    if (typeof input.temporary === 'boolean') session.temporary = input.temporary;
    if (typeof input.pinned === 'boolean') {
        if (input.pinned && session.temporary) {
            throw fail('SCRATCHPAD_PIN_TEMPORARY', uiText('A temporary session cannot be pinned. Start a regular session to keep it.'));
        }
        session.pinned = input.pinned;
    }
    if (session.temporary) session.pinned = false;
    // Pinning alone is not use: it must not make an old session look recent.
    if (Object.keys(input).some(key => key !== 'pinned')) touch(session);
    return session;
}

export function deleteSession(bucket, sessionId) {
    const session = findSession(bucket, sessionId);
    if (session.messages.some(message => message.state === 'pending' || hasPendingImages(message))) {
        throw fail('SCRATCHPAD_REPLY_PENDING', uiText('Stop the reply in progress before deleting this session.'), 409);
    }
    bucket.sessions = bucket.sessions.filter(item => item.id !== sessionId);
    if (bucket.activeSessionId === sessionId) bucket.activeSessionId = bucket.sessions[0]?.id ?? null;
}

export function activateSession(bucket, sessionId) {
    findSession(bucket, sessionId);
    bucket.activeSessionId = sessionId;
    dropTemporary(bucket, sessionId);
}

export function clearSession(bucket, sessionId) {
    const session = findSession(bucket, sessionId);
    if (session.messages.some(message => message.state === 'pending' || hasPendingImages(message))) {
        throw fail('SCRATCHPAD_REPLY_PENDING', uiText('Stop the reply in progress before clearing this session.'), 409);
    }
    session.messages = [];
    delete session.summary;
    touch(session);
}

export function updateMessage(bucket, sessionId, messageId, text, { tokenCount } = {}) {
    const session = findSession(bucket, sessionId);
    const message = findMessage(session, messageId);
    if (message.state === 'pending' || hasPendingImages(message)) throw fail('SCRATCHPAD_REPLY_PENDING', uiText('Wait for the reply or image to finish before editing it.'), 409);
    if (typeof text !== 'string' || (!text.trim() && !message.attachments?.length)) throw fail('SCRATCHPAD_TEXT_REQUIRED', uiText('A message needs some text or an attachment.'));
    if (byteLength(text) > (message.role === 'user' ? MAX_INPUT_BYTES : MAX_MESSAGE_BYTES)) throw fail('SCRATCHPAD_TEXT_TOO_LARGE', uiText('That message is too long.'), 413);
    for (const [index, image] of Object.entries(message.images ?? {})) {
        const part = imagePart(text, index);
        if (!part || imageChangeHash(part.change) !== image.changeHash) throw fail('SCRATCHPAD_IMAGE_CHANGED', uiText('Keep generated image suggestions in their original order and unchanged when editing the reply. Send a new message for a different image.'), 409);
    }
    message.text = text;
    if (Number.isSafeInteger(tokenCount) && tokenCount >= 0) message.token_count = tokenCount;
    else delete message.token_count;
    message.edited = true;
    if (message.role === 'assistant') {
        message.state = 'done';
        delete message.error;
        message.proposals = Object.fromEntries(Object.entries(message.proposals ?? {}).filter(([index]) => message.images?.[index]));
        if (!Object.keys(message.proposals).length) delete message.proposals;
        delete message.notebookProposals;
    }
    touch(session);
    return message;
}

export function deleteMessage(bucket, sessionId, messageId) {
    const session = findSession(bucket, sessionId);
    const message = findMessage(session, messageId);
    if (message.state === 'pending' || hasPendingImages(message)) throw fail('SCRATCHPAD_REPLY_PENDING', uiText('Stop the reply or image before deleting it.'), 409);
    session.messages = session.messages.filter(item => item.id !== messageId);
    touch(session);
}

/** Keeps one reply of a connection comparison and deletes the others from the same pair. */
export function keepComparedReply(bucket, sessionId, messageId) {
    const session = findSession(bucket, sessionId);
    const message = findMessage(session, messageId);
    if (message.role !== 'assistant' || !message.compareGroup) throw fail('SCRATCHPAD_COMPARE_MISSING', 'That reply is not part of a comparison.');
    const siblings = session.messages.filter(item => item !== message && item.role === 'assistant' && item.compareGroup === message.compareGroup
        && (item.assistant ?? '') === (message.assistant ?? ''));
    if ([message, ...siblings].some(item => item.state === 'pending' || hasPendingImages(item))) {
        throw fail('SCRATCHPAD_REPLY_PENDING', uiText('Wait for both replies to finish before keeping one.'), 409);
    }
    const removed = new Set(siblings.map(item => item.id));
    session.messages = session.messages.filter(item => !removed.has(item.id));
    touch(session);
    return message;
}

export function swipeMessage(bucket, sessionId, messageId, index) {
    const session = findSession(bucket, sessionId);
    const message = findMessage(session, messageId);
    if (session.messages.some(item => item.state === 'pending') || hasPendingImages(message)) throw fail('SCRATCHPAD_REPLY_PENDING', uiText('Wait for the reply or image to finish before switching replies.'), 409);
    const swipes = replySwipes(message);
    if (message.role !== 'assistant' || !Number.isSafeInteger(index) || index < 0 || index >= swipes.length) throw fail('SCRATCHPAD_SWIPE_INVALID', 'Choose a saved reply version.');
    const selected = selectReplySwipe(message, index);
    session.messages[session.messages.indexOf(message)] = selected;
    touch(session);
    return selected;
}

export function markProposal(bucket, sessionId, messageId, index, state) {
    const session = findSession(bucket, sessionId);
    const message = findMessage(session, messageId);
    const key = String(index);
    if (message.role !== 'assistant' || !splitReply(message.text).some(part => part.type === 'change' && String(part.index) === key)) {
        throw fail('SCRATCHPAD_PROPOSAL_INVALID', 'That change is not part of this reply.');
    }
    if (!['applied', 'rejected', 'undone', null].includes(state)) throw fail('SCRATCHPAD_PROPOSAL_INVALID', 'That change state is not valid.');
    message.proposals = { ...message.proposals };
    if (state === null) delete message.proposals[key];
    else message.proposals[key] = state;
    if (!Object.keys(message.proposals).length) delete message.proposals;
    touch(session);
    return message;
}

/**
 * Record a change the browser just saved, and mark its suggestion saved in
 * the same locked write so the card and the history can never disagree.
 */
export function recordSavedChange(bucket, input, { markApplied = true } = {}) {
    const sessionId = typeof input?.sessionId === 'string' ? input.sessionId : null;
    const messageId = typeof input?.messageId === 'string' ? input.messageId : null;
    const index = Number.isInteger(input?.proposalIndex) ? input.proposalIndex : null;
    const session = sessionId && bucket.sessions.find(item => item.id === sessionId);
    const exists = session && session.messages.some(item => item.id === messageId);
    // The change is already saved, so a reply deleted meanwhile must not lose its history entry.
    if (markApplied && exists && index !== null) markProposal(bucket, sessionId, messageId, index, 'applied');
    const { entry, history } = recordChange(bucket.changeHistory, input, { id: newScratchpadId(), savedAt: now() });
    bucket.changeHistory = history;
    return entry;
}

/** Mark a history entry undone, and its suggestion card too when that reply still exists. */
export function markSavedChangeUndone(bucket, entryId) {
    const { entry, history } = markChangeUndone(bucket.changeHistory, requireId(entryId, 'change'), { undoneAt: now() });
    bucket.changeHistory = history;
    const session = entry.sessionId && bucket.sessions.find(item => item.id === entry.sessionId);
    const message = session && session.messages.find(item => item.id === entry.messageId);
    if (message && entry.proposalIndex !== null && message.proposals?.[String(entry.proposalIndex)] === 'applied') {
        markProposal(bucket, session.id, message.id, entry.proposalIndex, 'undone');
    }
    return entry;
}

/** Fold job state into pending placeholders. A caller writing the bucket also saves these changes. */
export function projectPending(bucket, readJob) {
    for (const session of bucket.sessions) {
        for (const message of session.messages) {
            if (message.state !== 'pending') continue;
            const job = message.jobId ? readJob(message.jobId) : null;
            if (!job) {
                Object.assign(message, { state: 'failed', error: uiText('This reply stopped before it finished.') });
            } else if (job.state === 'completed') {
                Object.assign(message, { state: 'failed', error: uiText('This reply finished but could not be saved. Try again.') });
            } else if (['cancelled', 'failed', 'interrupted', 'conflict'].includes(job.state)) {
                Object.assign(message, { state: 'failed', error: job.state === 'cancelled' ? 'Stopped.' : (job.error?.message || uiText('This reply stopped before it finished.')) });
            }
        }
    }
    return projectPendingImages(bucket, readJob);
}

export function projectPendingImages(bucket, readJob) {
    for (const session of bucket.sessions) for (const message of session.messages) for (const image of Object.values(message.images ?? {})) {
        // A batch that stopped part-way keeps its saved pictures, and a retry of it still shows as running.
        if (image.url && image.state === 'done') continue;
        const job = image.jobId && readJob(image.jobId);
        if (job && ['queued', 'running', 'waiting'].includes(job.state)) {
            image.state = 'pending';
            if (image.review && job.stage === 'approved') image.review = false;
            continue;
        }
        if (image.state !== 'pending') continue;
        if (!job || ['completed', 'cancelled', 'failed', 'interrupted', 'conflict'].includes(job.state)) {
            image.state = job?.state === 'cancelled' ? 'cancelled' : 'failed';
            image.error = job?.state === 'cancelled' ? 'Image stopped.' : job?.error?.message || uiText('This image did not finish saving. Ask the assistant for a new one.');
        }
    }
    return bucket;
}

export function publicBucket(bucket) {
    return {
        source: bucket.source,
        activeSessionId: bucket.activeSessionId,
        cleanup: bucket.cleanup ?? defaultCleanup(),
        sessions: bucket.sessions,
        changeHistory: bucket.changeHistory ?? [],
        limits: { sessions: MAX_SESSIONS, messages: MAX_MESSAGES, messageBytes: MAX_MESSAGE_BYTES, inputBytes: MAX_INPUT_BYTES, maxTokens: MAX_MAX_TOKENS, depth: MAX_DEPTH, notes: MAX_NOTE_REFERENCES, lorebooks: MAX_GENERAL_LOREBOOKS },
    };
}

export const testExports = { normaliseBucket, normaliseMessage, normaliseSession, dropTemporary };
