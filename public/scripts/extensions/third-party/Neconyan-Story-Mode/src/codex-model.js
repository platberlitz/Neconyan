/**
 * The Codex's data rules: which books and entries show, what the next send would
 * activate, and where name highlights go. Pure helpers: no host, no DOM.
 */
import { entitySignature, findEntityRanges, traceEntry } from './entities.js';

export const MARK_CLASS = 'sbstory-entity-mark';
export const SOURCE_LABELS = Object.freeze({ lorebook: 'Lorebook', mewmory: 'Mewmory', merged: 'Lorebook + Mewmory' });
/** How much of the manuscript's end is read when estimating what the next send activates. */
export const TRACE_TAIL = 4000;
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'TEXTAREA', 'INPUT', 'SELECT', 'BUTTON']);

// ---------------------------------------------------------------- pure helpers (no host, no DOM)

/** The entries of one book, or every book when `book` is empty. */
export function entriesInBook(entries, book = '') {
    return (Array.isArray(entries) ? entries : []).filter((entry) => !book || String(entry?.world ?? '') === book);
}

/** A copy of a lorebook entry with one on/off field flipped (`disable` or `constant`). */
export function toggleEntry(entry, field) {
    if (!entry || (field !== 'disable' && field !== 'constant')) return entry;
    return { ...entry, [field]: entry[field] !== true };
}

/** The fields a new entry starts from; the host assigns the uid and the rest of its template. */
export function newEntryDraft({ keys = '', comment = '', content = '' } = {}) {
    return {
        key: splitKeyList(keys),
        keysecondary: [],
        comment: String(comment ?? '').trim(),
        content: String(content ?? ''),
        constant: false,
        disable: false,
    };
}

export function splitKeyList(value) {
    return [...new Set(String(value ?? '').split(',').map((key) => key.trim()).filter(Boolean))];
}

export function entryTitle(entry) {
    return String(entry?.displayName || entry?.comment || entry?.key?.[0] || 'Untitled').trim() || 'Untitled';
}

/** What the next send would activate, judged on the manuscript's end the way the World Info key test judges it. */
export function traceContext(entries, text) {
    const tail = String(text ?? '').slice(-TRACE_TAIL);
    const rows = [];
    for (const entry of Array.isArray(entries) ? entries : []) {
        if (!entry || entry.disable === true) continue;
        const trace = entry.constant === true
            ? { active: true, state: 'always', reason: 'always', probability: undefined, keys: [] }
            : traceEntry(entry, tail);
        rows.push({ entry, world: String(entry.world ?? ''), title: entryTitle(entry), ...trace });
    }
    return rows.sort((a, b) => Number(b.active) - Number(a.active));
}

/** The part of the manuscript the trace reads: the last model messages, plain text. */
export function manuscriptTail(chat, count = 6) {
    return (Array.isArray(chat) ? chat : [])
        .filter((message) => message && !message.is_system && String(message.mes ?? '').trim())
        .slice(-count)
        .map((message) => String(message.mes ?? ''))
        .join('\n');
}

/** Every text node under `root`, in document order, skipping controls and non-content. */
export function collectText(root, out = []) {
    for (const node of root.childNodes ?? []) {
        if (node.nodeType === 3) out.push(node);
        else if (node.nodeType === 1 && !SKIP_TAGS.has(node.tagName)) collectText(node, out);
    }
    return out;
}

/** A short, stable fingerprint of a string (FNV-1a), so a block's stamp stays small. */
export function textHash(value) {
    const text = String(value ?? '');
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index++) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193);
    }
    return `${(hash >>> 0).toString(36)}.${text.length.toString(36)}`;
}

/**
 * Which text nodes of a rendered block get marks. Always returns the block's
 * `key` (a fingerprint of the entity set plus the text) and a `plan`, empty when
 * nothing matches. When `isCurrent(key)` says the block is already marked for
 * that key, the name search is skipped and `current` is true.
 */
