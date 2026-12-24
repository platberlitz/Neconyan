import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import { isPathUnderParent } from '../util.js';
import { StoryStudioError } from '../story-studio/errors.js';
import { assertIdeasFit, emptyIdeas, IDEA_LIMITS, ideasAreValid } from '../story-studio/idea-limits.js';
import {
    assertManuscriptId, branchManuscript, createManuscript, deleteManuscript, duplicateManuscript, importManuscript, linkManuscriptLorebook, listManuscriptCasts, listManuscriptLorebooks,
    listManuscripts, listManuscriptTimelines, manuscriptDirectory, manuscriptExists, readManuscript, renameManuscript, saveManuscript,
} from '../story-studio/manuscripts.js';
import { standaloneLocator } from '../mewmory/standalone-source.js';
import {
    STANDALONE_ARCHIVE, STANDALONE_RECOVERY, copyStandaloneMemory, readSavedMemory, removeSharedForStories, standaloneHasMemories, stateLockPath,
} from '../mewmory/store.js';
import { copyStoryLorebook, withLorebooks, writeStoryLorebook } from '../story-studio/story-lorebook.js';
import { withChatFileLocks } from '../chat-file-lock.js';
import { withRoleplayAccount } from '../roleplay-store.js';

export const router = express.Router();

export const STORY_STUDIO_FOLDER = 'story-studio';
export const STORY_STUDIO_STATE_VERSION = 1;
// 2 MiB for the other saved lists, with the ideas' own room on top so that neither can crowd out the other.
export const STORY_STUDIO_MAX_STATE_BYTES = 2 * 1024 * 1024 + IDEA_LIMITS.ideasBytes;
export const STORY_STUDIO_LIMITS = Object.freeze({
    archive: 200,
    contradictions: 100,
    suggestions: 100,
    timelineEvents: 200,
    activityLog: 30,
    characterChats: 20,
    characterChatMessages: 80,
});

const SCOPES = new Set(['character', 'group', 'standalone']);
const MAX_ID_LENGTH = 1024;

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function boundedArray(value, limit) {
    if (!Array.isArray(value)) return [];
    const items = value.filter(isPlainObject);
    return items.length > limit ? items.slice(-limit) : items;
}

function nullableInteger(value) {
    return Number.isInteger(value) ? value : null;
}

function cleanId(value, label) {
    const id = typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
    if (!id || id.length > MAX_ID_LENGTH || id.includes('\u0000')) {
        throw new StoryStudioError(400, 'STORY_STUDIO_INVALID_REQUEST', `A valid ${label} is required.`);
    }
    return id;
}

function hasValue(value) {
    return value !== undefined && value !== null && value !== '';
}

/**
 * Normalises a sidecar locator. Accepts the request shape ({ scope, characterAvatar, groupId, chatId }) and the
 * Mewmory-style chat locator ({ group, avatar, chat }) used by the chat lifecycle hooks. Without `scope`, a
 * `group` flag or a non-empty `groupId` names a group chat, so clients that send `{ chatId, avatar, groupId }`
 * reach the same sidecar the group chat's rename and delete hooks use.
 */
export function normalizeStoryStudioLocator(input, chatIdField = 'chatId') {
    const source = isPlainObject(input) ? input : {};
    const scope = typeof source.scope === 'string' ? source.scope : (source.group || hasValue(source.groupId) ? 'group' : 'character');
    if (!SCOPES.has(scope)) throw new StoryStudioError(400, 'STORY_STUDIO_INVALID_REQUEST', 'Scope must be character, group or standalone.');
    const chatId = cleanId(source[chatIdField] ?? source.chat, 'chat id');
    if (scope === 'group') {
        const groupId = hasValue(source.groupId) ? cleanId(source.groupId, 'group id') : null;
        return { scope, groupId, characterAvatar: null, chatId };
    }
    // A blank story belongs to the account alone: no card and no group.
    if (scope === 'standalone') return { scope, groupId: null, characterAvatar: null, chatId: assertManuscriptId(chatId) };
    const characterAvatar = cleanId(source.characterAvatar ?? source.avatar, 'character avatar');
    return { scope, groupId: null, characterAvatar, chatId };
}

