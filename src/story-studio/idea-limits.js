import { StoryStudioError } from './errors.js';

/** UTF-8 sizes of a story's ideas. The browser holds the same numbers in Neconyan-Story-Mode/src/ideas-model.js. */
export const IDEA_LIMITS = Object.freeze({
    ideas: 300,
    ideasBytes: 512 * 1024,
    titleBytes: 256,
    textBytes: 8 * 1024,
});

const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const bytes = value => typeof value === 'string' ? Buffer.byteLength(value, 'utf8') : 0;

export function emptyIdeas() {
    return { version: 1, items: [] };
}

/** True for a list of ideas this server can keep: each one an object with its own id. */
export function ideasAreValid(value) {
    if (!isPlainObject(value) || value.version !== 1 || !Array.isArray(value.items)) return false;
    const ids = value.items.map(item => isPlainObject(item) && typeof item.id === 'string' ? item.id.trim() : '');
    return ids.every(Boolean) && new Set(ids).size === ids.length;
}

/** Refuses a save past a limit, before anything is written. Ideas already on disk always open. */
export function assertIdeasFit(value) {
    const refuse = message => { throw new StoryStudioError(413, 'STORY_IDEAS_TOO_LARGE', message); };
    if (value.items.length > IDEA_LIMITS.ideas || Buffer.byteLength(JSON.stringify(value), 'utf8') > IDEA_LIMITS.ideasBytes) {
        refuse('Ideas are full. Delete some discarded ideas for good to make room.');
    }
    for (const item of value.items) {
        if (bytes(item.title) > IDEA_LIMITS.titleBytes) refuse('That title is too long. Shorten it, then save again.');
        if (bytes(item.text) > IDEA_LIMITS.textBytes || bytes(item.premise) > IDEA_LIMITS.textBytes) refuse('That idea is too long. Shorten it, then save again.');
    }
}
