// Blank stories: stories that belong to no character and no group. This file talks to the server's
// story routes and hands the app an open story it can show, save and read again.
import { manuscriptWordCount } from './core.js';
import { changedPassages, passageText } from './drafts.js';

const ROOT = '/api/story-studio/manuscripts';
const REQUEST_TIMEOUT_MS = 60_000;
const SIZE_WARNING = 0.8;

export class StoryRequestError extends Error {
    constructor(message, { status = 0, code = '', data = null, unknown = false } = {}) {
        super(message);
        this.name = 'StoryRequestError';
        this.status = status;
        this.code = code;
        this.data = data;
        // True when the server may have written the story although no usable answer came back.
        this.unknown = unknown;
    }
}

const listeners = { status: null, unsaved: null, saved: null, sizeWarning: null, mayGenerate: null, submit: null };

export function setStandaloneListeners(next) {
    Object.assign(listeners, next);
}

function tell(name, ...args) {
    try {
        return listeners[name]?.(...args);
    } catch (error) {
        console.error('[Meownuscript] A blank story listener failed.', error);
    }
}

const ctx = () => globalThis.SillyTavern.getContext();
const signedIn = () => String(ctx().getCurrentUserHandle?.() ?? ctx().currentUserHandle ?? '');

export function serialiseStory(records) {
    return records.map(record => JSON.stringify(record)).join('\n');
}

export function utf8Bytes(text) {
    return new TextEncoder().encode(text).length;
}

