/**
 * The outline: chapters and scenes pinned to messages. Pure functions over
 * plain data, so the saved shape stays small and holds no prose:
 *
 *   chat_metadata.story_mode.outline = [
 *     { id, kind: 'chapter' | 'scene', anchor, title, parent, rev }
 *   ]
 *
 * `anchor` is the message index the heading sits above; `rev` is a compact
 * revision of that message's opening, so syncOutline() can find the heading
 * again after messages are deleted or inserted above it.
 */
import { textRevision } from './core.js';

export const ENTRY_KINDS = Object.freeze(['chapter', 'scene']);
export const ENTRY_KIND_NAMES = Object.freeze({ chapter: 'Chapter', scene: 'Scene' });
const TITLE_MAX = 120;
const REVISION_CHARS = 160;
let idCounter = 0;

/** Unique without the Web Crypto unique-id helper, which is missing on insecure origins. */
export function newEntryId(prefix = 'entry') {
    idCounter = (idCounter + 1) % 1296;
    const stamp = Date.now().toString(36);
    const nonce = Math.floor(Math.random() * 1679616).toString(36).padStart(4, '0');
    return `${prefix}-${stamp}${idCounter.toString(36).padStart(2, '0')}${nonce}`;
}

function cleanTitle(title) {
    return String(title ?? '').replace(/\s+/gu, ' ').trim().slice(0, TITLE_MAX);
}

function cleanIndex(value) {
    return Number.isInteger(value) && value >= 0 ? value : null;
}

/** Drops malformed entries, sorts by anchor and repairs broken parents. Always returns a new array. */
export function normalizeOutline(raw) {
    if (!Array.isArray(raw)) {
        return [];
    }
    const entries = [];
    const seen = new Set();
    for (const item of raw) {
        if (!item || typeof item !== 'object' || !ENTRY_KINDS.includes(item.kind)) {
            continue;
        }
        const anchor = cleanIndex(item.anchor);
        const title = cleanTitle(item.title);
        if (anchor === null || !title) {
            continue;
        }
        const id = typeof item.id === 'string' && item.id && !seen.has(item.id) ? item.id : newEntryId(item.kind);
        seen.add(id);
        entries.push({
            id,
            kind: item.kind,
            anchor,
            title,
            parent: item.kind === 'scene' && typeof item.parent === 'string' ? item.parent : null,
            rev: typeof item.rev === 'string' ? item.rev : null,
        });
    }
    const chapterIds = new Set(entries.filter((entry) => entry.kind === 'chapter').map((entry) => entry.id));
    for (const entry of entries) {
        if (entry.kind === 'scene' && !chapterIds.has(entry.parent)) {
            entry.parent = null;
        }
    }
    entries.sort((a, b) => a.anchor - b.anchor || (a.kind === b.kind ? 0 : a.kind === 'chapter' ? -1 : 1));
    return entries;
}

/** Compact revision of a message's opening, used to re-find a heading after the chat shifts. */
export function anchorRevision(text) {
    return textRevision(String(text ?? '').slice(0, REVISION_CHARS));
}

export function addEntry(outline, { kind, title, anchor, parent = null, rev = null, id = null }) {
    const title2 = cleanTitle(title);
    if (!ENTRY_KINDS.includes(kind) || !title2 || !Number.isInteger(anchor) || anchor < 0) {
        return normalizeOutline(outline);
    }
    const entry = {
        id: typeof id === 'string' && id ? id : newEntryId(kind),
        kind,
        anchor,
        title: title2,
        parent: kind === 'scene' && typeof parent === 'string' ? parent : null,
        rev: typeof rev === 'string' ? rev : null,
    };
    return normalizeOutline([...normalizeOutline(outline), entry]);
}

export function renameEntry(outline, id, title) {
    const next = cleanTitle(title);
    const entries = normalizeOutline(outline);
    if (!next) {
        return entries;
    }
    return entries.map((entry) => (entry.id === id ? { ...entry, title: next } : entry));
}

/** Removing a chapter keeps its scenes and hands them to the chapter before it. */
export function removeEntry(outline, id) {
    const entries = normalizeOutline(outline);
    const target = entries.find((entry) => entry.id === id);
    if (!target) {
        return entries;
    }
    let previousChapter = null;
    for (const entry of entries) {
        if (entry.id === id) {
            break;
        }
        if (entry.kind === 'chapter') {
            previousChapter = entry.id;
        }
    }
    return entries
        .filter((entry) => entry.id !== id)
        .map((entry) => (entry.parent === id ? { ...entry, parent: previousChapter } : entry));
}