function sidecarKey(locator) {
    // Group chat ids are unique across the account's group chat folder, so the group id is not part of the key.
    if (locator.scope !== 'character') return `${locator.scope}\u0000${locator.chatId}`;
    return `character\u0000${locator.characterAvatar}\u0000${locator.chatId}`;
}

function rootDirectory(directories) {
    const root = directories?.root;
    if (typeof root !== 'string' || !root) throw new StoryStudioError(401, 'STORY_STUDIO_UNAUTHORISED', 'Sign in to use Meownuscript.');
    return path.resolve(root);
}

export function storyStudioSidecarPath(directories, locator) {
    const root = rootDirectory(directories);
    const hash = crypto.createHash('sha256').update(sidecarKey(locator)).digest('hex');
    const file = path.resolve(root, STORY_STUDIO_FOLDER, locator.scope, `${hash}.story-studio.json`);
    if (!isPathUnderParent(path.join(root, STORY_STUDIO_FOLDER), file)) {
        throw new StoryStudioError(400, 'STORY_STUDIO_INVALID_REQUEST', 'The Meownuscript file path is not valid.');
    }
    return file;
}

export function defaultStoryStudioState(chatId) {
    return {
        version: STORY_STUDIO_STATE_VERSION,
        chatId: String(chatId ?? ''),
        updatedAt: 0,
        archive: [],
        librarian: defaultLibrarian(),
        characterChats: { version: 1, activeId: null, threads: [] },
        ideas: emptyIdeas(),
        revisions: Object.fromEntries(SLICES.map(key => [key, `absent-${key}`])),
    };
}

function defaultLibrarian() {
    return {
        lastAnalyzedMesId: null,
        lastAnalyzedRev: null,
        rollingSummary: '',
        structuredState: { events: [], stateChanges: [], openThreads: [] },
        contradictions: [],
        suggestions: [],
        timelineEvents: [],
        activityLog: [],
    };
}

function normalizeLibrarian(value) {
    const source = isPlainObject(value) ? value : {};
    const structured = isPlainObject(source.structuredState) ? source.structuredState : {};
    const lastAnalyzedRev = typeof source.lastAnalyzedRev === 'string' || Number.isFinite(source.lastAnalyzedRev) ? source.lastAnalyzedRev : null;
    return {
        ...source,
        lastAnalyzedMesId: nullableInteger(source.lastAnalyzedMesId),
        lastAnalyzedRev,
        rollingSummary: typeof source.rollingSummary === 'string' ? source.rollingSummary : '',
        structuredState: {
            ...structured,
            events: Array.isArray(structured.events) ? structured.events : [],
            stateChanges: Array.isArray(structured.stateChanges) ? structured.stateChanges : [],
            openThreads: Array.isArray(structured.openThreads) ? structured.openThreads : [],
        },
        contradictions: boundedArray(source.contradictions, STORY_STUDIO_LIMITS.contradictions),
        suggestions: boundedArray(source.suggestions, STORY_STUDIO_LIMITS.suggestions),
        timelineEvents: boundedArray(source.timelineEvents, STORY_STUDIO_LIMITS.timelineEvents),
        activityLog: boundedArray(source.activityLog, STORY_STUDIO_LIMITS.activityLog),
    };
}

const SLICES = ['archive', 'librarian', 'characterChats', 'ideas'];

function invalid(message) {
    throw new StoryStudioError(400, 'STORY_STUDIO_INVALID_REQUEST', message);
}

function validateList(value, limit, label) {
    if (!Array.isArray(value) || !value.every(isPlainObject)) invalid(`Invalid ${label} list.`);
    if (value.length > limit) throw new StoryStudioError(413, 'STORY_STUDIO_LIMIT', `The ${label} limit is ${limit}.`);
}

function validateIds(items) {
    if (items.some(item => typeof item.id !== 'string' || !item.id.trim()) || new Set(items.map(item => item.id)).size !== items.length) {
        invalid('Entries must have distinct IDs.');
    }
}

