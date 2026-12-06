/**
 * Names worth marking in the manuscript, and where they occur. Pure helpers: no host, no DOM.
 *
 * The host's own key matcher (`neconyan-lorebook-keytest.js`) finds every occurrence, so
 * the marks agree with what the World Info scan would see in the same text.
 */
import { evaluateTrigger, findKeyMatches, testEntryKeys } from '../../../../neconyan-lorebook-keytest.js';

export const ENTITY_SOURCE_LOREBOOK = 'lorebook';
export const ENTITY_SOURCE_MEWMORY = 'mewmory';
export const ENTITY_SOURCE_MERGED = 'merged';

const MAX_NAME_LENGTH = 80;
const MAX_ENTITIES = 400;
const MAX_MATCHES = 400;
const MAX_SUMMARY_LENGTH = 600;
/** `findKeyMatches` reads the first 5000 characters of a sample, so long passages are read in overlapping windows. */
const WINDOW = 4500;
const OVERLAP = 600;

function cleanName(value) {
    return String(value ?? '').replace(/\s+/gu, ' ').trim().slice(0, MAX_NAME_LENGTH);
}

function aliasList(value) {
    if (!Array.isArray(value)) {
        return [];
    }
    return [...new Set(value.map(cleanName).filter((name) => name && name.length <= MAX_NAME_LENGTH))];
}

/** A key written as a regular expression (`/pattern/flags`) cannot be marked as a plain name. */
function isRegexKey(value) {
    return /^\/.+\/[a-z]*$/isu.test(String(value ?? '').trim());
}

function plainKeys(list) {
    return (Array.isArray(list) ? list : []).filter((key) => !isRegexKey(key)).map(cleanName).filter(Boolean);
}

function foldName(value) {
    return cleanName(value).toLowerCase();
}

/**
 * Lorebook entries → one entity per primary key of an enabled entry. The entry's secondary
 * keys ride along as aliases on its first entity, so they highlight in the prose too.
 */
export function lorebookEntities(entries) {
    const out = [];
    for (const entry of Array.isArray(entries) ? entries : []) {
        if (!entry || entry.disable === true) {
            continue;
        }
        const keys = Array.isArray(entry.key) ? entry.key : [];
        const primary = new Set(plainKeys(keys).map(foldName));
        const secondary = [...new Set(plainKeys(entry.keysecondary))].filter((key) => !primary.has(foldName(key)));
        let first = true;
        for (let index = 0; index < keys.length && out.length < MAX_ENTITIES; index++) {
            if (isRegexKey(keys[index])) {
                continue;
            }
            const name = cleanName(keys[index]);
            if (!name) {
                continue;
            }
            const aliases = first ? secondary : [];
            first = false;
            out.push({
                id: `lore:${entry.world ?? ''}:${entry.uid ?? ''}:${index}`,
                name,
                aliases,
                source: ENTITY_SOURCE_LOREBOOK,
                world: String(entry.world ?? ''),
                uid: entry.uid,
                key: keys[index],
                title: String(entry.displayName || entry.comment || name).trim() || name,
                summary: String(entry.content ?? '').slice(0, MAX_SUMMARY_LENGTH),
                constant: entry.constant === true,
            });
        }
    }
    return out;
}

/** Mewmory entity records → one entity per record, its aliases included. Excluded records are skipped. */
export function mewmoryEntities(records) {
    const out = [];
    for (const record of Array.isArray(records) ? records : []) {
        if (!record || record.kind !== 'entity' || record.excluded === true) {
            continue;
        }
        const name = cleanName(record.name);
        if (!name || out.length >= MAX_ENTITIES) {
            continue;
        }
        out.push({
            id: `mem:${record.entityId ?? record.id ?? name}`,
            name,
            aliases: aliasList(record.aliases),
            source: ENTITY_SOURCE_MEWMORY,
            recordId: record.id,
            title: name,
            summary: String(record.text ?? '').slice(0, MAX_SUMMARY_LENGTH),
            pinned: record.pinned === true,
            isCharacter: record.isCharacter === true,
        });
    }
    return out;
}

