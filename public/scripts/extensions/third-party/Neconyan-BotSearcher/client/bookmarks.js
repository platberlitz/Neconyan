/**
 * Bookmarked cards: what is kept, and how a stored list is read back.
 *
 * DOM-free. A bookmark holds only what a result card shows, so the list can be drawn without asking
 * any source. `accountRef` is never kept: it belongs to one BotBooru login.
 */

export const MAX_BOOKMARKS = 200;

const SOURCE_ID = /^[a-z0-9-]{1,64}$/;
const RATINGS = new Set(['sfw', 'sensitive']);

function text(value, limit) {
    return typeof value === 'string' ? value.slice(0, limit) : '';
}

// A plain prefix test, because the list is read with every settings read. Links and pictures are
// checked properly where they are used.
function webAddress(value) {
    return typeof value === 'string' && value.length <= 2048 && value.startsWith('https://') ? value : null;
}

/** @returns {string} The key that tells two cards apart: the same id can exist on two sources. */
export function bookmarkKey(source, id) {
    return `${source}:${id}`;
}

/** Reduces a card, or a stored bookmark, to the fields worth keeping. Null when it cannot be opened again. */
export function toBookmark(card, savedAt = Date.now()) {
    const source = card?.source;
    const id = typeof card?.id === 'number' ? String(card.id) : card?.id;
    if (typeof source !== 'string' || !SOURCE_ID.test(source)) { return null; }
    if (typeof id !== 'string' || !id || id.length > 512) { return null; }
    return {
        source,
        id,
        name: text(card.name, 200),
        tagline: text(card.tagline, 300),
        creator: text(card.creator, 200) || null,
        contentRating: RATINGS.has(card.contentRating) ? card.contentRating : 'unknown',
        thumbUrl: webAddress(card.thumbUrl),
        thumbRef: typeof card.thumbRef === 'string' && card.thumbRef.length <= 2048 ? card.thumbRef : null,
        pageUrl: webAddress(card.pageUrl),
        importUrl: webAddress(card.importUrl),
        nativeImport: card.nativeImport === true,
        savedAt: Number.isSafeInteger(savedAt) && savedAt > 0 ? savedAt : 0,
    };
}

/** Reads a stored list, newest first, dropping damaged entries and repeats. */
export function normalizeBookmarks(raw) {
    if (!Array.isArray(raw)) { return []; }
    const kept = new Map();
    for (const entry of raw) {
        if (kept.size >= MAX_BOOKMARKS) { break; }
        const bookmark = toBookmark(entry, entry?.savedAt);
        if (!bookmark) { continue; }
        const key = bookmarkKey(bookmark.source, bookmark.id);
        if (!kept.has(key)) { kept.set(key, bookmark); }
    }
    return [...kept.values()];
}