function validateSlice(key, value, legacy = false) {
    if (key === 'archive') {
        validateList(value, STORY_STUDIO_LIMITS.archive, key);
        validateIds(value);
        if (value.some(item => typeof item.text !== 'string')) invalid('Archived passages require text.');
    } else if (key === 'characterChats') {
        const array = legacy && Array.isArray(value);
        if (!array && (!isPlainObject(value) || value.version !== 1)) invalid('Invalid Character Chat state.');
        const threads = array ? value : value.threads;
        validateList(threads, STORY_STUDIO_LIMITS.characterChats, 'threads');
        validateIds(threads);
        for (const thread of threads) validateList(thread.messages, STORY_STUDIO_LIMITS.characterChatMessages, 'thread messages');
        if (!array && (threads.length ? !threads.some(thread => thread.id === value.activeId) : value.activeId !== null)) invalid('Invalid active thread.');
    } else if (key === 'ideas') {
        if (!ideasAreValid(value)) invalid('Invalid ideas.');
        if (!legacy) assertIdeasFit(value);
    } else {
        if (!isPlainObject(value)) invalid('Invalid Librarian state.');
        if (value.rollingSummary !== undefined && typeof value.rollingSummary !== 'string') invalid('Invalid rolling summary.');
        if (value.lastAnalyzedMesId != null && !Number.isInteger(value.lastAnalyzedMesId)) invalid('Invalid passage index.');
        if (value.lastAnalyzedRev != null && typeof value.lastAnalyzedRev !== 'string' && !Number.isFinite(value.lastAnalyzedRev)) invalid('Invalid passage revision.');
        if (value.passageRevisions !== undefined && (!isPlainObject(value.passageRevisions)
            || !Object.entries(value.passageRevisions).every(([index, rev]) => /^(0|[1-9]\d*)$/.test(index) && typeof rev === 'string'))) invalid('Invalid passage revisions.');
        for (const field of ['contradictions', 'suggestions', 'timelineEvents', 'activityLog']) {
            if (value[field] !== undefined) validateList(value[field], STORY_STUDIO_LIMITS[field], field);
        }
        if (value.structuredState !== undefined && !isPlainObject(value.structuredState)) invalid('Invalid structured state.');
        for (const field of ['events', 'stateChanges', 'openThreads']) {
            if (value.structuredState?.[field] !== undefined && !Array.isArray(value.structuredState[field])) invalid('Invalid structured state items.');
        }
    }
}

function normalizeCharacterChats(value) {
    if (!Array.isArray(value)) return value;
    return { version: 1, activeId: value[0]?.id ?? null, threads: value };
}

export function normalizeStoryStudioState(value, chatId) {
    if (!isPlainObject(value) || !SLICES.some(key => Object.hasOwn(value, key)) || (value.version !== undefined && value.version !== 1)) invalid('Invalid stored state.');
    const state = { ...defaultStoryStudioState(chatId), ...value, chatId };
    for (const key of SLICES) validateSlice(key, state[key], true);
    state.characterChats = normalizeCharacterChats(state.characterChats);
    state.librarian = normalizeLibrarian(state.librarian);
    const legacyRevision = key => 'legacy-' + crypto.createHash('sha256').update(JSON.stringify(state[key])).digest('hex');
    if (value.revisions === undefined) {
        state.revisions = Object.fromEntries(SLICES.map(key => [key, legacyRevision(key)]));
        return state;
    }
    if (!isPlainObject(value.revisions)) invalid('Invalid saved revisions.');
    // Files from before Ideas have no revision for them, and an older server's copy of a story leaves it out.
    const ideas = value.revisions.ideas ?? (Object.hasOwn(value, 'ideas') ? legacyRevision('ideas') : 'absent-ideas');
    state.revisions = { ...value.revisions, ideas };
    if (!SLICES.every(key => typeof state.revisions[key] === 'string' && state.revisions[key])) invalid('Invalid saved revisions.');
    return state;
}