export function entityKeyList(entity) {
    return [entity?.name, ...(Array.isArray(entity?.aliases) ? entity.aliases : [])].filter((key) => typeof key === 'string' && key.trim());
}

/**
 * Lorebook and Mewmory entities with one card per thing: when a Mewmory entity shares a name
 * or alias with a lorebook entry, the entry's entities and that record become one merged
 * entity carrying both sources. Everything else passes through unchanged.
 */
export function mergeEntities(lore, memory) {
    const entryOrder = [];
    const byEntry = new Map();
    for (const entity of Array.isArray(lore) ? lore : []) {
        const key = `${entity.world ?? ''}\u0000${entity.uid ?? ''}`;
        if (!byEntry.has(key)) {
            byEntry.set(key, []);
            entryOrder.push(key);
        }
        byEntry.get(key).push(entity);
    }
    const nameIndex = new Map();
    for (const key of entryOrder) {
        for (const entity of byEntry.get(key)) {
            for (const name of entityKeyList(entity)) {
                if (!nameIndex.has(foldName(name))) nameIndex.set(foldName(name), key);
            }
        }
    }
    const matched = new Map();
    const loose = [];
    for (const record of Array.isArray(memory) ? memory : []) {
        const key = entityKeyList(record).map((name) => nameIndex.get(foldName(name))).find(Boolean);
        if (key && !matched.has(key)) matched.set(key, record);
        else loose.push(record);
    }
    const out = [];
    for (const key of entryOrder) {
        const list = byEntry.get(key);
        const record = matched.get(key);
        if (!record) {
            out.push(...list);
            continue;
        }
        const [first] = list;
        const seen = new Set([foldName(first.name)]);
        const aliases = [];
        for (const name of [...list.flatMap(entityKeyList), ...entityKeyList(record)]) {
            if (seen.has(foldName(name))) continue;
            seen.add(foldName(name));
            aliases.push(cleanName(name));
        }
        out.push({
            id: `merged:${first.world ?? ''}:${first.uid ?? ''}`,
            name: first.name,
            aliases,
            source: ENTITY_SOURCE_MERGED,
            world: first.world,
            uid: first.uid,
            key: first.key,
            title: first.title,
            summary: first.summary || record.summary,
            memorySummary: record.summary,
            recordId: record.recordId,
            pinned: record.pinned === true,
            isCharacter: record.isCharacter === true,
            constant: list.some((entity) => entity.constant === true),
        });
    }
    return [...out, ...loose].slice(0, MAX_ENTITIES);
}

/** Case-insensitive search over Mewmory records: names, aliases and text. Empty query matches everything. */
export function searchMemoryRecords(records, query) {
    const list = (Array.isArray(records) ? records : []).filter((record) => record && record.excluded !== true);
    const needle = String(query ?? '').trim().toLowerCase();
    if (!needle) {
        return list;
    }
    return list.filter((record) => [record.name, record.text, record.summary, ...(Array.isArray(record.aliases) ? record.aliases : [])]
        .some((field) => String(field ?? '').toLowerCase().includes(needle)));
}

/** A stable fingerprint of a set of entities, so an unchanged set restamps nothing. */
export function entitySignature(entities) {
    return (Array.isArray(entities) ? entities : [])
        .map((entity) => `${entity.id}\n${entityKeyList(entity).join('\n')}`)
        .join('\u0000');
}

/**
 * Every occurrence of an entity name in `text`, longest names first, overlaps dropped.
 * @param {object[]} entities
 * @param {string} text
 * @param {{ caseSensitive?: boolean, matchWholeWords?: boolean, limit?: number }} options Marks are
 * case-sensitive and whole-word by default, so a key named Art does not mark `heart`.
 * @returns {{ entity: object, start: number, end: number }[]}
 */
