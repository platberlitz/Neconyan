import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import { isPathUnderParent } from '../util.js';

export const router = express.Router();

export const STORY_STUDIO_FOLDER = 'story-studio';
export const STORY_STUDIO_STATE_VERSION = 1;
export const STORY_STUDIO_MAX_STATE_BYTES = 2 * 1024 * 1024;
export const STORY_STUDIO_LIMITS = Object.freeze({
    archive: 200,
    contradictions: 100,
    suggestions: 100,
    timelineEvents: 200,
    activityLog: 30,
    characterChats: 20,
    characterChatMessages: 80,
});

const SCOPES = new Set(['character', 'group']);
const MAX_ID_LENGTH = 1024;

class StoryStudioError extends Error {
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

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
    if (!SCOPES.has(scope)) throw new StoryStudioError(400, 'STORY_STUDIO_INVALID_REQUEST', 'Scope must be character or group.');
    const chatId = cleanId(source[chatIdField] ?? source.chat, 'chat id');
    if (scope === 'group') {
        const groupId = hasValue(source.groupId) ? cleanId(source.groupId, 'group id') : null;
        return { scope, groupId, characterAvatar: null, chatId };
    }
    const characterAvatar = cleanId(source.characterAvatar ?? source.avatar, 'character avatar');
    return { scope, groupId: null, characterAvatar, chatId };
}

function sidecarKey(locator) {
    // Group chat ids are unique across the account's group chat folder, so the group id is not part of the key.
    return locator.scope === 'group'
        ? `group\u0000${locator.chatId}`
        : `character\u0000${locator.characterAvatar}\u0000${locator.chatId}`;
}

function rootDirectory(directories) {
    const root = directories?.root;
    if (typeof root !== 'string' || !root) throw new StoryStudioError(401, 'STORY_STUDIO_UNAUTHORISED', 'Sign in to use Story Studio.');
    return path.resolve(root);
}