function readStateFile(file, chatId) {
    let text;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (error) {
        if (error?.code === 'ENOENT') return defaultStoryStudioState(chatId);
        throw error;
    }
    try {
        return normalizeStoryStudioState(JSON.parse(text), chatId);
    } catch {
        throw new StoryStudioError(422, 'STORY_STUDIO_DAMAGED', 'Saved Meownuscript data is damaged. Recover the file before saving.');
    }
}

function writeStateFile(file, state) {
    const text = JSON.stringify(state);
    if (Buffer.byteLength(text) > STORY_STUDIO_MAX_STATE_BYTES) {
        throw new StoryStudioError(413, 'STORY_STUDIO_STATE_TOO_LARGE', 'This chat\'s Meownuscript data is too large to save.');
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeFileAtomicSync(file, text);
}

export function readStoryStudioState(directories, locatorInput) {
    const locator = normalizeStoryStudioLocator(locatorInput);
    return readStateFile(storyStudioSidecarPath(directories, locator), locator.chatId);
}

/**
 * Merges only the provided slices of `patch` onto the state on disk. Uses synchronous file access only, so the
 * read, merge and write of one request cannot interleave with another request in the same process.
 */
export function saveStoryStudioState(directories, locatorInput, patch, expectedRevisions) {
    const locator = normalizeStoryStudioLocator(locatorInput);
    if (!isPlainObject(patch) || !Object.keys(patch).length || !Object.keys(patch).every(key => SLICES.includes(key))) invalid('A patch of known slices is required.');
    if (locator.scope === 'standalone' && !manuscriptExists(directories, locator.chatId)) {
        throw new StoryStudioError(404, 'STORY_NOT_FOUND', 'That story could not be found.');
    }
    const file = storyStudioSidecarPath(directories, locator);
    const current = readStateFile(file, locator.chatId);
    const revisions = { ...current.revisions };
    for (const [key, value] of Object.entries(patch)) {
        validateSlice(key, value);
        if (typeof expectedRevisions?.[key] !== 'string') throw new StoryStudioError(428, 'STORY_STUDIO_PRECONDITION', 'Read the saved data before replacing it.');
        if (expectedRevisions[key] !== revisions[key]) throw new StoryStudioError(409, 'STORY_STUDIO_CONFLICT', 'The saved data changed. Refresh and retry.');
        revisions[key] = crypto.randomUUID();
    }
    const next = normalizeStoryStudioState({ ...current, ...patch, updatedAt: Date.now(), revisions }, locator.chatId);
    writeStateFile(file, next);
    return next;
}

function forkCharacterThread(thread, maxMesId) {
    const cutoff = Number.isSafeInteger(thread.cutoffMesId) ? thread.cutoffMesId : null;
    // Earlier clients locked a fixed cutoff as soon as a thread had messages.
    // A latest-passage thread without turn provenance has no equivalent guarantee.
    const firstUnknown = thread.messages.findIndex(message => {
        const through = message.knownThroughMesId ?? cutoff;
        return !Number.isSafeInteger(through) || through < -1 || through > maxMesId;
    });
    return { ...thread, cutoffMesId: cutoff === null ? null : Math.min(cutoff, maxMesId),
        messages: firstUnknown < 0 ? thread.messages : thread.messages.slice(0, firstUnknown) };
}

function forkLibrarian(librarian, cutoff) {
    const early = Number.isInteger(librarian.lastAnalyzedMesId) && librarian.lastAnalyzedMesId > cutoff;
    const within = id => Number.isSafeInteger(id) && id >= 0 && id <= cutoff;
    const later = id => {
        if ((typeof id !== 'number' && typeof id !== 'string') || id === '') return false;
        const number = Number(id);
        return Number.isInteger(number) && number >= 0 && number > cutoff;
    };
    function keepRecord(item, requireSource, mesId = item?.mesId) {
        const ids = item?.sourceMesIds ?? [];
        if (!requireSource) return !later(mesId) && !(Array.isArray(ids) && ids.some(later));
        if (!Array.isArray(ids) || !ids.every(within)) return false;
        if (mesId != null) return within(mesId);
        return ids.length > 0;
    }
    const history = items => items.filter(item => keepRecord(item, early));
    const structured = librarian.structuredState;
    const result = early ? { ...defaultLibrarian(), lastAnalyzedMesId: cutoff } : { ...librarian };
    if (Number.isInteger(librarian.version)) result.version = librarian.version;
    result.structuredState = {
        ...(early ? {} : structured),
        events: history(structured.events),
        stateChanges: history(structured.stateChanges),
        openThreads: history(structured.openThreads),
    };
    result.activityLog = history(librarian.activityLog);
    if (Array.isArray(librarian.activity)) result.activity = history(librarian.activity);
    if (librarian.passageRevisions) {
        result.passageRevisions = Object.fromEntries(Object.entries(librarian.passageRevisions).filter(([id]) => within(Number(id))));
    }
    result.suggestions = librarian.suggestions.filter(item => keepRecord(item, false));
    result.contradictions = librarian.contradictions.filter(item => keepRecord(item, false, item.mesId ?? item.passage ?? item.mes_id));
    result.timelineEvents = librarian.timelineEvents.filter(item => keepRecord(item, false, item.mesId ?? item.passage));
    return result;
}

/**
 * Trims a state to the messages that exist in a branch cut at `maxMesId`.
 */
export function trimStoryStudioState(state, maxMesId) {
    if (!Number.isInteger(maxMesId)) return state;
    const keep = (item, field) => !Number.isInteger(item?.[field]) || item[field] <= maxMesId;
    return {
        ...state,
        archive: state.archive.filter(item => keep(item, 'originalIndex')),
        librarian: forkLibrarian(state.librarian, maxMesId),
        characterChats: { ...state.characterChats, threads: state.characterChats.threads.map(thread => forkCharacterThread(thread, maxMesId)) },
    };
}

export function cloneStoryStudioState(directories, body) {
    const from = normalizeStoryStudioLocator(body, 'fromChatId');
    const to = normalizeStoryStudioLocator(body, 'toChatId');
    const destination = storyStudioSidecarPath(directories, to);
    const cloneReceipt = { source: sidecarKey(from), fork: body.maxMesId ?? null, operationId: body.operationId ?? null };
    if (fs.existsSync(destination)) {
        const existing = readStateFile(destination, to.chatId);
        if (cloneReceipt.operationId && JSON.stringify(existing.cloneReceipt) === JSON.stringify(cloneReceipt)) return existing;
        throw new StoryStudioError(409, 'STORY_STUDIO_CONFLICT', 'The branch already has saved Studio data.');
    }
    const source = readStateFile(storyStudioSidecarPath(directories, from), from.chatId);
    const cloned = normalizeStoryStudioState({
        ...trimStoryStudioState(source, body?.maxMesId),
        chatId: to.chatId,
        cloneReceipt,
        revisions: Object.fromEntries(SLICES.map(key => [key, crypto.randomUUID()])),
        updatedAt: Date.now(),
    }, to.chatId);
    writeStateFile(storyStudioSidecarPath(directories, to), cloned);
    return cloned;
}

function locatorFile(directories, input) {
    return storyStudioSidecarPath(directories, normalizeStoryStudioLocator(input));
}

export function checkStoryStudioMove(directories, source, destination) {
    const from = locatorFile(directories, source);
    const to = locatorFile(directories, destination);
    if (from === to) return;
    if (fs.existsSync(to)) throw new StoryStudioError(409, 'STORY_STUDIO_TARGET_EXISTS', 'The destination already has saved Meownuscript data.');
    if (fs.existsSync(from)) readStateFile(from, normalizeStoryStudioLocator(source).chatId);
}

/** Link without replacement; a crash between link and unlink is recognised by file identity. */
export function moveStoryStudioSidecar(directories, source, destination) {
    const from = locatorFile(directories, source);
    const to = locatorFile(directories, destination);
    const original = fs.statSync(from, { bigint: true, throwIfNoEntry: false });
    if (!original || from === to) return false;
    const existing = fs.statSync(to, { bigint: true, throwIfNoEntry: false });
    if (existing) {
        if (original.dev !== existing.dev || original.ino !== existing.ino) throw new StoryStudioError(409, 'STORY_STUDIO_TARGET_EXISTS', 'The destination already has saved Meownuscript data.');
    } else {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.linkSync(from, to);
    }
    fs.unlinkSync(from);
    return true;
}

export function renameStoryStudioSidecar(directories, source, destination) {
    try {
        return moveStoryStudioSidecar(directories, source, destination);
    } catch (error) {
        console.warn('[Story Studio] Could not move the sidecar:', error.message);
        return false;
    }
}

export function removeStoryStudioSidecar(directories, locator) {
    const file = locatorFile(directories, locator);
    try {
        fs.unlinkSync(file);
        return true;
    } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
    }
}