export function findEntityRanges(entities, text, { caseSensitive = true, matchWholeWords = true, limit = MAX_MATCHES } = {}) {
    const sample = String(text ?? '');
    const list = (Array.isArray(entities) ? entities : []).slice(0, MAX_ENTITIES);
    if (!sample || !list.length) {
        return [];
    }
    const hits = [];
    for (let start = 0; start < sample.length && hits.length < limit * 4; start += WINDOW - OVERLAP) {
        const chunk = sample.slice(start, start + WINDOW);
        for (const entity of list) {
            for (const key of entityKeyList(entity)) {
                for (const range of findKeyMatches(key, chunk, { caseSensitive, matchWholeWords }).ranges) {
                    hits.push({ entity, start: start + range.start, end: start + range.end });
                }
            }
        }
    }
    hits.sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start || (a.entity.id < b.entity.id ? -1 : 1));
    const taken = [];
    const ranges = [];
    for (const hit of hits) {
        if (taken.some((range) => hit.start < range.end && range.start < hit.end)) {
            continue;
        }
        taken.push(hit);
        ranges.push(hit);
        if (ranges.length >= limit) {
            break;
        }
    }
    return ranges.sort((a, b) => a.start - b.start || a.end - b.end);
}

/** The parts of `ranges` that fall inside a text node spanning `[nodeStart, nodeEnd)`, in the node's own offsets. */
export function rangesInNode(ranges, nodeStart, nodeEnd) {
    const out = [];
    for (const range of Array.isArray(ranges) ? ranges : []) {
        const start = Math.max(range.start, nodeStart);
        const end = Math.min(range.end, nodeEnd);
        if (end > start) {
            out.push({ entity: range.entity, start: start - nodeStart, end: end - nodeStart });
        }
    }
    return out;
}

/**
 * Whether a lorebook entry would join the next send, judged on the manuscript tail the way the
 * World Info key test judges it.
 * @returns {{ active: boolean, state: 'always'|'matched'|'chance'|'off', reason: string, probability?: number, keys: string[] }}
 */
export function traceEntry(entry, tail, { caseSensitive = false, matchWholeWords = false } = {}) {
    const result = testEntryKeys(entry, tail, { caseSensitive, matchWholeWords });
    const { outlook, reason, probability } = result.verdict ?? {};
    const keys = (result.primary ?? []).filter((row) => row.matched).map((row) => row.key);
    if (outlook === 'inserted' || outlook === 'probabilistic') {
        // The key tester's 'always' reason means 'no probability roll', so only a constant entry is always on.
        const state = outlook === 'probabilistic' ? 'chance' : entry?.constant === true ? 'always' : 'matched';
        return { active: true, state, reason, probability, keys };
    }
    return { active: false, state: 'off', reason, probability, keys };
}

/** Groups entries by the book (world) they come from, keeping the order they arrived in. */
export function groupByWorld(entries) {
    const groups = new Map();
    for (const entry of Array.isArray(entries) ? entries : []) {
        const world = String(entry?.world ?? '');
        if (!groups.has(world)) {
            groups.set(world, []);
        }
        groups.get(world).push(entry);
    }
    return [...groups.entries()].map(([world, list]) => ({ world, entries: list }));
}

/** Case-insensitive search over a book's names, keys and content. Empty query matches everything. */
export function searchEntries(entries, query) {
    const needle = String(query ?? '').trim().toLowerCase();
    if (!needle) {
        return Array.isArray(entries) ? entries : [];
    }
    return (Array.isArray(entries) ? entries : []).filter((entry) => [
        entry.comment, entry.displayName, entry.content,
        ...(Array.isArray(entry.key) ? entry.key : []),
        ...(Array.isArray(entry.keysecondary) ? entry.keysecondary : []),
    ].some((field) => String(field ?? '').toLowerCase().includes(needle)));
}

export { evaluateTrigger };
