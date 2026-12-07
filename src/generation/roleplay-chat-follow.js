import { roleplayHash } from '../roleplay-store.js';

// Header keys rewritten on an ordinary save without changing what a reply reads: a fresh save id, the
// Roleplay write marker (ROLEPLAY_METADATA_KEY), derived bookkeeping and Dialogue Colors' attribution and override stores.
const VOLATILE_METADATA_KEYS = new Set(['integrity', 'neconyan_roleplay', 'chat_id_hash', 'lastInContextMessageId', 'tainted']);
const VOLATILE_METADATA_PREFIXES = ['dialogue_colors_'];

/** Message text as Agents compare it: without Dialogue Colors markup, with the entities it rewrites decoded. */
function followText(value) {
    if (typeof value !== 'string') return value;
    return value
        .replace(/<\/?font\b[^>]*>/gi, '')
        .replace(/\s*\[COLORS?:[^\]\n]*\]/gi, '')
        .replace(/&(?:quot|#34|#x22);/gi, '"')
        .replace(/&(?:apos|#39|#x27);/gi, '\'')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&amp;/gi, '&')
        .trim();
}

function followHeader(header) {
    const metadata = {};
    for (const [key, value] of Object.entries(header?.chat_metadata ?? {})) {
        if (VOLATILE_METADATA_KEYS.has(key) || VOLATILE_METADATA_PREFIXES.some(prefix => key.startsWith(prefix))) continue;
        if (key === 'variables' && value && typeof value === 'object' && !Object.keys(value).length) continue;
        metadata[key] = value;
    }
    return { chat_metadata: metadata };
}

function followMessage(message) {
    if (!message || typeof message !== 'object') return message;
    // Dialogue Colors never writes a user message's text (tracked personas are painted in the page only), so a prompt
    // is compared exactly: an edit that only adds its markup is still an edit.
    if (message.is_user === true) return message;
    const copy = { ...message, mes: followText(message.mes) };
    if (Array.isArray(message.swipes)) copy.swipes = message.swipes.map(followText);
    const results = message.extra?.inChatAgentCompanionResults;
    if (results && typeof results === 'object') {
        // Opening or closing a Companion card saves the chat; it is display state, not reply input.
        copy.extra = { ...message.extra, inChatAgentCompanionResults: Object.fromEntries(Object.entries(results)
            .map(([id, result]) => {
                if (!result || typeof result !== 'object') return [id, result];
                const rest = { ...result };
                delete rest.collapsed;
                return [id, rest];
            })) };
    }
    return copy;
}

/**
 * Saved chat records (header first) as a reply depends on them. Dialogue Colors recolouring a character message,
 * its chat metadata and other display-only saves leave this unchanged; edited words, a switched swipe,
 * or a replaced, added or removed message change it.
 */
export function roleplayFollowRecords(records) {
    return records.map((record, index) => index === 0 ? followHeader(record) : followMessage(record));
}

const followHashes = new Map();

/** Hash of {@link roleplayFollowRecords} for a saved chat, kept per file hash so repeated checks stay cheap. */
export function roleplayChatFollowHash(saved) {
    const key = typeof saved?.rawHash === 'string' ? saved.rawHash : null;
    if (key && followHashes.has(key)) return followHashes.get(key);
    const hash = roleplayHash(roleplayFollowRecords(saved.records));
    if (key) {
        followHashes.set(key, hash);
        if (followHashes.size > 16) followHashes.delete(followHashes.keys().next().value);
    }
    return hash;
}

/**
 * A prompt built from the chat (messages, sections) with Dialogue Colors markup removed from every string,
 * for identities that must survive a recolour between a saved step and its replay.
 */
export function roleplayFollowValue(value) {
    if (typeof value === 'string') return followText(value);
    if (Array.isArray(value)) return value.map(roleplayFollowValue);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, roleplayFollowValue(item)]));
    return value;
}

/** Hash of prompt records for Agent proofs, so a proof written before a recolour still matches after it. */
export function roleplayFollowRecordsHash(records) {
    return roleplayHash(roleplayFollowRecords(records));
}