/**
 * Removes a chat's sidecar when the chat is deleted. Best-effort: returns false instead of throwing.
 */
export function deleteStoryStudioSidecar(directories, locatorInput) {
    try {
        return removeStoryStudioSidecar(directories, locatorInput);
    } catch (error) {
        console.warn('[Story Studio] Could not remove the sidecar for a deleted chat:', error?.message || error);
        return false;
    }
}

/**
 * Removes the sidecars of a deleted group's chats. Best-effort: returns how many were removed.
 */
export function deleteGroupStoryStudioSidecars(directories, chatIds) {
    let removed = 0;
    for (const chat of Array.isArray(chatIds) ? chatIds : []) {
        if (deleteStoryStudioSidecar(directories, { group: true, chat })) removed++;
    }
    return removed;
}

/** Gives a finished copy its memories. The story itself is safe by then, so memories that cannot be read only leave the copy without them. */
function withMemories(directories, id, story, through) {
    try {
        copyStandaloneMemory(directories, id, story.id, through);
        return story;
    } catch (error) {
        console.warn('[Meownuscript] A copied story was made without its memories:', error?.code ?? error?.message);
        return { ...story, memoriesLeftOut: true };
    }
}

function duplicateStory(directories, id) {
    return withMemories(directories, id, copyStory(directories, id));
}