/**
 * Re-find every heading after the chat changed.
 *
 * - A heading whose passage moved (a message was inserted or deleted above
 *   it) follows the passage: the nearest message with the same opening wins.
 * - A heading whose passage was edited, swiped or replaced keeps its place and
 *   takes the new revision, so editing a passage never deletes a chapter title.
 * - A heading whose index no longer exists is dropped.
 *
 * Every message counts as an anchor, system notes included: a heading may sit
 * above the first message even when that is one. Returns the same array when
 * nothing needs repairing, so callers can skip the save.
 */
export function syncOutline(outline, chat) {
    const entries = normalizeOutline(outline);
    if (!entries.length) {
        return entries;
    }
    const length = Array.isArray(chat) ? chat.length : 0;
    const revisions = new Map();
    const revisionAt = (index) => {
        if (index < 0 || index >= length) {
            return null;
        }
        if (!revisions.has(index)) {
            const message = chat[index];
            revisions.set(index, message && typeof message === 'object' ? anchorRevision(message.mes) : null);
        }
        return revisions.get(index);
    };
    let changed = false;
    const repaired = entries.map((entry) => {
        const here = revisionAt(entry.anchor);
        if (!entry.rev) {
            if (!here) {
                changed = true;
                return null;
            }
            changed = true;
            return { ...entry, rev: here };
        }
        if (here === entry.rev) {
            return entry;
        }
        for (let step = 1; step < length; step++) {
            const found = [entry.anchor - step, entry.anchor + step].find((index) => revisionAt(index) === entry.rev);
            if (found !== undefined) {
                changed = true;
                return { ...entry, anchor: found };
            }
        }
        if (!here) {
            changed = true;
            return null;
        }
        changed = true;
        return { ...entry, rev: here };
    });
    if (!changed) {
        // Nothing moved: hand back the caller's array so a stamp can skip the save.
        return Array.isArray(outline) ? outline : entries;
    }
    return repaired.filter(Boolean);
}

/** Headings that sit above a given message. */
export function entriesAt(outline, anchor) {
    return normalizeOutline(outline).filter((entry) => entry.anchor === anchor);
}

function messageWords(chat, index, locale, countWords) {
    const message = Array.isArray(chat) ? chat[index] : null;
    if (!message || message.is_system) {
        return 0;
    }
    return countWords(String(message.mes ?? ''), locale);
}

/**
 * The outline as a display tree with word counts. A scene runs from its anchor
 * to the next heading; a chapter from its anchor to the next chapter, its
 * scenes included. Scenes without a chapter are listed in `loose`.
 */
export function buildOutlineTree(outline, chat, { locale, countWords }) {
    const entries = normalizeOutline(outline);
    const chapters = [];
    const loose = [];
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    for (const entry of entries) {
        if (entry.kind === 'scene') {
            continue;
        }
        chapters.push({ entry, words: 0, scenes: [] });
    }
    const sectionEnd = (entry) => {
        let end = chat?.length ?? 0;
        for (const other of entries) {
            if (other.anchor > entry.anchor && other.anchor < end && (entry.kind === 'scene' || other.kind === 'chapter')) {
                end = other.anchor;
            }
        }
        return end;
    };
    const sum = (start, end) => {
        let total = 0;
        for (let index = start; index < end; index++) {
            total += messageWords(chat, index, locale, countWords);
        }
        return total;
    };
    for (const entry of entries) {
        const words = sum(entry.anchor, sectionEnd(entry));
        const chapterIndex = chapters.findIndex((chapter) => chapter.entry.id === entry.id);
        if (entry.kind === 'chapter') {
            chapters[chapterIndex].words = words;
            continue;
        }
        const node = { entry, words };
        const chapter = chapters.find((item) => item.entry.id === entry.parent && byId.has(entry.parent));
        if (chapter) {
            chapter.scenes.push(node);
        } else {
            loose.push(node);
        }
    }
    return { chapters, loose, entries };
}

export function countOutlineWords(chat, { locale, countWords } = {}) {
    let total = 0;
    for (const message of Array.isArray(chat) ? chat : []) {
        if (!message || message.is_system) {
            continue;
        }
        total += countWords(String(message.mes ?? ''), locale);
    }
    return total;
}