export function planMarks(root, entities, { signature = entitySignature(entities), isCurrent = null } = {}) {
    const nodes = [];
    collectText(root, nodes);
    const text = nodes.map((node) => node.data).join('');
    const key = textHash(`${signature}\n${text}`);
    if (isCurrent?.(key)) return { key, plan: [], current: true };
    const ranges = findEntityRanges(entities, text);
    if (!ranges.length) return { key, plan: [] };
    const plan = [];
    let offset = 0;
    for (const node of nodes) {
        const length = node.data.length;
        // A name cut in two by an element boundary (bold, a line break) stays unmarked.
        const whole = ranges.filter((range) => range.start >= offset && range.end <= offset + length)
            .map((range) => ({ entity: range.entity, start: range.start - offset, end: range.end - offset }));
        if (whole.length) plan.push({ node, ranges: whole });
        offset += length;
    }
    return { key, plan };
}

/** Wraps every planned range in a mark span, splitting text nodes as needed. Returns the spans. */
export function applyMarks(plan, createElement, createTextNode) {
    const spans = [];
    for (const { node, ranges } of plan.plan) {
        let cursor = node;
        let base = 0;
        for (const { entity, start, end } of ranges) {
            // Keep the words before the name in place, then cut the name off its tail.
            if (start > base) {
                cursor = cursor.splitText(start - base);
                base = start;
            }
            const tail = cursor.splitText(end - base);
            const span = createElement('span');
            span.className = MARK_CLASS;
            span.dataset.sbstoryEntity = entity.id;
            span.textContent = cursor.data;
            cursor.replaceWith(span);
            cursor = tail;
            base = end;
        }
        spans.push(...ranges.map((range) => range.entity));
    }
    return spans;
}

/** The model behind the quick card shown for a marked name. */
export function entityModel(entity) {
    const source = entity?.source === 'mewmory' || entity?.source === 'merged' ? entity.source : 'lorebook';
    const summary = String(entity?.summary ?? '').trim();
    const memorySummary = source === 'merged' ? String(entity?.memorySummary ?? '').trim() : '';
    return {
        id: String(entity?.id ?? ''),
        name: String(entity?.name ?? ''),
        title: String(entity?.title ?? entity?.name ?? ''),
        summary,
        memorySummary: memorySummary && memorySummary !== summary ? memorySummary : '',
        aliases: Array.isArray(entity?.aliases) ? entity.aliases.filter((alias) => typeof alias === 'string' && alias.trim()) : [],
        source,
        sourceLabel: SOURCE_LABELS[source],
        hasLore: source !== 'mewmory',
        hasMemory: source !== 'lorebook',
        world: String(entity?.world ?? ''),
        uid: entity?.uid,
        recordId: entity?.recordId,
        pinned: entity?.pinned === true,
        constant: entity?.constant === true,
    };
}

function loreRow(item) {
    if (!item || typeof item !== 'object') return null;
    const entry = item.entry && typeof item.entry === 'object' ? { ...item.entry, ...item } : item;
    const world = String(entry.world ?? entry.book ?? '');
    const title = String(entry.title || entryTitle(entry)).trim();
    if (!title) return null;
    return { world, uid: entry.uid, title, state: entry.constant === true ? 'always' : 'matched', reason: entry.constant === true ? 'always' : 'activated' };
}

/**
 * What the Codex trace shows. Lore genuinely activated by the last send wins; without it the
 * estimate for the next send is shown, labelled as an estimate.
 * @param {unknown} activated What `getLastActivatedLore()` returned: an array of entries, or `{ entries, at }`.
 * @param {object[]} estimatedRows Rows from `traceContext`.
 */
export function activationView(activated, estimatedRows = []) {
    const list = Array.isArray(activated) ? activated : Array.isArray(activated?.entries) ? activated.entries : null;
    if (list) {
        const seen = new Set();
        const rows = [];
        for (const item of list) {
            const row = loreRow(item);
            if (!row) continue;
            const key = `${row.world}\u0000${row.uid ?? row.title}`;
            if (seen.has(key)) continue;
            seen.add(key);
            rows.push(row);
        }
        const at = Number(activated?.at ?? activated?.timestamp);
        return {
            mode: 'activated',
            label: 'Activated last send',
            note: rows.length ? 'Entries the World Info scan added to the last reply.' : 'The last send activated no entries.',
            at: Number.isFinite(at) && at > 0 ? at : null,
            rows,
        };
    }
    return {
        mode: 'estimated',
        label: 'Estimated next send',
        note: 'Estimated from the end of the manuscript. The full World Info scan runs when you send.',
        at: null,
        rows: (Array.isArray(estimatedRows) ? estimatedRows : []).filter((row) => row?.active),
    };
}