function copyStory(directories, id) {
    return withLorebooks(directories, lease => {
        let copy = null;
        let removeLorebook = null;
        try {
            copy = duplicateManuscript(directories, id, (metadata, copyId) => {
                removeLorebook = copyStoryLorebook(directories, metadata, { from: id, to: copyId, lease });
            });
            const source = { scope: 'standalone', chatId: id };
            if (fs.existsSync(locatorFile(directories, source))) {
                cloneStoryStudioState(directories, { scope: 'standalone', fromChatId: id, toChatId: copy.id });
            }
            return copy;
        } catch (error) {
            try {
                if (copy) deleteManuscript(directories, copy.id, { keepBackup: false });
            } finally {
                removeLorebook?.();
            }
            throw error;
        }
    });
}

/** Runs every undo step, even when one of them fails, so one stuck file cannot leave the others behind. */
function undoAll(steps) {
    for (const undo of steps.reverse()) {
        try {
            undo();
        } catch (error) {
            console.warn('[Meownuscript] Could not clear up after a failed copy:', error?.code ?? error?.message);
        }
    }
}

const IMPORTED_SLICES = ['archive', 'librarian', 'ideas'];

/** Writes the saved state of a story that is just being made. Returns the undo. */
function writeNewState(directories, id, state) {
    const file = locatorFile(directories, { scope: 'standalone', chatId: id });
    writeStateFile(file, normalizeStoryStudioState({
        ...defaultStoryStudioState(id), ...state, updatedAt: Date.now(),
        revisions: Object.fromEntries(SLICES.map(key => [key, crypto.randomUUID()])),
    }, id));
    return () => fs.rmSync(file, { force: true });
}

function writeImportedState(directories, id, state) {
    if (state === undefined || state === null) return null;
    if (!isPlainObject(state) || !Object.keys(state).every(key => IMPORTED_SLICES.includes(key))) invalid('Invalid saved story data.');
    if (!Object.keys(state).length) return null;
    for (const [key, value] of Object.entries(state)) validateSlice(key, value);
    return writeNewState(directories, id, state);
}

/**
 * Opens a story from a file as a new story. Its lorebook and saved data are written first and the story itself last,
 * so a story never shows up in the list without the people and ideas that came with it.
 */