export function storyStudioSidecarPath(directories, locator) {
    const root = rootDirectory(directories);
    const hash = crypto.createHash('sha256').update(sidecarKey(locator)).digest('hex');
    const file = path.resolve(root, STORY_STUDIO_FOLDER, locator.scope, `${hash}.story-studio.json`);
    if (!isPathUnderParent(path.join(root, STORY_STUDIO_FOLDER), file)) {
        throw new StoryStudioError(400, 'STORY_STUDIO_INVALID_REQUEST', 'The Story Studio file path is not valid.');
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
        characterChats: [],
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

function normalizeCharacterChats(value) {
    return boundedArray(value, STORY_STUDIO_LIMITS.characterChats).map(thread => ({
        ...thread,
        messages: boundedArray(thread.messages, STORY_STUDIO_LIMITS.characterChatMessages),
    }));
}

export function normalizeStoryStudioState(value, chatId) {
    const source = isPlainObject(value) ? value : {};
    return {
        version: STORY_STUDIO_STATE_VERSION,
        chatId: String(chatId ?? source.chatId ?? ''),
        updatedAt: Number.isFinite(source.updatedAt) ? source.updatedAt : 0,
        archive: boundedArray(source.archive, STORY_STUDIO_LIMITS.archive),
        librarian: normalizeLibrarian(source.librarian),
        characterChats: normalizeCharacterChats(source.characterChats),
    };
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
        console.warn('[Story Studio] Ignoring an unreadable sidecar:', path.basename(file));
        return defaultStoryStudioState(chatId);
    }
}

function writeStateFile(file, state) {
    const text = JSON.stringify(state);
    if (Buffer.byteLength(text) > STORY_STUDIO_MAX_STATE_BYTES) {
        throw new StoryStudioError(413, 'STORY_STUDIO_STATE_TOO_LARGE', 'This chat\'s Story Studio data is too large to save.');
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
export function saveStoryStudioState(directories, locatorInput, patch) {
    const locator = normalizeStoryStudioLocator(locatorInput);
    if (!isPlainObject(patch)) throw new StoryStudioError(400, 'STORY_STUDIO_INVALID_REQUEST', 'A patch object is required.');
    const file = storyStudioSidecarPath(directories, locator);
    const current = readStateFile(file, locator.chatId);
    const next = normalizeStoryStudioState({
        ...current,
        ...(patch.archive !== undefined ? { archive: patch.archive } : {}),
        ...(patch.librarian !== undefined ? { librarian: patch.librarian } : {}),
        ...(patch.characterChats !== undefined ? { characterChats: patch.characterChats } : {}),
        updatedAt: Date.now(),
    }, locator.chatId);
    writeStateFile(file, next);
    return next;
}

/**
 * Trims a state to the messages that exist in a branch cut at `maxMesId`.
 */
export function trimStoryStudioState(state, maxMesId) {
    if (!Number.isInteger(maxMesId)) return state;
    const keep = (item, field) => !Number.isInteger(item?.[field]) || item[field] <= maxMesId;
    const lastAnalyzed = state.librarian.lastAnalyzedMesId;
    return {
        ...state,
        archive: state.archive.filter(item => keep(item, 'originalIndex')),
        librarian: {
            ...state.librarian,
            lastAnalyzedMesId: Number.isInteger(lastAnalyzed) ? Math.min(lastAnalyzed, maxMesId) : lastAnalyzed,
            contradictions: state.librarian.contradictions.filter(item => keep(item, 'mesId')),
            timelineEvents: state.librarian.timelineEvents.filter(item => keep(item, 'mesId')),
        },
        characterChats: state.characterChats.map(thread => (
            Number.isInteger(thread.cutoffMesId) ? { ...thread, cutoffMesId: Math.min(thread.cutoffMesId, maxMesId) } : thread
        )),
    };
}

export function cloneStoryStudioState(directories, body) {
    const from = normalizeStoryStudioLocator(body, 'fromChatId');
    const to = normalizeStoryStudioLocator(body, 'toChatId');
    const source = readStateFile(storyStudioSidecarPath(directories, from), from.chatId);
    const cloned = normalizeStoryStudioState({
        ...trimStoryStudioState(source, body?.maxMesId),
        chatId: to.chatId,
        updatedAt: Date.now(),
    }, to.chatId);
    writeStateFile(storyStudioSidecarPath(directories, to), cloned);
    return cloned;
}

/**
 * Moves a chat's sidecar when the chat is renamed. Best-effort: returns false instead of throwing.
 */
export function renameStoryStudioSidecar(directories, sourceLocator, destinationLocator) {
    try {
        const source = normalizeStoryStudioLocator(sourceLocator);
        const destination = normalizeStoryStudioLocator(destinationLocator);
        const from = storyStudioSidecarPath(directories, source);
        if (!fs.existsSync(from)) return false;
        const to = storyStudioSidecarPath(directories, destination);
        if (from === to) return true;
        const state = readStateFile(from, destination.chatId);
        writeStateFile(to, { ...state, chatId: destination.chatId });
        fs.rmSync(from, { force: true });
        return true;
    } catch (error) {
        console.warn('[Story Studio] Could not move the sidecar for a renamed chat:', error?.message || error);
        return false;
    }
}

/**
 * Removes a chat's sidecar when the chat is deleted. Best-effort: returns false instead of throwing.
 */
export function deleteStoryStudioSidecar(directories, locatorInput) {
    try {
        const file = storyStudioSidecarPath(directories, normalizeStoryStudioLocator(locatorInput));
        if (!fs.existsSync(file)) return false;
        fs.rmSync(file, { force: true });
        return true;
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

function route(url, handler) {
    router.post(url, (request, response) => {
        try {
            if (!request.user?.directories?.root) return response.sendStatus(401);
            return response.json({ ok: true, state: handler(request.user.directories, request.body || {}) });
        } catch (error) {
            if (error instanceof StoryStudioError) {
                return response.status(error.status).json({ ok: false, error: error.message, code: error.code });
            }
            console.error('[Story Studio] Request failed:', error);
            return response.status(500).json({ ok: false, error: 'Story Studio could not complete this request.', code: 'STORY_STUDIO_FAILED' });
        }
    });
}

route('/state/get', (directories, body) => readStoryStudioState(directories, body));
route('/state/save', (directories, body) => saveStoryStudioState(directories, body, body.patch));
route('/state/clone', (directories, body) => cloneStoryStudioState(directories, body));