async function request(action, body = {}, { account = signedIn(), fetchImpl = globalThis.fetch, full = false } = {}) {
    const headers = new Headers(ctx().getRequestHeaders());
    headers.set('Content-Type', 'application/json');
    headers.set('X-Neconyan-Account', account);
    let response;
    let data = null;
    try {
        response = await fetchImpl(`${ROOT}/${action}`, {
            method: 'POST',
            headers: Object.fromEntries(headers),
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
    } catch (error) {
        throw new StoryRequestError('The server could not be reached.', { unknown: true, data: error });
    }
    try {
        data = await response.json();
    } catch {
        data = null;
    }
    if (response.ok && data?.ok === true) return full ? data : (data.story ?? data.stories);
    throw new StoryRequestError(data?.error || 'The server could not finish that.', {
        status: response.status,
        code: data?.code || (response.status === 413 ? 'STORY_TOO_LARGE' : ''),
        data,
        unknown: response.ok || response.status >= 500,
    });
}

function createSource(story, account, { readOnly = false } = {}) {
    let header = story.chat[0];
    let revision = story.revision;
    let confirmed = story.chat.slice(1).map(passageText);
    let pending = null;
    let warned = false;
    const unknown = new Set();

    function adopt(next) {
        header = next.chat[0];
        revision = next.revision;
        confirmed = next.chat.slice(1).map(passageText);
        source.title = next.title;
        unknown.clear();
    }

    async function send(chat, metadata, allowShrink) {
        const next = String(ctx().uuidv4());
        const records = [{
            ...header,
            chat_metadata: metadata,
            manuscript: { ...header.manuscript, id: source.id, title: source.title, revision: next },
        }, ...chat];
        const bytes = utf8Bytes(serialiseStory(records));
        const words = manuscriptWordCount(chat, ctx().getCurrentLocale?.());
        let answer;
        try {
            answer = await request('save', { id: source.id, chat: records, revision, allowShrink, words }, { account });
        } catch (error) {
            if (error.unknown) unknown.add(next);
            throw error;
        }
        if (answer?.id !== source.id || answer.revision !== next || answer.bytes !== bytes) {
            unknown.add(next);
            throw new StoryRequestError('The server saved something other than what was sent.', { code: 'STORY_MISMATCH', unknown: true });
        }
        header = records[0];
        revision = next;
        unknown.clear();
        return answer;
    }

    const source = {
        id: story.id,
        title: story.title,
        account,
        readOnly,
        gone: false,
        status: readOnly ? 'readonly' : 'saved',

        async save({ chat, metadata, allowShrink = false }) {
            if (source.gone) return;
            const startedAt = Date.now();
            const passages = chat.map(passageText);
            source.status = 'saving';
            tell('status', source, 'saving');
            try {
                if (source.readOnly) {
                    throw new StoryRequestError('This is the previous copy of a damaged story. Make a copy to carry on.', { code: 'STORY_READ_ONLY' });
                }
                if (signedIn() !== account) {
                    throw new StoryRequestError('Another account is signed in.', { status: 409, code: 'STORY_STUDIO_ACCOUNT_CHANGED' });
                }
                let answer;
                try {
                    answer = await send(chat, metadata, allowShrink);
                } catch (error) {
                    // An earlier save that got no answer did reach the server: it is this page's own text.
                    const ours = error.code === 'STORY_CONFLICT' && unknown.has(error.data?.revision);
                    if (!ours) throw error;
                    revision = error.data.revision;
                    answer = await send(chat, metadata, true);
                }
                confirmed = passages;
                source.status = 'saved';
                tell('saved', source, { messages: passages, startedAt });
                tell('status', source, 'saved');
                if (!warned && answer.limit && answer.bytes >= answer.limit * SIZE_WARNING) {
                    warned = true;
                    tell('sizeWarning', source, answer);
                }
            } catch (error) {
                source.status = source.readOnly ? 'readonly' : 'failed';
                error.saveFailureReported = true;
                tell('unsaved', source, changedPassages(confirmed, passages));
                tell('status', source, source.status, error);
                throw error;
            }
        },

        async read() {
            const next = await fetchStory(source.id, account);
            // Taken over once the page has let go of the old text, so a save in between is still refused.
            pending = next;
            return next.story.chat;
        },

        async mayGenerate(details) {
            if (source.readOnly || source.gone) return false;
            return await listeners.mayGenerate?.(details) === true;
        },

        submit() {
            return listeners.submit?.();
        },

        closed() {
            if (!pending) return;
            adopt(pending.story);
            source.readOnly = pending.readOnly;
            source.status = pending.readOnly ? 'readonly' : 'saved';
            pending = null;
        },
    };
    return source;
}

async function fetchStory(id, account) {
    try {
        return { story: await request('get', { id }, { account }), readOnly: false };
    } catch (error) {
        const previous = error.code === 'STORY_DAMAGED' ? error.data?.previous : null;
        if (!previous?.chat) throw error;
        return { story: previous, readOnly: true };
    }
}

export const openStory = () => ctx().standaloneStory ?? null;

export const listBlankStories = () => request('list');

export async function createBlankStory(title = '') {
    return request('create', { title });
}

/** The server makes a duplicate's lorebook, so the page may not have heard of it yet. */
async function learnLorebook(name) {
    if (!name || ctx().getWorldInfoNames().includes(name)) return;
    try {
        await ctx().updateWorldInfoList();
    } catch (error) {
        console.warn('[Meownuscript] The list of lorebooks could not be refreshed:', error);
    }
}

export async function openBlankStory(id) {
    const account = signedIn();
    const { story, readOnly } = await fetchStory(id, account);
    await learnLorebook(story.chat[0]?.chat_metadata?.world_info);
    return ctx().openStandaloneChat(createSource(story, account, { readOnly }), story.chat);
}

export async function renameBlankStory(id, title) {
    const story = await request('rename', { id, title });
    const open = openStory();
    if (open?.id === id) open.title = story.title;
    return story;
}

export async function duplicateBlankStory(id) {
    const open = openStory();
    if (open?.id === id && !open.readOnly && await ctx().saveChat({ throwOnError: true }) !== true) {
        throw new Error('The story could not be saved first, so nothing was copied.');
    }
    return request('duplicate', { id });
}

/** Makes a new story from the passages up to and including `mesId`. The open story is saved first and stays as it is. */
export async function branchBlankStory(id, mesId, label) {
    const open = openStory();
    if (open?.id === id && !open.readOnly && await ctx().saveChat({ throwOnError: true }) !== true) {
        throw new Error('The story could not be saved first, so nothing was branched.');
    }
    return request('branch', { id, mesId, label });
}

/** Every blank story with the place it branched from. */
export const listBlankTimelines = () => request('timelines');

/** The casts of all blank stories, read without opening any of them. */
export const listBlankCasts = () => request('casts');

/** Makes a new story from the parts of a file. The server writes all of it or none of it. */
export const importBlankStory = (body) => request('import', body);

/** Asked before a delete. Null when the answer did not come: that must not stand in the way of it, but the writer is warned. */
export async function blankStoryHasMemories(id) {
    try {
        const { any } = await request('memories', { id });
        return typeof any === 'boolean' ? any : null;
    } catch {
        return null;
    }
}

export async function deleteBlankStory(id, extra = {}) {
    const result = await request('delete', { id, ...extra }, { full: true });
    const open = openStory();
    if (open?.id === id) {
        open.gone = true;
        await ctx().closeCurrentChat();
    }
    return result;
}