function importStory(directories, body) {
    return withLorebooks(directories, lease => {
        const undo = [];
        try {
            return importManuscript(directories, body, (metadata, id) => {
                undo.push(writeStoryLorebook(directories, metadata, { to: id, lorebook: body.lorebook, lease }) ?? (() => {}));
                undo.push(writeImportedState(directories, id, body.state) ?? (() => {}));
            });
        } catch (error) {
            undoAll(undo);
            throw error;
        }
    });
}

/** Branches a blank story. The branch gets a lorebook and saved state of its own; its folder is written last, then its memories so far. */
function branchStory(directories, { id, mesId, label }) {
    const branch = withLorebooks(directories, lease => {
        const undo = [];
        try {
            return branchManuscript(directories, id, { mesId, label }, (metadata, branchId) => {
                undo.push(copyStoryLorebook(directories, metadata, { from: id, to: branchId, lease }) ?? (() => {}));
                const source = { scope: 'standalone', chatId: id };
                if (!fs.existsSync(locatorFile(directories, source))) return;
                const state = trimStoryStudioState(readStoryStudioState(directories, source), mesId);
                undo.push(writeNewState(directories, branchId, Object.fromEntries(SLICES.map(key => [key, state[key]]))));
            });
        } catch (error) {
            undoAll(undo);
            throw error;
        }
    });
    return withMemories(directories, id, branch, mesId);
}

function storyIdsOnDisk(directories, id) {
    const folder = manuscriptDirectory(directories, id);
    const ids = new Set();
    for (const [name, guard] of [[STANDALONE_ARCHIVE, false], [STANDALONE_RECOVERY, true]]) {
        const state = readSavedMemory(path.join(folder, name), guard);
        if (state?.storyId) ids.add(state.storyId);
    }
    return [...ids];
}

/** Loaded lazily so tests that import this router before setting a config file do not pull in prompt-converters early. */
async function litterboxDeleteModules() {
    const [disposal, story, store, lifecycle] = await Promise.all([
        import('../litterbox/disposal.js'),
        import('../litterbox/story-kind.js'),
        import('../litterbox/store.js'),
        import('../roleplay-lifecycle.js'),
    ]);
    return {
        ...disposal, ...story, ...store,
        storyKindHooks: Object.freeze({ story: story.storyKind }),
        roleplayNativeHost: lifecycle.roleplayNativeHost,
    };
}

/** Removes a blank story for good (keeps one recovery copy when the Litterbox is off, never on an explicit Delete for good). */
function deleteStoryForGood(directories, id, owner, removeStoryFilesLocked, { keepBackup = false } = {}) {
    return withRoleplayAccount({ owner, directories }, null, lease => {
        const storyIds = storyIdsOnDisk(directories, id);
        const removed = removeStoryFilesLocked(lease, directories, id, { owner, keepBackup });
        if (storyIds.length) removeSharedForStories(directories, storyIds);
        return removed;
    });
}

/** Moves a blank story to the Litterbox, or removes it for good if the writer or config asked for that. */
async function deleteStoryRequest(request, modules) {
    const owner = request.user.profile.handle;
    const { directories } = request.user;
    const id = assertManuscriptId(request.body?.id);
    const {
        beginStoryDeleteLocked, captureStory, commitItemLocked, disposalOf, operationKeyOf,
        receiptOfOperation, removeStoryFilesLocked, roleplayNativeHost, storyKindHooks, withMove,
    } = modules;
    const disposal = disposalOf(request);
    const operationKey = operationKeyOf(request);

    if (disposal === 'litterbox') {
        const previous = receiptOfOperation(directories, operationKey);
        if (previous) return { ok: true, story: { id, backup: null }, litterbox: previous };
        return withMove(
            { owner, directories },
            storyKindHooks,
            { host: roleplayNativeHost },
            () => captureStory({ owner, directories, id, batch: request.body?.batch, operationKey }),
            move => withChatFileLocks([stateLockPath(directories, standaloneLocator(id))], () =>
                withRoleplayAccount({ owner, directories }, null, lease => {
                    beginStoryDeleteLocked(lease, directories, move.item);
                    move.item.deleting = true;
                    const story = removeStoryFilesLocked(lease, directories, id, { owner, keepBackup: false });
                    move.receipt = commitItemLocked(lease, move.item);
                    return { ok: true, story, litterbox: move.receipt };
                }),
            ),
        );
    }

    const explicitForGood = request.body?.disposal === 'for-good';
    const keepBackup = disposal === 'for-good' && !explicitForGood;
    const story = withChatFileLocks([stateLockPath(directories, standaloneLocator(id))], () =>
        deleteStoryForGood(directories, id, owner, removeStoryFilesLocked, { keepBackup }),
    );
    return { ok: true, story };
}

