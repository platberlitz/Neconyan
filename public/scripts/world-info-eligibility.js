// Neconyan: shared World Info eligibility rules. Browser scans, server scans,
// natural activation and Pawthfinder all ask the same questions here, so a
// card's character filter and its excluded entries hold everywhere. Kept
// dependency-free: no browser globals, server modules or extension imports.

export const WORLD_INFO_ELIGIBILITY_REASONS = Object.freeze({
    MISSING: 'missing',
    DISABLED: 'disabled',
    CHARACTER_FILTER: 'character_filter',
    CARD_EXCLUDED: 'card_excluded',
    AGENT_BLACKLISTED: 'agent_blacklisted',
    NATURAL_EXCLUDED: 'natural_excluded',
    CONSTANT: 'constant',
    AUTOMATION: 'automation',
    DONT_ACTIVATE: 'dont_activate',
    EMPTY: 'empty',
});

export const WORLD_INFO_ELIGIBILITY_KINDS = Object.freeze(['scan', 'natural', 'pathfinder']);

const REASONS = WORLD_INFO_ELIGIBILITY_REASONS;

function cleanText(value) {
    return typeof value === 'string' ? value : (typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
}

/**
 * Canonical identity of an entry: the lorebook name and the entry UID as a string. Joining
 * them into one string ('a.b' + 'c' versus 'a' + 'b.c') is ambiguous, so the identity is a
 * tuple and its key is the tuple's JSON.
 * @param {unknown} book
 * @param {unknown} uid
 * @returns {[string, string]|null}
 */
export function worldInfoEntryIdentity(book, uid) {
    const bookName = cleanText(book);
    const entryUid = cleanText(uid);
    if (!bookName || !entryUid) {
        return null;
    }
    return [bookName, entryUid];
}

/**
 * @param {unknown} book
 * @param {unknown} uid
 * @returns {string} JSON tuple key, or an empty string for an invalid identity.
 */
export function worldInfoEntryIdentityKey(book, uid) {
    const identity = worldInfoEntryIdentity(book, uid);
    return identity ? JSON.stringify(identity) : '';
}

/**
 * @param {unknown} key
 * @returns {[string, string]|null}
 */
export function parseWorldInfoEntryIdentityKey(key) {
    if (typeof key !== 'string' || !key.startsWith('[')) {
        return null;
    }
    try {
        const value = JSON.parse(key);
        return Array.isArray(value) && value.length === 2 ? worldInfoEntryIdentity(value[0], value[1]) : null;
    } catch {
        return null;
    }
}

function cleanList(value) {
    if (!Array.isArray(value)) {
        return [];
    }
    return value.map(item => cleanText(item)).filter(Boolean);
}

/**
 * @param {unknown} filter Stored `characterFilter`.
 * @returns {{ names: string[], tags: string[], isExclude: boolean }}
 */
export function normalizeCharacterFilter(filter) {
    if (!filter || typeof filter !== 'object') {
        return { names: [], tags: [], isExclude: false };
    }
    return {
        names: cleanList(filter.names),
        tags: cleanList(filter.tags),
        isExclude: filter.isExclude === true,
    };
}

/**
 * Whether an entry's character filter lets the card through. Names compare with the card's
 * file name without its extension; tags compare with the card's tag ids. A card with no tags
 * has an empty tag list, so an include-tags filter rejects it and an exclude-tags filter lets
 * it through.
 * @param {object} entry
 * @param {{ characterFile?: string, tags?: string[] }} card
 * @returns {boolean}
 */
export function passesCharacterFilter(entry, card = {}) {
    const filter = normalizeCharacterFilter(entry?.characterFilter);
    const characterFile = cleanText(card?.characterFile);
    const tags = cleanList(card?.tags);
    if (filter.names.length) {
        const named = Boolean(characterFile) && filter.names.includes(characterFile);
        if (filter.isExclude ? named : !named) {
            return false;
        }
    }
    if (filter.tags.length) {
        const tagged = tags.some(tag => filter.tags.includes(tag));
        if (filter.isExclude ? tagged : !tagged) {
            return false;
        }
    }
    return true;
}

/**
 * The card a scan or retrieval runs for. `excludedEntries` holds identity keys (see
 * `worldInfoEntryIdentityKey`) or `[book, uid]` tuples.
 * @param {{ avatar?: string, characterFile?: string, tags?: unknown[], excludedEntries?: Iterable<unknown> }} [options]
 */
export function createWorldInfoCardContext({ avatar = '', characterFile, tags = [], excludedEntries = [] } = {}) {
    const cleanAvatar = cleanText(avatar);
    const file = cleanText(characterFile) || cleanAvatar.replace(/\.[^./\\]+$/, '');
    const excluded = new Set();
    for (const item of excludedEntries ?? []) {
        const key = Array.isArray(item) ? worldInfoEntryIdentityKey(item[0], item[1])
            : (parseWorldInfoEntryIdentityKey(item) ? item : '');
        if (key) {
            excluded.add(key);
        }
    }
    return Object.freeze({
        avatar: cleanAvatar,
        characterFile: file,
        tags: Object.freeze(cleanList(tags)),
        excluded,
    });
}

const EMPTY_CONTEXT = createWorldInfoCardContext();

function entryBook(entry, book) {
    return cleanText(book) || cleanText(entry?.world) || cleanText(entry?.bookName) || cleanText(entry?.book);
}

/**
 * @param {object|null|undefined} context
 * @param {unknown} book
 * @param {unknown} uid
 */
export function isCardExcludedEntry(context, book, uid) {
    const key = worldInfoEntryIdentityKey(book, uid);
    return Boolean(key && context?.excluded instanceof Set && context.excluded.has(key));
}

function cardRejection(entry, context, book) {
    if (!passesCharacterFilter(entry, context)) {
        return REASONS.CHARACTER_FILTER;
    }
    if (isCardExcludedEntry(context, entryBook(entry, book), entry.uid)) {
        return REASONS.CARD_EXCLUDED;
    }
    return null;
}

function hasDecorator(entry, name) {
    return Array.isArray(entry?.decorators) && entry.decorators.includes(name);
}

/**
 * Why an ordinary World Info scan never considers an entry for this card, or null.
 * @param {object} entry
 * @param {object} [context] From `createWorldInfoCardContext`.
 * @param {string} [book] Defaults to `entry.world`.
 * @returns {string|null}
 */
export function getWorldInfoScanRejection(entry, context = EMPTY_CONTEXT, book) {
    if (!entry || typeof entry !== 'object') {
        return REASONS.MISSING;
    }
    if (entry.disable == true) {
        return REASONS.DISABLED;
    }
    return cardRejection(entry, context ?? EMPTY_CONTEXT, book);
}

/**
 * Why natural activation never offers an entry for this card, or null. Time-based rules
 * (sticky, cooldown, delay, repeats) belong to the natural selection itself.
 * @param {object} entry
 * @param {object} [context]
 * @param {string} [book]
 * @returns {string|null}
 */
export function getNaturalActivationRejection(entry, context = EMPTY_CONTEXT, book) {
    const scan = getWorldInfoScanRejection(entry, context, book);
    if (scan) {
        return scan;
    }
    if (entry.agentBlacklisted === true) {
        return REASONS.AGENT_BLACKLISTED;
    }
    if (entry.excludeNaturalActivation === true) {
        return REASONS.NATURAL_EXCLUDED;
    }
    if (entry.constant === true) {
        return REASONS.CONSTANT;
    }
    if (cleanText(entry.automationId).trim()) {
        return REASONS.AUTOMATION;
    }
    if (hasDecorator(entry, '@@dont_activate') && !hasDecorator(entry, '@@activate')) {
        return REASONS.DONT_ACTIVATE;
    }
    if (typeof entry.content !== 'string' || !entry.content.trim() || entry.uid === undefined || entry.uid === null || entry.uid === '') {
        return REASONS.EMPTY;
    }
    return null;
}

/**
 * Why Pawthfinder cannot see an entry while it serves this card, or null.
 * @param {object} entry
 * @param {object} [context]
 * @param {string} [book]
 * @returns {string|null}
 */
export function getPathfinderRejection(entry, context = EMPTY_CONTEXT, book) {
    if (!entry || typeof entry !== 'object') {
        return REASONS.MISSING;
    }
    if (entry.disable) {
        return REASONS.DISABLED;
    }
    if (entry.agentBlacklisted) {
        return REASONS.AGENT_BLACKLISTED;
    }
    return cardRejection(entry, context ?? EMPTY_CONTEXT, book);
}

const REJECTIONS = Object.freeze({
    scan: getWorldInfoScanRejection,
    natural: getNaturalActivationRejection,
    pathfinder: getPathfinderRejection,
});

/**
 * @param {'scan'|'natural'|'pathfinder'} kind
 * @param {object} entry
 * @param {object} [context]
 * @param {string} [book]
 * @returns {string|null}
 */
export function getWorldInfoEligibilityRejection(kind, entry, context, book) {
    const rejection = REJECTIONS[kind];
    if (!rejection) {
        throw new TypeError(`Unknown World Info eligibility kind: ${kind}`);
    }
    return rejection(entry, context ?? EMPTY_CONTEXT, book);
}

/**
 * A one-argument predicate bound to a card and optional book, safe to hand straight to
 * `Array.prototype.filter` (which would otherwise pass the index as the context).
 * @param {'scan'|'natural'|'pathfinder'} kind
 * @param {object} [context]
 * @param {string} [book]
 * @returns {(entry: object) => boolean}
 */
export function createWorldInfoEligibilityPredicate(kind, context, book) {
    const rejection = REJECTIONS[kind];
    if (!rejection) {
        throw new TypeError(`Unknown World Info eligibility kind: ${kind}`);
    }
    const bound = context ?? EMPTY_CONTEXT;
    return entry => rejection(entry, bound, book) === null;
}