/**
 * Which parts of the Codex match a search: World Info entries, the Author's Note, the character
 * instruction and Mewmory records, all filtered by the same query.
 */
export function unifiedSearch({ entries = [], note = '', characterNote = '', records = [] } = {}, query = '') {
    const needle = String(query ?? '').trim().toLowerCase();
    const has = (value) => !needle || String(value ?? '').toLowerCase().includes(needle);
    const list = Array.isArray(entries) ? entries : [];
    return {
        query: needle,
        entries: needle ? list.filter((entry) => [
            entry?.comment, entry?.displayName, entry?.content,
            ...(Array.isArray(entry?.key) ? entry.key : []),
            ...(Array.isArray(entry?.keysecondary) ? entry.keysecondary : []),
        ].some(has)) : list,
        note: has(note) || (needle.length >= 3 && 'author\'s note'.includes(needle)),
        characterNote: has(characterNote) || (needle.length >= 3 && 'character instruction'.includes(needle)),
        records: (Array.isArray(records) ? records : []).filter((record) => record && record.excluded !== true
            && [record.name, record.text, record.summary, ...(Array.isArray(record.aliases) ? record.aliases : [])].some(has)),
    };
}

export const OPTIMIZE_SYSTEM = [
    'You are the Codex editor for a novel in progress. Rewrite one lorebook entry so it is tighter, clearer and richer.',
    'Keep every established fact, name and relationship. Remove repetition and filler. Add concrete, useful detail only when the entry or the excerpt supports it.',
    'Write in the same person and tense as the entry. Reply with the rewritten entry text alone.',
].join(' ');

/** The prompt for the Codex `Optimize` action. */
export function buildOptimizePrompt(entry, { excerpt = '' } = {}) {
    const keys = Array.isArray(entry?.key) ? entry.key.join(', ') : '';
    const parts = [
        `Entry title: ${entryTitle(entry)}`,
        keys ? `Keys: ${keys}` : null,
        '',
        '[Entry]',
        String(entry?.content ?? '').trim() || '(empty)',
    ];
    const tail = String(excerpt ?? '').trim();
    if (tail) parts.push('', '[Recent manuscript excerpt for reference]', tail.slice(-3000));
    return { system: OPTIMIZE_SYSTEM, user: parts.filter((part) => part !== null).join('\n') };
}

/** The rewritten entry text from a model reply: fences and a leading 'Here is' line removed. */
export function cleanOptimizedContent(reply) {
    let text = String(reply ?? '').replace(/\r\n?/gu, '\n').trim();
    const fence = text.match(/^```[\w-]*\n([\s\S]*?)\n```$/u);
    if (fence) text = fence[1].trim();
    text = text.replace(/^(?:here(?:'s| is)[^\n]*:|rewritten entry:|\[entry\])\s*\n/iu, '').trim();
    return text;
}

/**
 * The object World Info adds to the next scan for a one-shot activation. The
 * host uses the passed object as the activated entry itself, so it carries the
 * whole entry, content included, not only its book and uid.
 */
export function forcedActivation(entries, world, uid) {
    const book = String(world ?? '');
    const entry = (Array.isArray(entries) ? entries : []).find((item) => String(item?.world ?? '') === book && String(item?.uid) === String(uid));
    return entry ? { ...entry, world: book } : null;
}

/** The chat's books plus the global books switched on for it, one row per name. */
export function bookRows(links, activeBooks = []) {
    const seen = new Set();
    const rows = [];
    for (const link of Array.isArray(links) ? links : []) {
        const name = String(link?.name ?? '').trim();
        if (!name || seen.has(name)) continue;
        seen.add(name);
        rows.push({ name, kind: String(link.kind ?? ''), owner: String(link.owner ?? ''), embedded: link.embedded === true, active: true });
    }
    for (const name of Array.isArray(activeBooks) ? activeBooks : []) {
        const book = String(name ?? '').trim();
        if (!book || seen.has(book)) continue;
        seen.add(book);
        rows.push({ name: book, kind: 'global', owner: '', embedded: false, active: true });
    }
    return rows;
}