function route(url, handler, field = 'state') {
    router.post(url, (request, response) => {
        try {
            const handle = request.user?.profile?.handle;
            if (!handle || !request.user?.directories?.root) return response.sendStatus(401);
            if (request.get('X-Neconyan-Account') !== handle) throw new StoryStudioError(409, 'STORY_STUDIO_ACCOUNT_CHANGED', 'The signed-in account changed. Refresh the page.');
            return response.json({ ok: true, [field]: handler(request.user.directories, request.body || {}, handle) });
        } catch (error) {
            if (error instanceof StoryStudioError) {
                return response.status(error.status).json({ ...error.details, ok: false, error: error.message, code: error.code });
            }
            console.error('[Story Studio] Request failed:', error);
            return response.status(500).json({ ok: false, error: 'Meownuscript could not complete this request.', code: 'STORY_STUDIO_FAILED' });
        }
    });
}

route('/state/get', (directories, body) => readStoryStudioState(directories, body));
route('/state/save', (directories, body) => saveStoryStudioState(directories, body, body.patch, body.expectedRevisions));
route('/state/clone', (directories, body) => cloneStoryStudioState(directories, body));

route('/manuscripts/list', directories => listManuscripts(directories), 'stories');
route('/manuscripts/casts', directories => listManuscriptCasts(directories), 'stories');
route('/manuscripts/lorebooks', directories => listManuscriptLorebooks(directories), 'stories');
route('/manuscripts/lorebook', (directories, body) => linkManuscriptLorebook(directories, body), 'story');
route('/manuscripts/create', (directories, body) => createManuscript(directories, body), 'story');
route('/manuscripts/get', (directories, body) => readManuscript(directories, body.id), 'story');
route('/manuscripts/save', (directories, body) => saveManuscript(directories, body), 'story');
route('/manuscripts/rename', (directories, body) => renameManuscript(directories, body.id, body.title), 'story');
route('/manuscripts/timelines', directories => listManuscriptTimelines(directories), 'stories');
route('/manuscripts/branch', (directories, body) => branchStory(directories, body), 'story');
route('/manuscripts/duplicate', (directories, body) => duplicateStory(directories, body.id), 'story');
route('/manuscripts/import', (directories, body) => importStory(directories, body), 'story');
route('/manuscripts/memories', (directories, body) => ({ any: standaloneHasMemories(directories, assertManuscriptId(body.id)) }), 'story');

router.post('/manuscripts/delete', async (request, response) => {
    let modules = null;
    try {
        const handle = request.user?.profile?.handle;
        if (!handle || !request.user?.directories?.root) return response.sendStatus(401);
        if (request.get('X-Neconyan-Account') !== handle) throw new StoryStudioError(409, 'STORY_STUDIO_ACCOUNT_CHANGED', 'The signed-in account changed. Refresh the page.');
        assertManuscriptId(request.body?.id);
        modules = await litterboxDeleteModules();
        const result = await deleteStoryRequest(request, modules);
        return response.json(result);
    } catch (error) {
        if (modules?.sendLitterboxError(response, error)) return response;
        if (error instanceof StoryStudioError) {
            return response.status(error.status).json({ ...error.details, ok: false, error: error.message, code: error.code });
        }
        console.error('[Story Studio] Request failed:', error);
        return response.status(500).json({ ok: false, error: 'Meownuscript could not complete this request.', code: 'STORY_STUDIO_FAILED' });
    }
});
